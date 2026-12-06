/**
 * OnlineStorePage — customer ordering store (<slug>.dinexpos.in or own domain)
 *
 * Sections:
 *   1. Master switch — accept online orders
 *   2. Store link — Plato subdomain name + optional custom domain (DNS steps, verify)
 *   3. WhatsApp — Plato number (default) / restaurant's own number (Embedded Signup, coming)
 *   4. Branches — per-outlet link, hours, pickup / delivery, min order, payments, QR
 *
 * Orders from the store land in the POS Online Orders panel as platform "Store".
 */

import { useEffect, useRef, useState } from "react";
import bwipjs from "bwip-js";
import {
  fetchOnlineStore,
  saveOnlineStore,
  saveStoreSlug,
  activateStoreSubdomain,
  connectCustomDomain,
  verifyCustomDomain,
  removeCustomDomain,
  resolveShopLocation,
  uploadStoreImage,
  removeStoreImage,
  API_BASE_URL,
} from "./online-store.service";

// ─── small helpers ────────────────────────────────────────────────────────────

// Mirrors backend slugify so the branch link updates while typing
function toSlug(text) {
  return String(text || "").toLowerCase().trim()
    .replace(/[^a-z0-9\s-]/g, "").replace(/\s+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
}

function Toggle({ checked, onChange, label, hint }) {
  return (
    <label className="os-toggle">
      <input type="checkbox" checked={!!checked} onChange={e => onChange(e.target.checked)} />
      <span className="os-toggle-track"><span className="os-toggle-thumb" /></span>
      <span className="os-toggle-text">
        <strong>{label}</strong>
        {hint && <small>{hint}</small>}
      </span>
    </label>
  );
}

function NumberField({ label, value, onChange, prefix, suffix, min = 0 }) {
  return (
    <label className="os-field">
      <span>{label}</span>
      <div className="os-input-wrap">
        {prefix && <em>{prefix}</em>}
        <input type="number" min={min} value={value ?? 0} onChange={e => onChange(Number(e.target.value))} />
        {suffix && <em>{suffix}</em>}
      </div>
    </label>
  );
}

/** Just the Copy button (for places that already show the link). */
function CopyButton({ text, label = "Copy link" }) {
  const [copied, setCopied] = useState(false);
  if (!text) return null;
  return (
    <button type="button" className="primary-btn" onClick={async () => {
      try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch (_) { /* blocked */ }
    }}>{copied ? "Copied ✓" : label}</button>
  );
}

function CopyLink({ url }) {
  const [copied, setCopied] = useState(false);
  if (!url) return null;
  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch (_) { /* clipboard blocked */ }
  }
  return (
    <div className="os-link-row">
      <code>{url}</code>
      <button type="button" className="ghost-btn" onClick={copy}>{copied ? "Copied ✓" : "Copy"}</button>
      <a className="ghost-btn" href={url} target="_blank" rel="noreferrer">Open</a>
    </div>
  );
}

function QrDownload({ url, fileName }) {
  const canvasRef = useRef(null);
  useEffect(() => {
    if (!url || !canvasRef.current) return;
    try {
      bwipjs.toCanvas(canvasRef.current, { bcid: "qrcode", text: url, scale: 4, padding: 2 });
    } catch (_) { /* invalid text */ }
  }, [url]);
  if (!url) return null;
  function download() {
    const a = document.createElement("a");
    a.href = canvasRef.current.toDataURL("image/png");
    a.download = `${fileName || "store"}-qr.png`;
    a.click();
  }
  return (
    <div className="os-qr">
      <canvas ref={canvasRef} />
      <button type="button" className="ghost-btn" onClick={download}>Download QR</button>
    </div>
  );
}

// ─── Store link + custom domain ───────────────────────────────────────────────

/** Is <slug>.dinexpos.in actually reachable? Offers a retry when it isn't. */
function PlatoLinkStatus({ link, busy, onSetUp }) {
  if (!link || link.configured === false) return null;
  if (link.active) return <p className="os-link-status ok">✅ Link is live</p>;
  return (
    <div className="os-link-status pending">
      <span>
        {link.error
          ? `⚠️ Link not set up yet: ${link.error}`
          : link.onProject
            ? "⏳ Setting up your link — usually ready within a few minutes."
            : "⚠️ Link not set up yet."}
      </span>
      <button type="button" className="ghost-btn" disabled={busy} onClick={onSetUp}>
        {busy ? "Setting up…" : link.onProject ? "Check again" : "Set up link"}
      </button>
    </div>
  );
}

