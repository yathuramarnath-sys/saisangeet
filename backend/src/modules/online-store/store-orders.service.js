/**
 * store-orders.service.js
 * Customer side of the online store: branch menu, server-side pricing (quote),
 * order placement into the POS Online Orders panel, tracking and history.
 *
 * Every function here must run inside runWithTenant(tenantId).
 *
 * Rules:
 *  - The server re-prices every order; client prices are never trusted.
 *  - Category + item timings ("HH:MM", IST) and "Sold Out" are enforced.
 *  - Packing and delivery charges go to the POS as extra lines so the POS
 *    bill matches what the customer saw.
 */

const { getOwnerSetupData } = require("../../data/owner-setup-store");
const { fetchMenuItems }    = require("../menu/menu.service");
const { addOnlineOrder, getOnlineOrders } = require("../online-orders/online-orders.store");
const { getOnlineOrderById, listOnlineOrdersForCustomer } = require("../../db/online-orders.repository");
const { getStoreSettings, isOpenAt } = require("./online-store.service");
const { rememberFromOrder } = require("./store-customers.service");

const HIDDEN_STATUSES = new Set(["hidden", "draft", "inactive", "archived", "disabled"]);
const MAX_QTY   = 50;
const MAX_LINES = 60;

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

function nowIst(date = new Date()) {
  const hhmm = date.toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false });
  const ymd  = date.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  return { hhmm, ymd };
}

