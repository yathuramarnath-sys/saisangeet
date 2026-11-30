/**
 * store-payments.service.js
 * Online payment for store orders via Plato's Razorpay account.
 *
 *  1. createPayment   — prepared order → Razorpay order; draft saved in store_payments
 *  2. Customer pays in Razorpay Checkout (store-web)
 *  3. finalizePaid    — from the browser callback (signature checked) or the webhook;
 *                       payment re-fetched from Razorpay; order committed to the POS once
 *  4. settle          — Route transfer to the restaurant's linked account:
 *                       amount − Razorpay fee (incl. GST) − Plato fee (₹10).
 *                       Skipped until the restaurant has an activated linked account.
 *  5. refundForOrder  — restaurant rejects → full refund (transfer reversed if made)
 *
 * Keys: RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET (production), falling back to
 * RAZORPAY_TEST_KEY_ID / RAZORPAY_TEST_KEY_SECRET for local development.
 */

const crypto = require("crypto");
const { runWithTenant }       = require("../../data/tenant-context");
const { getOwnerSetupData }   = require("../../data/owner-setup-store");
const { commitOrder }         = require("./store-orders.service");
const { updateOnlineOrderStatus } = require("../online-orders/online-orders.store");
const { updateOnlineOrderInDB }   = require("../online-orders/online-orders.repository");
const { isDatabaseEnabled }       = require("../../db/database-mode");
const repo = require("../../db/store-payments.repository");

const KEY_ID     = () => process.env.RAZORPAY_KEY_ID     || process.env.RAZORPAY_TEST_KEY_ID     || "";
const KEY_SECRET = () => process.env.RAZORPAY_KEY_SECRET || process.env.RAZORPAY_TEST_KEY_SECRET || "";
const WEBHOOK_SECRET = () => process.env.RAZORPAY_STORE_WEBHOOK_SECRET || "";
const PLATO_FEE_PAISE = Number(process.env.PLATO_STORE_FEE_PAISE || 1000);   // ₹10 per online-paid order

function isConfigured() {
  return !!(KEY_ID() && KEY_SECRET());
}

