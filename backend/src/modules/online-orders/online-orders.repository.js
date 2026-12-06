/**
 * online-orders.repository.js
 * Postgres persistence for online orders — so orders survive backend restarts.
 */

const { query } = require("../../db/pool");

async function ensureOnlineOrdersTable() {
  await query(`
    CREATE TABLE IF NOT EXISTS online_orders (
      id             TEXT PRIMARY KEY,
      tenant_id      TEXT NOT NULL,
      outlet_id      TEXT NOT NULL,
      platform       TEXT NOT NULL DEFAULT 'Online',
      order_id       TEXT,
      customer       JSONB NOT NULL DEFAULT '{}',
      items          JSONB NOT NULL DEFAULT '[]',
      total          NUMERIC(10,2) NOT NULL DEFAULT 0,
      eta_min        INTEGER,
      notes          TEXT NOT NULL DEFAULT '',
      status         TEXT NOT NULL DEFAULT 'pending',
      received_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      accepted_at    TIMESTAMPTZ,
      rejected_at    TIMESTAMPTZ,
      food_ready_at  TIMESTAMPTZ,
      reject_reason  TEXT,
      accepted_by    TEXT
    )
  `);
  await query(`
    CREATE INDEX IF NOT EXISTS idx_oo_tenant_outlet
    ON online_orders (tenant_id, outlet_id, received_at DESC)
  `);
  // Online store (Plato) orders carry extra details: payment, customer phone, totals, location, refund
  await query(`ALTER TABLE online_orders ADD COLUMN IF NOT EXISTS meta JSONB`);
  await query(`
    CREATE INDEX IF NOT EXISTS idx_oo_store_customer
    ON online_orders (tenant_id, (meta->>'customerPhone'), received_at DESC)
    WHERE platform = 'Store'
  `);
}

async function saveOnlineOrder(tenantId, outletId, order) {
  await query(
    `INSERT INTO online_orders
       (id, tenant_id, outlet_id, platform, order_id, customer, items,
        total, eta_min, notes, status, received_at, meta)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT (id) DO NOTHING`,
    [
      order.id, tenantId, outletId, order.platform,
      order.orderId || order.id,
      JSON.stringify(order.customer),
      JSON.stringify(order.items),
      order.total, order.etaMin ?? null, order.notes || "",
      order.status, order.receivedAt || new Date().toISOString(),
      order.meta ? JSON.stringify(order.meta) : null,
    ]
  );
}

async function updateOnlineOrderInDB(id, updates) {
  const sets = [];
  const vals = [];
  let i = 1;
  if (updates.status       != null) { sets.push(`status = $${i++}`);        vals.push(updates.status); }
  if (updates.acceptedAt   != null) { sets.push(`accepted_at = $${i++}`);   vals.push(updates.acceptedAt); }
  if (updates.rejectedAt   != null) { sets.push(`rejected_at = $${i++}`);   vals.push(updates.rejectedAt); }
  if (updates.foodReadyAt  != null) { sets.push(`food_ready_at = $${i++}`); vals.push(updates.foodReadyAt); }
  if (updates.rejectReason != null) { sets.push(`reject_reason = $${i++}`); vals.push(updates.rejectReason); }
  if (updates.acceptedBy   != null) { sets.push(`accepted_by = $${i++}`);   vals.push(updates.acceptedBy); }
  // Merged into meta (e.g. { refund: {...} } for online-store orders)
  if (updates.meta         != null) { sets.push(`meta = COALESCE(meta, '{}'::jsonb) || $${i++}::jsonb`); vals.push(JSON.stringify(updates.meta)); }
  if (sets.length === 0) return;
  vals.push(id);
  await query(`UPDATE online_orders SET ${sets.join(", ")} WHERE id = $${i}`, vals);
}

/**
 * Load today's orders (last 24 h) for seeding the in-memory store on startup.
 * Returns objects with tenantId + outletId so the store can bucket them correctly.
 */
async function loadTodayOnlineOrders() {
  const rows = await query(
    `SELECT * FROM online_orders
     WHERE received_at > NOW() - INTERVAL '24 hours'
        OR status = 'scheduled'          -- orders for tomorrow must survive a restart
     ORDER BY received_at DESC
     LIMIT 1000`
  );
  return rows.rows.map(r => ({
    // Store keys — used by restoreOnlineOrders(), stripped before inserting into the list
    _tenantId:   r.tenant_id,
    _outletId:   r.outlet_id,
    // Order fields
    id:          r.id,
    platform:    r.platform,
    orderId:     r.order_id,
    customer:    typeof r.customer === "string" ? JSON.parse(r.customer) : r.customer,
    items:       typeof r.items    === "string" ? JSON.parse(r.items)    : r.items,
    total:       Number(r.total),
    etaMin:      r.eta_min,
    notes:       r.notes,
    status:      r.status,
    receivedAt:  r.received_at,
    acceptedAt:  r.accepted_at,
    rejectedAt:  r.rejected_at,
    foodReadyAt: r.food_ready_at,
    rejectReason: r.reject_reason,
    acceptedBy:  r.accepted_by,
    meta:        r.meta || null,
    refund:      r.meta?.refund || undefined,
    // Plato store offer → POS bill discount (kept in meta)
    discount:     Number(r.meta?.discount) || 0,
    discountName: r.meta?.offerName || "",
  }));
}

/**
 * Paginated online-order history for Owner Web.
 * Filters by IST date range on received_at.
 *
 * @param {string} tenantId
 * @param {object} opts
 * @param {string} opts.dateFrom  "YYYY-MM-DD" IST (defaults to today)
 * @param {string} opts.dateTo    "YYYY-MM-DD" IST (defaults to today)
 * @param {string} opts.outletId  optional outlet filter
 * @param {string} opts.platform  optional platform filter (Zomato, Swiggy, …)
 * @param {string} opts.status    optional status filter
 * @param {number} opts.page      1-based page (default 1)
 * @param {number} opts.pageSize  rows per page (default 50)
 */
