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
const DAYS    = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const DAY_NAME = { sun: "Sunday", mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday" };

const OUTLET_DEFAULTS = {
  enabled:    false,
  slug:       "",
  paused:     false,
  address:    "",
  phone:      "",
  hours:      { open: "09:00", close: "23:00" },
  minOrder:   0,
  pickup:     { enabled: true,  prepMins: 20 },
  delivery:   { enabled: false, charge: 0, freeAbove: 0, radiusKm: 5, etaMins: 30,
                chargeMode: "flat", baseKm: 3, baseCharge: 20, perKm: 8 },
  // Website price: Swiggy/Zomato price ("online", the old behaviour) or counter price
  priceMode:  "online",
  // "You save ₹X vs delivery apps" box — app fees are the owner's estimate
  compare:    { enabled: false, platformFee: 10, packing: 0 },
  payment:    { online: false, cash: true },   // online (PhonePe) arrives in Phase 3
  autoAccept: false,
  // "Order for later": customers pick a time today (days 0) or today/tomorrow (days 1)
  schedule:   { enabled: false, days: 1 },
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
    // Per-day overrides; a day without an entry uses `hours`
    days: Object.fromEntries(DAYS.map(day => {
      const r = raw.days?.[day] || {};
      return [day, {
        closed: bool(r.closed, false),
        open:   TIME_RE.test(String(r.open  || "")) ? r.open  : null,
        close:  TIME_RE.test(String(r.close || "")) ? r.close : null,
      }];
    })),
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
      // "flat" = one charge; "distance" = baseCharge for the first baseKm, then perKm
      chargeMode: raw.delivery?.chargeMode === "distance" ? "distance" : "flat",
      baseKm:     num(raw.delivery?.baseKm,     d.delivery.baseKm),
      baseCharge: num(raw.delivery?.baseCharge, d.delivery.baseCharge),
      perKm:      num(raw.delivery?.perKm,      d.delivery.perKm),
    },
    priceMode: raw.priceMode === "counter" ? "counter" : "online",
    compare: {
      enabled:     bool(raw.compare?.enabled, d.compare.enabled),
      platformFee: Math.min(500, num(raw.compare?.platformFee, d.compare.platformFee)),
      packing:     Math.min(500, num(raw.compare?.packing,     d.compare.packing)),
    },
    payment: {
      online: bool(raw.payment?.online, d.payment.online),
      cash:   bool(raw.payment?.cash,   d.payment.cash),
    },
    autoAccept: bool(raw.autoAccept, d.autoAccept),
    schedule: {
      enabled: bool(raw.schedule?.enabled, d.schedule.enabled),
      days:    Number(raw.schedule?.days) === 0 ? 0 : 1,
    },
    // WhatsApp alerts to the owner / manager for new orders (up to 3 numbers)
    alerts: {
      phones: [...new Set((Array.isArray(raw.alerts?.phones) ? raw.alerts.phones : [])
        .map(p => String(p || "").replace(/\D/g, ""))
        .map(p => (p.length === 10 ? `91${p}` : p))
        .filter(p => /^91[6-9]\d{9}$/.test(p)))].slice(0, 3),
      remindMins: Math.min(30, num(raw.alerts?.remindMins, 5)),   // 0 = no reminder
    },
  };
}

function activeOutlets(data) {
  return (data.outlets || []).filter(o => o.isActive !== false);
}

/** Full settings for the owner dashboard (every active outlet gets an entry). */
/**
 * A branch without a saved link defaults to its city. Two branches in the same
 * city would then share "/dharmapuri" and every save would fail. Saved links win;
 * a clashing default becomes the branch name, then name-city, then <link>-2…
 */
function dedupeDefaultSlugs(outlets, list, saved) {
  const used = new Set();
  const savedFirst = [...list].sort((a, b) => Number(!saved[a.id]?.slug) - Number(!saved[b.id]?.slug));
  for (const o of savedFirst) {
    const s = outlets[o.id];
    if (!used.has(s.slug)) { used.add(s.slug); continue; }
    if (saved[o.id]?.slug) continue;   // two saved links clash: leave it, save() explains
    const name = slugify(o.name), city = slugify(o.city || "");
    const tries = [name, name && city && !name.includes(city) ? `${name}-${city}` : ""].filter(Boolean);
    let pick = tries.find(t => !used.has(t));
    for (let n = 2; !pick; n++) if (!used.has(`${s.slug}-${n}`)) pick = `${s.slug}-${n}`;
    s.slug = pick;
    used.add(pick);
  }
}

function getStoreSettings() {
  const data  = getOwnerSetupData();
  const store = data.onlineStore || {};
  const list = activeOutlets(data);
  const outlets = {};
  for (const o of list) outlets[o.id] = normalizeOutletSettings(store.outlets?.[o.id], o);
  dedupeDefaultSlugs(outlets, list, store.outlets || {});
  return {
    enabled:  !!store.enabled,
    whatsapp: { mode: store.whatsapp?.mode === "own" ? "own" : "plato" },
    brand:    normalizeBrand(store.brand),
    outlets,
  };
}