/** "18:00" → "6:00 pm" */
function to12h(hhmm) {
  const [h, m] = String(hhmm).split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h >= 12 ? "pm" : "am"}`;
}

/** Time window check — empty from/to means always available. */
function inWindow(from, to, hhmm) {
  if (!from || !to) return true;
  return isOpenAt({ open: from, close: to }, hhmm);
}

// ── Branch lookup ─────────────────────────────────────────────────────────────

/**
 * Find an enabled branch by its link slug.
 * @returns {{ outlet, settings, store } | null}
 */
function findBranch(branchSlug) {
  const data  = getOwnerSetupData();
  const store = getStoreSettings();
  if (!store.enabled) return null;
  const outlet = (data.outlets || []).find(o =>
    o.isActive !== false && store.outlets[o.id]?.enabled && store.outlets[o.id].slug === String(branchSlug || "").toLowerCase()
  );
  return outlet ? { outlet, settings: store.outlets[outlet.id], store } : null;
}

function branchState(settings, hhmm = nowIst().hhmm) {
  if (settings.paused) return { open: false, reason: "Not taking orders right now. Please try again later." };
  if (!isOpenAt(settings.hours, hhmm)) {
    return { open: false, reason: `Closed now. We open at ${to12h(settings.hours.open)}.` };
  }
  return { open: true };
}

// ── Menu ──────────────────────────────────────────────────────────────────────

function isVisible(item) {
  return item.isActive !== false && !HIDDEN_STATUSES.has(String(item.status || "").toLowerCase());
}

/** Shape one menu item for customers. */
function toStoreItem(item, category, hhmm) {
  const soldOut   = String(item.salesAvailability || "").toLowerCase() === "sold out";
  const catOpen   = inWindow(category?.availableFrom, category?.availableTo, hhmm);
  const itemOpen  = inWindow(item.availableFrom, item.availableTo, hhmm);
  const price     = Number(item.onlinePrice) > 0 ? Number(item.onlinePrice) : Number(item.price) || 0;
  let availableFrom = null;
  if (!catOpen)  availableFrom = category.availableFrom;
  else if (!itemOpen) availableFrom = item.availableFrom;

  return {
    id:          item.id,
    categoryId:  item.categoryId,
    name:        item.name,
    description: item.description || "",
    price:       round2(price),
    veg:         !/non|egg/i.test(String(item.foodType || "Veg")),
    egg:         /egg/i.test(String(item.foodType || "")),
    imageUrl:    item.imageUrl || item.image || "",
    available:   !soldOut && catOpen && itemOpen && price > 0,
    soldOut,
    availableFrom,
  };
}

async function getBranchMenu(branchSlug) {
  const branch = findBranch(branchSlug);
  if (!branch) return null;
  const { outlet, settings } = branch;
  const { hhmm } = nowIst();

  const data       = getOwnerSetupData();
  const categories = data.menu?.categories || [];
  const catById    = Object.fromEntries(categories.map(c => [c.id, c]));
  const items      = (await fetchMenuItems(outlet.id))
    .filter(isVisible)
    .map(i => toStoreItem(i, catById[i.categoryId], hhmm))
    .filter(i => i.price > 0);

  const usedCats = new Set(items.map(i => i.categoryId));
  return {
    branch: {
      id: outlet.id, slug: settings.slug, name: outlet.name,
      ...branchState(settings, hhmm),
      hours: settings.hours, minOrder: settings.minOrder,
      pickup: settings.pickup, delivery: settings.delivery, payment: settings.payment,
      address: settings.address, phone: settings.phone,
    },
    categories: categories
      .filter(c => usedCats.has(c.id))
      .map(c => ({
        id: c.id, name: c.name,
        availableFrom: c.availableFrom || "", availableTo: c.availableTo || "",
        availableNow: inWindow(c.availableFrom, c.availableTo, hhmm),
      })),
    items,
  };
}

// ── Quote (server-side pricing) ───────────────────────────────────────────────

/**
 * Price a cart. Never throws for cart problems — returns errors[] instead.
 * @param {string} branchSlug
 * @param {{ mode: "pickup"|"delivery", items: [{ id, qty, note }] }} cart
 */
async function quoteCart(branchSlug, cart = {}) {
  const branch = findBranch(branchSlug);
  if (!branch) return { canOrder: false, errors: ["This branch is not taking online orders."] };
  const { outlet, settings } = branch;
  const { hhmm } = nowIst();
  const errors = [];

  const state = branchState(settings, hhmm);
  if (!state.open) errors.push(state.reason);

  const mode = cart.mode === "delivery" ? "delivery" : "pickup";
  if (!settings[mode].enabled) errors.push(mode === "delivery" ? "Delivery is not available." : "Pickup is not available.");

  const data     = getOwnerSetupData();
  const catById  = Object.fromEntries((data.menu?.categories || []).map(c => [c.id, c]));
  const menuById = Object.fromEntries((await fetchMenuItems(outlet.id)).filter(isVisible).map(i => [i.id, i]));

  // Merge duplicate ids, clamp quantities
  const wanted = new Map();
  for (const raw of (Array.isArray(cart.items) ? cart.items : []).slice(0, MAX_LINES)) {
    const qty = Math.floor(Number(raw?.qty));
    if (!raw?.id || !(qty > 0)) continue;
    const prev = wanted.get(raw.id) || { qty: 0, note: "" };
    wanted.set(raw.id, {
      qty:  Math.min(MAX_QTY, prev.qty + qty),
      note: String(raw.note || prev.note || "").trim().slice(0, 140),
    });
  }
  if (!wanted.size) errors.push("Your cart is empty.");

  const lines = [];
  let subtotal = 0, packing = 0, tax = 0;
  for (const [id, { qty, note }] of wanted) {
    const item = menuById[id];
    if (!item) { errors.push("An item in your cart is no longer on the menu."); continue; }
    const shown = toStoreItem(item, catById[item.categoryId], hhmm);
    if (!shown.available) {
      errors.push(shown.soldOut ? `${item.name} is sold out.`
        : shown.availableFrom ? `${item.name} is available from ${to12h(shown.availableFrom)}.`
        : `${item.name} is not available right now.`);
      continue;
    }
    const lineTotal = round2(shown.price * qty);
    const packEach  = Number(mode === "delivery" ? item.deliveryPackingCharge : item.takeawayPackingCharge) || 0;
    const rate      = Number(item.taxRate) || 0;
    const exclusive = String(item.taxMode || "Exclusive").toLowerCase() !== "inclusive";

    subtotal += lineTotal;
    packing  += packEach * qty;
    if (exclusive) tax += (lineTotal * rate) / 100;

    lines.push({ menuItemId: id, name: item.name, price: shown.price, qty, note, lineTotal });
  }

  subtotal = round2(subtotal);
  packing  = round2(packing);
  tax      = round2(tax);

  let deliveryFee = 0;
  if (mode === "delivery") {
    const free = settings.delivery.freeAbove > 0 && subtotal >= settings.delivery.freeAbove;
    deliveryFee = free ? 0 : round2(settings.delivery.charge);
  }
  if (settings.minOrder > 0 && subtotal < settings.minOrder) {
    errors.push(`Minimum order is ₹${settings.minOrder}. Add ₹${round2(settings.minOrder - subtotal)} more.`);
  }

  const total = round2(subtotal + packing + tax + deliveryFee);
  return {
    canOrder: errors.length === 0,
    errors: [...new Set(errors)],
    mode, lines, subtotal, packing, tax, deliveryFee, total,
    etaMins: mode === "delivery" ? settings.delivery.etaMins : settings.pickup.prepMins,
  };
}

// ── Place order ───────────────────────────────────────────────────────────────

function nextOrderNo(tenantId, outletId) {
  const { ymd } = nowIst();
  const today = getOnlineOrders(tenantId, outletId)
    .filter(o => o.platform === "Store" && nowIst(new Date(o.receivedAt)).ymd === ymd).length;
  return `${ymd.slice(5).replace("-", "")}-${String(today + 1).padStart(2, "0")}`;   // e.g. 1122-07
}

/**
 * @param {string} tenantId
 * @param {string} branchSlug
 * @param {string} phone   — verified customer phone ("91XXXXXXXXXX")
 * @param {object} body    — { mode, items, name, address, landmark, notes, payment }
 * @returns {{ order, quote } | { errors }}
 */
async function placeOrder(tenantId, branchSlug, phone, body = {}) {
  const quote = await quoteCart(branchSlug, body);
  if (!quote.canOrder) return { errors: quote.errors };

  const { outlet, settings } = findBranch(branchSlug);
  const name    = String(body.name || "").trim().slice(0, 60);
  const address = String(body.address || "").trim().slice(0, 300);
  const landmark = String(body.landmark || "").trim().slice(0, 120);
  const notes   = String(body.notes || "").trim().slice(0, 300);

  if (!name) return { errors: ["Please enter your name."] };
  if (quote.mode === "delivery" && address.length < 8) return { errors: ["Please enter your full delivery address."] };

  const payment = body.payment === "online" ? "online" : "cash";
  if (payment === "online") return { errors: ["Online payment is coming soon — please choose cash / pay at counter."] };
  if (!settings.payment.cash) return { errors: ["This branch is not accepting cash orders right now."] };

  const extraLines = [];
  if (quote.packing > 0)     extraLines.push({ name: "Packing charge",  price: quote.packing,     quantity: 1, isCharge: true });
  if (quote.deliveryFee > 0) extraLines.push({ name: "Delivery charge", price: quote.deliveryFee, quantity: 1, isCharge: true });

  // Remember details for next time + count the order (shown to the POS as "Regular")
  const lat = Number.isFinite(Number(body.lat)) ? Number(body.lat) : null;
  const lng = Number.isFinite(Number(body.lng)) ? Number(body.lng) : null;
  const regular = await rememberFromOrder(tenantId, phone, {
    name, mode: quote.mode, address, landmark, lat, lng, notes,
    addressId: body.addressId, addressLabel: body.addressLabel,
  });

  const fullAddress = [address, landmark && `Landmark: ${landmark}`].filter(Boolean).join(", ");
  const order = addOnlineOrder(tenantId, outlet.id, {
    platform: "Store",
    orderId:  nextOrderNo(tenantId, outlet.id),
    customer: { name, phone: `+${phone}`, address: quote.mode === "delivery" ? fullAddress : "" },
    items: [
      ...quote.lines.map(l => ({ menuItemId: l.menuItemId, name: l.name, price: l.price, quantity: l.qty, note: l.note })),
      ...extraLines,
    ],
    total:  quote.total,
    etaMin: quote.etaMins,
    notes:  [quote.mode === "delivery" ? "🛵 DELIVERY" : "🛍️ PICKUP", "Cash / pay at counter", notes].filter(Boolean).join(" · "),
    meta: {
      mode:          quote.mode,
      payment,
      paymentStatus: "cod",
      customerPhone: phone,
      branchSlug:    settings.slug,
      subtotal:      quote.subtotal,
      packing:       quote.packing,
      tax:           quote.tax,
      deliveryFee:   quote.deliveryFee,
      location:      quote.mode === "delivery" && lat !== null && lng !== null ? { lat, lng } : null,
      customerOrderCount: regular.orderCount,   // 1 = first order with this restaurant
    },
  });
  return { order, outletId: outlet.id, quote };
}

// ── Tracking + history ────────────────────────────────────────────────────────

const STATUS_LABEL = {
  pending:    "Waiting for restaurant",
  accepted:   "Accepted — being prepared",
  rejected:   "Cancelled by restaurant",
  preparing:  "Being prepared",
  ready:      "Ready",
  dispatched: "Out for delivery",
  delivered:  "Delivered",
  completed:  "Completed",
  cancelled:  "Cancelled",
};

function toCustomerView(order, outletName) {
  const m = order.meta || {};
  return {
    id:          order.id,
    orderNo:     order.orderId,
    status:      order.status,
    statusLabel: STATUS_LABEL[order.status] || order.status,
    rejectReason: order.status === "rejected" ? (order.rejectReason || "") : "",
    mode:        m.mode,
    branchSlug:  m.branchSlug,
    branchName:  outletName || "",
    items:       (order.items || []).filter(i => i.menuItemId).map(i => ({
      menuItemId: i.menuItemId, name: i.name, qty: i.quantity, price: i.price,
    })),
    subtotal: m.subtotal, packing: m.packing, tax: m.tax, deliveryFee: m.deliveryFee, total: order.total,
    etaMins:   order.etaMin,
    address:   order.customer?.address || "",
    receivedAt: order.receivedAt,
    acceptedAt: order.acceptedAt || null,
  };
}

function outletName(outletId) {
  return (getOwnerSetupData().outlets || []).find(o => o.id === outletId)?.name || "";
}

/** Order for its owner only (phone must match). */
async function getCustomerOrder(tenantId, orderId, phone) {
  for (const o of getOwnerSetupData().outlets || []) {
    const hit = getOnlineOrders(tenantId, o.id).find(x => x.id === orderId);
    if (hit) return hit.meta?.customerPhone === phone ? toCustomerView(hit, o.name) : null;
  }
  const row = await getOnlineOrderById(tenantId, orderId);
  return row && row.order.meta?.customerPhone === phone ? toCustomerView(row.order, outletName(row.outletId)) : null;
}

async function listCustomerOrders(tenantId, phone) {
  const fromDb = await listOnlineOrdersForCustomer(tenantId, phone, 20);
  if (fromDb.length) return fromDb.map(r => toCustomerView(r.order, outletName(r.outletId)));

  // JSON mode / DB unavailable → recent in-memory orders
  const all = [];
  for (const o of getOwnerSetupData().outlets || []) {
    for (const x of getOnlineOrders(tenantId, o.id)) {
      if (x.platform === "Store" && x.meta?.customerPhone === phone) all.push(toCustomerView(x, o.name));
    }
  }
  return all.sort((a, b) => String(b.receivedAt).localeCompare(String(a.receivedAt))).slice(0, 20);
}

module.exports = { getBranchMenu, quoteCart, placeOrder, getCustomerOrder, listCustomerOrders };
