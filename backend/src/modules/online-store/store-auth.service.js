/**
 * store-auth.service.js
 * Customer login for the online store — phone + OTP → customer token.
 *
 * - OTPs are held in memory (5 min TTL, single API instance) and stored hashed.
 * - Per phone: max 3 sends per 10 min, max 5 wrong attempts per code.
 * - Delivery: SMS via Fast2SMS OTP route today; WhatsApp (Meta) in Phase 3.
 * - Dev / SMS not configured outside production → code is logged and returned
 *   as `devCode` so the store can be tested end to end.
 *
 * The customer token is a JWT with scope "store" and NO tenantId, so the
 * authenticate middleware rejects it for every owner/POS API.
 */

const crypto = require("crypto");
const jwt    = require("jsonwebtoken");
const { env } = require("../../config/env");
const { sendOtpSMS } = require("../../services/sms.service");
const whatsapp = require("../../services/whatsapp-cloud.service");

const OTP_TTL_MS      = 5 * 60 * 1000;
const SEND_WINDOW_MS  = 10 * 60 * 1000;
const MAX_SENDS       = 3;
const MAX_ATTEMPTS    = 5;
const TOKEN_TTL       = "30d";

// Map<phone, { hash, expiresAt, attempts, sends: number[] }>
const otps = new Map();

function hashCode(phone, code) {
  return crypto.createHmac("sha256", env.jwtSecret).update(`${phone}:${code}`).digest("hex");
}

/** "+91 98765-43210" → "919876543210"; only Indian mobiles for now. */
function normalizePhone(input) {
  const digits = String(input || "").replace(/\D/g, "");
  const ten    = digits.length === 12 && digits.startsWith("91") ? digits.slice(2)
               : digits.length === 11 && digits.startsWith("0")  ? digits.slice(1)
               : digits;
  if (!/^[6-9]\d{9}$/.test(ten)) throw new Error("Enter a valid 10-digit mobile number.");
  return `91${ten}`;
}

async function sendOtp(rawPhone) {
  const phone = normalizePhone(rawPhone);
  const now   = Date.now();
  const entry = otps.get(phone) || { sends: [] };
  entry.sends = entry.sends.filter(t => now - t < SEND_WINDOW_MS);
  if (entry.sends.length >= MAX_SENDS) {
    throw new Error("Too many OTP requests. Please try again in a few minutes.");
  }

  const code = String(crypto.randomInt(100000, 1000000));
  otps.set(phone, {
    hash:      hashCode(phone, code),
    expiresAt: now + OTP_TTL_MS,
    attempts:  0,
    sends:     [...entry.sends, now],
  });

  // WhatsApp first (Plato's number via Meta), then SMS if a vendor is set up
  if (whatsapp.isConfigured()) {
    const wa = await whatsapp.sendOtp(phone, code);
    if (wa.ok) return { phone, channel: "whatsapp" };
  }
  const result = await sendOtpSMS(phone, code);
  if (result.ok && !result.skipped) return { phone, channel: "sms" };

  if (env.nodeEnv !== "production") {
    console.log(`[store-auth] DEV OTP for ${phone}: ${code}`);
    return { phone, channel: "dev", devCode: code };
  }
  otps.delete(phone);
  throw new Error("Could not send OTP right now. Please try again.");
}

/** @returns {{ token, phone }} */
function verifyOtp(rawPhone, code) {
  const phone = normalizePhone(rawPhone);
  const entry = otps.get(phone);
  if (!entry || !entry.hash || Date.now() > entry.expiresAt) {
    throw new Error("OTP expired. Please request a new one.");
  }
  if (entry.attempts >= MAX_ATTEMPTS) {
    throw new Error("Too many wrong attempts. Please request a new OTP.");
  }

  const given = Buffer.from(hashCode(phone, String(code || "").trim()));
  const want  = Buffer.from(entry.hash);
  if (!crypto.timingSafeEqual(given, want)) {
    entry.attempts += 1;
    throw new Error("Wrong OTP. Please check and try again.");
  }

  // Keep send history for rate limiting, drop the used code
  otps.set(phone, { sends: entry.sends });
  const token = jwt.sign({ scope: "store", phone }, env.jwtSecret, { expiresIn: TOKEN_TTL });
  return { token, phone };
}

// ── WhatsApp magic link ──────────────────────────────────────────────────────
// A customer who messages us on WhatsApp has already proved they own the number,
// so the menu link we send back logs them in without an OTP. The link token is
// short-lived and works once; it is exchanged for the normal customer token.

const LINK_TTL_SEC = 30 * 60;
const usedLinks = new Map();   // jti → expiry (ms)

function issueLinkToken(phone) {
  const jti = crypto.randomBytes(9).toString("base64url");
  return jwt.sign({ scope: "store-link", phone: normalizePhone(phone), jti }, env.jwtSecret, { expiresIn: LINK_TTL_SEC });
}

