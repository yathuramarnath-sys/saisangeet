/**
 * online-orders.store.js
 * In-memory store for pending/accepted/rejected online orders per tenant.
 * Orders live here until the POS cashier accepts or rejects them.
 * Accepted orders move to the main operations flow (POS creates KOT).
 *
 * Every change is written through to Postgres (online_orders table) and the
 * store is re-warmed on startup, so orders survive restarts / redeploys.
 */

const { upsertOnlineOrder, loadRecentOnlineOrders } = require("../../db/online-orders.repository");

// Map<tenantId, Map<outletId, OnlineOrder[]>>
const store = new Map();

function _getList(tenantId, outletId) {
  if (!store.has(tenantId)) store.set(tenantId, new Map());
  const tenantMap = store.get(tenantId);
  if (!tenantMap.has(outletId)) tenantMap.set(outletId, []);
  return tenantMap.get(outletId);
}

/**
 * Add a new incoming online order (webhook push).
 * Returns the stored order with server-assigned id.
 */
function addOnlineOrder(tenantId, outletId, raw) {
  const order = {
    id:         raw.id        || `ol-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
    platform:   raw.platform  || "Online",   // "Swiggy" | "Zomato" | "Direct"
    orderId:    raw.orderId   || raw.id,
    customer:   raw.customer  || { name: "Guest", phone: "", address: "" },
    items:      (raw.items    || []).map(i => ({
      menuItemId: i.menuItemId || null,   // set for Store orders → real POS item
      name:     i.name,
      price:    Number(i.price) || 0,
      quantity: Number(i.quantity) || 1,
      note:     i.note || "",
      isCharge: i.isCharge === true,      // packing / delivery line — not sent to kitchen
    })),
    total:      Number(raw.total) || 0,
    etaMin:     Number(raw.etaMin) || null,
    notes:      raw.notes || "",
    // Store orders: { mode: "pickup"|"delivery", paymentStatus, scheduledFor, charges, ... }
    meta:       raw.meta || null,
    status:     "pending",
    receivedAt: new Date().toISOString(),
  };

  const list = _getList(tenantId, outletId);
  list.unshift(order);
  // Keep last 200 per outlet (accepted + rejected accumulate over day)
  if (list.length > 200) list.splice(200);

  upsertOnlineOrder(tenantId, outletId, order);
  return order;
}

/**
 * Update order status — "accepted" | "rejected"
 */
function updateOnlineOrderStatus(tenantId, outletId, orderId, status, extra = {}) {
  const list = _getList(tenantId, outletId);
  const idx  = list.findIndex(o => o.id === orderId || o.orderId === orderId);
  if (idx < 0) return null;
  list[idx] = { ...list[idx], status, ...extra };
  upsertOnlineOrder(tenantId, outletId, list[idx]);
  return list[idx];
}

/**
 * Get all orders for an outlet (optionally filtered by status).
 */
function getOnlineOrders(tenantId, outletId, status = null) {
  const list = _getList(tenantId, outletId);
  return status ? list.filter(o => o.status === status) : [...list];
}

/**
 * Re-load the last 48h of orders from Postgres into memory (called at startup).
 */
async function warmOnlineOrders() {
  const rows = await loadRecentOnlineOrders(48);
  // rows are newest first → push keeps that order
  for (const { tenantId, outletId, order } of rows) {
    const list = _getList(tenantId, outletId);
    if (list.length < 200 && !list.some(o => o.id === order.id)) list.push(order);
  }
  return rows.length;
}

module.exports = { addOnlineOrder, updateOnlineOrderStatus, getOnlineOrders, warmOnlineOrders };
