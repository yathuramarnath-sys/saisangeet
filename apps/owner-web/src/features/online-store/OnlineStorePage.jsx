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
  const [domain, setDomain]   = useState("");
  const [busy, setBusy]       = useState("");
  const custom = overview.customDomain;

  useEffect(() => { setSlug(overview.slug || ""); }, [overview.slug]);

  async function run(kind, fn) {
    setBusy(kind);
    setError("");
    try {
      onOverview(await fn());
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  return (
    <section id="os-link" className="os-card">
      <div className="os-card-head">
        <h3>🔗 Store link</h3>
        <p>Share this link on WhatsApp, Instagram and Google. Customers pick a branch and order.</p>
      </div>

      <label className="os-field">
        <span>Store name</span>
        <div className="os-input-wrap">
          <input value={slug} onChange={e => setSlug(e.target.value)} placeholder="yourrestaurant" />
          <em>.dinexpos.in</em>
        </div>
      </label>
      <small className="os-hint">Letters, numbers and hyphens. Changing it changes your link and QR codes.</small>
      <div className="os-actions">
        <button
          type="button"
          className="primary-btn"
          disabled={!slug || slug === overview.slug || busy === "slug"}
          onClick={() => run("slug", () => saveStoreSlug(slug))}
        >
          {busy === "slug" ? "Saving…" : "Save store name"}
        </button>
      </div>

      <CopyLink url={overview.storeUrl} />
      <PlatoLinkStatus
        link={overview.platoLink}
        busy={busy === "activate"}
        onSetUp={() => run("activate", async () => (await activateStoreSubdomain()).overview)}
      />

      <div className="os-divider" />

      <h4>Use your own domain <span className="os-tag">Optional</span></h4>
      {!custom ? (
        <>
          <p className="os-muted">
            e.g. <code>order.yourrestaurant.com</code> — your website stays as it is, only this address opens the store.
          </p>
          <div className="os-inline">
            <input
              className="os-text"
              value={domain}
              onChange={e => setDomain(e.target.value)}
              placeholder="order.yourrestaurant.com"
            />
            <button
              type="button"
              className="primary-btn"
              disabled={!domain || busy === "domain"}
              onClick={() => run("domain", () => connectCustomDomain(domain))}
            >
              {busy === "domain" ? "Connecting…" : "Connect"}
            </button>
          </div>
        </>
      ) : (
        <div className={`os-domain os-domain-${custom.status}`}>
          <div className="os-domain-head">
            <code>{custom.domain}</code>
            <span className="os-status">
              {custom.status === "active" ? "✅ Active · SSL active" : "⏳ Waiting for DNS"}
            </span>
          </div>

          {custom.status !== "active" && (
            <>
              <p className="os-muted">
                Add {custom.records.length > 1 ? "these records" : "this record"} where you bought the domain
                (GoDaddy, Hostinger, Cloudflare…), then click <strong>Verify</strong>. DNS can take up to an hour.
              </p>
              <table className="os-dns">
                <thead><tr><th>Type</th><th>Name / Host</th><th>Value / Points to</th></tr></thead>
                <tbody>
                  {custom.records.map((r, i) => (
                    <tr key={i}><td>{r.type}</td><td><code>{r.name}</code></td><td><code>{r.value}</code></td></tr>
                  ))}
                </tbody>
              </table>
            </>
          )}

          <div className="os-actions">
            {custom.status !== "active" && (
              <button type="button" className="primary-btn" disabled={busy === "verify"}
                onClick={() => run("verify", verifyCustomDomain)}>
                {busy === "verify" ? "Checking…" : "Verify"}
              </button>
            )}
            <button type="button" className="ghost-btn" disabled={busy === "remove"}
              onClick={() => window.confirm(`Disconnect ${custom.domain}?`) && run("remove", removeCustomDomain)}>
              Remove
            </button>
          </div>
        </div>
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
    document.getElementById(`os-${target}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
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

function BrandCard({ overview, brand, onDescription, onImage, setError }) {
  const [busy, setBusy] = useState("");
  const slug = overview.slug;
  const src  = (kind) => {
    const v = overview.settings.brand?.[`${kind}Version`];
    return v && slug ? `${API_BASE_URL}/public/store/${slug}/assets/${kind}?v=${v}` : "";
  };

  async function pick(kind, file) {
    if (!file) return;
    setBusy(kind);
    setError("");
    try {
      const dataUrl = await resizeImage(file, ...IMAGE_SIZES[kind]);
      onImage(await uploadStoreImage(kind, dataUrl));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  async function remove(kind) {
    setBusy(kind);
    setError("");
    try {
      onImage(await removeStoreImage(kind));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  const ImageBox = ({ kind, label, hint }) => (
    <div className={`os-brand-img ${kind}`}>
      <span className="os-brand-label">{label}</span>
      <div className="os-brand-preview">
        {src(kind) ? <img src={src(kind)} alt="" /> : <em>{kind === "logo" ? "No logo yet" : "No banner yet"}</em>}
      </div>
      <div className="os-actions">
        <label className="ghost-btn os-upload">
          {busy === kind ? "Uploading…" : src(kind) ? "Change" : "Upload"}
          <input type="file" accept="image/*" hidden disabled={!!busy}
            onChange={e => { pick(kind, e.target.files?.[0]); e.target.value = ""; }} />
        </label>
        {src(kind) && (
          <button type="button" className="os-link-btn" disabled={!!busy} onClick={() => remove(kind)}>Remove</button>
        )}
      </div>
      <small className="os-hint">{hint}</small>
    </div>
  );

  return (
    <section id="os-brand" className="os-card">
      <div className="os-card-head">
        <h3>🎨 Look of your store</h3>
        <p>Your logo, a banner photo and a short line about you — shown at the top of your ordering page.</p>
      </div>
      <div className="os-brand">
        <ImageBox kind="logo" label="Logo" hint="Square works best." />
        <ImageBox kind="banner" label="Banner" hint="Wide photo of your food or shop (about 3 : 1)." />
      </div>
      <label className="os-field">
        <span>About your restaurant</span>
        <textarea
          rows={2}
          maxLength={300}
          value={brand.description}
          onChange={e => onDescription(e.target.value)}
          placeholder="e.g. Pure-veg South Indian kitchen since 1985 — tiffin from 7 am, meals at noon."
        />
      </label>
    </section>
  );
}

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
    <section className={`os-card os-branch${s.enabled ? "" : " off"}`}>
      <div className="os-branch-head">
        <div>
          <h3>{outlet.name}</h3>
          {outlet.city && <small>{outlet.city}</small>}
        </div>
        <Toggle checked={s.enabled} onChange={v => set({ enabled: v })} label={s.enabled ? "Online" : "Off"} />
      </div>

      {s.enabled && (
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

// ─── Page ─────────────────────────────────────────────────────────────────────

export function OnlineStorePage() {
  const [overview, setOverview] = useState(null);
  const [draft, setDraft]       = useState(null);
  const [loading, setLoading]   = useState(true);
  const [saving, setSaving]     = useState(false);
  const [error, setError]       = useState("");
  const [saved, setSaved]       = useState(false);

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

  return (
    <>
      <header className="topbar">
        <div>
          <p className="eyebrow">Sales channels</p>
          <h2>Online Store</h2>
        </div>
        {draft && (
          <div className="topbar-actions">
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
            <SetupChecklist steps={overview.checklist} />

            <section id="os-top" className={`os-hero${draft.enabled ? " on" : ""}`}>
              <div>
                <h3>{draft.enabled ? "🟢 Taking online orders" : "Online ordering is off"}</h3>
                <p>
                  Customers order from your own link. Orders appear in the POS <strong>Online Orders</strong> panel
                  as <strong>Store</strong> — Accept sends the KOT, just like Swiggy / Zomato. No commission.
                </p>
              </div>
              <button
                type="button"
                className={draft.enabled ? "ghost-btn" : "primary-btn"}
                disabled={saving}
                onClick={() => save({ ...draft, enabled: !draft.enabled })}
              >
                {draft.enabled ? "Turn off" : "Turn on online orders"}
              </button>
            </section>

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

            <StoreLinkCard overview={overview} onOverview={applyOverview} setError={setError} />

            <BrandCard
              overview={overview}
              brand={draft.brand}
              onDescription={description => setDraft({ ...draft, brand: { ...draft.brand, description } })}
              onImage={next => {
                // Keep unsaved edits; only take the new image versions from the server
                setOverview(next);
                setDraft(d => ({ ...d, brand: { ...d.brand,
                  logoVersion: next.settings.brand.logoVersion, bannerVersion: next.settings.brand.bannerVersion } }));
              }}
              setError={setError}
            />

            <WhatsAppCard
              orderLink={overview.whatsappOrderLink}
              slug={overview.slug}
              mode={draft.whatsapp.mode}
              onChange={mode => setDraft({ ...draft, whatsapp: { mode } })}
            />

            <h3 id="os-branches" className="os-section-title">Branches</h3>
            {overview.outlets.length === 0 && <p className="os-muted">Add an outlet first in Outlets.</p>}
            {overview.outlets.map(outlet => (
              <BranchCard
                key={outlet.id}
                outlet={outlet}
                s={draft.outlets[outlet.id]}
                url={overview.storeUrl ? `${overview.storeUrl}/${toSlug(draft.outlets[outlet.id].slug)}` : null}
                paymentsReady={!!overview.payments?.ready}
                onChange={s => setDraft({ ...draft, outlets: { ...draft.outlets, [outlet.id]: s } })}
              />
            ))}
          </>
        )}
      </div>
    </>
  );
}
