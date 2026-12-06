/**
 * store-customers.repository.js
 * Online-store customer profiles per restaurant (tenant) — so name, saved
 * addresses and usual instructions fill in automatically on the next order,
 * on any device.
 *
 * Table: store_customers
 *   tenant_id     TEXT
 *   phone         TEXT        — "91XXXXXXXXXX" (verified by OTP)
 *   name          TEXT
 *   addresses     JSONB       — [{ id, label, address, landmark, lat, lng }]
 *   preferences   JSONB       — { notes, mode }
 *   order_count   INTEGER
 *   first_order_at, last_order_at, updated_at TIMESTAMPTZ
 *   PRIMARY KEY (tenant_id, phone)
 *
 * JSON mode (no DB): falls back to an in-memory map so the store still works.
 */

const { query }             = require("./pool");
const { isDatabaseEnabled } = require("./database-mode");

const memory = new Map();   // `${tenantId}:${phone}` → profile (JSON mode only)

async function ensureStoreCustomersTable() {
  await query(`
    CREATE TABLE IF NOT EXISTS store_customers (
      tenant_id      TEXT        NOT NULL,
      phone          TEXT        NOT NULL,
      name           TEXT        NOT NULL DEFAULT '',
      addresses      JSONB       NOT NULL DEFAULT '[]'::jsonb,
      preferences    JSONB       NOT NULL DEFAULT '{}'::jsonb,
      order_count    INTEGER     NOT NULL DEFAULT 0,
      first_order_at TIMESTAMPTZ,
      last_order_at  TIMESTAMPTZ,
      updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (tenant_id, phone)
    )
  `);
}

function emptyProfile(phone) {
  return { phone, name: "", addresses: [], preferences: {}, orderCount: 0, firstOrderAt: null, lastOrderAt: null };
}

function fromRow(r) {
  return {
    phone:        r.phone,
    name:         r.name,
    addresses:    r.addresses || [],
    preferences:  r.preferences || {},
    orderCount:   r.order_count,
    firstOrderAt: r.first_order_at,
    lastOrderAt:  r.last_order_at,
  };
}

async function getStoreCustomer(tenantId, phone) {
  if (!isDatabaseEnabled()) return memory.get(`${tenantId}:${phone}`) || emptyProfile(phone);
  try {
    const { rows } = await query(`SELECT * FROM store_customers WHERE tenant_id = $1 AND phone = $2`, [tenantId, phone]);
    return rows[0] ? fromRow(rows[0]) : emptyProfile(phone);
  } catch (err) {
    console.error("[store-customers.repo] SELECT error:", err.message);
    return emptyProfile(phone);
  }
}

/** Save name / addresses / preferences (whole values replaced). */
async function saveStoreCustomer(tenantId, phone, { name, addresses, preferences }) {
  const current = await getStoreCustomer(tenantId, phone);
  const next = {
    ...current,
    name:        name        ?? current.name,
    addresses:   addresses   ?? current.addresses,
    preferences: preferences ?? current.preferences,
  };
  if (!isDatabaseEnabled()) {
    memory.set(`${tenantId}:${phone}`, next);
    return next;
  }
  await query(
    `INSERT INTO store_customers (tenant_id, phone, name, addresses, preferences)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (tenant_id, phone) DO UPDATE
       SET name = EXCLUDED.name, addresses = EXCLUDED.addresses,
           preferences = EXCLUDED.preferences, updated_at = NOW()`,
    [tenantId, phone, next.name, JSON.stringify(next.addresses), JSON.stringify(next.preferences)]
  );
  return next;
}

/** Count one more order. Returns the updated profile. */
async function recordStoreCustomerOrder(tenantId, phone) {
  if (!isDatabaseEnabled()) {
    const p = memory.get(`${tenantId}:${phone}`) || emptyProfile(phone);
    const now = new Date().toISOString();
    const next = { ...p, orderCount: p.orderCount + 1, firstOrderAt: p.firstOrderAt || now, lastOrderAt: now };
    memory.set(`${tenantId}:${phone}`, next);
    return next;
  }
  try {
    const { rows } = await query(
      `INSERT INTO store_customers (tenant_id, phone, order_count, first_order_at, last_order_at)
       VALUES ($1, $2, 1, NOW(), NOW())
       ON CONFLICT (tenant_id, phone) DO UPDATE
         SET order_count    = store_customers.order_count + 1,
             first_order_at = COALESCE(store_customers.first_order_at, NOW()),
             last_order_at  = NOW(),
             updated_at     = NOW()
       RETURNING *`,
      [tenantId, phone]
    );
    return fromRow(rows[0]);
  } catch (err) {
    console.error("[store-customers.repo] order count error:", err.message);
    return emptyProfile(phone);
  }
}

/** The restaurant this phone ordered from most recently (any tenant) → tenantId | null */
async function lastTenantForPhone(phone) {
  if (!isDatabaseEnabled()) {
    let best = null;
    for (const [key, p] of memory) {
      if (!key.endsWith(`:${phone}`) || !p.lastOrderAt) continue;
      if (!best || p.lastOrderAt > best.at) best = { tenantId: key.slice(0, -(phone.length + 1)), at: p.lastOrderAt };
    }
    return best?.tenantId || null;
  }
  const { rows } = await query(
    `SELECT tenant_id FROM store_customers WHERE phone = $1
     ORDER BY last_order_at DESC NULLS LAST, updated_at DESC LIMIT 1`,
    [phone]
  );
  return rows[0]?.tenant_id || null;
}

async function countStoreCustomers(tenantId) {
  if (!isDatabaseEnabled()) return [...memory.keys()].filter(k => k.startsWith(`${tenantId}:`)).length;
  const { rows } = await query(`SELECT COUNT(*)::int AS n, COUNT(*) FILTER (WHERE order_count > 1)::int AS repeat
                                 FROM store_customers WHERE tenant_id = $1`, [tenantId]);
  return rows[0]?.n || 0;
}

/**
 * Owner → Reports → Customers: everyone who ordered online, newest first,
 * with what they spent (orders that weren't rejected / cancelled).
 */
async function listStoreCustomers(tenantId, limit = 5000) {
  if (!isDatabaseEnabled()) {
    return [...memory.entries()]
      .filter(([k]) => k.startsWith(`${tenantId}:`))
      .map(([, p]) => ({ ...p, spent: 0 }))
      .sort((a, b) => String(b.lastOrderAt || "").localeCompare(String(a.lastOrderAt || "")))
      .slice(0, limit);
  }
  const { rows } = await query(
    `SELECT c.*, COALESCE(o.spent, 0)::float AS spent
       FROM store_customers c
       LEFT JOIN (
         SELECT meta->>'customerPhone' AS phone, SUM(total) AS spent
           FROM online_orders
          WHERE tenant_id = $1 AND platform = 'Store' AND status NOT IN ('rejected', 'cancelled')
          GROUP BY 1
       ) o ON o.phone = c.phone
      WHERE c.tenant_id = $1 AND c.order_count > 0
      ORDER BY c.last_order_at DESC NULLS LAST
      LIMIT $2`,
    [tenantId, limit]
  );
  return rows.map(r => ({ ...fromRow(r), spent: Math.round(Number(r.spent) || 0) }));
}

module.exports = {
  listStoreCustomers,
  countStoreCustomers,
  lastTenantForPhone,
  ensureStoreCustomersTable,
  getStoreCustomer,
  saveStoreCustomer,
  recordStoreCustomerOrder,
};