function redeemLinkToken(linkToken) {
  let payload;
  try {
    payload = jwt.verify(String(linkToken || ""), env.jwtSecret);
  } catch {
    throw new Error("This link has expired. Send “Hi” on WhatsApp again for a fresh one.");
  }
  if (payload.scope !== "store-link" || !payload.phone || !payload.jti) throw new Error("Invalid link.");
  const now = Date.now();
  for (const [k, exp] of usedLinks) if (exp < now) usedLinks.delete(k);
  if (usedLinks.has(payload.jti)) throw new Error("This link was already used. Send “Hi” on WhatsApp again for a fresh one.");
  usedLinks.set(payload.jti, payload.exp * 1000);
  const token = jwt.sign({ scope: "store", phone: payload.phone }, env.jwtSecret, { expiresIn: TOKEN_TTL });
  return { token, phone: payload.phone };
}


// ── "Continue with WhatsApp" login ──────────────────────────────────────────
// No template needed: the CUSTOMER sends us a message, so WhatsApp itself proves
// they own the number. The store page gets a short code + a secret poll key,
// opens WhatsApp with "… Code PL12345" pre-filled, and polls until our webhook
// sees that code arrive from a phone. Only the browser that started it (holds the
// poll key) can pick up the login.

const WA_LOGIN_TTL_MS = 10 * 60 * 1000;
const waLogins = new Map();   // code → { pollKey, expiresAt, phone, ctx }

function sweepWaLogins(now = Date.now()) {
  for (const [k, v] of waLogins) if (v.expiresAt < now) waLogins.delete(k);
}

/** @param ctx { tenantId, storeName, slug, branch, returnUrl } (server-computed) */
function startWhatsAppLogin(ctx) {
  if (!env.platoWhatsAppNumber) throw new Error("WhatsApp login is not available right now.");
  sweepWaLogins();
  if (waLogins.size > 20000) throw new Error("Too many logins right now. Please try again in a minute.");
  let code;
  do { code = `PL${crypto.randomInt(100000, 1000000)}`; } while (waLogins.has(code));
  const pollKey = crypto.randomBytes(18).toString("base64url");
  waLogins.set(code, { pollKey, expiresAt: Date.now() + WA_LOGIN_TTL_MS, phone: null, ctx });
  const where = ctx.branch ? `${ctx.slug}/${ctx.branch}` : ctx.slug;
  const text  = `Hi! Log me in to order from ${ctx.storeName}. Code ${code} (${where})`;
  return {
    code, pollKey,
    waLink: `https://wa.me/${env.platoWhatsAppNumber}?text=${encodeURIComponent(text)}`,
    expiresInSec: WA_LOGIN_TTL_MS / 1000,
  };
}

/** Webhook: a message containing a login code arrived from `phone`. → ctx or null */
const waMisses = new Map();   // phone → { count, until } — stops code guessing
function confirmWhatsAppLogin(text, phone) {
  const m = /\bPL(\d{6})\b/i.exec(String(text || ""));
  if (!m) return null;
  const who = normalizePhone(phone);
  const miss = waMisses.get(who);
  if (miss && miss.until > Date.now() && miss.count >= 5) return { blocked: true };
  const entry = waLogins.get(`PL${m[1]}`);
  if (!entry || entry.expiresAt < Date.now()) {
    const cur = miss && miss.until > Date.now() ? miss : { count: 0, until: Date.now() + WA_LOGIN_TTL_MS };
    cur.count += 1;
    waMisses.set(who, cur);
    if (waMisses.size > 50000) waMisses.clear();
    return { expired: true };
  }
  if (entry.phone && entry.phone !== normalizePhone(phone)) return null;   // already claimed by another number
  entry.phone = normalizePhone(phone);
  return { ctx: entry.ctx, phone: entry.phone };
}

/** Store page polls. → { status: "waiting" } | { status: "done", token, phone } */
function pollWhatsAppLogin(code, pollKey) {
  const entry = waLogins.get(String(code || ""));
  if (!entry || entry.expiresAt < Date.now()) throw new Error("Login timed out. Tap Continue with WhatsApp again.");
  const a = Buffer.from(String(pollKey || "")), b = Buffer.from(entry.pollKey);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new Error("Invalid login.");
  if (!entry.phone) return { status: "waiting" };
  waLogins.delete(String(code));
  const token = jwt.sign({ scope: "store", phone: entry.phone }, env.jwtSecret, { expiresIn: TOKEN_TTL });
  return { status: "done", token, phone: entry.phone };
}

/** Phone from an optional customer token (quote: first-order offer). Never throws. */
function customerPhoneFrom(req) {
  const header = req.headers.authorization || "";
  if (!header.startsWith("Bearer ")) return null;
  try {
    const payload = jwt.verify(header.slice(7).trim(), env.jwtSecret);
    return payload.scope === "store" && payload.phone && !payload.tenantId ? payload.phone : null;
  } catch {
    return null;
  }
}

/** Express middleware: requires a valid customer token → req.customer = { phone } */
function requireCustomer(req, res, next) {
  const header = req.headers.authorization || "";
  const token  = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  try {
    const payload = jwt.verify(token, env.jwtSecret);
    if (payload.scope !== "store" || !payload.phone || payload.tenantId) throw new Error("bad scope");
    req.customer = { phone: payload.phone };
    return next();
  } catch {
    return res.status(401).json({ message: "Please log in with your phone number." });
  }
}

module.exports = {
  customerPhoneFrom,
  sendOtp, verifyOtp, requireCustomer, normalizePhone, issueLinkToken, redeemLinkToken,
  startWhatsAppLogin, confirmWhatsAppLogin, pollWhatsAppLogin,
};