function StoreLinkCard({ overview, onOverview, setError }) {
  const [slug, setSlug]       = useState(overview.slug || "");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy]       = useState("");

  useEffect(() => { setSlug(overview.slug || ""); }, [overview.slug]);

  async function run(kind, fn) {
    setBusy(kind);
    setError("");
    try {
      onOverview(await fn());
      if (kind === "slug") setEditing(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  const url = overview.storeUrl;
  return (
    <section id="os-link" className="os-card">
      <div className="os-link-grid">
        <div>
          <h3 className="os-h">Your store link</h3>
          <p className="os-muted">Share it on WhatsApp status, Instagram bio and Google. Customers pick a branch and order.</p>
          {url && (
            <div className="os-bigurl">
              <a href={url} target="_blank" rel="noreferrer">{url.replace(/^https:\/\//, "")}</a>
            </div>
          )}
          <div className="os-actions">
            <CopyButton text={url} />
            {url && <a className="ghost-btn" href={url} target="_blank" rel="noreferrer">Open ↗</a>}
            {!editing && (
              <button type="button" className="os-link-btn" onClick={() => setEditing(true)}>Change link name</button>
            )}
          </div>
          {editing && (
            <div className="os-slug-edit">
              <div className="os-input-wrap">
                <input value={slug} onChange={e => setSlug(e.target.value)} placeholder="yourrestaurant" autoFocus />
                <em>.dinexpos.in</em>
              </div>
              <small className="os-hint">Letters, numbers and hyphens. Old links and printed QR codes stop working.</small>
              <div className="os-actions">
                <button type="button" className="primary-btn"
                  disabled={!slug || slug === overview.slug || busy === "slug"}
                  onClick={() => run("slug", () => saveStoreSlug(slug))}>
                  {busy === "slug" ? "Saving…" : "Save link name"}
                </button>
                <button type="button" className="ghost-btn" onClick={() => { setSlug(overview.slug || ""); setEditing(false); }}>Cancel</button>
              </div>
            </div>
          )}
          <PlatoLinkStatus
            link={overview.platoLink}
            busy={busy === "activate"}
            onSetUp={() => run("activate", async () => (await activateStoreSubdomain()).overview)}
          />
        </div>
        <div className="os-qr-box">
          <QrDownload url={url} fileName={overview.slug} />
          <small className="os-muted">Print for your counter, tables and parcels.</small>
        </div>
      </div>
    </section>
  );
}

// ─── Google & Instagram "Order online" buttons ───────────────────────────────

/** Where to paste the store link so customers who find the restaurant on Google Maps / Instagram order here. */
function GetFoundCard({ url }) {
  if (!url) return null;
  return (
    <section className="os-card">
      <h3>Get orders from Google &amp; Instagram</h3>
      <p className="os-muted">
        Paste your store link in these places — customers who find you on Google Maps or Instagram then order
        directly from you, with no commission.
      </p>
      <div className="os-link-row">
        <code>{url}</code>
        <CopyButton text={url} />
      </div>
      <div className="os-getfound">
        <div>
          <h4>📍 Google (Search &amp; Maps)</h4>
          <ol>
            <li>Open <a href="https://business.google.com" target="_blank" rel="noreferrer">business.google.com</a> with the Google account that manages your restaurant (or search your restaurant name on Google and tap <em>Edit profile</em>).</li>
            <li>Go to <strong>Edit profile → Contact</strong> (some profiles show it under <strong>Food ordering</strong> or <strong>Order ahead links</strong>).</li>
            <li>Tap <strong>Add link</strong>, paste the link above, choose <strong>Pickup &amp; delivery</strong>, and save.</li>
            <li>Also paste it as your <strong>Menu link</strong>. Google checks new links — the <em>Order online</em> button can take a few days to appear.</li>
          </ol>
        </div>
        <div>
          <h4>📸 Instagram</h4>
          <ol>
            <li>Use a Business or Creator account. Open your profile → <strong>Edit profile</strong>.</li>
            <li>Tap <strong>Action buttons → Order food</strong> (or <strong>Add action button</strong>).</li>
            <li>Choose <strong>Add link</strong> / your own website, paste the link above and save.</li>
            <li>Also put the link in your <strong>bio</strong>, and add a <em>Link</em> sticker to stories with today's specials.</li>
          </ol>
        </div>
      </div>
      <p className="os-hint">Menu names in Google and Instagram change from time to time — if you can't find an option, look for "order", "menu" or "website".</p>
    </section>
  );
}

// ─── Own domain: 3 clear steps ────────────────────────────────────────────────

/** "https://Order.MyHotel.com/menu" → "order.myhotel.com" (same rules as the server). */
function cleanDomain(input) {
  return String(input || "").trim().toLowerCase()
    .replace(/^https?:\/\//, "").replace(/^www\.(?=[^.]+\.[^.]+$)/, "")
    .replace(/[/?#].*$/, "").replace(/\.$/, "");
}
const DOMAIN_RE = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;
// yourrestaurant.com / yourrestaurant.co.in → main address (no sub-name in front)
function isMainAddress(host) {
  const parts = host.split(".");
  const twoPartTld = /^(co|net|org|gen|firm|ind)\.in$|^co\.uk$|^com\.au$/.test(parts.slice(-2).join("."));
  return parts.length === (twoPartTld ? 3 : 2);
}

// Defined outside DomainCard so typing doesn't re-create the input (it used to lose focus every key)
function DomainStep({ n, step, title, children }) {
  return (
    <li className={`os-step${step > n ? " done" : step === n ? " current" : ""}`}>
      <span className="os-step-n">{step > n ? "✓" : n}</span>
      <div><strong>{title}</strong>{step === n && children}</div>
    </li>
  );
}

function DomainHelp() {
  return (
    <details className="os-domain-help">
      <summary>How does this work? (read first)</summary>
      <ol>
        <li><strong>You need a domain you already own</strong> — bought from GoDaddy, Hostinger, BigRock, Namecheap, Cloudflare, etc.
          No domain? Skip this — your free dinexpos.in link above works everywhere.</li>
        <li><strong>Use a sub-address, like <code>order.yourrestaurant.com</code>.</strong> Your main website
          (<code>yourrestaurant.com</code>) keeps working as it is. Connecting the main address itself replaces whatever website is on it today.</li>
        <li><strong>Type it below</strong> → Plato shows <em>one record</em> to add → add it in your domain provider's
          <em> DNS settings</em> (whoever made your website can do this in 2 minutes) → tap <em>Check now</em>.</li>
        <li>It usually goes live in 10–30 minutes (sometimes a few hours), with a free https padlock. Your dinexpos.in link keeps working too.</li>
      </ol>
    </details>
  );
}

function DomainCard({ overview, onOverview, setError }) {
  const [domain, setDomain] = useState("");
  const [busy, setBusy]     = useState("");
  const custom = overview.customDomain;

  async function run(kind, fn) {
    setBusy(kind);
    setError("");
    try { onOverview(await fn()); } catch (err) { setError(err.message); } finally { setBusy(""); }
  }

  const host   = cleanDomain(domain);
  const valid  = DOMAIN_RE.test(host) && !host.endsWith("dinexpos.in");
  const isMain = valid && isMainAddress(host);
  const step   = !custom ? 1 : custom.status === "active" ? 3 : 2;

  const forWebPerson = custom && [
    `Please add this DNS record for ${custom.domain} (our online ordering store):`,
    ...custom.records.map(r => `${r.type}  ·  Name/Host: ${r.name}  ·  Value/Points to: ${r.value}`),
    "Leave other records as they are. Thanks!",
  ].join("\n");

  return (
    <section className="os-card">
      <div className="os-card-head">
        <h3>🌐 Use your own website address <span className="os-tag">Optional</span></h3>
        <p>Customers see your brand, e.g. <code>order.yourrestaurant.com</code>, instead of the dinexpos.in link.</p>
      </div>

      {custom?.status === "active" ? (
        <div className="os-domain-live">
          <div>
            <code>{custom.domain}</code>
            <span className="os-pill ok">Active</span><span className="os-pill ok">SSL active</span>
            <p>Your own address is live and serving your store.</p>
          </div>
          <button type="button" className="os-link-btn danger" disabled={busy === "remove"}
            onClick={() => window.confirm(`Disconnect ${custom.domain}? Customers will need the dinexpos.in link again.`) && run("remove", removeCustomDomain)}>
            Remove
          </button>
        </div>
      ) : (
        <>
          <DomainHelp />
          <ol className="os-steps">
            <DomainStep n={1} step={step} title="Type the address you want">
              <form className="os-inline" onSubmit={e => { e.preventDefault(); if (valid) run("domain", () => connectCustomDomain(host)); }}>
                <input className="os-text" type="text" inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false}
                  value={domain} onChange={e => setDomain(e.target.value)} placeholder="order.yourrestaurant.com" />
                <button type="submit" className="primary-btn" disabled={!valid || busy === "domain"}>
                  {busy === "domain" ? "Connecting…" : "Continue"}
                </button>
              </form>
              {domain && !valid && <small className="os-err-text">Type only the address, e.g. order.yourrestaurant.com (no spaces).</small>}
              {isMain && (
                <p className="os-warn">
                  <strong>{host}</strong> is your main address — any website on it now will be replaced by the ordering store.{" "}
                  <button type="button" className="os-link-btn" onClick={() => setDomain(`order.${host}`)}>Use order.{host} instead</button>
                </p>
              )}
              {valid && !isMain && <small className="os-hint">You'll connect <strong>{host}</strong>. Your main website stays as it is.</small>}
            </DomainStep>
            <DomainStep n={2} step={step} title="Add this record where you bought the domain">
              {custom && (
                <>
                  <p className="os-muted">
                    Log in to GoDaddy / Hostinger / BigRock / Cloudflare → <strong>DNS</strong> or <strong>Manage DNS</strong> →
                    <strong> Add record</strong>, copy exactly:
                  </p>
                  <table className="os-dns">
                    <thead><tr><th>Type</th><th>Name / Host</th><th>Value / Points to</th></tr></thead>
                    <tbody>
                      {custom.records.map((r, i) => (
                        <tr key={i}><td>{r.type}</td><td><code>{r.name}</code></td><td><code>{r.value}</code></td></tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="os-hint">
                    If a record with the same name already exists, edit it instead of adding a second one. Changes usually show in 10–30 minutes (up to a few hours).
                  </p>
                  <div className="os-actions">
                    <button type="button" className="primary-btn" disabled={busy === "verify"}
                      onClick={() => run("verify", verifyCustomDomain)}>
                      {busy === "verify" ? "Checking…" : "I've added it — check now"}
                    </button>
                    <CopyButton text={forWebPerson} label="Copy steps for my web person" />
                    <button type="button" className="os-link-btn" disabled={busy === "remove"}
                      onClick={() => run("remove", removeCustomDomain)}>Use a different address</button>
                  </div>
                  {custom.checkedAt && (
                    <p className="os-hint">Last checked {new Date(custom.checkedAt).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" })} — not live yet. Check again in a few minutes.</p>
                  )}
                </>
              )}
            </DomainStep>
            <DomainStep n={3} step={step} title="Live with a free SSL certificate (https)" />
          </ol>
        </>
      )}
    </section>
  );
}

// ─── WhatsApp ─────────────────────────────────────────────────────────────────

function WhatsAppCard({ mode, onChange, orderLink, slug }) {
  return (
    <section className="os-card">
      <div className="os-card-head">
        <h3>💬 WhatsApp messages</h3>
        <p>Login OTP and order updates (accepted, ready, out for delivery) are sent on WhatsApp.</p>
      </div>
      <div className="os-choice-grid">
        <label className={`os-choice${mode === "plato" ? " selected" : ""}`}>
          <input type="radio" checked={mode === "plato"} onChange={() => onChange("plato")} />
          <strong>Plato's WhatsApp number</strong>
          <small>Works instantly — no setup. Messages show your restaurant name. Included in your plan.</small>
        </label>
        <label className="os-choice disabled">
          <input type="radio" disabled />
          <strong>Your own WhatsApp number <span className="os-tag">Coming soon</span></strong>
          <small>
            Connect your restaurant's number in 10 minutes with our team's help. Keeps working on the
            WhatsApp Business app too.
          </small>
        </label>
      </div>

      {orderLink && (
        <div className="os-wa-order">
          <h4>Order on WhatsApp</h4>
          <p className="os-muted">
            Customers tap this link (or scan the QR) → WhatsApp opens with “Hi” ready to send → they get your
            menu link straight back, already logged in. No login code. Put it in your WhatsApp status,
            Instagram bio and on the counter.
          </p>
          <CopyLink url={orderLink} />
          <QrDownload url={orderLink} fileName={`${slug || "store"}-whatsapp`} />
        </div>
      )}
    </section>
  );
}

// ─── Shop location (Google Maps pin) ─────────────────────────────────────────

function ShopLocation({ location, onChange }) {
  const [input, setInput] = useState("");
  const [busy, setBusy]   = useState("");
  const [error, setError] = useState("");

  async function fromLink() {
    setBusy("link"); setError("");
    try {
      onChange(await resolveShopLocation(input));
      setInput("");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  function fromDevice() {
    if (!navigator.geolocation) return setError("This browser can't share location — paste a Google Maps link instead.");
    setBusy("gps"); setError("");
    navigator.geolocation.getCurrentPosition(
      pos => { onChange({ lat: +pos.coords.latitude.toFixed(6), lng: +pos.coords.longitude.toFixed(6) }); setBusy(""); },
      ()  => { setError("Location permission denied — paste a Google Maps link instead."); setBusy(""); },
      { enableHighAccuracy: true, timeout: 15000 }
    );
  }

  const mapsUrl = location && `https://www.google.com/maps?q=${location.lat},${location.lng}`;

  return (
    <div className="os-location">
      <span className="os-location-title">Shop location on Google Maps</span>
      {location ? (
        <div className="os-location-set">
          <span>📍 {location.lat}, {location.lng}</span>
          <a href={mapsUrl} target="_blank" rel="noreferrer">Check on Google Maps</a>
          <button type="button" className="os-link-btn" onClick={() => onChange(null)}>Change</button>
        </div>
      ) : (
        <>
          <div className="os-inline">
            <input
              className="os-text"
              value={input}
              onChange={e => setInput(e.target.value)}
              placeholder="Paste Google Maps link of your shop (Share → Copy link)"
            />
            <button type="button" className="primary-btn" disabled={!input.trim() || busy === "link"} onClick={fromLink}>
              {busy === "link" ? "Finding…" : "Set"}
            </button>
          </div>
          <button type="button" className="os-link-btn" disabled={busy === "gps"} onClick={fromDevice}>
            {busy === "gps" ? "Getting location…" : "📡 I'm at the shop — use my current location"}
          </button>
        </>
      )}
      {error && <small className="os-loc-error">{error}</small>}
      <small className="os-hint">Customers get "Get directions" for pickup. Delivery distance is measured from here.</small>
    </div>
  );
}

// ─── Get your store live: auto-ticking checklist ─────────────────────────────

const STEP_ACTION = {
  branch: "Choose branch", menu: "Open menu", details: "Add details",
  look: "Add logo", link: "Check link", on: "Go live",
};

function SetupSteps({ steps, onGo }) {
  if (!steps?.length) return null;
  const done = steps.filter(x => x.done).length;
  if (done === steps.length) return null;   // all set — get out of the way
  const next = steps.find(x => !x.done);
  return (
    <section className="os-card os-setup">
      <div className="os-steps-head">
        <div>
          <h3>Finish setting up your store</h3>
          <p>Next: <strong>{next.title}</strong></p>
        </div>
        <div className="os-steps-count"><b>{done}</b>/{steps.length}</div>
      </div>
      <div className="os-progress"><span style={{ width: `${(done / steps.length) * 100}%` }} /></div>
      <ol className="os-steps-list">
        {steps.map((step, i) => (
          <li key={step.id} className={step.done ? "done" : step === next ? "next" : ""}>
            <span className="os-step-dot">{step.done ? "✓" : i + 1}</span>
            <div className="os-step-text">
              <strong>{step.title}</strong>
              <small>{step.hint}</small>
            </div>
            {!step.done && (
              <button type="button" className={step === next ? "primary-btn os-step-btn" : "ghost-btn os-step-btn"}
                onClick={() => onGo(step.target, step.id)}>{STEP_ACTION[step.id] || "Fix"}</button>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

// ─── Branding: logo, banner, description ─────────────────────────────────────

/** Resize an image file in the browser → JPEG data URL (keeps uploads small). */
function resizeImage(file, maxW, maxH) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale  = Math.min(1, maxW / img.width, maxH / img.height);
      const canvas = document.createElement("canvas");
      canvas.width  = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(img.src);
      resolve(canvas.toDataURL("image/jpeg", 0.85));
    };
    img.onerror = () => reject(new Error("That file isn't an image we can read."));
    img.src = URL.createObjectURL(file);
  });
}

const IMAGE_SIZES = { logo: [512, 512], banner: [1600, 600] };


// ─── Opening hours per day ────────────────────────────────────────────────────

const DAY_LABELS = [["mon", "Mon"], ["tue", "Tue"], ["wed", "Wed"], ["thu", "Thu"], ["fri", "Fri"], ["sat", "Sat"], ["sun", "Sun"]];

function DayHours({ s, onChange }) {
  const [custom, setCustom] = useState(() => DAY_LABELS.some(([d]) => {
    const o = s.days?.[d];
    return o && (o.closed || o.open || o.close);
  }));
  const setDay = (day, patch) => onChange({ ...s.days, [day]: { ...(s.days?.[day] || {}), ...patch } });

  return (
    <div className="os-days">
      <div className="os-days-head">
        <span>Different hours on some days?</span>
        <button type="button" className="os-link-btn" onClick={() => {
          if (custom) {
            onChange(Object.fromEntries(DAY_LABELS.map(([d]) => [d, { closed: false, open: null, close: null }])));
          }
          setCustom(!custom);
        }}>
          {custom ? "Use the same hours every day" : "Set hours per day"}
        </button>
      </div>
      {custom && DAY_LABELS.map(([day, label]) => {
        const o = s.days?.[day] || {};
        return (
          <div key={day} className={`os-day${o.closed ? " closed" : ""}`}>
            <label className="os-day-name">
              <input type="checkbox" checked={!o.closed} onChange={e => setDay(day, { closed: !e.target.checked })} />
              {label}
            </label>
            {o.closed ? <em>Closed</em> : (
              <>
                <input type="time" value={o.open || s.hours.open} onChange={e => setDay(day, { open: e.target.value })} />
                <span>–</span>
                <input type="time" value={o.close || s.hours.close} onChange={e => setDay(day, { close: e.target.value })} />
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ─── WhatsApp alerts to owner / manager ──────────────────────────────────────

function OrderAlerts({ alerts = { phones: [], remindMins: 5 }, onChange }) {
  const phones = alerts.phones?.length ? alerts.phones : [];
  const shown  = phones.map(p => (p.startsWith("91") && p.length === 12 ? p.slice(2) : p));
  const setPhone = (i, v) => {
    const next = [...shown];
    next[i] = v.replace(/\D/g, "").slice(0, 10);
    onChange({ ...alerts, phones: next });
  };
  return (
    <div className="os-alerts">
      <h4>🔔 New-order alerts on WhatsApp</h4>
      <p className="os-muted">
        We message these numbers for every new order, and again if nobody accepts it in the POS.
        Handy when the counter is busy or the POS is closed.
      </p>
      {shown.map((p, i) => (
        <div key={i} className="os-inline">
          <span className="os-prefix">+91</span>
          <input value={p} inputMode="numeric" placeholder="98xxxxxxxx" onChange={e => setPhone(i, e.target.value)} />
          <button type="button" className="os-link-btn"
            onClick={() => onChange({ ...alerts, phones: shown.filter((_, j) => j !== i) })}>Remove</button>
        </div>
      ))}
      {shown.length < 3 && (
        <button type="button" className="ghost-btn" onClick={() => onChange({ ...alerts, phones: [...shown, ""] })}>
          + Add a phone number
        </button>
      )}
      {shown.length > 0 && (
        <label className="os-field os-remind">
          <span>Remind again if not accepted in</span>
          <select value={alerts.remindMins} onChange={e => onChange({ ...alerts, remindMins: Number(e.target.value) })}>
            <option value={0}>Don't remind</option>
            <option value={3}>3 minutes</option>
            <option value={5}>5 minutes</option>
            <option value={10}>10 minutes</option>
          </select>
        </label>
      )}
    </div>
  );
}

// ─── Branch settings ──────────────────────────────────────────────────────────

function Section({ id, title, hint, children }) {
  return (
    <section className="os-sec" id={id}>
      <div className="os-sec-head"><h4>{title}</h4>{hint && <p>{hint}</p>}</div>
      {children}
    </section>
  );
}

function BranchEditor({ outlet, s, url, waUrl, clash, paymentsReady, onChange }) {
  const set   = (patch) => onChange({ ...s, ...patch });
  const setIn = (key, patch) => onChange({ ...s, [key]: { ...s[key], ...patch } });

  return (
    <div className="os-editor">
      {!s.enabled && (
        <p className="os-note">This branch is <strong>hidden from customers</strong>. Set it up, then switch it on at the top.</p>
      )}
      {!outlet.fssaiNo && (
        <p className="os-warn">
          FSSAI licence number missing. Food sold online must show it — add it in <strong>Outlets → {outlet.name} → FSSAI No.</strong>
          {" "}It then shows at the bottom of this branch's menu.
        </p>
      )}

      <Section id="bx-link" title="Branch link & QR" hint="Print this QR on tables and bills — it opens this branch's menu.">
        <div className="os-branch-link">
          <label className="os-field">
            <span>Branch link</span>
            <div className={`os-input-wrap${clash ? " os-input-err" : ""}`}>
              <em>/</em>
              <input value={s.slug} onChange={e => set({ slug: toSlug(e.target.value) })} />
            </div>
            {clash && <small className="os-err-text">Also used by “{clash}”. Each branch needs its own link.</small>}
          </label>
          <CopyLink url={url} />
          <QrDownload url={url} fileName={s.slug} />
        </div>
        {waUrl && (
          <div className="os-wa-order">
            <h4>Order on WhatsApp — this branch</h4>
            <p className="os-muted">
              Scan → WhatsApp opens with “Hi” for <strong>{outlet.name}</strong> → customer taps Send → gets this
              branch's menu back, already logged in. Order updates go to the same WhatsApp number.
            </p>
            <CopyLink url={waUrl} />
            <QrDownload url={waUrl} fileName={`${s.slug}-whatsapp`} />
          </div>
        )}
      </Section>

      <Section id="bx-status" title="Taking orders">
        <Toggle checked={s.paused} onChange={v => set({ paused: v })} label="Pause orders"
          hint="Kitchen busy? Customers see “Not taking orders right now”." />
      </Section>

      <Section id="bx-hours" title="Opening hours" hint="Category timings (Breakfast, Lunch…) come from Menu & Categories.">
        <div className="os-grid">
          <label className="os-field">
            <span>Opens at</span>
            <input type="time" value={s.hours.open} onChange={e => setIn("hours", { open: e.target.value })} />
          </label>
          <label className="os-field">
            <span>Closes at</span>
            <input type="time" value={s.hours.close} onChange={e => setIn("hours", { close: e.target.value })} />
          </label>
        </div>
        <DayHours s={s} onChange={days => set({ days })} />
      </Section>

      <Section id="bx-place" title="Address, phone & map" hint="Customers see this. The map pin gives directions and measures delivery distance.">
        <div className="os-grid">
          <label className="os-field">
            <span>Phone shown to customers</span>
            <input value={s.phone} onChange={e => set({ phone: e.target.value })} placeholder="+91 …" inputMode="tel" />
          </label>
          <NumberField label="Minimum order" prefix="₹" value={s.minOrder} onChange={v => set({ minOrder: v })} />
        </div>
        <label className="os-field">
          <span>Shop address</span>
          <input value={s.address} onChange={e => set({ address: e.target.value })} placeholder="Door no, street, area, landmark" />
        </label>
        <ShopLocation location={s.location} onChange={location => set({ location })} />
      </Section>

      <Section id="bx-modes" title="Pickup & delivery">
        <div className="os-modes">
          <div className="os-mode">
            <Toggle checked={s.pickup.enabled} onChange={v => setIn("pickup", { enabled: v })} label="🛍️ Pickup" />
            {s.pickup.enabled && (
              <NumberField label="Ready in" suffix="min" value={s.pickup.prepMins}
                onChange={v => setIn("pickup", { prepMins: v })} />
            )}
          </div>
          <div className="os-mode">
            <Toggle checked={s.delivery.enabled} onChange={v => setIn("delivery", { enabled: v })} label="🛵 Delivery" />
            {s.delivery.enabled && (
              <div className="os-grid">
                <div className="os-field os-span2">
                  <span>Delivery charge</span>
                  <div className="os-seg">
                    <button type="button" className={s.delivery.chargeMode !== "distance" ? "on" : ""}
                      onClick={() => setIn("delivery", { chargeMode: "flat" })}>Flat</button>
                    <button type="button" className={s.delivery.chargeMode === "distance" ? "on" : ""}
                      onClick={() => setIn("delivery", { chargeMode: "distance" })}>By distance</button>
                  </div>
                </div>
                {s.delivery.chargeMode === "distance" ? (
                  <>
                    <NumberField label="First" suffix="km" value={s.delivery.baseKm}
                      onChange={v => setIn("delivery", { baseKm: v })} />
                    <NumberField label="Charge for that" prefix="₹" value={s.delivery.baseCharge}
                      onChange={v => setIn("delivery", { baseCharge: v })} />
                    <NumberField label="Every extra km" prefix="₹" value={s.delivery.perKm}
                      onChange={v => setIn("delivery", { perKm: v })} />
                    <p className="os-hint os-span2">
                      Example: 6 km = ₹{s.delivery.baseCharge} + {Math.max(0, 6 - s.delivery.baseKm)} × ₹{s.delivery.perKm} = ₹{s.delivery.baseCharge + Math.max(0, 6 - s.delivery.baseKm) * s.delivery.perKm}.
                      Needs the shop's map pin (Address & map).
                    </p>
                  </>
                ) : (
                  <NumberField label="Charge" prefix="₹" value={s.delivery.charge}
                    onChange={v => setIn("delivery", { charge: v })} />
                )}
                <NumberField label="Free above" prefix="₹" value={s.delivery.freeAbove}
                  onChange={v => setIn("delivery", { freeAbove: v })} />
                <NumberField label="Radius" suffix="km" value={s.delivery.radiusKm}
                  onChange={v => setIn("delivery", { radiusKm: v })} />
                <NumberField label="Delivery time" suffix="min" value={s.delivery.etaMins}
                  onChange={v => setIn("delivery", { etaMins: v })} />
              </div>
            )}
          </div>
        </div>
        {!s.pickup.enabled && !s.delivery.enabled && (
          <p className="os-warn">Turn on Pickup or Delivery — otherwise this branch won't show in the store.</p>
        )}
        <div className="os-mode">
          <Toggle checked={!!s.schedule?.enabled}
            onChange={v => set({ schedule: { ...(s.schedule || { days: 1 }), enabled: v } })}
            label="⏰ Order for later"
            hint="Customers pick a time inside your opening hours — even while you're closed. The order reaches the POS prep time + 15 min before that time." />
          {s.schedule?.enabled && (
            <div className="os-seg" style={{ marginTop: 8 }}>
              <button type="button" className={s.schedule.days === 0 ? "on" : ""}
                onClick={() => set({ schedule: { ...s.schedule, days: 0 } })}>Today only</button>
              <button type="button" className={s.schedule.days !== 0 ? "on" : ""}
                onClick={() => set({ schedule: { ...s.schedule, days: 1 } })}>Today &amp; tomorrow</button>
            </div>
          )}
        </div>
      </Section>

      <Section id="bx-prices" title="Website prices" hint="Offers like happy hours and first-order discounts are set up in Discounts.">
        <div className="os-stack">
          <div className="os-field">
            <span>Price customers pay on your website and WhatsApp</span>
            <div className="os-seg">
              <button type="button" className={s.priceMode === "counter" ? "on" : ""} onClick={() => set({ priceMode: "counter" })}>Counter price (cheaper than apps)</button>
              <button type="button" className={s.priceMode !== "counter" ? "on" : ""} onClick={() => set({ priceMode: "online" })}>Same as Swiggy/Zomato price</button>
            </div>
            <small className="os-hint">Swiggy/Zomato price = each item's “Online ₹” price in Menu. Items without one use the counter price.</small>
          </div>
          <Toggle checked={s.compare?.enabled} onChange={v => set({ compare: { ...s.compare, enabled: v } })}
            label="Show “You save ₹X vs delivery apps” in the cart"
            hint="Worked out from your Online ₹ prices plus the app charges below. Shown only when the customer really saves." />
          {s.compare?.enabled && (
            <div className="os-grid">
              <NumberField label="App platform fee" prefix="₹" value={s.compare.platformFee}
                onChange={v => set({ compare: { ...s.compare, platformFee: v } })} />
              <NumberField label="Extra packing on apps" prefix="₹" value={s.compare.packing}
                onChange={v => set({ compare: { ...s.compare, packing: v } })} />
            </div>
          )}
        </div>
      </Section>

      <Section id="bx-pay" title="Payment & orders">
        <div className="os-stack">
          <Toggle checked={s.payment.online} onChange={v => setIn("payment", { online: v })}
            label="Online payment" hint={paymentsReady
              ? "UPI, cards, net banking — money settles to your bank"
              : "Shown to customers once your bank account is connected (Payments tab)"} />
          <Toggle checked={s.payment.cash} onChange={v => setIn("payment", { cash: v })}
            label="Cash / pay at counter" hint="Pay on pickup or on delivery" />
          <Toggle checked={s.autoAccept} onChange={v => set({ autoAccept: v })}
            label="Auto-accept orders" hint="KOT goes to the kitchen without tapping Accept" />
        </div>
      </Section>

      <Section id="bx-alerts" title="New-order alerts on WhatsApp">
        <OrderAlerts alerts={s.alerts} onChange={alerts => set({ alerts })} />
      </Section>
    </div>
  );
}

/** Right-side panel: one branch at a time, its own Save, page stays where it is. */
function BranchDrawer({ outlet, s, status, url, waUrl, clash, paymentsReady, dirty, saving, onChange, onSave, onClose, focus }) {
  const bodyRef = useRef(null);
  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", onKey); document.body.style.overflow = ""; };
  }, [onClose]);
  useEffect(() => {
    if (focus) setTimeout(() => bodyRef.current?.querySelector(`#${focus}`)?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
  }, [focus]);

  return (
    <div className="os-drawer-wrap" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <aside className="os-drawer" role="dialog" aria-modal="true" aria-label={outlet.name}>
        <header className="os-drawer-head">
          <div className="os-drawer-title">
            <h3>{outlet.name}</h3>
            <small>{outlet.city}{url ? ` · ${url.replace(/^https:\/\//, "")}` : ""}</small>
          </div>
          <div className="os-drawer-on">
            {(() => {
              const pending = s.enabled && status?.reason === "Off";   // switched on, not saved yet
              const [tone, text] = !s.enabled ? ["off", "Hidden"] : s.paused ? ["warn", "Paused"]
                : pending ? ["ok", "On · save to apply"] : status?.open ? ["ok", "Open now"] : ["warn", "Closed now"];
              return <span className={`os-pill ${tone}`}>{text}</span>;
            })()}
            <Toggle checked={s.enabled} onChange={v => onChange({ ...s, enabled: v })} label="" />
          </div>
          <button type="button" className="os-x" onClick={onClose} aria-label="Close">×</button>
        </header>
        <nav className="os-drawer-nav">
          {[["bx-link", "Link & QR"], ["bx-hours", "Hours"], ["bx-place", "Address & map"], ["bx-modes", "Pickup & delivery"], ["bx-prices", "Prices"], ["bx-pay", "Payment"], ["bx-alerts", "Alerts"]].map(([id, label]) => (
            <button key={id} type="button" onClick={() => bodyRef.current?.querySelector(`#${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" })}>{label}</button>
          ))}
        </nav>
        <div className="os-drawer-body" ref={bodyRef}>
          <BranchEditor outlet={outlet} s={s} url={url} waUrl={waUrl} clash={clash} paymentsReady={paymentsReady} onChange={onChange} />
        </div>
        <footer className="os-drawer-foot">
          <span className="os-drawer-msg">{clash ? <span className="os-err-text">Fix the branch link first</span> : dirty ? "Unsaved changes" : "All changes saved"}</span>
          <button type="button" className="ghost-btn" onClick={onClose}>Close</button>
          <button type="button" className="primary-btn" disabled={!dirty || saving || !!clash} onClick={onSave}>{saving ? "Saving…" : "Save"}</button>
        </footer>
      </aside>
    </div>
  );
}

// ─── Shop header (banner, logo, name, status) ────────────────────────────────

function StoreHero({ overview, draft, saving, onToggleStore, onDescription, onImage, onOpenBranch, setError }) {
  const [busy, setBusy]       = useState("");
  const [editAbout, setEdit]  = useState(false);
  const slug  = overview.slug;
  const brand = overview.settings.brand || {};
  const img   = (kind) => brand[`${kind}Version`] && slug
    ? `${API_BASE_URL}/public/store/${slug}/assets/${kind}?v=${brand[`${kind}Version`]}` : "";
  const name  = overview.profile?.name || "Your restaurant";
  const live  = draft.enabled;
  const open  = overview.stats?.branchesOpen > 0;

  async function pick(kind, file) {
    if (!file) return;
    setBusy(kind); setError("");
    try {
      const dataUrl = await resizeImage(file, ...IMAGE_SIZES[kind]);
      onImage(await uploadStoreImage(kind, dataUrl));
    } catch (err) { setError(err.message); } finally { setBusy(""); }
  }
  async function remove(kind) {
    setBusy(kind); setError("");
    try { onImage(await removeStoreImage(kind)); } catch (err) { setError(err.message); } finally { setBusy(""); }
  }

  return (
    <section id="os-brand" className="os-hero2">
      <div className="os-banner" style={img("banner") ? { backgroundImage: `url(${img("banner")}), linear-gradient(120deg, #0b8a52, #18b26d 55%, #e8a33d)` } : undefined}>
        <div className="os-banner-actions">
          <label className="os-chip-btn">
            {busy === "banner" ? "Uploading…" : img("banner") ? "Change banner" : "Add banner photo"}
            <input type="file" accept="image/*" hidden onChange={e => { pick("banner", e.target.files?.[0]); e.target.value = ""; }} />
          </label>
          {img("banner") && <button type="button" className="os-chip-btn" onClick={() => remove("banner")}>Remove</button>}
        </div>
      </div>

      <div className="os-hero2-body">
        <label className="os-logo" title="Change logo">
          {img("logo") ? <img src={img("logo")} alt="" /> : <span>{name.charAt(0).toUpperCase()}</span>}
          <em>{busy === "logo" ? "…" : img("logo") ? "Change" : "Add logo"}</em>
          <input type="file" accept="image/*" hidden onChange={e => { pick("logo", e.target.files?.[0]); e.target.value = ""; }} />
        </label>

        <div className="os-hero2-main">
          <div className="os-hero2-title">
            <h2>{name}</h2>
            <span className={`os-pill ${live ? "ok" : "off"}`}>{live ? "Live" : "Off"}</span>
            {live && <span className={`os-pill ${open ? "ok" : "warn"}`}>{open ? "Taking orders" : "Closed now"}</span>}
          </div>
          {overview.storeUrl && (
            <div className="os-hero-linkrow">
              <a className="os-hero2-link" href={overview.storeUrl} target="_blank" rel="noreferrer">
                {overview.storeUrl.replace(/^https:\/\//, "")} ↗
              </a>
              {overview.platoLink && overview.platoLink.configured !== false && !overview.platoLink.active && !overview.customDomain?.status?.includes("active") && (
                <span className="os-pill warn">⏳ Link getting ready — a few minutes</span>
              )}
              {overview.platoLink?.active && !live && <span className="os-muted-sm">Preview only — customers can order after you go live</span>}
            </div>
          )}
          {editAbout ? (
            <textarea className="os-about-edit" rows={2} maxLength={300} autoFocus
              value={draft.brand?.description || ""} onChange={e => onDescription(e.target.value)}
              onBlur={() => setEdit(false)}
              placeholder="e.g. Pure-veg South Indian kitchen since 1985 — tiffin from 7 am, meals at noon." />
          ) : (
            <p className={`os-about${draft.brand?.description ? "" : " empty"}`} onClick={() => setEdit(true)}>
              {draft.brand?.description || "Add a line about your restaurant (shown on your store page) ✎"}
            </p>
          )}
          <div className="os-hero-branches">
            {overview.outlets.length === 0 && <span className="os-muted">No outlets yet — add one in Outlets.</span>}
            {overview.outlets.map(o => {
              const b = draft.outlets[o.id];
              const st = overview.branchStatus?.[o.id];
              return (
                <button key={o.id} type="button" className="os-bchip" onClick={() => onOpenBranch(o.id)} title="Manage this branch">
                  <i className={!b?.enabled ? "off" : st?.open ? "ok" : "warn"} />
                  <span>{o.name}{o.city ? <small> · {o.city}</small> : null}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="os-hero2-side">
          <button type="button" className={live ? "ghost-btn" : "primary-btn"} disabled={saving} onClick={onToggleStore}>
            {live ? "Go offline" : "Go live"}
          </button>
          {overview.storeUrl && <a className="ghost-btn" href={overview.storeUrl} target="_blank" rel="noreferrer">View store ↗</a>}
        </div>
      </div>
    </section>
  );
}

function StatTiles({ stats }) {
  if (!stats) return null;
  const tiles = [
    { icon: "🧾", label: "Online orders today", value: stats.ordersToday },
    { icon: "📈", label: "Last 30 days",        value: `${stats.orders30} · ₹${Number(stats.sales30 || 0).toLocaleString("en-IN")}` },
    { icon: "🙋", label: "Customers",           value: stats.customers },
    { icon: "🍽️", label: "Items on sale",       value: stats.itemsOnSale },
  ];
  return (
    <div className="os-tiles">
      {tiles.map(t => (
        <div key={t.label} className="os-tile">
          <span className="os-tile-icon">{t.icon}</span>
          <div><small>{t.label}</small><strong>{t.value}</strong></div>
        </div>
      ))}
    </div>
  );
}

// ─── Payments ────────────────────────────────────────────────────────────────

function PaymentsCard({ payments }) {
  const acc   = payments?.linkedAccount;
  const state = acc?.status === "activated" ? "active" : acc ? "review" : "none";
  return (
    <>
      <section className={`os-card os-pay os-pay-${state}`}>
        <div className="os-pay-head">
          <span className="os-pay-icon">{state === "active" ? "✅" : state === "review" ? "⏳" : "🏦"}</span>
          <div>
            <h3>{state === "active" ? "Online payments active"
              : state === "review" ? "Bank account under review"
              : "Accept online payments"}</h3>
            <p>
              {state === "active"
                ? "Customers pay by UPI, cards or net banking. Money goes straight to your bank account."
                : state === "review"
                  ? "Razorpay is checking your details. This usually takes 1–2 working days."
                  : "Connect your bank account once. Customers pay online and the money settles to your bank — Plato never holds it."}
            </p>
            {acc && (
              <div className="os-pay-chips">
                <span className={`os-pill ${state === "active" ? "ok" : "warn"}`}>Account: {acc.status}</span>
                {acc.kycStatus && <span className="os-pill ok">KYC: {acc.kycStatus}</span>}
              </div>
            )}
          </div>
          {state === "none" && (
            <button type="button" className="primary-btn" disabled title="Opens once Razorpay activates payouts for Plato">
              Connect bank account
            </button>
          )}
        </div>
        {state === "none" && (
          <p className="os-pay-soon">
            🔔 Bank connection opens shortly — we're finishing Razorpay's approval for direct settlements.
            Until then, customers can pay cash on pickup or delivery.
          </p>
        )}
      </section>

      <div className="os-tiles three">
        <div className="os-tile"><span className="os-tile-icon">⚡</span><div><small>Auto-confirm</small><strong>Order reaches POS the moment it's paid</strong></div></div>
        <div className="os-tile"><span className="os-tile-icon">🏦</span><div><small>Direct settlement</small><strong>Money to your bank (T+2)</strong></div></div>
        <div className="os-tile"><span className="os-tile-icon">₹</span><div><small>Plato fee</small><strong>₹10 per paid order</strong></div></div>
      </div>

      {acc?.bank && (
        <section className="os-card">
          <h3 className="os-h">Bank account</h3>
          <dl className="os-kv">
            <dt>Account</dt><dd>••••••{acc.bank.last4}</dd>
            <dt>IFSC</dt><dd>{acc.bank.ifsc}</dd>
            <dt>Name</dt><dd>{acc.bank.name}</dd>
          </dl>
        </section>
      )}

      <section className="os-card os-how">
        <h3 className="os-h">How online payments work</h3>
        <ol>
          <li><b>1</b><strong>Customer pays</strong><small>UPI, card or net banking at checkout</small></li>
          <li><b>2</b><strong>Order in POS</strong><small>Arrives as Paid — accept and KOT prints</small></li>
          <li><b>3</b><strong>You accept</strong><small>Reject instead → full refund to the customer</small></li>
          <li><b>4</b><strong>Settlement</strong><small>Amount − Razorpay fee − ₹10 to your bank</small></li>
        </ol>
      </section>
    </>
  );
}

// ─── Branch list row (summary, opens the full editor) ────────────────────────

function BranchRow({ outlet, s, status, url, clash, onOpen, onToggle }) {
  const modes = [s.pickup.enabled && "Pickup", s.delivery.enabled && "Delivery"].filter(Boolean).join(" · ") || "No pickup / delivery";
  const today = status?.today;
  return (
    <div className={`os-brow${clash ? " clash" : ""}`}>
      <div className="os-brow-main" onClick={onOpen}>
        <div>
          <strong>{outlet.name}</strong>
          <small>{outlet.city}{url ? ` · ${url.replace(/^https:\/\//, "")}` : ""}</small>
          {clash && <small className="os-err-text">Same link as “{clash}” — open and change it</small>}
          {!clash && s.enabled && !(s.address && s.phone && s.location) && <small className="os-warn-text">Add address, phone and map pin</small>}
          {!clash && s.enabled && !outlet.fssaiNo && <small className="os-warn-text">Add FSSAI licence no. in Outlets</small>}
        </div>
        <div className="os-brow-meta">
          <span className={`os-pill ${!s.enabled ? "off" : status?.open ? "ok" : "warn"}`}>
            {!s.enabled ? "Off" : s.paused ? "Paused" : status?.open ? "Open" : "Closed"}
          </span>
          <small>{modes}{today ? ` · ${today.open}–${today.close}` : ""}</small>
        </div>
      </div>
      <div className="os-brow-actions">
        <Toggle checked={s.enabled} onChange={onToggle} label="" />
        <button type="button" className="ghost-btn" onClick={onOpen}>Manage</button>
      </div>
    </div>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export function OnlineStorePage() {
  const [overview, setOverview] = useState(null);
  const [draft, setDraft]       = useState(null);
  const [loading, setLoading]   = useState(true);
  const [saving, setSaving]     = useState(false);
  const [error, setError]       = useState("");
  const [saved, setSaved]       = useState(false);
  const [tab, setTab]           = useState(null);
  const [panel, setPanel]       = useState(null);   // { id, focus } — branch open in the side panel
  const tabsRef = useRef(null);

  function applyOverview(next) {
    setOverview(next);
    setDraft(next.settings);
  }

  useEffect(() => {
    fetchOnlineStore()
      .then(next => {
        applyOverview(next);
        const setupLeft = (next.checklist || []).some(x => !x.done);
        setTab(setupLeft ? "overview" : "branches");
      })
      .catch(err => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  async function save(nextDraft = draft) {
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      applyOverview(await saveOnlineStore(nextDraft));
      setSaved(true);
      setTimeout(() => setSaved(false), 2500);
      return true;
    } catch (err) {
      setError(err.message);
      return false;
    } finally {
      setSaving(false);
    }
  }

  const dirty = overview && JSON.stringify(draft) !== JSON.stringify(overview.settings);
  const setOutlet = (id, s) => setDraft(d => ({ ...d, outlets: { ...d.outlets, [id]: s } }));
  const branchUrl = (id) => overview.storeUrl ? `${overview.storeUrl}/${toSlug(draft.outlets[id].slug)}` : null;

  // Two branches with the same link can't be saved — show it where it is, before Save
  const clashes = {};
  if (draft && overview) {
    const bySlug = {};
    for (const o of overview.outlets) {
      const slug = toSlug(draft.outlets[o.id]?.slug);
      if (bySlug[slug]) { clashes[o.id] = bySlug[slug].name; clashes[bySlug[slug].id] = o.name; }
      else bySlug[slug] = o;
    }
  }
  const hasClash = Object.keys(clashes).length > 0;

  function showTab(id) {
    setTab(id);
    requestAnimationFrame(() => {
      const top = tabsRef.current?.getBoundingClientRect().top ?? 0;
      if (top < 60 || top > window.innerHeight * 0.6) tabsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  }

  // Setup-step buttons go straight to the thing to fix
  function goStep(target, id) {
    const firstLive = overview.outlets.find(o => draft.outlets[o.id]?.enabled) || overview.outlets[0];
    if (target === "menu") { window.location.assign("/menu"); return; }
    if (id === "details" && firstLive) { setPanel({ id: firstLive.id, focus: "bx-place" }); return; }
    if (target === "branches") { showTab("branches"); return; }
    if (target === "link") { showTab("link"); return; }
    document.getElementById("os-brand")?.scrollIntoView({ behavior: "smooth", block: "start" });   // logo / go live are in the header
  }

  const TABS = [
    ["overview", "Overview"],
    ["branches", `Branches (${overview?.outlets?.length || 0})`],
    ["link", "Store link & QR"],
    ["payments", "Payments"],
    ["whatsapp", "WhatsApp"],
  ];

  const panelOutlet = panel && overview?.outlets.find(o => o.id === panel.id);

  return (
    <>
      <header className="topbar">
        <div>
          <p className="eyebrow">Sales channels</p>
          <h2>Online Store</h2>
        </div>
        {draft && (
          <div className="topbar-actions">
            {hasClash ? <span className="os-unsaved os-err-text">Two branches have the same link</span>
              : dirty && <span className="os-unsaved">Unsaved changes</span>}
            <button type="button" className="primary-btn" disabled={!dirty || saving || hasClash} onClick={() => save()}>
              {saving ? "Saving…" : saved ? "Saved ✓" : "Save changes"}
            </button>
          </div>
        )}
      </header>

      <div className="os-page">
        {loading && <div className="os-loading"><span className="dash-spinner" /> Loading…</div>}
        {error && !panel && <div className="os-error">{error}</div>}

        {draft && (
          <>
            <StoreHero
              overview={overview}
              draft={draft}
              saving={saving}
              onToggleStore={() => save({ ...draft, enabled: !draft.enabled })}
              onDescription={description => setDraft({ ...draft, brand: { ...draft.brand, description } })}
              onOpenBranch={id => setPanel({ id })}
              onImage={next => {
                setOverview(next);
                setDraft(d => ({ ...d, brand: { ...d.brand,
                  logoVersion: next.settings.brand.logoVersion, bannerVersion: next.settings.brand.bannerVersion } }));
              }}
              setError={setError}
            />

            <nav className="os-tabs" role="tablist" ref={tabsRef}>
              {TABS.map(([id, label]) => (
                <button key={id} type="button" role="tab" aria-selected={tab === id}
                  className={tab === id ? "active" : ""} onClick={() => setTab(id)}>
                  {label}{id === "branches" && hasClash ? " ⚠️" : ""}
                </button>
              ))}
            </nav>

            {tab === "overview" && (
              <>
                <SetupSteps steps={overview.checklist} onGo={goStep} />
                <StatTiles stats={overview.stats} />
                {overview.payments?.failedRefunds?.length > 0 && (
                  <section className="os-card os-refunds">
                    <div className="os-card-head">
                      <h3>⚠️ Refunds needing attention</h3>
                      <p>
                        These customers paid online but their order was cancelled and Razorpay refused the refund.
                        Plato retries automatically every 15 minutes.
                      </p>
                    </div>
                    <table className="os-dns">
                      <thead><tr><th>Payment</th><th>Customer</th><th>Amount</th><th>Status</th></tr></thead>
                      <tbody>
                        {overview.payments.failedRefunds.map(r => (
                          <tr key={r.paymentId}>
                            <td><code>{r.paymentId}</code></td>
                            <td>+{r.customerPhone}</td>
                            <td>₹{r.amount}</td>
                            <td>{r.gaveUp
                              ? "Stopped retrying — refund it from the Razorpay dashboard"
                              : `Retrying (attempt ${r.attempts}) — ${r.error}`}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </section>
                )}

              </>
            )}

            {tab === "branches" && (
              <section id="os-branches" className="os-card os-branches">
                <div className="os-card-head">
                  <h3>Branches</h3>
                  <p>Switch a branch on to show it to customers. Tap <strong>Manage</strong> for its link, hours, address, pickup and delivery.</p>
                </div>
                {overview.outlets.length === 0 && <p className="os-muted">Add an outlet first in Outlets.</p>}
                {overview.outlets.map(outlet => (
                  <BranchRow
                    key={outlet.id}
                    outlet={outlet}
                    s={draft.outlets[outlet.id]}
                    status={overview.branchStatus?.[outlet.id]}
                    url={branchUrl(outlet.id)}
                    clash={clashes[outlet.id]}
                    onOpen={() => setPanel({ id: outlet.id, focus: clashes[outlet.id] ? "bx-link" : null })}
                    onToggle={v => setOutlet(outlet.id, { ...draft.outlets[outlet.id], enabled: v })}
                  />
                ))}
                {dirty && !hasClash && <p className="os-hint">Remember to press <strong>Save changes</strong> at the top.</p>}
              </section>
            )}

            {tab === "link" && (
              <>
                <StoreLinkCard overview={overview} onOverview={applyOverview} setError={setError} />
                <DomainCard overview={overview} onOverview={applyOverview} setError={setError} />
                <GetFoundCard url={overview.storeUrl} />
              </>
            )}

            {tab === "payments" && <PaymentsCard payments={overview.payments} />}

            {tab === "whatsapp" && (
              <WhatsAppCard
                orderLink={overview.whatsappOrderLink}
                slug={overview.slug}
                mode={draft.whatsapp.mode}
                onChange={mode => setDraft({ ...draft, whatsapp: { mode } })}
              />
            )}
          </>
        )}
      </div>

      {panelOutlet && (
        <BranchDrawer
          outlet={panelOutlet}
          s={draft.outlets[panelOutlet.id]}
          status={overview.branchStatus?.[panelOutlet.id]}
          url={branchUrl(panelOutlet.id)}
          waUrl={overview.branchWhatsAppLinks?.[panelOutlet.id]}
          clash={clashes[panelOutlet.id]}
          paymentsReady={!!overview.payments?.ready}
          dirty={dirty}
          saving={saving}
          focus={panel.focus}
          onChange={s => setOutlet(panelOutlet.id, s)}
          onSave={async () => { if (await save()) setPanel(null); }}
          onClose={() => { setPanel(null); setError(""); }}
        />
      )}
      {panelOutlet && error && <div className="os-toast-err">{error}</div>}
    </>
  );
}
