/**
 * store-notify.service.js
 * WhatsApp order updates for online-store customers, sent from Plato's number
 * (template "plato_order_update", see docs/WHATSAPP_TEMPLATES.md).
 *
 * Fire-and-forget: a failed message never blocks the order flow. Does nothing
 * until the WhatsApp Cloud API is configured (META_WA_* env vars).
 */

const { env } = require("../../config/env");
const wa = require("../../services/whatsapp-cloud.service");
const { getSubdomain } = require("../billing/billing.service");
const { runWithTenant } = require("../../data/tenant-context");
const { getOwnerSetupData } = require("../../data/owner-setup-store");

function restaurantNameFor(tenantId) {
  return runWithTenant(tenantId, () => getOwnerSetupData().businessProfile?.tradeName || "");
}

const TEXT = {
  // Each phrase completes "…your order #{{2}} is {{3}}." in template plato_order_update
  received:   () => "received. The restaurant will confirm it shortly",
  accepted:   (o) => `accepted and will be ready in about ${o.etaMin || 20} minutes`,
  food_ready: (o) => (o.meta?.mode === "delivery" ? "packed and waiting for the delivery rider" : "ready — please collect it at the counter"),
  dispatched: () => "out for delivery",
  completed:  (o) => (o.meta?.mode === "delivery" ? "delivered. Enjoy your meal!" : "picked up. Enjoy your meal!"),
  rejected:   (o) => (o.meta?.paymentStatus === "paid"
    ? `cancelled by the restaurant${o.rejectReason ? ` (${o.rejectReason})` : ""}. Your payment will be refunded in full`
    : `cancelled by the restaurant${o.rejectReason ? ` (${o.rejectReason})` : ""}`),
};

async function trackingUrl(tenantId, order) {
  const { subdomain } = await getSubdomain(tenantId).catch(() => ({}));
  return subdomain ? `https://${subdomain}.${env.storeBaseDomain}/order/${order.id}` : "";
}

/**
 * @param {string} tenantId
 * @param {object} order          online order (platform "Store")
 * @param {keyof TEXT} event
 * @param {string} [restaurantName] shown so the customer knows who the update is from
 *                                  (defaults to the tenant's Business Profile trade name)
 */
async function notifyOrder(tenantId, order, event, restaurantName) {
  try {
    if (order?.platform !== "Store" || !TEXT[event] || !wa.isConfigured()) return { sent: false };
    const phone = order.meta?.customerPhone;
    if (!phone) return { sent: false };
    const link = await trackingUrl(tenantId, order);
    const r = await wa.sendTemplate(phone, "plato_order_update", [
      restaurantName || restaurantNameFor(tenantId) || "the restaurant",
      order.orderId,
      TEXT[event](order),
      link || "-",
    ]);
    return { sent: r.ok };
  } catch (err) {
    console.warn(`[store-notify] ${event} failed: ${err.message}`);
    return { sent: false };
  }
}

module.exports = { notifyOrder, TEXT };
