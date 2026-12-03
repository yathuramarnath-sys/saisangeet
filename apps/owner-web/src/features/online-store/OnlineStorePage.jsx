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

// ─── Own domain: 3 clear steps ────────────────────────────────────────────────

function DomainCard({ overview, onOverview, setError }) {
  const [domain, setDomain] = useState("");
  const [busy, setBusy]     = useState("");
  const custom = overview.customDomain;

  async function run(kind, fn) {
    setBusy(kind);
    setError("");
    try { onOverview(await fn()); } catch (err) { setError(err.message); } finally { setBusy(""); }
  }

  const step = !custom ? 1 : custom.status === "active" ? 3 : 2;
  const Step = ({ n, title, children }) => (
    <li className={`os-step${step > n ? " done" : step === n ? " current" : ""}`}>
      <span className="os-step-n">{step > n ? "✓" : n}</span>
      <div><strong>{title}</strong>{step === n && children}</div>
    </li>
  );

  return (
    <section className="os-card">
      <div className="os-card-head">
        <h3>🌐 Use your own website address <span className="os-tag">Optional</span></h3>
        <p>Customers see your brand, e.g. <code>order.yourrestaurant.com</code>. Your existing website stays as it is.</p>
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
        <ol className="os-steps">
          <Step n={1} title="Type the address you want">
            <div className="os-inline">
              <input className="os-text" value={domain} onChange={e => setDomain(e.target.value.trim())} placeholder="order.yourrestaurant.com" />
              <button type="button" className="primary-btn" disabled={!domain || busy === "domain"}
                onClick={() => run("domain", () => connectCustomDomain(domain))}>
                {busy === "domain" ? "Connecting…" : "Continue"}
              </button>
            </div>
          </Step>
          <Step n={2} title="Add this record where you bought the domain">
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
                <p className="os-hint">Changes usually show in 10–30 minutes (up to a few hours). We'll keep checking.</p>
                <div className="os-actions">
                  <button type="button" className="primary-btn" disabled={busy === "verify"}
                    onClick={() => run("verify", verifyCustomDomain)}>
                    {busy === "verify" ? "Checking…" : "I've added it — check now"}
                  </button>
                  <button type="button" className="os-link-btn" disabled={busy === "remove"}
                    onClick={() => run("remove", removeCustomDomain)}>Use a different address</button>
                </div>
              </>
            )}
          </Step>
          <Step n={3} title="Live with a free SSL certificate (https)" />
        </ol>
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

