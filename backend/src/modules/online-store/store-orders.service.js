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
const {
  getOnlineOrderById,
  listOnlineOrdersForCustomer,
  saveOnlineOrder,
} = require("../online-orders/online-orders.repository");
const { isDatabaseEnabled } = require("../../db/database-mode");
const { getStoreSettings, isOpenAt, effectivePayment, openState, scheduleSlots, releaseTimeFor } = require("./online-store.service");
const { distanceKm: distanceBetween } = require("./location.service");
const { rememberFromOrder } = require("./store-customers.service");
const { getStoreCustomer }  = require("../../db/store-customers.repository");
const { getCurrentTenantId } = require("../../data/tenant-context");
const offers = require("../discounts/online-offers");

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

function branchState(settings) {
  const st = openState(settings);
  return st.open ? { open: true } : { open: false, reason: st.reason };
}

// ── Menu ──────────────────────────────────────────────────────────────────────

function isVisible(item) {
  return item.isActive !== false && !HIDDEN_STATUSES.has(String(item.status || "").toLowerCase());
}

/** Owner can hide a whole category from website / WhatsApp ordering (Menu → category → "List on website"). */
function onStore(category) {
  return category?.onStore !== false;
}

/** Shape one menu item for customers. */
function toStoreItem(item, category, hhmm, priceMode = "online") {
  const soldOut   = String(item.salesAvailability || "").toLowerCase() === "sold out";
  const catOpen   = inWindow(category?.availableFrom, category?.availableTo, hhmm);
  const itemOpen  = inWindow(item.availableFrom, item.availableTo, hhmm);
  // Website price: the item's Swiggy/Zomato price (default) or the counter price
  const counter   = Number(item.price) || 0;
  const price     = priceMode === "counter" && counter > 0 ? counter
    : Number(item.onlinePrice) > 0 ? Number(item.onlinePrice) : counter;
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
    .filter(i => isVisible(i) && onStore(catById[i.categoryId]))
    .map(i => toStoreItem(i, catById[i.categoryId], hhmm, settings.priceMode))
    .filter(i => i.price > 0);
  const catNames = Object.fromEntries(categories.map(c => [c.id, c.name]));

  const usedCats = new Set(items.map(i => i.categoryId));
  return {
    branch: {
      id: outlet.id, slug: settings.slug, name: outlet.name,
      ...branchState(settings),
      hours: openState(settings).today || settings.hours, minOrder: settings.minOrder,
      pickup: settings.pickup, delivery: settings.delivery, payment: effectivePayment(settings),
      address: settings.address, phone: settings.phone, location: settings.location,
      // "Order for later" times (empty when the branch doesn't take scheduled orders)
      schedule: {
        enabled:  settings.schedule.enabled && !settings.paused,
        pickup:   scheduleSlots(settings, "pickup"),
        delivery: scheduleSlots(settings, "delivery"),
      },
    },
    categories: categories
      .filter(c => usedCats.has(c.id))
      .map(c => ({
        id: c.id, name: c.name,
        availableFrom: c.availableFrom || "", availableTo: c.availableTo || "",
        availableNow: inWindow(c.availableFrom, c.availableTo, hhmm),
      })),
    items,
    // Live offers from Owner → Discounts (happy hours, deals, first order)
    offers: offers.liveOffers(data.discounts?.rules, { outletName: outlet.name, catNames }),
  };
}

/** Delivery charge for this distance (flat, or base + per extra km). */
function deliveryCharge(delivery, distanceKm) {
  if (delivery.chargeMode !== "distance" || distanceKm === null || distanceKm === undefined) return round2(delivery.charge);
  const extraKm = Math.max(0, Math.ceil(distanceKm - delivery.baseKm - 1e-9));
  return round2(delivery.baseCharge + extraKm * delivery.perKm);
}

/** First online order with this restaurant? null = not logged in. */
async function isFirstOrder(tenantId, phone) {
  if (!tenantId || !phone) return null;
  const profile = await getStoreCustomer(tenantId, phone).catch(() => null);
  return profile ? !(Number(profile.orderCount) > 0) : null;
}

