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
 *   GET    /resolve?host=               — hostname (or ?slug=) → brand + enabled branches
 *   POST   /otp/send · /otp/verify      — customer phone login → customer token
 *   GET    /:slug/:branch/menu          — branch menu with timings / sold out
 *   POST   /:slug/:branch/quote         — server-side cart pricing
 *   POST   /:slug/:branch/orders        — place order (customer token) → POS Online Orders
 *   GET    /:slug/orders/:id            — track one order (customer token, own orders only)
 *   GET    /:slug/me/orders             — order history (customer token)
 *   GET    /:slug/me · PUT /:slug/me    — saved name, addresses, usual notes + usual items
 *   POST   /:slug/payments/verify       — Razorpay Checkout success → verify → order to POS
 *   POST   /razorpay/webhook            — Razorpay payment.captured / order.paid (backup to verify)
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
  onlinePaymentsReady,
  setBrandImageVersion,
  openState,
} = require("./online-store.service");
const { storeOrderStats } = require("../online-orders/online-orders.repository");
const { countStoreCustomers, listStoreCustomers } = require("../../db/store-customers.repository");
const domains = require("./domains.service");
const { saveStoreAsset, getStoreAsset, deleteStoreAsset } = require("../../db/store-assets.repository");
const { resolveLocation } = require("./location.service");
const { sendOtp, verifyOtp, requireCustomer, customerPhoneFrom, redeemLinkToken, startWhatsAppLogin, pollWhatsAppLogin } = require("./store-auth.service");
const { handleInbound, storeBaseUrl } = require("./store-chat.service");
const {
  getBranchMenu,
  quoteCart,
  placeOrder,
  getCustomerOrder,
  cancelCustomerOrder,
  listCustomerOrders,
} = require("./store-orders.service");
const { storeOtpLimiter, storeOrderLimiter, generalLimiter } = require("../../middleware/rate-limit");
const { getCustomerProfile, updateCustomerProfile } = require("./store-customers.service");
const { prepareOrder, sellableItemCount } = require("./store-orders.service");
const payments = require("./store-payments.service");
const whatsapp = require("../../services/whatsapp-cloud.service");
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

/**
 * "Get your store live" steps, each worked out from the real settings so it
 * ticks itself. `target` tells Owner Web which card to scroll to.
 */
