/**
 * online-store.service.js
 * Settings + public view for the customer ordering store (<slug>.dinexpos.in).
 *
 * Settings live in tenant JSON under `onlineStore`:
 *   {
 *     enabled:  false,
 *     whatsapp: { mode: "plato" },          // "plato" (shared Plato number) | "own" (Embedded Signup, later)
 *     outlets:  { [outletId]: OutletStoreSettings }
 *   }
 *
 * The brand slug is tenant_billing.subdomain (unique, auto-assigned at signup) —
 * the same name serves <slug>.dinexpos.in. Custom domains are in store_domains.
 */

const { getOwnerSetupData, updateOwnerSetupData } = require("../../data/owner-setup-store");
const { slugify } = require("../billing/billing.service");

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const OUTLET_DEFAULTS = {
  enabled:    false,
  slug:       "",
  paused:     false,
  address:    "",
  phone:      "",
  hours:      { open: "09:00", close: "23:00" },
  minOrder:   0,
  pickup:     { enabled: true,  prepMins: 20 },
  delivery:   { enabled: false, charge: 0, freeAbove: 0, radiusKm: 5, etaMins: 30 },
  payment:    { online: false, cash: true },   // online (PhonePe) arrives in Phase 3
  autoAccept: false,
};

// ── Normalisation ─────────────────────────────────────────────────────────────

const num  = (v, d = 0) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : d);
const bool = (v, d)     => (v === undefined ? d : Boolean(v));
const time = (v, d)     => (TIME_RE.test(String(v || "")) ? String(v) : d);

/** { lat, lng } when both are valid coordinates, else null. */
function cleanLocation(loc) {
  const lat = Number(loc?.lat), lng = Number(loc?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  if (lat === 0 && lng === 0) return null;
  return { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6 };
}

function normalizeOutletSettings(raw = {}, outlet = {}) {
  const d = OUTLET_DEFAULTS;
  return {
    enabled:  bool(raw.enabled, d.enabled),
    slug:     slugify(raw.slug || outlet.city || outlet.name || ""),
    paused:   bool(raw.paused, d.paused),
    address:  String(raw.address || "").trim().slice(0, 300),
    location: cleanLocation(raw.location),          // shop pin — directions + delivery distance
    phone:    String(raw.phone   || "").replace(/[^\d+ ]/g, "").slice(0, 20),
    hours: {
      open:  time(raw.hours?.open,  d.hours.open),
      close: time(raw.hours?.close, d.hours.close),
    },
    minOrder: num(raw.minOrder, d.minOrder),
    pickup: {
      enabled:  bool(raw.pickup?.enabled, d.pickup.enabled),
      prepMins: num(raw.pickup?.prepMins, d.pickup.prepMins),
    },
    delivery: {
      enabled:   bool(raw.delivery?.enabled, d.delivery.enabled),
      charge:    num(raw.delivery?.charge,    d.delivery.charge),
      freeAbove: num(raw.delivery?.freeAbove, d.delivery.freeAbove),
      radiusKm:  num(raw.delivery?.radiusKm,  d.delivery.radiusKm),
      etaMins:   num(raw.delivery?.etaMins,   d.delivery.etaMins),
    },
    payment: {
      online: bool(raw.payment?.online, d.payment.online),
      cash:   bool(raw.payment?.cash,   d.payment.cash),
    },
    autoAccept: bool(raw.autoAccept, d.autoAccept),
  };
}

function activeOutlets(data) {
  return (data.outlets || []).filter(o => o.isActive !== false);
}

/** Full settings for the owner dashboard (every active outlet gets an entry). */
function getStoreSettings() {
  const data  = getOwnerSetupData();
  const store = data.onlineStore || {};
  const outlets = {};
  for (const o of activeOutlets(data)) {
    outlets[o.id] = normalizeOutletSettings(store.outlets?.[o.id], o);
  }
  return {
    enabled:  !!store.enabled,
    whatsapp: { mode: store.whatsapp?.mode === "own" ? "own" : "plato" },
    outlets,
  };
}

// ── Save ──────────────────────────────────────────────────────────────────────

function saveStoreSettings(payload = {}) {
  const data    = getOwnerSetupData();
  const current = getStoreSettings();
  const outletsById = Object.fromEntries(activeOutlets(data).map(o => [o.id, o]));

  const outlets = { ...current.outlets };
  for (const [id, raw] of Object.entries(payload.outlets || {})) {
    if (!outletsById[id]) continue;   // ignore unknown / inactive outlets
    outlets[id] = normalizeOutletSettings({ ...current.outlets[id], ...raw }, outletsById[id]);
  }

  // Branch slugs must be unique within the brand (they form /<branch> paths)
  const seen = new Map();
  for (const [id, s] of Object.entries(outlets)) {
    if (!s.slug) throw new Error(`Branch link for "${outletsById[id].name}" cannot be empty.`);
    if (seen.has(s.slug)) {
      throw new Error(`"${s.slug}" is used by two branches — each branch needs its own link.`);
    }
    seen.set(s.slug, id);
  }

  const next = {
    enabled:  payload.enabled  !== undefined ? !!payload.enabled : current.enabled,
    whatsapp: { mode: payload.whatsapp?.mode === "own" ? "own" : current.whatsapp.mode },
    outlets,
  };
  // Keep other onlineStore fields (e.g. payments.linkedAccount)
  updateOwnerSetupData(d => ({ ...d, onlineStore: { ...(d.onlineStore || {}), ...next } }));
  return next;
}

// ── Online payment readiness ─────────────────────────────────────────────────

/**
 * Online payment is offered only when Razorpay keys exist AND the restaurant's
 * Route linked account is activated (money settles straight to their bank —
 * Plato never holds it). STORE_PAYMENTS_WITHOUT_ROUTE=true is for local testing only.
 * Must run inside runWithTenant.
 */
function onlinePaymentsReady() {
  const keys = (process.env.RAZORPAY_KEY_ID || process.env.RAZORPAY_TEST_KEY_ID) &&
               (process.env.RAZORPAY_KEY_SECRET || process.env.RAZORPAY_TEST_KEY_SECRET);
  if (!keys) return false;
  const acc = getOwnerSetupData().onlineStore?.payments?.linkedAccount;
  return acc?.status === "activated" || process.env.STORE_PAYMENTS_WITHOUT_ROUTE === "true";
}

/** Payment modes customers actually get (online only when ready). */
function effectivePayment(settings) {
  return { online: settings.payment.online && onlinePaymentsReady(), cash: settings.payment.cash };
}

// ── Public view ───────────────────────────────────────────────────────────────

function nowIstHHMM(date = new Date()) {
  return date.toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false });
}