// ── Quote (server-side pricing) ───────────────────────────────────────────────

/**
 * Price a cart. Never throws for cart problems — returns errors[] instead.
 * @param {string} branchSlug
 * @param {{ mode: "pickup"|"delivery", items: [{ id, qty, note }] }} cart
 */
async function quoteCart(branchSlug, cart = {}, { phone = null } = {}) {
  const branch = findBranch(branchSlug);
  if (!branch) return { canOrder: false, errors: ["This branch is not taking online orders."] };
  const { outlet, settings } = branch;
  const errors = [];
  const mode = cart.mode === "delivery" ? "delivery" : "pickup";
  if (!settings[mode].enabled) errors.push(mode === "delivery" ? "Delivery is not available." : "Pickup is not available.");

  // Order for later: the slot must be one we offer; then the shop may be closed right now
  let scheduled = null;
  if (cart.scheduledFor) {
    const at = new Date(cart.scheduledFor);
    const slot = Number.isNaN(at.getTime()) ? null
      : scheduleSlots(settings, mode).find(sl => sl.at === at.toISOString());
    if (!slot) errors.push(settings.schedule.enabled
      ? "That time is no longer available. Please pick another time."
      : "This branch doesn't take orders for later.");
    else scheduled = slot;
  }
  // Menu times, happy hours etc. are checked for when the food is made
  const when = scheduled ? new Date(scheduled.at) : new Date();
  const { hhmm } = nowIst(when);

  if (!scheduled) {
    const state = branchState(settings, hhmm);
    if (!state.open) errors.push(state.reason);
  }

  const data     = getOwnerSetupData();
  const catById  = Object.fromEntries((data.menu?.categories || []).map(c => [c.id, c]));
  const menuById = Object.fromEntries((await fetchMenuItems(outlet.id))
    .filter(i => isVisible(i) && onStore(catById[i.categoryId])).map(i => [i.id, i]));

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
  let subtotal = 0, packing = 0, taxFull = 0, appItems = 0, appTax = 0;
  for (const [id, { qty, note }] of wanted) {
    const item = menuById[id];
    if (!item) { errors.push("An item in your cart is no longer on the menu."); continue; }
    const shown = toStoreItem(item, catById[item.categoryId], hhmm, settings.priceMode);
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
    if (exclusive) taxFull += (lineTotal * rate) / 100;

    // What this line costs on delivery apps (the item's Swiggy/Zomato price)
    const appLine = (Number(item.onlinePrice) > 0 ? Number(item.onlinePrice) : shown.price) * qty;
    appItems += appLine;
    if (exclusive) appTax += (appLine * rate) / 100;

    lines.push({ menuItemId: id, categoryId: item.categoryId, name: item.name, price: shown.price, qty, note, lineTotal });
  }

  subtotal = round2(subtotal);
  packing  = round2(packing);

  let deliveryFee = 0;
  let distanceKm  = null;
  if (mode === "delivery") {
    const free = settings.delivery.freeAbove > 0 && subtotal >= settings.delivery.freeAbove;

    // Radius check: straight-line distance from the shop pin to the customer's pin
    const radius = settings.delivery.radiusKm;
    const drop   = toPoint(cart.lat, cart.lng);
    if (settings.location && radius > 0) {
      if (!drop) {
        errors.push("Pin your delivery location so we can check the distance.");
      } else {
        distanceKm = Math.round(distanceBetween(settings.location, drop) * 10) / 10;
        if (distanceKm > radius) {
          errors.push(`We deliver within ${radius} km. Your location is ${distanceKm} km away — choose Pickup instead.`);
        }
      }
    }
    if (settings.delivery.chargeMode === "distance" && distanceKm === null && drop && settings.location) {
      distanceKm = Math.round(distanceBetween(settings.location, drop) * 10) / 10;
    }
    deliveryFee = free ? 0 : deliveryCharge(settings.delivery, distanceKm);
  }
  if (settings.minOrder > 0 && subtotal < settings.minOrder) {
    errors.push(`Minimum order is ₹${settings.minOrder}. Add ₹${round2(settings.minOrder - subtotal)} more.`);
  }

  // Offer from Owner → Discounts (one per order, the biggest saving)
  const catNames = Object.fromEntries((data.menu?.categories || []).map(c => [c.id, c.name]));
  const firstOrder = await isFirstOrder(getCurrentTenantId(), phone);
  const best = offers.bestOffer(data.discounts?.rules, lines, { outletName: outlet.name, firstOrder, catNames, now: offers.istNow(when) });
  const discount = best.applied ? Math.min(best.applied.amount, subtotal) : 0;

  // GST on the discounted amount, spread over the bill the same way the POS does
  const billBase = subtotal + packing + deliveryFee;
  const factor   = billBase > 0 ? (billBase - discount) / billBase : 1;
  const tax      = round2(taxFull * factor);
  const total    = round2(subtotal - discount + packing + tax + deliveryFee);

  // "You save ₹X vs delivery apps" — only when the saving is real
  let compare = null;
  if (settings.compare?.enabled && lines.length) {
    const appTotal = Math.round(appItems + appTax + packing + deliveryFee + settings.compare.platformFee + settings.compare.packing);
    const savings  = Math.round(appTotal - total);
    if (savings >= 1) compare = { appTotal, savings };
  }

  return {
    canOrder: errors.length === 0,
    errors: [...new Set(errors)],
    mode, lines, subtotal, packing, tax, deliveryFee, total, distanceKm,
    discount: round2(discount),
    offer:     best.applied ? { id: best.applied.id, name: best.applied.name } : null,
    nextOffer: best.next,       // "Add ₹60 more to get 15% off"
    loginOffer: best.loginFor,  // "Log in — ₹50 off your first order"
    compare,
    etaMins: mode === "delivery" ? settings.delivery.etaMins : settings.pickup.prepMins,
    scheduled,   // { at, label } for "order for later", else null
  };
}

