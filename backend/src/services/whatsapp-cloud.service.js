/**
 * whatsapp-cloud.service.js
 * Plato's own WhatsApp number via the Meta WhatsApp Cloud API (no BSP).
 * Sends approved templates: the login OTP and online-store order updates.
 *
 * Env (Railway):
 *   META_WA_TOKEN         permanent System User token
 *   META_WA_PHONE_ID      phone number ID of Plato's number (not the number itself)
 *   META_WA_VERIFY_TOKEN  any secret string, also typed into Meta's webhook settings
 *   META_WA_APP_SECRET    app secret, to check X-Hub-Signature-256 on webhooks (optional)
 *   META_WA_GRAPH_VERSION Graph API version, e.g. v23.0
 *   META_WA_API_BASE      override for tests (default https://graph.facebook.com)
 *
 * Template names and bodies are documented in docs/WHATSAPP_TEMPLATES.md and must
 * be approved in WhatsApp Manager before they can be sent.
 */

const crypto = require("crypto");

const cfg = () => ({
  token:   process.env.META_WA_TOKEN || "",
  phoneId: process.env.META_WA_PHONE_ID || "",
  version: process.env.META_WA_GRAPH_VERSION || "v23.0",
  base:    process.env.META_WA_API_BASE || "https://graph.facebook.com",
});

function isConfigured() {
  const c = cfg();
  return !!(c.token && c.phoneId);
}

/** "919876543210" / "+91 98765 43210" → "919876543210" (E.164 without +). */
function toWaNumber(phone) {
  const d = String(phone || "").replace(/\D/g, "");
  return d.length === 10 ? `91${d}` : d;
}

/**
 * Send an approved template.
 * @param {string} to          customer phone
 * @param {string} name        template name
 * @param {string[]} body      values for {{1}}, {{2}}, … in the body
 * @param {object} [opts]      { lang = "en", buttons: [{ type: "url"|"copy_code", index, value }] }
 * @returns {Promise<{ ok: boolean, id?: string, error?: string }>}
 */
async function sendTemplate(to, name, body = [], opts = {}) {
  if (!isConfigured()) return { ok: false, error: "not_configured" };
  const c = cfg();
  const components = [];
  if (body.length) {
    components.push({ type: "body", parameters: body.map(v => ({ type: "text", text: String(v).slice(0, 1024) })) });
  }
  for (const b of opts.buttons || []) {
    components.push({
      type: "button",
      sub_type: b.type === "copy_code" ? "url" : b.type,   // authentication copy-code buttons use sub_type "url"
      index: String(b.index ?? 0),
      parameters: [{ type: "text", text: String(b.value) }],
    });
  }
  try {
    const res = await fetch(`${c.base}/${c.version}/${c.phoneId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: toWaNumber(to),
        type: "template",
        template: { name, language: { code: opts.lang || "en" }, components },
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const error = data?.error?.message || `HTTP ${res.status}`;
      console.warn(`[whatsapp] ${name} → ${toWaNumber(to)} failed: ${error}`);
      return { ok: false, error };
    }
    return { ok: true, id: data?.messages?.[0]?.id };
  } catch (err) {
    console.warn(`[whatsapp] ${name} network error: ${err.message}`);
    return { ok: false, error: err.message };
  }
}

/** Any message object (text / interactive) — only allowed within 24 h of the customer's last message. */
async function sendMessage(to, message) {
  if (!isConfigured()) return { ok: false, error: "not_configured" };
  const c = cfg();
  try {
    const res = await fetch(`${c.base}/${c.version}/${c.phoneId}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to: toWaNumber(to), ...message }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data?.error?.message || `HTTP ${res.status}` };
    return { ok: true, id: data?.messages?.[0]?.id };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/** Message with one link button ("View menu"); falls back to plain text with the link. */
async function sendLinkButton(to, { body, buttonText, url, footer }) {
  const r = await sendMessage(to, {
    type: "interactive",
    interactive: {
      type: "cta_url",
      body: { text: body.slice(0, 1024) },
      ...(footer ? { footer: { text: footer.slice(0, 60) } } : {}),
      action: { name: "cta_url", parameters: { display_text: buttonText.slice(0, 20), url } },
    },
  });
  if (r.ok) return r;
  return sendMessage(to, { type: "text", text: { body: `${body}\n\n${url}`, preview_url: true } });
}

function sendText(to, body) {
  return sendMessage(to, { type: "text", text: { body: body.slice(0, 4096) } });
}

/** Login code (authentication template with a copy-code button). */
function sendOtp(phone, code) {
  return sendTemplate(phone, "plato_login_code", [code], { buttons: [{ type: "copy_code", index: 0, value: code }] });
}

/** Webhook handshake: Meta calls GET with hub.mode / hub.verify_token / hub.challenge. */
function verifyWebhook(query) {
  const token = process.env.META_WA_VERIFY_TOKEN || "";
  return token && query["hub.mode"] === "subscribe" && query["hub.verify_token"] === token
    ? String(query["hub.challenge"] || "")
    : null;
}

/** X-Hub-Signature-256 check over the raw body (skipped when no app secret is set). */
function verifySignature(rawBody, header) {
  const secret = process.env.META_WA_APP_SECRET || "";
  if (!secret) return true;
  const expected = "sha256=" + crypto.createHmac("sha256", secret).update(rawBody || Buffer.from("")).digest("hex");
  const a = Buffer.from(String(header || "")), b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

module.exports = { isConfigured, sendTemplate, sendOtp, sendMessage, sendLinkButton, sendText, verifyWebhook, verifySignature, toWaNumber };
