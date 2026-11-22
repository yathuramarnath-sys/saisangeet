/**
 * online-store.routes.js
 *
 * PRIVATE (JWT, mounted at /online-store):
 *   GET    /                  — settings + store links + domain status
 *   PUT    /                  — save settings (enabled, whatsapp mode, per-outlet)
 *   PUT    /slug              — change brand name → <slug>.dinexpos.in
 *   POST   /subdomain/activate — (re)provision <slug>.dinexpos.in on Cloudflare + Vercel
 *   POST   /domain            — connect a custom domain { domain }
 *   POST   /domain/verify     — re-check DNS + SSL for the custom domain
 *   DELETE /domain            — disconnect the custom domain
 *
 * PUBLIC (no JWT, mounted at /public/store):
 *   GET    /resolve?host=     — hostname (or ?slug=) → brand + enabled branches
 */

const express = require("express");
const { requireAuth }       = require("../../middleware/require-auth");
const { requirePermission } = require("../../middleware/require-permission");
const { asyncHandler }      = require("../../utils/async-handler");
const { runWithTenant }     = require("../../data/tenant-context");
const { env }               = require("../../config/env");
const { getOwnerSetupData } = require("../../data/owner-setup-store");
const {
  getSubdomain,
  saveSubdomain,
  resolveSubdomain,
} = require("../billing/billing.service");
const {
  getStoreSettings,
  saveStoreSettings,
  getPublicStore,
} = require("./online-store.service");
const domains = require("./domains.service");
const {
  saveStoreDomain,
  deleteStoreDomain,
  getStoreDomain,
  getStoreDomainForTenant,
} = require("../../db/store-domains.repository");

const onlineStoreRouter = express.Router();   // private (JWT)
const storePublicRouter = express.Router();   // public

const canManage = requirePermission("business.manage");

function badRequest(res, err) {
  return res.status(400).json({ message: err.message || String(err) });
}