function SetupChecklist({ steps }) {
  if (!steps?.length) return null;
  const done = steps.filter(x => x.done).length;
  if (done === steps.length) return null;   // all set — get out of the way
  const go = (target) => {
    if (target === "menu") { window.location.assign("/menu"); return; }
    window.dispatchEvent(new CustomEvent("os-goto", { detail: target }));
    setTimeout(() => document.getElementById(`os-${target}`)?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  };
  return (
    <section className="os-card os-checklist">
      <div className="os-checklist-head">
        <h3>🚀 Get your store live</h3>
        <span>{done} of {steps.length} done</span>
      </div>
      <div className="os-progress"><span style={{ width: `${(done / steps.length) * 100}%` }} /></div>
      <ol>
        {steps.map(step => (
          <li key={step.id} className={step.done ? "done" : ""}>
            <span className="os-check">{step.done ? "✓" : ""}</span>
            <div>
              <strong>{step.title}</strong>
              <small>{step.hint}</small>
            </div>
            {!step.done && (
              <button type="button" className="os-link-btn" onClick={() => go(step.target)}>Fix →</button>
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

function BranchCard({ outlet, s, url, paymentsReady, onChange }) {
  const set   = (patch) => onChange({ ...s, ...patch });
  const setIn = (key, patch) => onChange({ ...s, [key]: { ...s[key], ...patch } });

  return (
    <section className="os-branch-panel">
      {!s.enabled && (
        <p className="os-hint">This branch is hidden from customers. You can set everything up now and switch it on when ready.</p>
      )}
      {(
        <>
          <div className="os-branch-link">
            <label className="os-field">
              <span>Branch link</span>
              <div className="os-input-wrap">
                <em>/</em>
                <input value={s.slug} onChange={e => set({ slug: e.target.value })} />
              </div>
            </label>
            <CopyLink url={url} />
            <QrDownload url={url} fileName={s.slug} />
          </div>

          <Toggle
            checked={s.paused}
            onChange={v => set({ paused: v })}
            label="Pause orders"
            hint="Kitchen busy? Customers see “Not taking orders right now”."
          />

          <div className="os-grid">
            <label className="os-field">
              <span>Opens at (every day)</span>
              <input type="time" value={s.hours.open} onChange={e => setIn("hours", { open: e.target.value })} />
            </label>
            <label className="os-field">
              <span>Closes at (every day)</span>
              <input type="time" value={s.hours.close} onChange={e => setIn("hours", { close: e.target.value })} />
            </label>
            <NumberField label="Minimum order" prefix="₹" value={s.minOrder} onChange={v => set({ minOrder: v })} />
            <label className="os-field">
              <span>Phone shown to customers</span>
              <input value={s.phone} onChange={e => set({ phone: e.target.value })} placeholder="+91 …" />
            </label>
          </div>
          <DayHours s={s} onChange={days => set({ days })} />
          <label className="os-field">
            <span>Shop address (typed)</span>
            <input value={s.address} onChange={e => set({ address: e.target.value })} placeholder="Door no, street, area, landmark" />
          </label>
          <ShopLocation location={s.location} onChange={location => set({ location })} />
          <small className="os-hint">Category timings (Breakfast, Lunch…) come from Menu &amp; Categories.</small>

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
                  <NumberField label="Delivery charge" prefix="₹" value={s.delivery.charge}
                    onChange={v => setIn("delivery", { charge: v })} />
                  <NumberField label="Free delivery above" prefix="₹" value={s.delivery.freeAbove}
                    onChange={v => setIn("delivery", { freeAbove: v })} />
                  <NumberField label="Delivery radius" suffix="km" value={s.delivery.radiusKm}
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

          <div className="os-grid">
            <Toggle checked={s.payment.online} onChange={v => setIn("payment", { online: v })}
              label="Online payment" hint={paymentsReady
                ? "UPI, cards, net banking — money settles to your bank (T+2)"
                : "Shown to customers once your bank account is connected"} />
            <Toggle checked={s.payment.cash} onChange={v => setIn("payment", { cash: v })}
              label="Cash / pay at counter" hint="Pay on pickup or on delivery" />
            <Toggle checked={s.autoAccept} onChange={v => set({ autoAccept: v })}
              label="Auto-accept orders" hint="KOT goes to kitchen without tapping Accept" />
          </div>

          <OrderAlerts alerts={s.alerts} onChange={alerts => set({ alerts })} />
        </>
      )}
    </section>
  );
}

// ─── Shop header (banner, logo, name, status) ────────────────────────────────

function StoreHero({ overview, draft, saving, onToggleStore, onDescription, onImage, setError }) {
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
            <a className="os-hero2-link" href={overview.storeUrl} target="_blank" rel="noreferrer">
              {overview.storeUrl.replace(/^https:\/\//, "")} ↗
            </a>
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
          <div className="os-contact">
            {overview.profile?.address && <span>📍 {overview.profile.address}</span>}
            {overview.profile?.phone && <span>📞 {overview.profile.phone}</span>}
            {overview.profile?.email && <span>✉️ {overview.profile.email}</span>}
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

function BranchRow({ outlet, s, status, url, open, onOpen, onToggle }) {
  const modes = [s.pickup.enabled && "Pickup", s.delivery.enabled && "Delivery"].filter(Boolean).join(" · ") || "No pickup / delivery";
  const today = status?.today;
  return (
    <div className={`os-brow${open ? " open" : ""}`}>
      <div className="os-brow-main" onClick={onOpen}>
        <div>
          <strong>{outlet.name}</strong>
          <small>{outlet.city}{url ? ` · ${url.replace(/^https:\/\//, "")}` : ""}</small>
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
        <button type="button" className="ghost-btn" onClick={onOpen}>{open ? "Close" : "Manage"}</button>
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
  const [tab, setTab]           = useState("link");
  const [openBranch, setOpenBranch] = useState(null);

  function applyOverview(next) {
    setOverview(next);
    setDraft(next.settings);
  }

  useEffect(() => {
    fetchOnlineStore()
      .then(applyOverview)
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
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  const dirty = overview && JSON.stringify(draft) !== JSON.stringify(overview.settings);
  const setOutlet = (id, s) => setDraft(d => ({ ...d, outlets: { ...d.outlets, [id]: s } }));
  const branchUrl = (id) => overview.storeUrl ? `${overview.storeUrl}/${toSlug(draft.outlets[id].slug)}` : null;

  const TABS = [
    ["link", "Store link & QR"],
    ["branches", `Branches (${overview?.outlets?.length || 0})`],
    ["payments", "Payments"],
    ["whatsapp", "WhatsApp"],
  ];

  // Checklist "Fix" buttons point at sections — switch to the right tab first
  useEffect(() => {
    const onHash = (e) => {
      const t = e.detail;
      if (t === "branches") setTab("branches");
      if (t === "link") setTab("link");
    };
    window.addEventListener("os-goto", onHash);
    return () => window.removeEventListener("os-goto", onHash);
  }, []);

  return (
    <>
      <header className="topbar">
        <div>
          <p className="eyebrow">Sales channels</p>
          <h2>Online Store</h2>
        </div>
        {draft && (
          <div className="topbar-actions">
            {dirty && <span className="os-unsaved">Unsaved changes</span>}
            <button type="button" className="primary-btn" disabled={!dirty || saving} onClick={() => save()}>
              {saving ? "Saving…" : saved ? "Saved ✓" : "Save changes"}
            </button>
          </div>
        )}
      </header>

      <div className="os-page">
        {loading && <div className="os-loading"><span className="dash-spinner" /> Loading…</div>}
        {error && <div className="os-error">{error}</div>}

        {draft && (
          <>
            <StoreHero
              overview={overview}
              draft={draft}
              saving={saving}
              onToggleStore={() => save({ ...draft, enabled: !draft.enabled })}
              onDescription={description => setDraft({ ...draft, brand: { ...draft.brand, description } })}
              onImage={next => {
                setOverview(next);
                setDraft(d => ({ ...d, brand: { ...d.brand,
                  logoVersion: next.settings.brand.logoVersion, bannerVersion: next.settings.brand.bannerVersion } }));
              }}
              setError={setError}
            />

            <StatTiles stats={overview.stats} />

            <SetupChecklist steps={overview.checklist} />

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

            <nav className="os-tabs" role="tablist">
              {TABS.map(([id, label]) => (
                <button key={id} type="button" role="tab" aria-selected={tab === id}
                  className={tab === id ? "active" : ""} onClick={() => setTab(id)}>{label}</button>
              ))}
            </nav>

            {tab === "link" && (
              <>
                <StoreLinkCard overview={overview} onOverview={applyOverview} setError={setError} />
                <DomainCard overview={overview} onOverview={applyOverview} setError={setError} />
              </>
            )}

            {tab === "branches" && (
              <section id="os-branches" className="os-card os-branches">
                {overview.outlets.length === 0 && <p className="os-muted">Add an outlet first in Outlets.</p>}
                {overview.outlets.map(outlet => (
                  <div key={outlet.id}>
                    <BranchRow
                      outlet={outlet}
                      s={draft.outlets[outlet.id]}
                      status={overview.branchStatus?.[outlet.id]}
                      url={branchUrl(outlet.id)}
                      open={openBranch === outlet.id}
                      onOpen={() => setOpenBranch(openBranch === outlet.id ? null : outlet.id)}
                      onToggle={v => setOutlet(outlet.id, { ...draft.outlets[outlet.id], enabled: v })}
                    />
                    {openBranch === outlet.id && (
                      <BranchCard
                        outlet={outlet}
                        s={draft.outlets[outlet.id]}
                        url={branchUrl(outlet.id)}
                        paymentsReady={!!overview.payments?.ready}
                        onChange={s => setOutlet(outlet.id, s)}
                      />
                    )}
                  </div>
                ))}
                {dirty && <p className="os-hint">Remember to press <strong>Save changes</strong> at the top.</p>}
              </section>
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
    </>
  );
}
