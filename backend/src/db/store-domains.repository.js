/**
 * store-domains.repository.js
 * Postgres layer for online-store custom domains (e.g. order.saisangeet.com).
 *
 * Plato subdomains (<slug>.dinexpos.in) are NOT stored here — the slug lives in
 * tenant_billing.subdomain (unique, auto-assigned at signup). This table only
 * holds restaurant-owned domains.
 *
 * Table: store_domains
 *   domain      TEXT        — lower-case hostname (PK)
 *   tenant_id   TEXT        — owning tenant (one custom domain per tenant)
 *   status      TEXT        — "pending" | "active" | "error"
 *   detail      JSONB       — DNS instructions / last verification result
 *   created_at  TIMESTAMPTZ
 *   updated_at  TIMESTAMPTZ
 *
 * An in-memory set of ACTIVE domains is kept for the CORS check in app.js
 * (synchronous, called on every request).
 */

const { query }             = require("./pool");
const { isDatabaseEnabled } = require("./database-mode");

const _activeDomains = new Set();

// ── Table bootstrap ────────────────────────────────────────────────────────────

async function ensureStoreDomainsTable() {
  await query(`
    CREATE TABLE IF NOT EXISTS store_domains (
      domain     TEXT        PRIMARY KEY,
      tenant_id  TEXT        NOT NULL UNIQUE,
      status     TEXT        NOT NULL DEFAULT 'pending',
      detail     JSONB       NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  const { rows } = await query(`SELECT domain FROM store_domains WHERE status = 'active'`);
  _activeDomains.clear();
  rows.forEach(r => _activeDomains.add(r.domain));
  return rows.length;
}

// ── Write ──────────────────────────────────────────────────────────────────────

/**
 * Insert or replace the tenant's custom domain.
 * Throws a readable error if another tenant already owns the domain.
 */
async function saveStoreDomain(tenantId, domain, status, detail = {}) {
  if (!isDatabaseEnabled()) throw new Error("Custom domains require database. Enable Postgres on Railway.");

  const owner = await getStoreDomain(domain);
  if (owner && owner.tenantId !== tenantId) {
    throw new Error(`${domain} is already connected to another restaurant.`);
  }

  // One custom domain per tenant — drop any previous one first
  const previous = await getStoreDomainForTenant(tenantId);
  if (previous && previous.domain !== domain) {
    await query(`DELETE FROM store_domains WHERE domain = $1`, [previous.domain]);
    _activeDomains.delete(previous.domain);
  }
  await query(
    `INSERT INTO store_domains (domain, tenant_id, status, detail)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (domain) DO UPDATE
       SET status = EXCLUDED.status, detail = EXCLUDED.detail, updated_at = NOW()`,
    [domain, tenantId, status, JSON.stringify(detail)]
  );

  if (status === "active") _activeDomains.add(domain);
  else _activeDomains.delete(domain);
}

async function deleteStoreDomain(tenantId) {
  if (!isDatabaseEnabled()) return null;
  const { rows } = await query(
    `DELETE FROM store_domains WHERE tenant_id = $1 RETURNING domain`,
    [tenantId]
  );
  rows.forEach(r => _activeDomains.delete(r.domain));
  return rows[0]?.domain || null;
}

// ── Read ───────────────────────────────────────────────────────────────────────

function _row(r) {
  return r ? { domain: r.domain, tenantId: r.tenant_id, status: r.status, detail: r.detail || {} } : null;
}

async function getStoreDomain(domain) {
  if (!isDatabaseEnabled()) return null;
  const { rows } = await query(`SELECT * FROM store_domains WHERE domain = $1`, [domain]);
  return _row(rows[0]);
}

async function getStoreDomainForTenant(tenantId) {
  if (!isDatabaseEnabled()) return null;
  const { rows } = await query(`SELECT * FROM store_domains WHERE tenant_id = $1`, [tenantId]);
  return _row(rows[0]);
}

/** Synchronous — used by the CORS origin check. */
function isActiveStoreDomain(hostname) {
  return _activeDomains.has(String(hostname || "").toLowerCase());
}

module.exports = {
  ensureStoreDomainsTable,
  saveStoreDomain,
  deleteStoreDomain,
  getStoreDomain,
  getStoreDomainForTenant,
  isActiveStoreDomain,
};
