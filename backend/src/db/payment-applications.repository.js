/**
 * payment-applications.repository.js
 * Owners' requests for a new card machine / UPI QR account through Plato's
 * payment partners. Platform-level table (Plato team works them in the admin
 * console); each row belongs to one tenant.
 *
 * Status flow: new → contacted → with_partner → installed   (or → closed)
 *
 * JSON mode (no DB): in-memory list so local testing still works.
 */

const crypto                = require("crypto");
const { query }             = require("./pool");
const { isDatabaseEnabled } = require("./database-mode");

const STATUSES = ["new", "contacted", "with_partner", "installed", "closed"];
const OPEN     = ["new", "contacted", "with_partner"];

const memory = [];

async function ensurePaymentApplicationsTable() {
  await query(`
    CREATE TABLE IF NOT EXISTS payment_applications (
      id           TEXT        PRIMARY KEY,
      tenant_id    TEXT        NOT NULL,
      offering_id  TEXT        NOT NULL,
      status       TEXT        NOT NULL DEFAULT 'new',
      details      JSONB       NOT NULL DEFAULT '{}'::jsonb,
      admin        JSONB       NOT NULL DEFAULT '{}'::jsonb,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await query(`CREATE INDEX IF NOT EXISTS idx_pa_tenant ON payment_applications (tenant_id, created_at DESC)`);
}

function fromRow(r) {
  return r && {
    id: r.id, tenantId: r.tenant_id, offeringId: r.offering_id, status: r.status,
    details: r.details || {}, admin: r.admin || {},
    createdAt: new Date(r.created_at).toISOString(), updatedAt: new Date(r.updated_at).toISOString(),
  };
}

async function createApplication({ tenantId, offeringId, details }) {
  const now = new Date().toISOString();
  const app = { id: `pa_${crypto.randomUUID()}`, tenantId, offeringId, status: "new", details, admin: {}, createdAt: now, updatedAt: now };
  if (!isDatabaseEnabled()) { memory.unshift(app); return app; }
  const { rows } = await query(
    `INSERT INTO payment_applications (id, tenant_id, offering_id, details) VALUES ($1, $2, $3, $4) RETURNING *`,
    [app.id, tenantId, offeringId, JSON.stringify(details)]
  );
  return fromRow(rows[0]);
}

async function listForTenant(tenantId) {
  if (!isDatabaseEnabled()) return memory.filter(a => a.tenantId === tenantId);
  const { rows } = await query(
    `SELECT * FROM payment_applications WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 50`, [tenantId]);
  return rows.map(fromRow);
}

async function listAll({ status } = {}) {
  if (!isDatabaseEnabled()) return memory.filter(a => !status || a.status === status);
  const { rows } = status
    ? await query(`SELECT * FROM payment_applications WHERE status = $1 ORDER BY created_at DESC LIMIT 500`, [status])
    : await query(`SELECT * FROM payment_applications ORDER BY created_at DESC LIMIT 500`);
  return rows.map(fromRow);
}

async function countSince(tenantId, sinceIso) {
  if (!isDatabaseEnabled()) return memory.filter(a => a.tenantId === tenantId && a.createdAt >= sinceIso).length;
  const { rows } = await query(
    `SELECT COUNT(*)::int AS n FROM payment_applications WHERE tenant_id = $1 AND created_at >= $2`, [tenantId, sinceIso]);
  return rows[0]?.n || 0;
}

/** Admin update: status and/or admin notes ({ partnerRef, note }). */
async function updateApplication(id, { status, admin }) {
  if (!isDatabaseEnabled()) {
    const a = memory.find(x => x.id === id);
    if (!a) return null;
    if (status) a.status = status;
    if (admin) a.admin = { ...a.admin, ...admin };
    a.updatedAt = new Date().toISOString();
    return a;
  }
  const { rows } = await query(
    `UPDATE payment_applications
        SET status = COALESCE($2, status), admin = admin || $3::jsonb, updated_at = NOW()
      WHERE id = $1 RETURNING *`,
    [id, status || null, JSON.stringify(admin || {})]
  );
  return fromRow(rows[0]);
}

module.exports = {
  STATUSES, OPEN, ensurePaymentApplicationsTable, createApplication,
  listForTenant, listAll, countSince, updateApplication,
};
