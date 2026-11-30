/**
 * store-payments.repository.js
 * Online-store orders waiting for / done with Razorpay payment.
 *
 * An online-paid order is NOT sent to the POS until its payment is verified.
 * Until then the prepared order (draft) lives here, keyed by Razorpay order id.
 *
 * Table: store_payments
 *   rzp_order_id     TEXT PK   — Razorpay order id (order_…)
 *   tenant_id        TEXT
 *   outlet_id        TEXT
 *   phone            TEXT      — verified customer phone
 *   amount_paise     INTEGER
 *   status           TEXT      — created | paid | failed | refunded
 *   draft            JSONB     — prepared order (store-orders.prepareOrder)
 *   rzp_payment_id   TEXT
 *   online_order_id  TEXT      — POS online order id once committed
 *   detail           JSONB     — fee, transfer, refund info
 *   created_at, updated_at TIMESTAMPTZ
 *
 * JSON mode (no DB): in-memory map so local testing still works.
 */

const { query }             = require("./pool");
const { isDatabaseEnabled } = require("./database-mode");

const memory = new Map();

async function ensureStorePaymentsTable() {
  await query(`
    CREATE TABLE IF NOT EXISTS store_payments (
      rzp_order_id    TEXT        PRIMARY KEY,
      tenant_id       TEXT        NOT NULL,
      outlet_id       TEXT        NOT NULL,
      phone           TEXT        NOT NULL,
      amount_paise    INTEGER     NOT NULL,
      status          TEXT        NOT NULL DEFAULT 'created',
      draft           JSONB       NOT NULL,
      rzp_payment_id  TEXT,
      online_order_id TEXT,
      detail          JSONB       NOT NULL DEFAULT '{}'::jsonb,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await query(`CREATE INDEX IF NOT EXISTS idx_sp_online_order ON store_payments (online_order_id)`);
}

function fromRow(r) {
  return r && {
    rzpOrderId:    r.rzp_order_id,
    tenantId:      r.tenant_id,
    outletId:      r.outlet_id,
    phone:         r.phone,
    amountPaise:   r.amount_paise,
    status:        r.status,
    draft:         r.draft,
    rzpPaymentId:  r.rzp_payment_id,
    onlineOrderId: r.online_order_id,
    detail:        r.detail || {},
  };
}

async function createStorePayment(p) {
  if (!isDatabaseEnabled()) {
    memory.set(p.rzpOrderId, { ...p, status: "created", rzpPaymentId: null, onlineOrderId: null, detail: {} });
    return;
  }
  await query(
    `INSERT INTO store_payments (rzp_order_id, tenant_id, outlet_id, phone, amount_paise, draft)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [p.rzpOrderId, p.tenantId, p.outletId, p.phone, p.amountPaise, JSON.stringify(p.draft)]
  );
}

async function getStorePayment(rzpOrderId) {
  if (!isDatabaseEnabled()) return memory.get(rzpOrderId) || null;
  const { rows } = await query(`SELECT * FROM store_payments WHERE rzp_order_id = $1`, [rzpOrderId]);
  return fromRow(rows[0]);
}

async function getStorePaymentByOnlineOrder(onlineOrderId) {
  if (!isDatabaseEnabled()) return [...memory.values()].find(p => p.onlineOrderId === onlineOrderId) || null;
  const { rows } = await query(`SELECT * FROM store_payments WHERE online_order_id = $1`, [onlineOrderId]);
  return fromRow(rows[0]);
}

/**
 * Atomically move created → paid. Returns true only for the caller that won,
 * so the browser callback and the webhook can't both commit the same order.
 */
async function claimStorePaymentPaid(rzpOrderId, rzpPaymentId) {
  if (!isDatabaseEnabled()) {
    const p = memory.get(rzpOrderId);
    if (!p || p.status !== "created") return false;
    p.status = "paid";
    p.rzpPaymentId = rzpPaymentId;
    return true;
  }
  const { rowCount } = await query(
    `UPDATE store_payments SET status = 'paid', rzp_payment_id = $2, updated_at = NOW()
      WHERE rzp_order_id = $1 AND status = 'created'`,
    [rzpOrderId, rzpPaymentId]
  );
  return rowCount === 1;
}

/** Merge fields: { status, onlineOrderId, detail } */
async function updateStorePayment(rzpOrderId, { status, onlineOrderId, detail }) {
  if (!isDatabaseEnabled()) {
    const p = memory.get(rzpOrderId);
    if (!p) return;
    if (status) p.status = status;
    if (onlineOrderId) p.onlineOrderId = onlineOrderId;
    if (detail) p.detail = { ...p.detail, ...detail };
    return;
  }
  await query(
    `UPDATE store_payments
        SET status          = COALESCE($2, status),
            online_order_id = COALESCE($3, online_order_id),
            detail          = detail || $4::jsonb,
            updated_at      = NOW()
      WHERE rzp_order_id = $1`,
    [rzpOrderId, status || null, onlineOrderId || null, JSON.stringify(detail || {})]
  );
}

/**
 * Paid payments whose refund failed (customer still owed money).
 * @param {string|null} tenantId — null = all tenants (retry job)
 */
async function listFailedRefunds(tenantId = null) {
  if (!isDatabaseEnabled()) {
    return [...memory.values()].filter(p =>
      p.status === "paid" && p.detail?.refund?.status === "failed" && (!tenantId || p.tenantId === tenantId));
  }
  const { rows } = await query(
    `SELECT * FROM store_payments
      WHERE status = 'paid' AND detail->'refund'->>'status' = 'failed'
        AND ($1::text IS NULL OR tenant_id = $1)
      ORDER BY updated_at`,
    [tenantId]
  );
  return rows.map(fromRow);
}

module.exports = {
  listFailedRefunds,
  ensureStorePaymentsTable,
  createStorePayment,
  getStorePayment,
  getStorePaymentByOnlineOrder,
  claimStorePaymentPaid,
  updateStorePayment,
};