/** Everything the Owner Web "Online Store" page needs in one response. */
async function buildOverview(tenantId) {
  const settings = getStoreSettings();
  const { subdomain } = await getSubdomain(tenantId).catch(() => ({ subdomain: null }));
  const custom = await getStoreDomainForTenant(tenantId).catch(() => null);

  const baseHost = custom?.status === "active"
    ? custom.domain
    : subdomain ? `${subdomain}.${env.storeBaseDomain}` : null;
  const baseUrl  = baseHost ? `https://${baseHost}` : null;

  const outlets = (getOwnerSetupData().outlets || [])
    .filter(o => o.isActive !== false)
    .map(o => ({ id: o.id, name: o.name, city: o.city || "" }));

  return {
    settings,
    outlets,
    slug:         subdomain,
    platoUrl:     subdomain ? `https://${subdomain}.${env.storeBaseDomain}` : null,
    storeUrl:     baseUrl,
    branchUrls:   Object.fromEntries(
      Object.entries(settings.outlets).map(([id, s]) => [id, baseUrl ? `${baseUrl}/${s.slug}` : null])
    ),
    customDomain: custom
      ? { domain: custom.domain, status: custom.status, records: custom.detail?.records || domains.dnsInstructions(custom.domain) }
      : null,
    autoDomains:  domains.vercelConfigured(),   // false → links work once DNS is set up by Plato
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Private
// ─────────────────────────────────────────────────────────────────────────────

onlineStoreRouter.get("/", requireAuth, asyncHandler(async (req, res) => {
  res.json(await buildOverview(req.user.tenantId));
}));

onlineStoreRouter.put("/", requireAuth, canManage, asyncHandler(async (req, res) => {
  const wasEnabled = getStoreSettings().enabled;
  try {
    saveStoreSettings(req.body || {});
  } catch (err) {
    return badRequest(res, err);
  }

  // First time the store is switched on → make <slug>.dinexpos.in live
  if (!wasEnabled && getStoreSettings().enabled) {
    const { subdomain } = await getSubdomain(req.user.tenantId).catch(() => ({}));
    if (subdomain) {
      domains.activatePlatoSubdomain(subdomain)
        .catch(err => console.error("[online-store] subdomain activate failed:", err.message));
    }
  }
  res.json(await buildOverview(req.user.tenantId));
}));

onlineStoreRouter.put("/slug", requireAuth, canManage, asyncHandler(async (req, res) => {
  const tenantId = req.user.tenantId;
  const { subdomain: oldSlug } = await getSubdomain(tenantId).catch(() => ({}));
  let slug;
  try {
    slug = await saveSubdomain(tenantId, req.body?.slug);
  } catch (err) {
    return badRequest(res, err);
  }

  if (slug !== oldSlug) {
    if (oldSlug) domains.removeProjectDomain(`${oldSlug}.${env.storeBaseDomain}`);
    if (getStoreSettings().enabled) {
      await domains.activatePlatoSubdomain(slug)
        .catch(err => console.error("[online-store] subdomain activate failed:", err.message));
    }
  }
  res.json(await buildOverview(tenantId));
}));

onlineStoreRouter.post("/subdomain/activate", requireAuth, canManage, asyncHandler(async (req, res) => {
  const { subdomain } = await getSubdomain(req.user.tenantId).catch(() => ({}));
  if (!subdomain) return res.status(400).json({ message: "Set your store name first." });
  try {
    const result = await domains.activatePlatoSubdomain(subdomain);
    res.json({ ...result, overview: await buildOverview(req.user.tenantId) });
  } catch (err) {
    res.status(502).json({ message: err.message });
  }
}));

onlineStoreRouter.post("/domain", requireAuth, canManage, asyncHandler(async (req, res) => {
  const tenantId = req.user.tenantId;
  let hostname;
  try {
    hostname = domains.normalizeHostname(req.body?.domain);
    const owner = await getStoreDomain(hostname);
    if (owner && owner.tenantId !== tenantId) {
      throw new Error(`${hostname} is already connected to another restaurant.`);
    }
  } catch (err) {
    return badRequest(res, err);
  }

  const previous = await getStoreDomainForTenant(tenantId);
  try {
    const result = await domains.addCustomDomain(hostname);
    await saveStoreDomain(tenantId, hostname, result.active ? "active" : "pending", { records: result.records });
    if (previous && previous.domain !== hostname) domains.removeProjectDomain(previous.domain);
  } catch (err) {
    return res.status(502).json({ message: err.message });
  }
  res.json(await buildOverview(tenantId));
}));

onlineStoreRouter.post("/domain/verify", requireAuth, canManage, asyncHandler(async (req, res) => {
  const tenantId = req.user.tenantId;
  const custom   = await getStoreDomainForTenant(tenantId);
  if (!custom) return res.status(404).json({ message: "No custom domain connected." });

  try {
    const result = await domains.verifyCustomDomain(custom.domain);
    await saveStoreDomain(tenantId, custom.domain, result.active ? "active" : "pending", {
      records:       result.records,
      misconfigured: result.misconfigured,
      checkedAt:     new Date().toISOString(),
    });
  } catch (err) {
    return res.status(502).json({ message: err.message });
  }
  res.json(await buildOverview(tenantId));
}));

onlineStoreRouter.delete("/domain", requireAuth, canManage, asyncHandler(async (req, res) => {
  const removed = await deleteStoreDomain(req.user.tenantId);
  if (removed) domains.removeProjectDomain(removed);
  res.json(await buildOverview(req.user.tenantId));
}));

// ─────────────────────────────────────────────────────────────────────────────
// Public
// ─────────────────────────────────────────────────────────────────────────────

/** hostname or slug → { tenantId, slug, restaurantName } | null */
async function resolveStoreTenant({ host, slug }) {
  const hostname = String(host || "").toLowerCase().split(":")[0];
  const suffix   = `.${env.storeBaseDomain}`;

  if (!slug && hostname.endsWith(suffix)) {
    slug = hostname.slice(0, -suffix.length);
  }
  if (slug) {
    const r = await resolveSubdomain(String(slug).toLowerCase()).catch(() => null);
    return r ? { tenantId: r.tenantId, slug: String(slug).toLowerCase(), restaurantName: r.restaurantName } : null;
  }
  if (hostname) {
    const custom = await getStoreDomain(hostname).catch(() => null);
    if (!custom) return null;
    const { subdomain, restaurantName } = await getSubdomain(custom.tenantId).catch(() => ({}));
    return { tenantId: custom.tenantId, slug: subdomain, restaurantName };
  }
  return null;
}

storePublicRouter.get("/resolve", asyncHandler(async (req, res) => {
  const found = await resolveStoreTenant({ host: req.query.host, slug: req.query.slug });
  if (!found) return res.status(404).json({ message: "Store not found" });

  const store = await runWithTenant(found.tenantId, () => getPublicStore(found.slug, found.restaurantName));
  if (!store) return res.status(404).json({ message: "This restaurant is not taking online orders right now." });

  res.set("Cache-Control", "public, max-age=30");
  res.json(store);
}));

module.exports = { onlineStoreRouter, storePublicRouter, resolveStoreTenant };
