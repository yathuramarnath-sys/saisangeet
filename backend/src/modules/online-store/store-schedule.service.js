/**
 * store-schedule.service.js
 * "Order for later": a scheduled order waits with status "scheduled" and is
 * released to the POS (status "pending" + the normal new-order alert, sound and
 * auto-accept) at meta.releaseAt = slot − prep/delivery time − 15 min, so the
 * kitchen doesn't cook it too early.
 */

const { getAllOnlineOrders, updateOnlineOrderStatus } = require("../online-orders/online-orders.store");
const { updateOnlineOrderInDB } = require("../online-orders/online-orders.repository");
const { isDatabaseEnabled } = require("../../db/database-mode");

/**
 * Tell the POS and the customer about a just-placed order.
 * Scheduled orders show quietly in POS → Online Orders → "Later"; others ring as new.
 */
function announceNewOrder(io, tenantId, outletId, order) {
  const notify = require("./store-notify.service");
  const room = `outlet:${tenantId}:${outletId}`;
  if (order.status === "scheduled") {
    if (io) io.to(room).emit("online:order:update", { order, outletId });
  } else {
    if (io) io.to(room).emit("online:order:new", { order, outletId });
    notify.notifyStaffNewOrder(tenantId, outletId, order).catch(() => {});
  }
  notify.notifyOrder(tenantId, order, "received").catch(() => {});
}

/** Release every scheduled order that is due. @returns {number} released */
function releaseDueOrders(io, now = new Date()) {
  let released = 0;
  for (const { tenantId, outletId, order } of getAllOnlineOrders("scheduled")) {
    const at = order.meta?.releaseAt;
    if (!at || new Date(at) > now) continue;
    const updated = updateOnlineOrderStatus(tenantId, outletId, order.id, "pending", { releasedAt: now.toISOString() });
    if (!updated) continue;
    if (isDatabaseEnabled()) updateOnlineOrderInDB(updated.id, { status: "pending" }).catch(() => {});
    if (io) io.to(`outlet:${tenantId}:${outletId}`).emit("online:order:new", { order: updated, outletId });
    require("./store-notify.service").notifyStaffNewOrder(tenantId, outletId, updated).catch(() => {});
    console.log(`[store] scheduled order released | tenant=${tenantId} | ${updated.orderId} | for ${updated.meta?.scheduledLabel}`);
    released++;
  }
  return released;
}

/** Check every 30 s. */
function scheduleOrderRelease(io) {
  setInterval(() => {
    try { releaseDueOrders(io); } catch (err) { console.error("[store] release job error:", err.message); }
  }, 30 * 1000).unref?.();
}

module.exports = { announceNewOrder, releaseDueOrders, scheduleOrderRelease };
