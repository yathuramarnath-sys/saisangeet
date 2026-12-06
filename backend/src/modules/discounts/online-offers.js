/**
 * online-offers.js
 * Discount rules (Owner → Discounts) that the owner switched on for
 * "Website and WhatsApp orders": happy hours, last-minute deals, category
 * offers and the first-order offer.
 *
 * Pure functions — no I/O — so pricing is easy to test and the store quote,
 * the menu banner and the POS bill all agree.
 *
 * Rules:
 *  - Old rules (no `channels`) are POS-only, exactly as before.
 *  - Online: "manual" rules apply automatically when their conditions match;
 *    "first_order" applies once per mobile number; visit stamp / birthday
 *    stay POS-only.
 *  - One offer per order: the customer gets the single biggest saving.
 *  - All times are IST.
 */

const DAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const TIME_RE  = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE  = /^\d{4}-\d{2}-\d{2}$/;
const TRIGGERS = new Set(["manual", "visit_stamp", "birthday", "first_order"]);

const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const money  = (n) => `₹${Number(round2(n)).toLocaleString("en-IN")}`;

/** "18:00" → "6:00 pm" */
function to12h(hhmm) {
  const [h, m] = String(hhmm).split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h >= 12 ? "pm" : "am"}`;
}

/** Now in IST → { ymd: "2026-12-06", hhmm: "15:40", day: 0..6 (Sun = 0) } */
function istNow(date = new Date()) {
  const hhmm = date.toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false });
  const ymd  = date.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const wd   = date.toLocaleDateString("en-US", { timeZone: "Asia/Kolkata", weekday: "short" }).slice(0, 3).toLowerCase();
  return { ymd, hhmm, day: DAY_KEYS.indexOf(wd) };
}

// ── Saving rules (Owner → Discounts) ──────────────────────────────────────────

/**
 * Clean the online fields of a discount rule. `prev` = the stored rule on update.
 * @returns {object} fields to merge into the rule
 */
function cleanOnlineFields(payload = {}, prev = {}) {
  const pick = (k) => (payload[k] !== undefined ? payload[k] : prev[k]);
  const ch   = pick("channels");
  const days = pick("days");
  const num  = (v) => Math.max(0, Math.round((Number(v) || 0) * 100) / 100);
  const cats = pick("categoryIds");
  const trigger = TRIGGERS.has(pick("triggerType")) ? pick("triggerType") : "manual";
  return {
    // First-order offers are website/WhatsApp only; everything else defaults to POS only
    channels: {
      pos:    trigger !== "first_order" && (ch ? ch.pos !== false : true),
      online: trigger === "first_order" || (ch ? ch.online === true : false),
    },
    days:        Array.isArray(days) ? [...new Set(days.map(Number).filter(d => d >= 0 && d <= 6))].sort() : [],
    fromTime:    TIME_RE.test(String(pick("fromTime") || "")) ? pick("fromTime") : "",
    toTime:      TIME_RE.test(String(pick("toTime") || ""))   ? pick("toTime")   : "",
    startDate:   DATE_RE.test(String(pick("startDate") || "")) ? pick("startDate") : "",
    endDate:     DATE_RE.test(String(pick("endDate") || ""))   ? pick("endDate")   : "",
    minOrder:    num(pick("minOrder")),
    maxDiscount: num(pick("maxDiscount")),
    categoryIds: Array.isArray(cats) ? cats.map(String).filter(Boolean).slice(0, 50) : [],
  };
}

/** Validate before saving. → error message or "" */
function validateRule(rule) {
  if (!String(rule.name || "").trim()) return "Give the rule a name.";
  if (!(Number(rule.value) > 0)) return "Enter a discount value above 0.";
  if (rule.discountType === "percentage" && Number(rule.value) > 100) return "A percentage can't be more than 100.";
  if (rule.channels && !rule.channels.pos && !rule.channels.online) return "Choose where the discount applies: POS, website/WhatsApp, or both.";
  if ((rule.fromTime && !rule.toTime) || (!rule.fromTime && rule.toTime)) return "Set both a from time and a to time, or leave both empty.";
  if (rule.fromTime && rule.fromTime === rule.toTime) return "From and to time can't be the same.";
  if (rule.startDate && rule.endDate && rule.endDate < rule.startDate) return "End date is before the start date.";
  return "";
}

// ── Is it live right now? ─────────────────────────────────────────────────────

function inTimeWindow(from, to, hhmm) {
  if (!from || !to) return true;
  return from < to ? hhmm >= from && hhmm < to : hhmm >= from || hhmm < to;   // overnight 22:00–02:00
}

/** Is the rule switched on for online orders at this branch, right now (ignoring the cart)? */
function isLiveOnline(rule, { outletName = "", now = istNow() } = {}) {
  if (!rule || rule.isActive === false || rule.channels?.online !== true) return false;
  if (!["manual", "first_order"].includes(rule.triggerType || "manual")) return false;
  if (!(Number(rule.value) > 0)) return false;
  const scope = rule.outletScope || "All Outlets";
  if (scope !== "All Outlets" && scope !== outletName) return false;
  if (rule.startDate && now.ymd < rule.startDate) return false;
  if (rule.endDate && now.ymd > rule.endDate) return false;
  if (rule.days?.length && !rule.days.includes(now.day)) return false;
  return inTimeWindow(rule.fromTime, rule.toTime, now.hhmm);
}

/** When does today's window end? → "18:00" | null */
function endsAtToday(rule, now) {
  if (rule.toTime) return rule.toTime;
  if (rule.endDate && rule.endDate === now.ymd) return "23:59";
  return null;
}

/** Customer-facing one-liner: "15% off Snacks, Beverages · above ₹300 · up to ₹100" */
function describe(rule, catNames = {}) {
  const what = rule.discountType === "flat" ? `${money(rule.value)} off` : `${Number(rule.value)}% off`;
  const cats = (rule.categoryIds || []).map(id => catNames[id]).filter(Boolean);
  const parts = [cats.length ? `${what} ${cats.slice(0, 3).join(", ")}${cats.length > 3 ? "…" : ""}` : what];
  if (rule.minOrder > 0) parts.push(`above ${money(rule.minOrder)}`);
  if (rule.discountType !== "flat" && rule.maxDiscount > 0) parts.push(`up to ${money(rule.maxDiscount)}`);
  return parts.join(" · ");
}

/**
 * Offers to show on the menu banner.
 * @returns {[{ id, name, text, firstOrder, till: "6:00 pm"|null, endsAt: ISO|null }]}
 */
function liveOffers(rules, { outletName, catNames = {}, now = istNow(), date = new Date() } = {}) {
  return (rules || [])
    .filter(r => isLiveOnline(r, { outletName, now }))
    .map(r => {
      const end = endsAtToday(r, now);
      let endsAt = null;
      if (end) {
        const [eh, em] = end.split(":").map(Number);
        const [nh, nm] = now.hhmm.split(":").map(Number);
        let mins = eh * 60 + em - (nh * 60 + nm);
        if (mins <= 0) mins += 24 * 60;   // overnight window
        endsAt = new Date(date.getTime() + mins * 60000).toISOString();
      }
      return {
        id: r.id, name: r.name, text: describe(r, catNames),
        firstOrder: r.triggerType === "first_order",
        till: end && end !== "23:59" ? to12h(end) : end ? "midnight" : null,
        endsAt,
      };
    });
}

// ── Pricing ───────────────────────────────────────────────────────────────────

/** Saving from one rule for these lines ([{ categoryId, lineTotal }]). */
function savingFor(rule, lines) {
  const cats = rule.categoryIds || [];
  const base = round2(lines.reduce((s, l) => s + (!cats.length || cats.includes(l.categoryId) ? l.lineTotal : 0), 0));
  if (base <= 0) return 0;
  let amount = rule.discountType === "flat" ? Number(rule.value) : (base * Number(rule.value)) / 100;
  if (rule.discountType !== "flat" && rule.maxDiscount > 0) amount = Math.min(amount, rule.maxDiscount);
  return round2(Math.min(amount, base));
}

/**
 * Best offer for this cart.
 * @param {object} ctx — { outletName, now, firstOrder: true|false|null (null = not logged in), catNames }
 * @returns {{ applied: {id,name,amount}|null, next: {name,text,addMore}|null, loginFor: {name,text}|null }}
 */
function bestOffer(rules, lines, ctx = {}) {
  const now = ctx.now || istNow();
  const subtotal = round2(lines.reduce((s, l) => s + l.lineTotal, 0));
  let applied = null, loginFor = null;
  const waiting = [];   // live offers the cart hasn't reached the minimum for yet

  for (const r of rules || []) {
    if (!isLiveOnline(r, { outletName: ctx.outletName, now })) continue;
    const amount = savingFor(r, lines);
    if (!(amount > 0)) continue;
    if (r.triggerType === "first_order") {
      if (ctx.firstOrder === null || ctx.firstOrder === undefined) { loginFor = loginFor || { name: r.name, text: describe(r, ctx.catNames) }; continue; }
      if (!ctx.firstOrder) continue;
    }
    if (r.minOrder > 0 && subtotal < r.minOrder) {
      // Rough saving once the minimum is reached (whole-order % grows with the cart)
      const atMin = r.discountType === "flat" ? Number(r.value)
        : Math.min(r.maxDiscount > 0 ? r.maxDiscount : Infinity,
                   ((r.categoryIds?.length ? amount * 100 / Number(r.value) : r.minOrder) * Number(r.value)) / 100);
      waiting.push({ id: r.id, name: r.name, text: describe(r, ctx.catNames), addMore: round2(r.minOrder - subtotal), atMin });
      continue;
    }
    if (!applied || amount > applied.amount) applied = { id: r.id, name: r.name, amount };
  }
  // Nudge only towards an offer that beats what the customer already gets — the nearest one
  const next = waiting
    .filter(w => w.atMin > (applied?.amount || 0))
    .sort((a, b) => a.addMore - b.addMore)[0] || null;
  return { applied, next: next && { id: next.id, name: next.name, text: next.text, addMore: next.addMore }, loginFor };
}

module.exports = { cleanOnlineFields, validateRule, isLiveOnline, liveOffers, bestOffer, savingFor, describe, istNow, inTimeWindow };