/** Valid { lat, lng } from loose input, else null. */
function toPoint(lat, lng) {
  const a = Number(lat), b = Number(lng);
  if (lat === null || lng === null || lat === undefined || lng === undefined) return null;
  return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a) <= 90 && Math.abs(b) <= 180 && !(a === 0 && b === 0)
    ? { lat: a, lng: b } : null;
}

// ── Place order ───────────────────────────────────────────────────────────────

function nextOrderNo(tenantId, outletId) {
  const { ymd } = nowIst();
  const today = getOnlineOrders(tenantId, outletId)
    .filter(o => o.platform === "Store" && nowIst(new Date(o.receivedAt)).ymd === ymd).length;
  return `${ymd.slice(5).replace("-", "")}-${String(today + 1).padStart(2, "0")}`;   // e.g. 1122-07
}

/**
 * Validate + price an order without side effects. Used for cash orders and
 * before opening online payment.
 * @param {object} body — { mode, items, name, address, landmark, lat, lng, notes, payment, addressId, addressLabel }
 * @returns {{ draft } | { errors }}
 */
async function prepareOrder(tenantId, branchSlug, phone, body = {}) {
  const quote = await quoteCart(branchSlug, body, { phone });
  if (!quote.canOrder) return { errors: quote.errors };

  const { outlet, settings } = findBranch(branchSlug);
  const customer = {
    name:     String(body.name || "").trim().slice(0, 60),
    address:  String(body.address || "").trim().slice(0, 300),
    landmark: String(body.landmark || "").trim().slice(0, 120),
    notes:    String(body.notes || "").trim().slice(0, 300),
    lat:      Number.isFinite(Number(body.lat)) && body.lat !== null ? Number(body.lat) : null,
    lng:      Number.isFinite(Number(body.lng)) && body.lng !== null ? Number(body.lng) : null,
    addressId:    body.addressId,
    addressLabel: body.addressLabel,
  };
  if (!customer.name) return { errors: ["Please enter your name."] };
  if (quote.mode === "delivery" && customer.address.length < 8) return { errors: ["Please enter your full delivery address."] };

  const payment = body.payment === "online" ? "online" : "cash";
  if (payment === "online" && !effectivePayment(settings).online) return { errors: ["Online payment is not available at this branch."] };
  if (payment === "cash" && !settings.payment.cash) return { errors: ["This branch accepts online payment only."] };

  return { draft: { outletId: outlet.id, branchSlug: settings.slug, phone, payment, quote, customer } };
}

