/**
 * online-orders.repository.js
 * Postgres layer for online orders (Swiggy / Zomato / Store).
 *
 * Table: online_orders
 *   id          TEXT        — server-assigned order id (PK)
 *   tenant_id   TEXT        — multi-tenant isolation
 *   outlet_id   TEXT        — which outlet
 *   platform    TEXT        — "Swiggy" | "Zomato" | "Store" | ...
 *   status      TEXT        — "pending" | "accepted" | "rejected" | ...
 *   order_data  JSONB       — full order object (customer, items, totals, ...)
 *   received_at TIMESTAMPTZ — when the order arrived
 *   updated_at  TIMESTAMPTZ — last status change
 *
 * Design notes:
 *  - online-orders.store.js stays the synchronous read path (in-memory);
 *    this layer writes through on every change and re-warms the store on
 *    startup, so pending orders survive Railway restarts / redeploys.
 *  - Silent no-op when DB is disabled (JSON-only mode).
 */

const { query }             = require("./pool");
const { isDatabaseEnabled } = require("./database-mode");

// ── Table bootstrap ────────────────────────────────────────────────────────────

async function ensureOnlineOrdersTable() {
  await query(`
    CREATE TABLE IF NOT EXISTS online_orders (
      id          TEXT        PRIMARY KEY,
      tenant_id   TEXT        NOT NULL,
      outlet_id   TEXT        NOT NULL,
      platform    TEXT        NOT NULL DEFAULT 'Online',
      status      TEXT        NOT NULL DEFAULT 'pending',
      order_data  JSONB       NOT NULL,
      received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await query(`
    CREATE INDEX IF NOT EXISTS idx_oo_outlet_received
      ON online_orders (tenant_id, outlet_id, received_at DESC)
  `);
}

// ── Write ──────────────────────────────────────────────────────────────────────

/**
 * Insert or update one online order. Idempotent (upsert on id).
 * @param {string} tenantId
 * @param {string} outletId
 * @param {object} order — full order object as held in the in-memory store
 */
async function upsertOnlineOrder(tenantId, outletId, order) {
  if (!isDatabaseEnabled()) return;

  try {
    await query(
      `INSERT INTO online_orders
         (id, tenant_id, outlet_id, platform, status, order_data, received_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
       ON CONFLICT (id) DO UPDATE
         SET status     = EXCLUDED.status,
             order_data = EXCLUDED.order_data,
             updated_at = NOW()`,
      [
        order.id,
        tenantId,
        outletId,
        order.platform || "Online",
        order.status   || "pending",
        JSON.stringify(order),
        order.receivedAt || new Date().toISOString(),
      ]
    );
  } catch (err) {
    // Log and swallow — the order is already in memory and pushed to the POS
    console.error("[online-orders.repo] UPSERT error:", err.message);
  }
}

// ── Read ───────────────────────────────────────────────────────────────────────

/**
 * Load recent orders (all tenants) for warming the in-memory store at startup.
 * @param {number} sinceHours — how far back to load (default 48h)
 * @returns {Promise<Array<{ tenantId, outletId, order }>>} newest first
 */
async function loadRecentOnlineOrders(sinceHours = 48) {
  if (!isDatabaseEnabled()) return [];

  try {
    const { rows } = await query(
      `SELECT tenant_id, outlet_id, order_data
         FROM online_orders
        WHERE received_at > NOW() - ($1 || ' hours')::INTERVAL
        ORDER BY received_at DESC`,
      [String(sinceHours)]
    );
    return rows.map(r => ({ tenantId: r.tenant_id, outletId: r.outlet_id, order: r.order_data }));
  } catch (err) {
    console.error("[online-orders.repo] SELECT error:", err.message);
    return [];
  }
}

/** One order by id, scoped to a tenant. */
async function getOnlineOrderById(tenantId, id) {
  if (!isDatabaseEnabled()) return null;
  try {
    const { rows } = await query(
      `SELECT outlet_id, order_data FROM online_orders WHERE tenant_id = $1 AND id = $2`,
      [tenantId, id]
    );
    return rows[0] ? { outletId: rows[0].outlet_id, order: rows[0].order_data } : null;
  } catch (err) {
    console.error("[online-orders.repo] SELECT by id error:", err.message);
    return null;
  }
}

/** A store customer's recent orders (newest first), matched on meta.customerPhone. */
async function listOnlineOrdersForCustomer(tenantId, phone, limit = 20) {
  if (!isDatabaseEnabled()) return [];
  try {
    const { rows } = await query(
      `SELECT outlet_id, order_data FROM online_orders
        WHERE tenant_id = $1 AND platform = 'Store'
          AND order_data->'meta'->>'customerPhone' = $2
        ORDER BY received_at DESC LIMIT $3`,
      [tenantId, phone, limit]
    );
    return rows.map(r => ({ outletId: r.outlet_id, order: r.order_data }));
  } catch (err) {
    console.error("[online-orders.repo] SELECT by customer error:", err.message);
    return [];
  }
}

module.exports = {
  getOnlineOrderById,
  listOnlineOrdersForCustomer,
  ensureOnlineOrdersTable,
  upsertOnlineOrder,
  loadRecentOnlineOrders,
};