/** Open/close check in IST; supports closing after midnight (e.g. 18:00–02:00). */
function isOpenAt(hours, hhmm) {
  const { open, close } = hours;
  if (open === close) return true;                    // 24h
  return open < close ? hhmm >= open && hhmm < close  // same day
                      : hhmm >= open || hhmm < close; // crosses midnight
}

/**
 * What the customer store sees for a tenant — only when the store is enabled.
 * Must run inside runWithTenant(tenantId).
 * @returns {object|null}
 */
function getPublicStore(slug, restaurantName) {
  const data     = getOwnerSetupData();
  const settings = getStoreSettings();
  if (!settings.enabled) return null;

  const profile = data.businessProfile || {};
  const hhmm    = nowIstHHMM();

  const branches = activeOutlets(data)
    .map(o => ({ outlet: o, s: settings.outlets[o.id] }))
    .filter(({ s }) => s && s.enabled && (s.pickup.enabled || s.delivery.enabled))
    .map(({ outlet, s }) => ({
      id:       outlet.id,
      slug:     s.slug,
      name:     outlet.name,
      city:     outlet.city || "",
      address:  s.address,
      location: s.location,
      phone:    s.phone,
      openNow:  !s.paused && isOpenAt(s.hours, hhmm),
      paused:   s.paused,
      hours:    s.hours,
      minOrder: s.minOrder,
      pickup:   s.pickup,
      delivery: s.delivery.enabled
        ? { enabled: true, charge: s.delivery.charge, freeAbove: s.delivery.freeAbove, etaMins: s.delivery.etaMins }
        : { enabled: false },
      payment:  effectivePayment(s),
    }));

  return {
    slug,
    name:    profile.tradeName || restaurantName || "",
    logoUrl: profile.logoUrl || "",
    // Payee disclosure (Razorpay Route / RBI payer-payee transparency): the restaurant
    // is the seller and receives the payment; Plato only provides the ordering platform.
    seller: {
      legalName: profile.legalName || profile.tradeName || restaurantName || "",
      gstin:     profile.gstin || "",
      phone:     profile.phone || "",
      email:     profile.email || "",
    },
    branches,
  };
}

module.exports = {
  onlinePaymentsReady,
  effectivePayment,
  getStoreSettings,
  saveStoreSettings,
  getPublicStore,
  isOpenAt,
  normalizeOutletSettings,
};
