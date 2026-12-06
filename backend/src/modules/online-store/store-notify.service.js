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
  received:   (o) => (o.meta?.scheduledLabel
    ? `received for ${o.meta.scheduledLabel}. The restaurant will confirm it closer to the time`
    : "received. The restaurant will confirm it shortly"),
  accepted:   (o) => (o.meta?.scheduledLabel
    ? `accepted for ${o.meta.scheduledLabel}`
    : `accepted and will be ready in about ${o.etaMin || 20} minutes`),
  food_ready: (o) => (o.meta?.mode === "delivery" ? "packed and waiting for the delivery rider" : "ready — please collect it at the counter"),
  dispatched: () => "out for delivery",
  completed:  (o) => (o.meta?.mode === "delivery" ? "delivered. Enjoy your meal!" : "picked up. Enjoy your meal!"),
  cancelled:  (o) => (o.meta?.paymentStatus === "paid"
    ? "cancelled as you asked. Your payment will be refunded in full"
    : "cancelled as you asked"),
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

// ── Staff alerts (owner / manager phones set per branch) ──────────────────────
// Template "plato_staff_order_alert" (Utility):
//   🔔 {{1}}
//   Order #{{2}} · {{3}}
//   {{4}}
//   Total ₹{{5}}
//   Accept it in Plato POS → Online Orders.

const { getStoreSettings } = require("./online-store.service");
const { getOnlineOrders }  = require("../online-orders/online-orders.store");

function itemsLine(order) {
  const items = (order.items || []).filter(i => !i.isCharge);
  const shown = items.slice(0, 3).map(i => `${i.quantity}× ${i.name}`).join(", ");
  return items.length > 3 ? `${shown} +${items.length - 3} more` : shown || "-";
}

function modeLine(order) {
  const mode = order.meta?.mode === "delivery" ? "Delivery" : "Pickup";
  const pay  = order.meta?.paymentStatus === "paid" ? "Paid online" : "Cash";
  return `${mode} · ${pay}`;
}

async function sendStaffAlert(phones, headline, order) {
  await Promise.all(phones.map(phone =>
    wa.sendTemplate(phone, "plato_staff_order_alert", [
      headline, order.orderId, modeLine(order), itemsLine(order), String(Math.round(order.total)),
    ]).catch(() => null)
  ));
}

/**
 * New Store order → alert the branch's phones now, and again after N minutes
 * if it is still waiting (nobody accepted it in the POS).
 */
async function notifyStaffNewOrder(tenantId, outletId, order) {
  try {
    if (order?.platform !== "Store" || !wa.isConfigured()) return;
    const { settings, branchName } = runWithTenant(tenantId, () => {
      const s = getStoreSettings().outlets[outletId];
      const o = (require("../../data/owner-setup-store").getOwnerSetupData().outlets || []).find(x => x.id === outletId);
      return { settings: s, branchName: o?.name || "" };
    });
    const phones = settings?.alerts?.phones || [];
    if (!phones.length || order.meta?.autoAccept) return;   // auto-accepted orders need no action

    await sendStaffAlert(phones, `New online order — ${branchName}`, order);

    const mins = settings.alerts.remindMins;
    if (mins > 0) {
      setTimeout(() => {
        const now = getOnlineOrders(tenantId, outletId).find(o => o.id === order.id);
        if (now?.status === "pending") {
          sendStaffAlert(phones, `Still waiting ${mins} min — ${branchName}. The customer is waiting!`, now).catch(() => {});
        }
      }, mins * 60 * 1000).unref?.();
    }
  } catch (err) {
    console.warn(`[store-notify] staff alert failed: ${err.message}`);
  }
}

module.exports = { notifyOrder, notifyStaffNewOrder, TEXT };