/**
 * Turn a prepared draft into a POS online order (and remember the customer).
 * @param {object} paymentInfo — { paymentStatus: "cod" | "paid", razorpay?: { orderId, paymentId } }
 * @returns {{ order, outletId }}
 */
async function commitOrder(tenantId, draft, paymentInfo = { paymentStatus: "cod" }) {
  const { outletId, branchSlug, phone, payment, quote, customer: c } = draft;

  const extraLines = [];
  if (quote.packing > 0)     extraLines.push({ name: "Packing charge",  price: quote.packing,     quantity: 1, isCharge: true });
  if (quote.deliveryFee > 0) extraLines.push({ name: "Delivery charge", price: quote.deliveryFee, quantity: 1, isCharge: true });

  // Remember details for next time + count the order (shown to the POS as "Regular")
  const regular = await rememberFromOrder(tenantId, phone, { ...c, mode: quote.mode });

  const paid = paymentInfo.paymentStatus === "paid";
  const fullAddress = [c.address, c.landmark && `Landmark: ${c.landmark}`].filter(Boolean).join(", ");
  const order = addOnlineOrder(tenantId, outletId, {
    platform: "Store",
    status:   quote.scheduled ? "scheduled" : "pending",
    source:   "store",                    // not an aggregator (UrbanPiper / Dyno)
    orderId:  nextOrderNo(tenantId, outletId),
    customer: { name: c.name, phone: `+${phone}`, address: quote.mode === "delivery" ? fullAddress : "" },
    items: [
      ...quote.lines.map(l => ({ menuItemId: l.menuItemId, name: l.name, price: l.price, quantity: l.qty, note: l.note })),
      ...extraLines,
    ],
    // Website / WhatsApp offer → the POS bill's discount (GST on the discounted amount)
    discount:     quote.discount || 0,
    discountName: quote.offer?.name || "",
    total:  quote.total,
    etaMin: quote.etaMins,
    notes:  [
      quote.scheduled ? `⏰ FOR ${quote.scheduled.label.toUpperCase()}` : "",
      quote.mode === "delivery" ? "🛵 DELIVERY" : "🛍️ PICKUP",
      paid ? "✅ PAID ONLINE" : quote.mode === "delivery" ? "Cash on delivery" : "Pay at counter",
      quote.discount > 0 ? `🏷️ ${quote.offer?.name || "Offer"} −₹${quote.discount}` : "",
      c.notes,
    ].filter(Boolean).join(" · "),
    meta: {
      mode:          quote.mode,
      payment,
      paymentStatus: paymentInfo.paymentStatus,
      razorpay:      paymentInfo.razorpay || null,
      customerPhone: phone,
      branchSlug,
      subtotal:      quote.subtotal,
      packing:       quote.packing,
      tax:           quote.tax,
      deliveryFee:   quote.deliveryFee,
      discount:      quote.discount || 0,
      offerId:       quote.offer?.id || null,
      offerName:     quote.offer?.name || "",
      location:      quote.mode === "delivery" && c.lat !== null && c.lng !== null ? { lat: c.lat, lng: c.lng } : null,
      distanceKm:    quote.mode === "delivery" ? quote.distanceKm : null,
      customerOrderCount: regular.orderCount,   // 1 = first order with this restaurant
      // Branch setting at order time: a POS that receives it accepts + sends KOT itself
      autoAccept:    !!getStoreSettings().outlets[outletId]?.autoAccept,
      // Order for later: waits as "scheduled" and reaches the POS at releaseAt
      scheduledFor:   quote.scheduled?.at || null,
      scheduledLabel: quote.scheduled?.label || "",
      releaseAt:      quote.scheduled ? releaseTimeFor(getStoreSettings().outlets[outletId], quote.mode, quote.scheduled.at) : null,
    },
  });
  // Persist like Swiggy / Zomato orders, so it survives restarts and shows in Online Orders history
  if (isDatabaseEnabled()) {
    saveOnlineOrder(tenantId, outletId, order).catch(err =>
      console.error("[store] saveOnlineOrder failed:", err.message)
    );
  }
  return { order, outletId };
}