async function rzp(method, path, body) {
  const res = await fetch(`https://api.razorpay.com/v1${path}`, {
    method,
    headers: {
      Authorization: "Basic " + Buffer.from(`${KEY_ID()}:${KEY_SECRET()}`).toString("base64"),
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data?.error?.description || `Razorpay error (HTTP ${res.status})`);
    err.rzp = data?.error;
    throw err;
  }
  return data;
}

const toPaise = (rupees) => Math.round(Number(rupees) * 100);

function safeEqual(a, b) {
  const x = Buffer.from(String(a || "")), y = Buffer.from(String(b || ""));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// ── 1. create ────────────────────────────────────────────────────────────────

/**
 * @param {string} tenantId
 * @param {object} draft       — from prepareOrder()
 * @param {string} storeName   — shown in Razorpay Checkout
 * @param {string} payee       — restaurant's legal name: the seller the customer pays
 * @returns checkout options for store-web
 */
async function createPayment(tenantId, draft, storeName, payee = storeName) {
  if (!isConfigured()) throw new Error("Online payment is not available right now. Please choose cash.");
  const amount = toPaise(draft.quote.total);
  const order = await rzp("POST", "/orders", {
    amount,
    currency: "INR",
    receipt:  `store-${Date.now()}`.slice(0, 40),
    notes:    { tenantId, outletId: draft.outletId, branch: draft.branchSlug, source: "plato-store", payee },
  });
  await repo.createStorePayment({
    rzpOrderId: order.id, tenantId, outletId: draft.outletId, phone: draft.phone, amountPaise: amount, draft,
  });
  return {
    keyId:       KEY_ID(),
    orderId:     order.id,
    amount,
    currency:    "INR",
    name:        storeName,
    // Payer-payee transparency: the checkout says who is being paid
    description: `${draft.quote.mode === "delivery" ? "Delivery" : "Pickup"} order · paid to ${payee}`.slice(0, 255),
    // Razorpay wants the 10-digit Indian mobile (no +91) to pre-fill its contact step
    prefill:     { name: draft.customer.name, contact: draft.phone.replace(/^91/, "") },
  };
}

// ── 2/3. verify + commit ─────────────────────────────────────────────────────

/** Signature from Razorpay Checkout's success handler. */
function verifyCheckoutSignature({ razorpay_order_id, razorpay_payment_id, razorpay_signature }) {
  const expected = crypto.createHmac("sha256", KEY_SECRET())
    .update(`${razorpay_order_id}|${razorpay_payment_id}`).digest("hex");
  return safeEqual(expected, razorpay_signature);
}

/** Webhook signature over the raw request body. */
function verifyWebhookSignature(rawBody, signature) {
  if (!WEBHOOK_SECRET()) return false;
  const expected = crypto.createHmac("sha256", WEBHOOK_SECRET()).update(rawBody).digest("hex");
  return safeEqual(expected, signature);
}

/**
 * Confirm the payment with Razorpay and commit the order to the POS exactly once.
 * @param {{ rzpOrderId, rzpPaymentId, io }} args
 * @returns {{ status: "committed"|"already"|"pending"|"failed", tenantId?, outletId?, onlineOrderId?, phone? }}
 */
async function finalizePaid({ rzpOrderId, rzpPaymentId, io }) {
  const record = await repo.getStorePayment(rzpOrderId);
  if (!record) return { status: "failed", reason: "unknown order" };
  if (record.status !== "created") {
    return { status: record.onlineOrderId ? "already" : "pending", ...pick(record) };
  }

  // Never trust the browser: re-fetch the payment from Razorpay
  let payment = await rzp("GET", `/payments/${rzpPaymentId}`);
  if (payment.order_id !== rzpOrderId || payment.amount !== record.amountPaise || payment.currency !== "INR") {
    return { status: "failed", reason: "payment does not match order" };
  }
  if (payment.status === "authorized") {
    payment = await rzp("POST", `/payments/${rzpPaymentId}/capture`, { amount: record.amountPaise, currency: "INR" });
  }
  if (payment.status !== "captured") return { status: "failed", reason: `payment ${payment.status}` };

  // Only one caller (browser or webhook) gets past this line
  if (!(await repo.claimStorePaymentPaid(rzpOrderId, rzpPaymentId))) {
    const again = await repo.getStorePayment(rzpOrderId);
    return { status: again?.onlineOrderId ? "already" : "pending", ...pick(again || record) };
  }

  const { tenantId, outletId, draft } = record;
  const { order } = await runWithTenant(tenantId, () =>
    commitOrder(tenantId, draft, { paymentStatus: "paid", razorpay: { orderId: rzpOrderId, paymentId: rzpPaymentId } })
  );
  await repo.updateStorePayment(rzpOrderId, { onlineOrderId: order.id });

  if (io) io.to(`outlet:${tenantId}:${outletId}`).emit("online:order:new", { order, outletId });
  console.log(`[store-pay] paid + committed | tenant=${tenantId} | ${order.orderId} | ₹${order.total} | ${rzpPaymentId}`);
  require("./store-notify.service").notifyOrder(tenantId, order, "received").catch(() => {});
  require("./store-notify.service").notifyStaffNewOrder(tenantId, outletId, order).catch(() => {});

  // No transfer yet: the restaurant's share is sent only when it ACCEPTS the order
  // (settleForOrder). A rejection before that refunds from Plato's account with
  // nothing to pull back from the restaurant.

  return { status: "committed", tenantId, outletId, onlineOrderId: order.id, phone: record.phone };
}

function pick(r) {
  return { tenantId: r.tenantId, outletId: r.outletId, onlineOrderId: r.onlineOrderId, phone: r.phone };
}

// ── 4. split to restaurant (Razorpay Route) ──────────────────────────────────

function linkedAccountFor(tenantId) {
  return runWithTenant(tenantId, () => {
    const acc = getOwnerSetupData().onlineStore?.payments?.linkedAccount;
    return acc?.id && acc.status === "activated" ? acc.id : null;
  });
}

/** Restaurant share = amount − Razorpay fee (incl. GST) − Plato fee. */
function restaurantShare(amountPaise, feePaise) {
  return Math.max(0, amountPaise - (Number(feePaise) || 0) - PLATO_FEE_PAISE);
}

/**
 * Send the restaurant's share for an accepted online-paid order. Idempotent:
 * does nothing for cash orders, unpaid / refunded payments, or a transfer
 * already created. Never throws — failures are recorded for retry.
 */
async function settleForOrder(tenantId, onlineOrderId) {
  const record = await repo.getStorePaymentByOnlineOrder(onlineOrderId);
  if (!record || record.tenantId !== tenantId || record.status !== "paid") return { settled: false };
  if (record.detail?.transfer?.status === "created") return { settled: true, already: true };
  try {
    await settle(tenantId, record.rzpOrderId, record.rzpPaymentId);
    return { settled: true };
  } catch (err) {
    console.error(`[store-pay] transfer failed | ${record.rzpPaymentId} | ${err.message}`);
    await repo.updateStorePayment(record.rzpOrderId, {
      detail: { transfer: { status: "failed", error: err.message, at: new Date().toISOString() } },
    });
    return { settled: false, error: err.message };
  }
}

async function settle(tenantId, rzpOrderId, rzpPaymentId) {
  const account = linkedAccountFor(tenantId);
  if (!account) {
    await repo.updateStorePayment(rzpOrderId, { detail: { transfer: { status: "skipped", reason: "no activated linked account" } } });
    return;
  }
  const payment = await rzp("GET", `/payments/${rzpPaymentId}`);
  const share   = restaurantShare(payment.amount, payment.fee);
  const result  = await rzp("POST", `/payments/${rzpPaymentId}/transfers`, {
    transfers: [{ account, amount: share, currency: "INR", notes: { rzpOrderId } }],
  });
  await repo.updateStorePayment(rzpOrderId, {
    detail: {
      gatewayFeePaise: payment.fee, gatewayTaxPaise: payment.tax, platoFeePaise: PLATO_FEE_PAISE,
      transfer: { status: "created", id: result.items?.[0]?.id, account, amountPaise: share },
    },
  });
}

// ── 5. refund on reject ──────────────────────────────────────────────────────

/**
 * Full refund for a rejected / cancelled online-paid order. Safe to call for any
 * order: cash orders and unknown ids are ignored.
 * @returns {{ refunded: boolean, refundId? }}
 */
async function refundForOrder(tenantId, outletId, onlineOrderId) {
  const record = await repo.getStorePaymentByOnlineOrder(onlineOrderId);
  if (!record || record.tenantId !== tenantId || record.status !== "paid") return { refunded: false };

  const transferred = record.detail?.transfer?.status === "created";
  let refund;
  try {
    refund = await rzp("POST", `/payments/${record.rzpPaymentId}/refund`, {
      amount: record.amountPaise,
      speed:  "optimum",
      ...(transferred ? { reverse_all: 1 } : {}),
      notes:  { reason: "Order rejected by restaurant", onlineOrderId },
    });
  } catch (err) {
    // Keep it visible for retry — a customer's money must never be forgotten
    const attempts = (record.detail?.refund?.attempts || 0) + 1;
    await repo.updateStorePayment(record.rzpOrderId, {
      detail: { refund: { status: "failed", error: err.message, attempts, at: new Date().toISOString() } },
    });
    throw err;
  }
  await repo.updateStorePayment(record.rzpOrderId, {
    status: "refunded", detail: { refund: { id: refund.id, status: refund.status, at: new Date().toISOString() } },
  });
  runWithTenant(tenantId, () =>
    updateOnlineOrderStatus(tenantId, outletId, onlineOrderId, "rejected", {
      refund: { id: refund.id, status: refund.status },
    })
  );
  if (isDatabaseEnabled()) {
    updateOnlineOrderInDB(onlineOrderId, { meta: { refund: { id: refund.id, status: refund.status } } })
      .catch(err => console.error("[store-pay] refund DB update failed:", err.message));
  }
  console.log(`[store-pay] refunded | ${record.rzpPaymentId} | ₹${record.amountPaise / 100} | ${refund.id}`);
  return { refunded: true, refundId: refund.id };
}

const MAX_REFUND_ATTEMPTS = 12;   // ~3 hours at a 15-minute interval, then owner must act

/** Retry refunds that failed (called by the background job). */
async function retryFailedRefunds() {
  if (!isConfigured()) return { retried: 0, refunded: 0 };
  const failed = await repo.listFailedRefunds();
  let retried = 0, refunded = 0;
  for (const p of failed) {
    if ((p.detail?.refund?.attempts || 0) >= MAX_REFUND_ATTEMPTS || !p.onlineOrderId) continue;
    retried++;
    const r = await refundForOrder(p.tenantId, p.outletId, p.onlineOrderId).catch(() => ({ refunded: false }));
    if (r.refunded) refunded++;
  }
  if (retried) console.log(`[store-pay] refund retry: ${refunded}/${retried} refunded`);
  return { retried, refunded };
}

/** Failed refunds for one restaurant, for the owner dashboard. */
async function failedRefundsFor(tenantId) {
  const rows = await repo.listFailedRefunds(tenantId);
  return rows.map(p => ({
    onlineOrderId: p.onlineOrderId,
    paymentId:     p.rzpPaymentId,
    amount:        p.amountPaise / 100,
    customerPhone: p.phone,
    attempts:      p.detail?.refund?.attempts || 0,
    gaveUp:        (p.detail?.refund?.attempts || 0) >= MAX_REFUND_ATTEMPTS,
    error:         p.detail?.refund?.error || "",
    since:         p.detail?.refund?.at || null,
  }));
}

module.exports = {
  settleForOrder,
  retryFailedRefunds,
  failedRefundsFor,
  isConfigured,
  createPayment,
  verifyCheckoutSignature,
  verifyWebhookSignature,
  finalizePaid,
  refundForOrder,
  restaurantShare,
  PLATO_FEE_PAISE,
};