async function buildChecklist({ settings, outlets, subdomain, custom, platoLink }) {
  const live = outlets.filter(o => {
    const s = settings.outlets[o.id];
    return s?.enabled && (s.pickup.enabled || s.delivery.enabled);
  });
  const first = live[0];
  const items = first ? await sellableItemCount(first.id) : 0;
  const branchInfoOk = live.length > 0 && live.every(o => {
    const s = settings.outlets[o.id];
    return s.address && s.phone && s.location;
  });
  const profile = getOwnerSetupData().businessProfile || {};

  return [
    { id: "branch",  target: "branches", done: live.length > 0,
      title: "Choose your branches",
      hint:  "Switch on at least one branch with pickup or delivery." },
    { id: "menu",    target: "menu",     done: items > 0,
      title: "Menu ready for online",
      hint:  first ? `${items} item(s) on sale at ${first.name}. Prices and timings come from Menu.` : "Comes from your POS menu." },
    { id: "details", target: "branches", done: branchInfoOk,
      title: "Address, phone and map pin",
      hint:  "So customers can call you, get directions, and delivery distance works." },
    { id: "look",    target: "brand",    done: !!(settings.brand.logoVersion || profile.logoUrl),
      title: "Add your logo",
      hint:  "A banner photo and a line about you make the page feel like yours." },
    { id: "link",    target: "link",
      done: !!(platoLink?.active || custom?.status === "active"),
      title: "Your link is live",
      hint:  subdomain ? `${subdomain}.${env.storeBaseDomain}` : "Set your store name." },
    { id: "on",      target: "top",      done: settings.enabled,
      title: "Turn on online orders",
      hint:  "Customers can order as soon as this is on." },
  ];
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
    .map(o => ({ id: o.id, name: o.name, city: o.city || "",
                 fssaiNo: String(o.fssaiNo || getOwnerSetupData().businessProfile?.fssaiNo || "").trim() }));

  const platoLink = subdomain
    ? await domains.checkPlatoSubdomain(subdomain).catch(err => ({ hostname: `${subdomain}.${env.storeBaseDomain}`, error: err.message }))
    : null;

  const profile = getOwnerSetupData().businessProfile || {};
  const firstLive = outlets.find(o => settings.outlets[o.id]?.enabled);
  const [orderStats, customers, itemsOnSale] = await Promise.all([
    storeOrderStats(tenantId),
    countStoreCustomers(tenantId).catch(() => 0),
    firstLive ? sellableItemCount(firstLive.id) : 0,
  ]);

  return {
    profile: {
      name:    profile.tradeName || profile.legalName || "",
      phone:   profile.phone || "",
      email:   profile.email || "",
      address: [profile.addressLine1, profile.city].filter(Boolean).join(", "),
    },
    stats: {
      ordersToday: orderStats.today,
      orders30:    orderStats.last30,
      sales30:     Math.round(orderStats.sales30),
      customers,
      itemsOnSale,
      branchesOpen: outlets.filter(o => {
        const s = settings.outlets[o.id];
        return s?.enabled && openState(s).open;
      }).length,
      branchesLive: outlets.filter(o => settings.outlets[o.id]?.enabled).length,
    },
    branchStatus: Object.fromEntries(outlets.map(o => {
      const s = settings.outlets[o.id];
      const st = s ? openState(s) : { open: false };
      return [o.id, { open: !!(s?.enabled && st.open), reason: s?.enabled ? (st.reason || "") : "Off", today: st.today || null }];
    })),
    checklist:    await buildChecklist({ settings, outlets, subdomain, custom, platoLink }),
    settings,
    outlets,
    slug:         subdomain,
    platoUrl:     subdomain ? `https://${subdomain}.${env.storeBaseDomain}` : null,
    storeUrl:     baseUrl,
    branchUrls:   Object.fromEntries(
      Object.entries(settings.outlets).map(([id, s]) => [id, baseUrl ? `${baseUrl}/${s.slug}` : null])
    ),
    customDomain: custom
      ? { domain: custom.domain, status: custom.status, records: custom.detail?.records || domains.dnsInstructions(custom.domain),
          checkedAt: custom.detail?.checkedAt || null }
      : null,
    autoDomains:  domains.vercelConfigured(),
    // Live state of <slug>.dinexpos.in (DNS + Vercel + SSL)
    platoLink,
    // "Order on WhatsApp" link: opens a chat with Plato's number, pre-filled with this store's name
    whatsappOrderLink: env.platoWhatsAppNumber && subdomain
      ? `https://wa.me/${env.platoWhatsAppNumber}?text=${encodeURIComponent(
          `Hi! I'd like to order from ${getOwnerSetupData().businessProfile?.tradeName || subdomain} (${subdomain})`)}`
      : null,   // false → links work once DNS is set up by Plato
    // Per-branch: same chat, but the reply opens that branch's menu directly
    branchWhatsAppLinks: env.platoWhatsAppNumber && subdomain
      ? Object.fromEntries(outlets.map(o => [o.id, `https://wa.me/${env.platoWhatsAppNumber}?text=${encodeURIComponent(
          `Hi! I'd like to order from ${profile.tradeName || subdomain} - ${o.name} (${subdomain}/${settings.outlets[o.id]?.slug || ""})`)}`]))
      : {},
    payments: {
      ready:         onlinePaymentsReady(),
      linkedAccount: getOwnerSetupData().onlineStore?.payments?.linkedAccount || null,
      // Customers still owed money (Razorpay refund failed) — retried automatically every 15 min
      failedRefunds: await payments.failedRefundsFor(tenantId).catch(() => []),
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Private
// ─────────────────────────────────────────────────────────────────────────────

onlineStoreRouter.get("/", requireAuth, asyncHandler(async (req, res) => {
  const overview = await buildOverview(req.user.tenantId);
  // <slug>.dinexpos.in not set up yet → set it up as soon as the owner opens this page,
  // not only at "Go live", so "View store" works for a preview (customers see "not taking
  // orders" until the store is live) and DNS is ready by launch day. Idempotent.
  const link = overview.platoLink;
  if (link?.configured && !link.onProject && overview.slug) {
    try {
      const r = await domains.activatePlatoSubdomain(overview.slug);
      overview.platoLink = { ...link, ...r, onProject: true };
    } catch (err) {
      overview.platoLink = { ...link, error: err.message };
    }
  }
  res.json(overview);
}));

// Owner → Reports → Customers: online customers (name, phone, orders, spent, saved addresses)
onlineStoreRouter.get("/customers", requireAuth, requirePermission("reports.view"), asyncHandler(async (req, res) => {
  const list = await listStoreCustomers(req.user.tenantId);
  res.json(list.map(c => ({
    phone:      c.phone,
    name:       c.name,
    orderCount: c.orderCount,
    spent:      c.spent,
    firstOrderAt: c.firstOrderAt,
    lastOrderAt:  c.lastOrderAt,
    addresses:  (c.addresses || []).map(a => ({ label: a.label, address: a.address })),
  })));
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

/** POST /online-store/location/resolve — { input: Google Maps link | "lat, lng" } → { lat, lng } */
onlineStoreRouter.post("/location/resolve", requireAuth, canManage, asyncHandler(async (req, res) => {
  try {
    res.json(await resolveLocation(req.body?.input));
  } catch (err) {
    badRequest(res, err);
  }
}));

onlineStoreRouter.delete("/domain", requireAuth, canManage, asyncHandler(async (req, res) => {
  const removed = await deleteStoreDomain(req.user.tenantId);
  if (removed) domains.removeProjectDomain(removed);
  res.json(await buildOverview(req.user.tenantId));
}));

// ── Store images (logo / banner) ──────────────────────────────────────────────

const ASSET_KINDS = new Set(["logo", "banner"]);
const ASSET_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);
const ASSET_MAX   = 400 * 1024;   // the browser resizes before upload

onlineStoreRouter.put("/brand/:kind", requireAuth, canManage, asyncHandler(async (req, res) => {
  const { kind } = req.params;
  if (!ASSET_KINDS.has(kind)) return res.status(404).json({ message: "Unknown image" });
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(req.body?.dataUrl || ""));
  if (!m || !ASSET_MIMES.has(m[1])) return res.status(400).json({ message: "Upload a JPG, PNG or WebP image." });
  const data = Buffer.from(m[2], "base64");
  if (!data.length || data.length > ASSET_MAX) {
    return res.status(400).json({ message: "That image is too large. Use one under 400 KB." });
  }
  const at = await saveStoreAsset(req.user.tenantId, kind, m[1], data);
  setBrandImageVersion(kind, at.getTime());
  res.json(await buildOverview(req.user.tenantId));
}));

onlineStoreRouter.delete("/brand/:kind", requireAuth, canManage, asyncHandler(async (req, res) => {
  const { kind } = req.params;
  if (!ASSET_KINDS.has(kind)) return res.status(404).json({ message: "Unknown image" });
  await deleteStoreAsset(req.user.tenantId, kind);
  setBrandImageVersion(kind, 0);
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

// ── Store images ──────────────────────────────────────────────────────────────

storePublicRouter.get("/:slug/assets/:kind", asyncHandler(async (req, res) => {
  if (!ASSET_KINDS.has(req.params.kind)) return res.status(404).end();
  const found = await resolveStoreTenant({ slug: req.params.slug });
  if (!found) return res.status(404).end();
  const asset = await getStoreAsset(found.tenantId, req.params.kind);
  if (!asset) return res.status(404).end();
  res.set("Content-Type", asset.mime);
  // URLs carry ?v=<version>, so a new upload gets a new URL
  res.set("Cache-Control", "public, max-age=31536000, immutable");
  res.set("Cross-Origin-Resource-Policy", "cross-origin");
  res.send(asset.data);
}));

// ── Customer login ────────────────────────────────────────────────────────────

storePublicRouter.post("/otp/send", storeOtpLimiter, asyncHandler(async (req, res) => {
  try {
    res.json(await sendOtp(req.body?.phone));
  } catch (err) {
    badRequest(res, err);
  }
}));

// WhatsApp menu link (?t=…) → normal customer login, no OTP
storePublicRouter.post("/link/verify", storeOtpLimiter, asyncHandler(async (req, res) => {
  try {
    res.json(redeemLinkToken(req.body?.token));
  } catch (err) {
    badRequest(res, err);
  }
}));

storePublicRouter.post("/otp/verify", storeOtpLimiter, asyncHandler(async (req, res) => {
  try {
    res.json(verifyOtp(req.body?.phone, req.body?.code));
  } catch (err) {
    badRequest(res, err);
  }
}));

// ── Brand-scoped routes: resolve :slug → tenant once ──────────────────────────

/** Middleware: :slug → req.storeTenant ({ tenantId, slug, restaurantName }) or 404 */
const withStore = asyncHandler(async (req, res, next) => {
  const found = await resolveStoreTenant({ slug: req.params.slug });
  if (!found) return res.status(404).json({ message: "Store not found" });
  req.storeTenant = found;
  next();
});

// "Continue with WhatsApp" — start: code + poll key + wa.me link for this store/branch
storePublicRouter.post("/:slug/login/whatsapp", storeOtpLimiter, withStore, asyncHandler(async (req, res) => {
  const { tenantId, slug, restaurantName } = req.storeTenant;
  const store = await runWithTenant(tenantId, () => getPublicStore(slug, restaurantName));
  if (!store) return res.status(404).json({ message: "This restaurant is not taking online orders right now." });
  const branch = store.branches.find(b => b.slug === String(req.body?.branch || ""));
  const base = await storeBaseUrl(tenantId, slug);
  try {
    res.json(startWhatsAppLogin({
      tenantId, slug, storeName: store.name || restaurantName || slug,
      branch: branch?.slug || "", returnUrl: branch ? `${base}/${branch.slug}` : base,
    }));
  } catch (err) {
    badRequest(res, err);
  }
}));

// …and the store page asks every few seconds whether the WhatsApp message arrived
storePublicRouter.post("/login/whatsapp/poll", generalLimiter, asyncHandler(async (req, res) => {
  try {
    res.json(pollWhatsAppLogin(req.body?.code, req.body?.key));
  } catch (err) {
    badRequest(res, err);
  }
}));

storePublicRouter.get("/:slug/orders/:id", requireCustomer, withStore, asyncHandler(async (req, res) => {
  const { tenantId } = req.storeTenant;
  const order = await runWithTenant(tenantId, () => getCustomerOrder(tenantId, req.params.id, req.customer.phone));
  if (!order) return res.status(404).json({ message: "Order not found" });
  res.json(order);
}));

/** Customer cancels their own order — only while the restaurant hasn't accepted it. */
storePublicRouter.post("/:slug/orders/:id/cancel", storeOrderLimiter, requireCustomer, withStore, asyncHandler(async (req, res) => {
  const { tenantId } = req.storeTenant;
  const r = await runWithTenant(tenantId, () =>
    cancelCustomerOrder(tenantId, req.params.id, req.customer.phone, { io: req.app.locals.io, reason: req.body?.reason }));
  if (r.error) return res.status(r.error).json({ message: r.message });
  res.json(r);
}));

storePublicRouter.get("/:slug/me/orders", requireCustomer, withStore, asyncHandler(async (req, res) => {
  const { tenantId } = req.storeTenant;
  res.json(await runWithTenant(tenantId, () => listCustomerOrders(tenantId, req.customer.phone)));
}));

storePublicRouter.get("/:slug/me", requireCustomer, withStore, asyncHandler(async (req, res) => {
  const { tenantId } = req.storeTenant;
  res.json(await runWithTenant(tenantId, () => getCustomerProfile(tenantId, req.customer.phone)));
}));

storePublicRouter.put("/:slug/me", requireCustomer, withStore, asyncHandler(async (req, res) => {
  const { tenantId } = req.storeTenant;
  await runWithTenant(tenantId, () => updateCustomerProfile(tenantId, req.customer.phone, req.body || {}));
  res.json(await runWithTenant(tenantId, () => getCustomerProfile(tenantId, req.customer.phone)));
}));

storePublicRouter.get("/:slug/:branch/menu", withStore, asyncHandler(async (req, res) => {
  const menu = await runWithTenant(req.storeTenant.tenantId, () => getBranchMenu(req.params.branch));
  if (!menu) return res.status(404).json({ message: "This branch is not taking online orders." });
  res.set("Cache-Control", "public, max-age=20");
  res.json(menu);
}));

storePublicRouter.post("/:slug/:branch/quote", storeOrderLimiter, withStore, asyncHandler(async (req, res) => {
  res.json(await runWithTenant(req.storeTenant.tenantId, () => quoteCart(req.params.branch, req.body || {}, { phone: customerPhoneFrom(req) })));
}));

storePublicRouter.post("/:slug/:branch/orders", storeOrderLimiter, requireCustomer, withStore, asyncHandler(async (req, res) => {
  const { tenantId, restaurantName } = req.storeTenant;
  const body = req.body || {};

  // Online payment: nothing reaches the POS until Razorpay confirms the payment
  if (body.payment === "online") {
    const prepared = await runWithTenant(tenantId, () => prepareOrder(tenantId, req.params.branch, req.customer.phone, body));
    if (prepared.errors) return res.status(400).json({ message: prepared.errors[0], errors: prepared.errors });
    try {
      const profile   = await runWithTenant(tenantId, () => getOwnerSetupData().businessProfile || {});
      const storeName = profile.tradeName || restaurantName;
      const payee     = profile.legalName || storeName;
      return res.status(202).json({ payment: await payments.createPayment(tenantId, prepared.draft, storeName, payee) });
    } catch (err) {
      console.error("[store-pay] create failed:", err.message);
      return res.status(502).json({ message: "Could not start online payment. Please try again or choose cash." });
    }
  }

  const result = await runWithTenant(tenantId, () =>
    placeOrder(tenantId, req.params.branch, req.customer.phone, body)
  );
  if (result.errors) return res.status(400).json({ message: result.errors[0], errors: result.errors });

  require("./store-schedule.service").announceNewOrder(req.app.locals.io, tenantId, result.outletId, result.order);
  console.log(`[store] order placed | tenant=${tenantId} | outlet=${result.outletId} | ${result.order.orderId} | ₹${result.order.total}${result.order.meta?.scheduledLabel ? ` | for ${result.order.meta.scheduledLabel}` : ""}`);
  const view = await runWithTenant(tenantId, () => getCustomerOrder(tenantId, result.order.id, req.customer.phone));
  res.status(201).json(view);
}));

storePublicRouter.post("/:slug/payments/verify", storeOrderLimiter, requireCustomer, withStore, asyncHandler(async (req, res) => {
  const { tenantId } = req.storeTenant;
  const b = req.body || {};
  if (!payments.verifyCheckoutSignature(b)) {
    return res.status(400).json({ message: "Payment could not be verified. If money was deducted it will be refunded automatically." });
  }
  const result = await payments.finalizePaid({
    rzpOrderId: b.razorpay_order_id, rzpPaymentId: b.razorpay_payment_id, io: req.app.locals.io,
  });
  if (result.status === "failed") return res.status(400).json({ message: "Payment was not completed." });
  if (result.tenantId !== tenantId || result.phone !== req.customer.phone) return res.status(404).json({ message: "Order not found" });
  if (!result.onlineOrderId) return res.status(202).json({ pending: true });

  const view = await runWithTenant(tenantId, () => getCustomerOrder(tenantId, result.onlineOrderId, req.customer.phone));
  res.status(201).json(view);
}));

storePublicRouter.post("/razorpay/webhook", asyncHandler(async (req, res) => {
  if (!payments.verifyWebhookSignature(req.rawBody || Buffer.from(""), req.headers["x-razorpay-signature"])) {
    return res.status(400).json({ message: "Invalid signature" });
  }
  const event   = req.body?.event;
  const payment = req.body?.payload?.payment?.entity;
  if ((event === "payment.captured" || event === "order.paid") && payment?.order_id) {
    const result = await payments.finalizePaid({
      rzpOrderId: payment.order_id, rzpPaymentId: payment.id, io: req.app.locals.io,
    }).catch(err => ({ status: "error", reason: err.message }));
    console.log(`[store-pay] webhook ${event} | ${payment.id} | ${result.status}`);
  }
  res.json({ ok: true });   // always 200 for valid signatures, so Razorpay doesn't retry forever
}));

// ── WhatsApp Cloud API webhook (Plato's number) ──────────────────────────────
// Callback URL in Meta: https://api.dinexpos.in/api/v1/public/store/whatsapp/webhook

storePublicRouter.get("/whatsapp/webhook", (req, res) => {
  const challenge = whatsapp.verifyWebhook(req.query || {});
  return challenge !== null ? res.status(200).send(challenge) : res.sendStatus(403);
});

storePublicRouter.post("/whatsapp/webhook", (req, res) => {
  if (!whatsapp.verifySignature(req.rawBody, req.headers["x-hub-signature-256"])) {
    console.warn("[whatsapp] webhook REJECTED: signature mismatch — check META_WA_APP_SECRET matches App settings → Basic → App secret");
    return res.sendStatus(401);
  }
  const counts = (req.body?.entry || []).flatMap(e => e.changes || [])
    .reduce((a, c) => ({ m: a.m + (c.value?.messages?.length || 0), s: a.s + (c.value?.statuses?.length || 0) }), { m: 0, s: 0 });
  console.log(`[whatsapp] webhook received: ${counts.m} message(s), ${counts.s} status update(s)`);
  for (const entry of req.body?.entry || []) {
    for (const change of entry.changes || []) {
      const v = change.value || {};
      for (const s of v.statuses || []) {
        if (s.status === "failed") console.warn(`[whatsapp] message ${s.id} to ${s.recipient_id} failed: ${s.errors?.[0]?.title || "unknown"}`);
      }
      const names = Object.fromEntries((v.contacts || []).map(c => [c.wa_id, c.profile?.name || ""]));
      for (const m of v.messages || []) {
        // "Hi" → menu link for that restaurant, logged in (handled after we answer Meta)
        setImmediate(() => {
          handleInbound(m, names[m.from], resolveStoreTenant)
            .then(r => console.log(`[whatsapp] inbound ${m.type} → ${r.reason}`))
            .catch(err => console.error("[whatsapp] inbound handling failed:", err.message));
        });
      }
    }
  }
  res.sendStatus(200);   // always 200 for a valid signature, so Meta doesn't retry
});

module.exports = { onlineStoreRouter, storePublicRouter, resolveStoreTenant };