/** Cash / pay-at-counter order: prepare + commit in one step. */
async function placeOrder(tenantId, branchSlug, phone, body = {}) {
  const prepared = await prepareOrder(tenantId, branchSlug, phone, { ...body, payment: "cash" });
  if (prepared.errors) return prepared;
  return commitOrder(tenantId, prepared.draft, { paymentStatus: "cod" });
}

// ── Tracking + history ────────────────────────────────────────────────────────

const STATUS_LABEL = {
  pending:    "Waiting for restaurant",
  accepted:   "Accepted — being prepared",
  rejected:   "Cancelled by restaurant",
  preparing:  "Being prepared",
  food_ready: { pickup: "Ready for pickup", delivery: "Packed — rider on the way" },
  ready:      "Ready",
  dispatched: "Out for delivery",
  delivered:  "Delivered",
  completed:  { pickup: "Picked up — enjoy your meal!", delivery: "Delivered — enjoy your meal!" },
  cancelled:  "Cancelled",
  scheduled:  "Order scheduled",
};

function statusLabel(status, mode) {
  const l = STATUS_LABEL[status];
  return typeof l === "object" ? (l[mode] || l.pickup) : (l || status);
}

function toCustomerView(order, outletName) {
  const m = order.meta || {};
  return {
    id:          order.id,
    orderNo:     order.orderId,
    status:      order.status,
    statusLabel: statusLabel(order.status, m.mode),
    rejectReason: order.status === "rejected" ? (order.rejectReason || "") : "",
    cancelledBy: order.status === "cancelled" ? (order.cancelledBy || m.cancelledBy || "") : "",
    canCancel:   order.status === "pending" || order.status === "scheduled",
    scheduledFor:   m.scheduledFor || null,
    scheduledLabel: m.scheduledLabel || "",
    mode:        m.mode,
    branchSlug:  m.branchSlug,
    branchName:  outletName || "",
    items:       (order.items || []).filter(i => i.menuItemId).map(i => ({
      menuItemId: i.menuItemId, name: i.name, qty: i.quantity, price: i.price,
    })),
    subtotal: m.subtotal, packing: m.packing, tax: m.tax, deliveryFee: m.deliveryFee, total: order.total,
    discount: m.discount || 0, offerName: m.offerName || "",
    paid:     m.paymentStatus === "paid",
    refunded: !!order.refund,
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

/**
 * The customer cancels their own order — only before the restaurant accepts.
 * @returns {Promise<{ order } | { error, message }>}
 */
async function cancelCustomerOrder(tenantId, orderId, phone, { io, reason } = {}) {
  const { cancelByCustomer } = require("../online-orders/online-order-actions");
  for (const o of getOwnerSetupData().outlets || []) {
    const hit = getOnlineOrders(tenantId, o.id).find(x => x.id === orderId);
    if (!hit) continue;
    if (hit.platform !== "Store" || hit.meta?.customerPhone !== phone) return { error: 404, message: "Order not found" };
    const r = await cancelByCustomer(tenantId, o.id, hit.id, { io, reason });
    return r.error ? r : { order: toCustomerView(r.order, o.name), refund: r.refund };
  }
  return { error: 404, message: "Order not found" };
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

/** How many items a branch can actually sell online (visible + priced). */
async function sellableItemCount(outletId) {
  const items = await fetchMenuItems(outletId).catch(() => []);
  const catById = Object.fromEntries((getOwnerSetupData().menu?.categories || []).map(c => [c.id, c]));
  return items.filter(i => isVisible(i) && onStore(catById[i.categoryId]) &&
    (Number(i.onlinePrice) > 0 || Number(i.price) > 0)).length;
}

module.exports = { sellableItemCount, getBranchMenu, quoteCart, prepareOrder, commitOrder, placeOrder, getCustomerOrder, listCustomerOrders, cancelCustomerOrder };
