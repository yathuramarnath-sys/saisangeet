/**
 * store-customers.service.js
 * Customer profile for the online store: details that fill in automatically on
 * the next order (name, saved addresses, usual instructions) + "your usual" items.
 */

const crypto = require("crypto");
const {
  getStoreCustomer,
  saveStoreCustomer,
  recordStoreCustomerOrder,
} = require("../../db/store-customers.repository");
const { listOnlineOrdersForCustomer } = require("../online-orders/online-orders.repository");
const { getOnlineOrders } = require("../online-orders/online-orders.store");
const { getOwnerSetupData } = require("../../data/owner-setup-store");

const MAX_ADDRESSES = 5;
const LABELS = new Set(["Home", "Work", "Other"]);

const str = (v, max) => String(v ?? "").trim().slice(0, max);
const coord = (v, lim) => (Number.isFinite(Number(v)) && Math.abs(Number(v)) <= lim ? Number(v) : null);

function cleanAddress(a = {}) {
  return {
    id:       str(a.id, 40) || `addr-${crypto.randomBytes(4).toString("hex")}`,
    label:    LABELS.has(a.label) ? a.label : "Other",
    address:  str(a.address, 300),
    landmark: str(a.landmark, 120),
    lat:      coord(a.lat, 90),
    lng:      coord(a.lng, 180),
  };
}

/** All of a customer's orders with this restaurant (DB, or memory in JSON mode). */
async function customerOrders(tenantId, phone) {
  const fromDb = await listOnlineOrdersForCustomer(tenantId, phone, 30);
  if (fromDb.length) return fromDb.map(r => r.order);
  const all = [];
  for (const o of getOwnerSetupData().outlets || []) {
    for (const x of getOnlineOrders(tenantId, o.id)) {
      if (x.platform === "Store" && x.meta?.customerPhone === phone) all.push(x);
    }
  }
  return all.sort((a, b) => String(b.receivedAt).localeCompare(String(a.receivedAt)));
}

/**
 * Profile + most-ordered items + last order (for "Repeat last order").
 * Must run inside runWithTenant(tenantId).
 */
async function getCustomerProfile(tenantId, phone) {
  const [profile, orders] = await Promise.all([
    getStoreCustomer(tenantId, phone),
    customerOrders(tenantId, phone),
  ]);

  const counts = new Map();
  for (const o of orders) {
    if (o.status === "rejected") continue;
    for (const i of o.items || []) {
      if (!i.menuItemId) continue;
      counts.set(i.menuItemId, (counts.get(i.menuItemId) || 0) + Number(i.quantity || 1));
    }
  }
  const usualItemIds = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([id]) => id);

  const last = orders.find(o => o.status !== "rejected");
  return {
    ...profile,
    usualItemIds,
    lastOrder: last ? {
      id:         last.id,
      branchSlug: last.meta?.branchSlug,
      items:      (last.items || []).filter(i => i.menuItemId).map(i => ({ menuItemId: i.menuItemId, name: i.name, qty: i.quantity })),
    } : null,
  };
}

async function updateCustomerProfile(tenantId, phone, body = {}) {
  const patch = {};
  if (body.name !== undefined) patch.name = str(body.name, 60);
  if (Array.isArray(body.addresses)) {
    patch.addresses = body.addresses.map(cleanAddress).filter(a => a.address).slice(0, MAX_ADDRESSES);
  }
  if (body.preferences !== undefined) {
    patch.preferences = {
      notes: str(body.preferences?.notes, 300),
      mode:  body.preferences?.mode === "delivery" ? "delivery" : "pickup",
    };
  }
  return saveStoreCustomer(tenantId, phone, patch);
}

/**
 * Called when an order is placed: remember name, delivery address and
 * instructions, and count the order. Returns { orderCount, usualNotes }.
 */
async function rememberFromOrder(tenantId, phone, { name, mode, address, landmark, lat, lng, notes, addressId, addressLabel }) {
  const current = await getStoreCustomer(tenantId, phone);
  let addresses = current.addresses || [];

  if (mode === "delivery" && address) {
    const same = addresses.find(a => a.id === addressId) ||
                 addresses.find(a => a.address.toLowerCase() === address.toLowerCase());
    const label = LABELS.has(addressLabel) ? addressLabel : same?.label || (addresses.length ? "Other" : "Home");
    const entry = cleanAddress({ ...(same || {}), label, address, landmark, lat, lng });
    addresses = [entry, ...addresses.filter(a => a.id !== entry.id)].slice(0, MAX_ADDRESSES);
  }

  await saveStoreCustomer(tenantId, phone, {
    name:        name || current.name,
    addresses,
    preferences: { notes: notes ?? current.preferences?.notes ?? "", mode },
  });
  const counted = await recordStoreCustomerOrder(tenantId, phone);
  return { orderCount: counted.orderCount, usualNotes: notes || current.preferences?.notes || "" };
}

module.exports = { getCustomerProfile, updateCustomerProfile, rememberFromOrder };