/** Store-level branding. Images live in store_assets; here we only keep their versions. */
function normalizeBrand(raw = {}) {
  return {
    description: String(raw.description || "").trim().slice(0, 300),
    logoVersion:   Number(raw.logoVersion)   || 0,   // 0 = none uploaded
    bannerVersion: Number(raw.bannerVersion) || 0,
  };
}

/** Record that an image changed (or was removed → version 0). */
function setBrandImageVersion(kind, version) {
  const key = kind === "banner" ? "bannerVersion" : "logoVersion";
  updateOwnerSetupData(d => {
    const store = d.onlineStore || {};
    return { ...d, onlineStore: { ...store, brand: { ...normalizeBrand(store.brand), [key]: version } } };
  });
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
      const other = outletsById[seen.get(s.slug)]?.name || "another branch";
      throw new Error(`"${s.slug}" is used by both "${other}" and "${outletsById[id].name}". Open Branches → Manage and give one of them a different link (e.g. "${s.slug}-2").`);
    }
    seen.set(s.slug, id);
  }

  const next = {
    enabled:  payload.enabled  !== undefined ? !!payload.enabled : current.enabled,
    whatsapp: { mode: payload.whatsapp?.mode === "own" ? "own" : current.whatsapp.mode },
    // Image versions are only changed by the upload endpoints
    brand:    normalizeBrand({
      ...current.brand,
      ...(payload.brand?.description !== undefined ? { description: payload.brand.description } : {}),
    }),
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

/** Hours for one weekday ("mon"…), or null when closed that day. */
function hoursOn(settings, day) {
  const o = settings.days?.[day];
  if (o?.closed) return null;
  return { open: o?.open || settings.hours.open, close: o?.close || settings.hours.close };
}

/** "18:00" → "6:00 pm" */
function pretty12h(hhmm) {
  const [h, m] = String(hhmm).split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h >= 12 ? "pm" : "am"}`;
}

/** IST weekday key + "HH:MM" for a moment. */
function istNow(date = new Date()) {
  const day = date.toLocaleDateString("en-US", { timeZone: "Asia/Kolkata", weekday: "short" }).slice(0, 3).toLowerCase();
  return { day, hhmm: nowIstHHMM(date) };
}

/**
 * Is the branch open right now (per-day hours, after-midnight closing, pause)?
 * @returns {{ open: boolean, today: {open,close}|null, reason?: string }}
 */
function openState(settings, date = new Date()) {
  const { day, hhmm } = istNow(date);
  const idx   = DAYS.indexOf(day);
  const today = hoursOn(settings, day);
  const yday  = hoursOn(settings, DAYS[(idx + 6) % 7]);

  if (settings.paused) {
    return { open: false, today, reason: "Not taking orders right now. Please try again later." };
  }
  // Yesterday's late-night window still running (e.g. 18:00–02:00, now 01:00)
  if (yday && yday.open > yday.close && hhmm < yday.close) return { open: true, today };
  if (today) {
    const { open, close } = today;
    if (open === close) return { open: true, today };
    if (open < close ? hhmm >= open && hhmm < close : hhmm >= open) return { open: true, today };
    if (hhmm < open) return { open: false, today, reason: `Closed now. Opens today at ${pretty12h(open)}.` };
  }
  // Find the next open day
  for (let i = 1; i <= 7; i++) {
    const d = DAYS[(idx + i) % 7];
    const h = hoursOn(settings, d);
    if (h) {
      const when = i === 1 ? "tomorrow" : DAY_NAME[d];
      const lead = today ? "Closed now." : "Closed today.";
      return { open: false, today, reason: `${lead} Opens ${when} at ${pretty12h(h.open)}.` };
    }
  }
  return { open: false, today, reason: "Not taking orders right now." };
}

// ── Order for later (scheduled orders) ───────────────────────────────────────

const IST_MS  = 330 * 60000;
const DAY_MS  = 864e5;
const SLOT_MINS = 15;

/** Minutes the kitchen (and rider) need before a slot: pickup = prep time, delivery = delivery ETA. */
function leadMins(settings, mode) {
  return Math.max(10, mode === "delivery" ? settings.delivery.etaMins : settings.pickup.prepMins);
}

/**
 * Open windows of one IST calendar day, in minutes from midnight.
 * Late-night hours (18:00–02:00) give 18:00–24:00 today and 00:00–02:00 tomorrow.
 */
function windowsOn(settings, dayIdx) {
  const toM = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
  const out = [];
  const y = hoursOn(settings, DAYS[(dayIdx + 6) % 7]);
  if (y && y.open > y.close) out.push([0, toM(y.close)]);
  const t = hoursOn(settings, DAYS[dayIdx]);
  if (t) {
    if (t.open === t.close) out.push([0, 24 * 60]);
    else out.push([toM(t.open), t.open < t.close ? toM(t.close) : 24 * 60]);
  }
  return out;
}

/**
 * Times a customer can order for (every 15 min, inside opening hours, at least
 * lead + 30 min from now; the first slot of a window leaves lead + 15 min after opening).
 * @returns {[{ at: ISO, day: "Today"|"Tomorrow", time: "7:30 pm", label: "Mon 7 Dec, 7:30 pm" }]}
 */
function scheduleSlots(settings, mode, date = new Date()) {
  if (!settings.schedule?.enabled || settings.paused || !settings[mode]?.enabled) return [];
  const lead     = leadMins(settings, mode);
  const nowShift = date.getTime() + IST_MS;              // IST wall clock as a UTC timestamp
  const today0   = Math.floor(nowShift / DAY_MS) * DAY_MS;
  const slots = [];
  for (let d = 0; d <= settings.schedule.days; d++) {
    const base   = today0 + d * DAY_MS;
    const dayIdx = new Date(base).getUTCDay();
    const earliest = d === 0 ? (nowShift - base) / 60000 + lead + 30 : 0;
    for (const [a, b] of windowsOn(settings, dayIdx)) {
      const from = Math.max(a + lead + SLOT_MINS, earliest);
      for (let m = Math.ceil(from / SLOT_MINS) * SLOT_MINS; m < b; m += SLOT_MINS) {
        const hhmm = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
        const day  = d === 0 ? "Today" : "Tomorrow";
        const at   = new Date(base + m * 60000 - IST_MS);
        // "Mon 7 Dec, 1:00 pm" — stays right on the KOT and in WhatsApp messages the next day
        const date = at.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short" });
        slots.push({ at: at.toISOString(), day, time: pretty12h(hhmm), label: `${date}, ${pretty12h(hhmm)}` });
      }
    }
  }
  return slots;
}

/** When a scheduled order should reach the POS (slot − lead − 15 min). */
function releaseTimeFor(settings, mode, slotIso) {
  return new Date(new Date(slotIso).getTime() - (leadMins(settings, mode) + 15) * 60000).toISOString();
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
  const brand   = settings.brand;

  const branches = activeOutlets(data)
    .map(o => ({ outlet: o, s: settings.outlets[o.id] }))
    .filter(({ s }) => s && s.enabled && (s.pickup.enabled || s.delivery.enabled))
    .map(({ outlet, s }) => ({ outlet, s, state: openState(s) }))
    .map(({ outlet, s, state }) => ({
      id:       outlet.id,
      slug:     s.slug,
      name:     outlet.name,
      city:     outlet.city || "",
      address:  s.address,
      location: s.location,
      phone:    s.phone,
      // FSSAI rules: online food sellers must show the licence number (Outlets → FSSAI No., else Business Profile)
      fssaiNo:  String(outlet.fssaiNo || profile.fssaiNo || "").trim(),
      openNow:  state.open,
      closedReason: state.open ? "" : state.reason,
      paused:   s.paused,
      hours:    state.today || s.hours,   // today's hours (for "Open till …")
      minOrder: s.minOrder,
      pickup:   s.pickup,
      delivery: s.delivery.enabled
        ? { enabled: true, charge: s.delivery.charge, freeAbove: s.delivery.freeAbove, etaMins: s.delivery.etaMins,
            chargeMode: s.delivery.chargeMode, baseKm: s.delivery.baseKm, baseCharge: s.delivery.baseCharge, perKm: s.delivery.perKm }
        : { enabled: false },
      payment:  effectivePayment(s),
      schedule: { enabled: s.schedule.enabled && !s.paused },
    }));

  return {
    slug,
    name:    profile.tradeName || restaurantName || "",
    // Uploaded store images are served by /public/store/:slug/assets/:kind?v=<version>
    logoUrl:   brand.logoVersion   ? `/public/store/${slug}/assets/logo?v=${brand.logoVersion}`     : (profile.logoUrl || ""),
    bannerUrl: brand.bannerVersion ? `/public/store/${slug}/assets/banner?v=${brand.bannerVersion}` : "",
    description: brand.description,
    // Payee disclosure (Razorpay Route / RBI payer-payee transparency): the restaurant
    // is the seller and receives the payment; Plato only provides the ordering platform.
    seller: {
      legalName: profile.legalName || profile.tradeName || restaurantName || "",
      gstin:     profile.gstin || "",
      fssaiNo:   String(profile.fssaiNo || "").trim(),
      phone:     profile.phone || "",
      email:     profile.email || "",
    },
    branches,
  };
}

module.exports = {
  DAYS,
  scheduleSlots,
  releaseTimeFor,
  openState,
  hoursOn,
  pretty12h,
  setBrandImageVersion,
  onlinePaymentsReady,
  effectivePayment,
  getStoreSettings,
  saveStoreSettings,
  getPublicStore,
  isOpenAt,
  normalizeOutletSettings,
  dedupeDefaultSlugs,
};