async function listOnlineOrderHistory(tenantId, { dateFrom, dateTo, outletId, platform, status, page = 1, pageSize = 50 } = {}) {
  const todayStr = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const from  = dateFrom || todayStr;
  const to    = dateTo   || todayStr;
  const offset = (page - 1) * pageSize;

  const params = [tenantId, from, to];
  let extra = "";

  if (outletId) {
    params.push(outletId);
    extra += ` AND outlet_id = $${params.length}`;
  }
  if (platform) {
    params.push(platform);
    extra += ` AND platform = $${params.length}`;
  }
  if (status) {
    params.push(status);
    extra += ` AND status = $${params.length}`;
  }

  params.push(pageSize, offset);

  try {
    const r = await query(
      `SELECT *, COUNT(*) OVER()::int AS total_count
         FROM online_orders
        WHERE tenant_id = $1
          AND (received_at AT TIME ZONE 'Asia/Kolkata')::date >= $2::date
          AND (received_at AT TIME ZONE 'Asia/Kolkata')::date <= $3::date
          ${extra}
        ORDER BY received_at DESC
        LIMIT  $${params.length - 1}
        OFFSET $${params.length}`,
      params
    );

    const total = r.rows[0]?.total_count ?? 0;
    const rows = r.rows.map(row => ({
      id:          row.id,
      orderId:     row.order_id,
      platform:    row.platform,
      outletId:    row.outlet_id,
      customer:    typeof row.customer === "string" ? JSON.parse(row.customer) : (row.customer || {}),
      items:       typeof row.items    === "string" ? JSON.parse(row.items)    : (row.items    || []),
      total:       Number(row.total),
      etaMin:      row.eta_min,
      notes:       row.notes,
      status:      row.status,
      receivedAt:  row.received_at,
      acceptedAt:  row.accepted_at,
      rejectedAt:  row.rejected_at,
      foodReadyAt: row.food_ready_at,
      rejectReason: row.reject_reason,
      acceptedBy:  row.accepted_by,
    }));

    return { rows, total, page, pageSize };
  } catch (err) {
    console.error("[online-orders.repo] listOnlineOrderHistory error:", err.message);
    return { rows: [], total: 0, page, pageSize };
  }
}

// ── Online store (Plato) lookups ─────────────────────────────────────────────

function rowToOrder(r) {
  return {
    id:           r.id,
    platform:     r.platform,
    orderId:      r.order_id,
    customer:     typeof r.customer === "string" ? JSON.parse(r.customer) : (r.customer || {}),
    items:        typeof r.items    === "string" ? JSON.parse(r.items)    : (r.items    || []),
    total:        Number(r.total),
    etaMin:       r.eta_min,
    notes:        r.notes,
    status:       r.status,
    receivedAt:   r.received_at,
    acceptedAt:   r.accepted_at,
    rejectedAt:   r.rejected_at,
    rejectReason: r.reject_reason,
    meta:         r.meta || null,
    refund:       r.meta?.refund || undefined,
    discount:     Number(r.meta?.discount) || 0,
    discountName: r.meta?.offerName || "",
  };
}

/** One order by id, scoped to a tenant → { outletId, order } | null */
async function getOnlineOrderById(tenantId, id) {
  try {
    const { rows } = await query(`SELECT * FROM online_orders WHERE tenant_id = $1 AND id = $2`, [tenantId, id]);
    return rows[0] ? { outletId: rows[0].outlet_id, order: rowToOrder(rows[0]) } : null;
  } catch (err) {
    console.error("[online-orders.repo] getOnlineOrderById error:", err.message);
    return null;
  }
}

/** A store customer's recent orders (newest first) → [{ outletId, order }] */
async function listOnlineOrdersForCustomer(tenantId, phone, limit = 20) {
  try {
    const { rows } = await query(
      `SELECT * FROM online_orders
        WHERE tenant_id = $1 AND platform = 'Store' AND meta->>'customerPhone' = $2
        ORDER BY received_at DESC LIMIT $3`,
      [tenantId, phone, limit]
    );
    return rows.map(r => ({ outletId: r.outlet_id, order: rowToOrder(r) }));
  } catch (err) {
    console.error("[online-orders.repo] listOnlineOrdersForCustomer error:", err.message);
    return [];
  }
}

/** Store (Plato online store) order counts for the owner's dashboard tiles. */
async function storeOrderStats(tenantId) {
  try {
    const { rows } = await query(
      `SELECT COUNT(*) FILTER (WHERE received_at > NOW() - INTERVAL '30 days')::int AS last30,
              COUNT(*) FILTER (WHERE received_at::date = (NOW() AT TIME ZONE 'Asia/Kolkata')::date)::int AS today,
              COALESCE(SUM(total) FILTER (WHERE received_at > NOW() - INTERVAL '30 days' AND status <> 'rejected'), 0)::float AS sales30
         FROM online_orders WHERE tenant_id = $1 AND platform = 'Store'`,
      [tenantId]
    );
    return rows[0] || { last30: 0, today: 0, sales30: 0 };
  } catch {
    return { last30: 0, today: 0, sales30: 0 };
  }
}

module.exports = {
  storeOrderStats,
  getOnlineOrderById,
  listOnlineOrdersForCustomer,
  ensureOnlineOrdersTable,
  saveOnlineOrder,
  updateOnlineOrderInDB,
  loadTodayOnlineOrders,
  listOnlineOrderHistory,
};
