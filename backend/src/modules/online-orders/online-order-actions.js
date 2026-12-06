/**
 * online-order-actions.js
 * Status changes shared by the POS buttons, the kitchen screen and the
 * customer's own order page:
 *
 *  - markFoodReady   — "✓ Food Ready" in POS → Online Orders, or automatically
 *                      when the kitchen (KDS) marks every KOT of the order ready
 *  - onKotReady      — kitchen hook: KOT ready / bumped → online order ready
 *  - cancelByCustomer — the customer cancels before the restaurant accepts
 *
 * Every change is pushed to all POS screens of the outlet as
 * "online:order:update" so the Online Orders panel stays current.
 */

const { runWithTenant } = require("../../data/tenant-context");
const { getOwnerSetupData } = require("../../data/owner-setup-store");
const { updateOnlineOrderStatus, getOnlineOrders } = require("./online-orders.store");
const { updateOnlineOrderInDB } = require("./online-orders.repository");
const { markFoodReady: upMarkFoodReady, getUpCreds } = require("./urbanpiper.service");
const { queueDynoOrderAction } = require("../dynoapis/dynoapis.actions");

function notifyStoreCustomer(tenantId, order, event) {
  const { notifyOrder } = require("../online-store/store-notify.service");
  notifyOrder(tenantId, order, event).catch(() => {});
}

function emitUpdate(io, tenantId, outletId, order) {
  if (io && order) io.to(`outlet:${tenantId}:${outletId}`).emit("online:order:update", { order, outletId });
}

function findOrder(tenantId, outletId, id) {
  return getOnlineOrders(tenantId, outletId).find(o => o.id === id || o.orderId === id) || null;
}

/**
 * Mark an online order ready (all platforms).
 * @returns {Promise<{ order, upCallbackFired, dynoQueued } | null>} null = order not found
 */
async function markFoodReady(tenantId, outletId, orderId, { io, by = "pos" } = {}) {
  const updated = updateOnlineOrderStatus(tenantId, outletId, orderId, "food_ready", {
    foodReadyAt: new Date().toISOString(),
    foodReadyBy: by,
  });
  if (!updated) return null;

  updateOnlineOrderInDB(updated.id, { status: "food_ready", foodReadyAt: updated.foodReadyAt }).catch(() => {});

  let upCallbackFired = false;
  let dynoQueued = false;
  if (updated.platform === "Store") {
    notifyStoreCustomer(tenantId, updated, "food_ready");
  } else if (updated.source === "dyno") {
    queueDynoOrderAction(tenantId, outletId, { orderId: updated.orderId, resId: updated.resId, status: "food_ready" });
    dynoQueued = true;
  } else {
    const tenantData = await runWithTenant(tenantId, () => getOwnerSetupData());
    upMarkFoodReady(updated.id, tenantData).catch(() => {});
    upCallbackFired = !!getUpCreds(tenantData);
  }
  emitUpdate(io, tenantId, outletId, updated);
  return { order: updated, upCallbackFired, dynoQueued };
}

/**
 * Kitchen hook — called after a KOT is marked ready or bumped on the KDS.
 * Plato store orders only (Swiggy / Zomato keep the cashier's manual tap).
 * One order can be split across stations: it turns ready when the last of
 * its KOTs is ready.
 *
 * @param {object}   kot        the KOT before the change ({ onlineOrderId?, tableId, tableNumber })
 * @param {object[]} remaining  the outlet's KOTs after the change
 */
async function onKotReady(tenantId, outletId, kot, remaining, { io } = {}) {
  if (!kot || !outletId) return null;
  // New POS builds send onlineOrderId; older ones put the order number in tableNumber
  const key = kot.onlineOrderId || (String(kot.tableId || "").startsWith("online-") ? kot.tableNumber : null);
  if (!key) return null;
  const order = findOrder(tenantId, outletId, key);
  if (!order || order.platform !== "Store" || order.status !== "accepted") return null;

  const sameOrder = (k) => k.id !== kot.id && (k.onlineOrderId ? k.onlineOrderId === kot.onlineOrderId : k.tableId === kot.tableId);
  const stillCooking = (remaining || []).some(k => sameOrder(k) && !["ready", "bumped"].includes(k.status));
  if (stillCooking) return null;

  return markFoodReady(tenantId, outletId, order.id, { io, by: "kitchen" });
}

/**
 * The customer cancels their own order. Allowed only while the restaurant
 * hasn't accepted it yet. Paid orders are refunded in full.
 * @returns {Promise<{ order, refund } | { error: 404|409, message }>}
 */
async function cancelByCustomer(tenantId, outletId, orderId, { io, reason = "" } = {}) {
  const current = findOrder(tenantId, outletId, orderId);
  if (!current) return { error: 404, message: "Order not found" };
  if (current.status !== "pending" && current.status !== "scheduled") {
    return { error: 409, message: current.status === "cancelled"
      ? "This order is already cancelled."
      : "The restaurant has already started on this order. Please call them to cancel." };
  }
  // Check + update in one synchronous step: an accept can't slip in between
  const at = new Date().toISOString();
  const updated = updateOnlineOrderStatus(tenantId, outletId, current.id, "cancelled", {
    cancelledAt: at,
    cancelledBy: "customer",
    cancelReason: String(reason || "").slice(0, 120),
  });
  updateOnlineOrderInDB(updated.id, {
    status: "cancelled",
    meta: { cancelledAt: at, cancelledBy: "customer", cancelReason: updated.cancelReason },
  }).catch(() => {});

  let refund = null;
  if (updated.meta?.paymentStatus === "paid") {
    const { refundForOrder } = require("../online-store/store-payments.service");
    refund = await refundForOrder(tenantId, outletId, updated.id, { reason: "Cancelled by customer", status: "cancelled" })
      .catch(err => { console.error("[store-pay] refund failed:", err.message); return { refunded: false, error: err.message }; });
  }
  notifyStoreCustomer(tenantId, updated, "cancelled");
  emitUpdate(io, tenantId, outletId, updated);
  return { order: updated, refund };
}

module.exports = { markFoodReady, onKotReady, cancelByCustomer, emitUpdate };
