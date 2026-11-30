/**
 * domains.service.js
 * Provisions online-store hostnames on Vercel (+ Cloudflare DNS for our own zone).
 *
 *  <slug>.dinexpos.in   → Cloudflare CNAME (DNS only) → cname.vercel-dns.com
 *                         + added to the store-web Vercel project → SSL auto
 *  order.theirbrand.com → added to the store-web Vercel project; the restaurant
 *                         adds a CNAME at their DNS provider, then we verify
 *
 * Same per-domain approach Tezzu uses, so dinexpos.in stays on Cloudflare and
 * no wildcard / nameserver move is needed.
 *
 * When VERCEL_* / CLOUDFLARE_* env vars are missing, functions return
 * { configured: false } instead of throwing, so the settings page still works.
 */

const { env } = require("../../config/env");

const VERCEL_CNAME_TARGET = "cname.vercel-dns.com";
const VERCEL_APEX_IP      = "76.76.21.21";

function vercelConfigured()     { return !!(env.vercelToken && env.vercelStoreProject); }
function cloudflareConfigured() { return !!(env.cloudflareApiToken && env.cloudflareZoneId); }

// ── HTTP helpers ──────────────────────────────────────────────────────────────

async function vercel(method, path, body) {
  const team = env.vercelTeamId ? `${path.includes("?") ? "&" : "?"}teamId=${env.vercelTeamId}` : "";
  const res  = await fetch(`https://api.vercel.com${path}${team}`, {
    method,
    headers: { Authorization: `Bearer ${env.vercelToken}`, "Content-Type": "application/json" },
    body:    body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

async function cloudflare(method, path, body) {
  const res = await fetch(`https://api.cloudflare.com/client/v4/zones/${env.cloudflareZoneId}${path}`, {
    method,
    headers: { Authorization: `Bearer ${env.cloudflareApiToken}`, "Content-Type": "application/json" },
    body:    body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok && data.success !== false, data };
}

// ── Vercel project domains ────────────────────────────────────────────────────

const project = () => encodeURIComponent(env.vercelStoreProject);

/** Add hostname to the store-web project. Idempotent. */
async function addProjectDomain(hostname) {
  const r = await vercel("POST", `/v10/projects/${project()}/domains`, { name: hostname });
  if (r.ok) return r.data;
  // Already on this project → fine
  if (r.data?.error?.code === "domain_already_in_use" || r.status === 409) {
    const existing = await vercel("GET", `/v9/projects/${project()}/domains/${hostname}`);
    if (existing.ok) return existing.data;
  }
  throw new Error(r.data?.error?.message || `Vercel rejected ${hostname} (HTTP ${r.status})`);
}

async function removeProjectDomain(hostname) {
  await vercel("DELETE", `/v9/projects/${project()}/domains/${hostname}`).catch(() => {});
}

/**
 * Current state of a hostname: is the DNS pointing at Vercel, and is ownership verified?
 * @returns {{ active, misconfigured, verified, verification[] }}
 */
async function checkProjectDomain(hostname) {
  const [dom, cfg] = await Promise.all([
    vercel("GET", `/v9/projects/${project()}/domains/${hostname}`),
    vercel("GET", `/v6/domains/${hostname}/config`),
  ]);
  let verified = !!dom.data?.verified;
  if (dom.ok && !verified) {
    const v = await vercel("POST", `/v9/projects/${project()}/domains/${hostname}/verify`);
    verified = !!v.data?.verified;
  }
  const misconfigured = cfg.ok ? !!cfg.data?.misconfigured : true;
  return {
    active:        verified && !misconfigured,
    misconfigured,
    verified,
    verification:  dom.data?.verification || [],   // TXT records Vercel wants, if any
  };
}

// ── DNS instructions shown to the restaurant ──────────────────────────────────

/** Records the restaurant must add at their DNS provider for a custom domain. */
function dnsInstructions(hostname, verification = []) {
  const labels  = hostname.split(".");
  const isApex  = labels.length === 2;
  const records = isApex
    ? [{ type: "A",     name: "@",       value: VERCEL_APEX_IP }]
    : [{ type: "CNAME", name: labels[0], value: VERCEL_CNAME_TARGET }];
  for (const v of verification) {
    records.push({ type: v.type, name: v.domain, value: v.value });
  }
  return records;
}

// ── Plato subdomain (<slug>.dinexpos.in) ──────────────────────────────────────

/** Create the Cloudflare CNAME for <slug>.<base> if it does not exist yet. */
async function ensureCloudflareCname(hostname) {
  const found = await cloudflare("GET", `/dns_records?type=CNAME&name=${encodeURIComponent(hostname)}`);
  if (found.ok && found.data?.result?.length) return;
  const created = await cloudflare("POST", "/dns_records", {
    type: "CNAME", name: hostname, content: VERCEL_CNAME_TARGET, proxied: false, ttl: 1,
    comment: "Plato online store",
  });
  if (!created.ok) {
    throw new Error(created.data?.errors?.[0]?.message || `Cloudflare could not create ${hostname}`);
  }
}

/**
 * Make <slug>.dinexpos.in live: DNS record + Vercel project domain.
 * @returns {{ configured, hostname, active }}
 */
async function activatePlatoSubdomain(slug) {
  const hostname = `${slug}.${env.storeBaseDomain}`;
  if (!vercelConfigured() || !cloudflareConfigured()) {
    return { configured: false, hostname, active: false };
  }
  await ensureCloudflareCname(hostname);
  await addProjectDomain(hostname);
  const state = await checkProjectDomain(hostname);
  return { configured: true, hostname, active: state.active };
}

/**
 * Status of <slug>.dinexpos.in without changing anything.
 * @returns {{ configured, hostname, onProject, active }}
 */
async function checkPlatoSubdomain(slug) {
  const hostname = `${slug}.${env.storeBaseDomain}`;
  if (!vercelConfigured() || !cloudflareConfigured()) {
    return { configured: false, hostname, onProject: false, active: false };
  }
  const dom = await vercel("GET", `/v9/projects/${project()}/domains/${hostname}`);
  if (!dom.ok) return { configured: true, hostname, onProject: false, active: false };
  const state = await checkProjectDomain(hostname);
  return { configured: true, hostname, onProject: true, active: state.active };
}

/**
 * Start connecting a restaurant-owned domain.
 * @returns {{ configured, hostname, records[], active }}
 */
async function addCustomDomain(hostname) {
  if (!vercelConfigured()) {
    return { configured: false, hostname, records: dnsInstructions(hostname), active: false };
  }
  const added = await addProjectDomain(hostname);
  const state = await checkProjectDomain(hostname);
  return {
    configured: true,
    hostname,
    records: dnsInstructions(hostname, added.verification || state.verification),
    active:  state.active,
  };
}

async function verifyCustomDomain(hostname) {
  if (!vercelConfigured()) {
    return { configured: false, hostname, records: dnsInstructions(hostname), active: false };
  }
  const state = await checkProjectDomain(hostname);
  return { configured: true, hostname, records: dnsInstructions(hostname, state.verification), ...state };
}

/** Lower-case, strip protocol/path, validate it looks like a hostname. */
function normalizeHostname(input) {
  const host = String(input || "")
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/[/?#].*$/, "")
    .replace(/\.$/, "");
  const valid = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/.test(host);
  if (!valid) throw new Error("Enter a valid domain, e.g. order.yourrestaurant.com");
  if (host === env.storeBaseDomain || host.endsWith(`.${env.storeBaseDomain}`)) {
    throw new Error(`Use your own domain here — ${env.storeBaseDomain} addresses are set up automatically.`);
  }
  return host;
}

module.exports = {
  activatePlatoSubdomain,
  checkPlatoSubdomain,
  addCustomDomain,
  verifyCustomDomain,
  removeProjectDomain,
  normalizeHostname,
  dnsInstructions,
  vercelConfigured,
};
