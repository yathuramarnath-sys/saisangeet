/**
 * store-chat.service.js
 * Customer messages Plato's WhatsApp number ("Hi") → we reply with that
 * restaurant's menu link, already logged in (no OTP), plus their last order.
 *
 * Which restaurant?
 *   1. The restaurant's "Order on WhatsApp" link pre-fills the message with its
 *      store name in brackets, e.g. "Hi! I'd like to order from Hotel Saisangeet (saisangeet2)".
 *   2. Otherwise a word in the message that is a store name ("hi saisangeet2").
 *   3. Otherwise the restaurant this number ordered from last.
 *   4. Otherwise we ask them to use the restaurant's link or QR code.
 *
 * Replies are free-form session messages (allowed for 24 h after the customer
 * writes), so no template approval is needed.
 */

const { env } = require("../../config/env");
const wa = require("../../services/whatsapp-cloud.service");
const { runWithTenant } = require("../../data/tenant-context");
const { getPublicStore } = require("./online-store.service");
const { issueLinkToken, normalizePhone } = require("./store-auth.service");
const { getSubdomain } = require("../billing/billing.service");
const { getStoreDomainForTenant } = require("../../db/store-domains.repository");
const { lastTenantForPhone } = require("../../db/store-customers.repository");
const { listOnlineOrdersForCustomer } = require("../online-orders/online-orders.repository");

const SKIP_WORDS = new Set(["hi", "hii", "hello", "hey", "order", "menu", "from", "like", "want", "please", "the", "and", "food"]);
const REPLY_GAP_MS = 20 * 1000;     // one reply per phone per 20 s
const lastReply = new Map();        // phone → ms

/** Text the customer typed / tapped, from any inbound message type. */
function inboundText(m) {
  return String(
    m.text?.body || m.button?.text ||
    m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || ""
  ).trim();
}

/** Candidate store names in the message, most specific first. */
function candidateSlugs(text) {
  const lower = text.toLowerCase();
  const out = [];
  const bracket = /\(([a-z0-9-]{2,40})\)/.exec(lower);
  if (bracket) out.push(bracket[1]);
  for (const w of lower.split(/[^a-z0-9-]+/)) {
    if (w.length >= 3 && !SKIP_WORDS.has(w) && !out.includes(w)) out.push(w);
  }
  return out.slice(0, 4);
}

async function storeBaseUrl(tenantId, slug) {
  const custom = await getStoreDomainForTenant(tenantId).catch(() => null);
  if (custom?.status === "active") return `https://${custom.domain}`;
  return `https://${slug}.${env.storeBaseDomain}`;
}

/** "2× Masala Dosa, 1× Filter Coffee" from the customer's latest order here. */
async function lastOrderSummary(tenantId, phone) {
  const [row] = await listOnlineOrdersForCustomer(tenantId, phone, 1).catch(() => []);
  const last = row?.order;
  if (!last) return "";
  const items = (last.items || []).filter(i => !i.isCharge).slice(0, 3);
  if (!items.length) return "";
  return items.map(i => `${i.quantity || i.qty || 1}× ${i.name}`).join(", ") + ((last.items || []).length > 3 ? "…" : "");
}

/**
 * @param {object} m          WhatsApp inbound message
 * @param {string} name       customer's WhatsApp profile name (may be empty)
 * @param {Function} resolveStoreTenant  ({ slug }) → { tenantId, slug, restaurantName } | null
 * @returns {Promise<{ replied: boolean, reason?: string }>}
 */
async function handleInbound(m, name, resolveStoreTenant) {
  let phone;
  try { phone = normalizePhone(m.from); } catch { return { replied: false, reason: "not an Indian mobile" }; }
  if (!["text", "button", "interactive"].includes(m.type)) return { replied: false, reason: `ignored ${m.type}` };

  const now = Date.now();
  if (now - (lastReply.get(phone) || 0) < REPLY_GAP_MS) return { replied: false, reason: "rate limited" };
  lastReply.set(phone, now);

  // Which restaurant?
  let found = null;
  for (const slug of candidateSlugs(inboundText(m))) {
    found = await resolveStoreTenant({ slug }).catch(() => null);
    if (found) break;
  }
  if (!found) {
    const tenantId = await lastTenantForPhone(phone).catch(() => null);
    if (tenantId) {
      const { subdomain, restaurantName } = await getSubdomain(tenantId).catch(() => ({}));
      if (subdomain) found = { tenantId, slug: subdomain, restaurantName };
    }
  }
  if (!found) {
    await wa.sendText(phone,
      "Hi! 👋 To order, please open your restaurant's WhatsApp order link or scan the QR code at the shop — " +
      "it brings you straight to their menu.");
    return { replied: true, reason: "restaurant unknown" };
  }

  const store = await runWithTenant(found.tenantId, () => getPublicStore(found.slug, found.restaurantName));
  if (!store || !store.branches.length) {
    await wa.sendText(phone, `Hi! ${found.restaurantName || "This restaurant"} isn't taking online orders right now. Please try again later.`);
    return { replied: true, reason: "store off" };
  }

  const base   = await storeBaseUrl(found.tenantId, found.slug);
  const single = store.branches.length === 1 ? `/${store.branches[0].slug}` : "";
  const url    = `${base}${single}?t=${issueLinkToken(phone)}`;

  const first  = String(name || "").trim().split(/\s+/)[0];
  const open   = store.branches.some(b => b.openNow);
  const last   = await lastOrderSummary(found.tenantId, phone);
  const lines  = [
    `Hi${first ? ` ${first}` : ""}! 👋 Order from *${store.name}* — no login code needed.`,
    open ? "" : `\n${store.branches[0].closedReason || "We're closed right now."}`,
    last ? `\nLast time you had: ${last}. Tap *Order again* on the menu.` : "",
  ].filter(Boolean).join("\n");

  const r = await wa.sendLinkButton(phone, {
    body: lines,
    buttonText: "View menu",
    url,
    footer: "Link works for 30 minutes",
  });
  if (!r.ok) console.warn(`[store-chat] reply to ${phone} failed: ${r.error}`);
  return { replied: r.ok, reason: r.ok ? "menu link" : r.error };
}

module.exports = { handleInbound, candidateSlugs };
