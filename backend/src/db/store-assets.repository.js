/**
 * store-assets.repository.js
 * Online-store images uploaded by the owner (logo, banner).
 *
 * Table: store_assets
 *   tenant_id   TEXT
 *   kind        TEXT        — "logo" | "banner"
 *   mime        TEXT        — image/jpeg | image/png | image/webp
 *   data        BYTEA       — already resized in the browser (≤ 400 KB)
 *   updated_at  TIMESTAMPTZ
 *   PRIMARY KEY (tenant_id, kind)
 *
 * Without a database (local dev) assets are kept in memory.
 */

const { query }             = require("./pool");
const { isDatabaseEnabled } = require("./database-mode");

const memory = new Map();   // `${tenantId}:${kind}` → { mime, data, updatedAt }

async function ensureStoreAssetsTable() {
  await query(`
    CREATE TABLE IF NOT EXISTS store_assets (
      tenant_id  TEXT        NOT NULL,
      kind       TEXT        NOT NULL,
      mime       TEXT        NOT NULL,
      data       BYTEA       NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (tenant_id, kind)
    )
  `);
}

async function saveStoreAsset(tenantId, kind, mime, data) {
  const updatedAt = new Date();
  if (!isDatabaseEnabled()) {
    memory.set(`${tenantId}:${kind}`, { mime, data, updatedAt });
    return updatedAt;
  }
  await query(
    `INSERT INTO store_assets (tenant_id, kind, mime, data, updated_at)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (tenant_id, kind) DO UPDATE SET mime = $3, data = $4, updated_at = $5`,
    [tenantId, kind, mime, data, updatedAt]
  );
  return updatedAt;
}

/** @returns {Promise<{ mime, data, updatedAt } | null>} */
async function getStoreAsset(tenantId, kind) {
  if (!isDatabaseEnabled()) return memory.get(`${tenantId}:${kind}`) || null;
  const { rows } = await query(
    `SELECT mime, data, updated_at AS "updatedAt" FROM store_assets WHERE tenant_id = $1 AND kind = $2`,
    [tenantId, kind]
  );
  return rows[0] || null;
}

async function deleteStoreAsset(tenantId, kind) {
  if (!isDatabaseEnabled()) { memory.delete(`${tenantId}:${kind}`); return; }
  await query(`DELETE FROM store_assets WHERE tenant_id = $1 AND kind = $2`, [tenantId, kind]);
}

module.exports = { ensureStoreAssetsTable, saveStoreAsset, getStoreAsset, deleteStoreAsset };
