import { useEffect, useState } from "react";
import { api } from "../../lib/api";

/**
 * "Get a machine or QR through Plato partners".
 * Owners apply here; the application goes to the Plato team (not straight to
 * the partner), who calls back, compares offers and submits it through our
 * partner account. KYC happens between the owner and the partner.
 */

const STATUS = {
  new:          ["warn", "Applied — Plato will call you"],
  contacted:    ["warn", "Plato team spoke to you"],
  with_partner: ["warn", "With partner — KYC / delivery"],
  installed:    ["ok",   "Installed"],
  closed:       ["muted", "Closed"],
};
const OPEN = ["new", "contacted", "with_partner"];

function Logo({ o }) {
  return <span className="pmk-logo" style={{ background: o.color }}>{o.partner.split(" ").map(w => w[0]).join("").slice(0, 2)}</span>;
}

function ApplyModal({ offering, outlets, defaultOutletId, salesRanges, callTimes, onClose, onDone }) {
  const [form, setForm] = useState({
    contactName: "", phone: "", email: "", outletId: defaultOutletId || outlets[0]?.id || "",
    monthlySales: "", callTime: "Any time", note: "", consent: false,
  });
  const [busy, setBusy]   = useState(false);
  const [error, setError] = useState("");
  const [done, setDone]   = useState(null);
  const set = (p) => setForm(f => ({ ...f, ...p }));

  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function submit(e) {
    e.preventDefault();
    setError("");
    if (!/^[6-9]\d{9}$/.test(form.phone.replace(/\D/g, "").replace(/^91(?=\d{10}$)/, ""))) { setError("Enter a valid 10-digit mobile number."); return; }
    if (!form.consent) { setError(`Please allow Plato to share your contact details with ${offering.partner}.`); return; }
    setBusy(true);
    try {
      const res = await api.post("/payments/partners/applications", { ...form, offeringId: offering.id });
      setDone(res.application);
      onDone(res.application);
    } catch (err) {
      setError(err?.message || "Could not send. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="pmk-overlay" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className="pmk-modal" role="dialog" aria-modal="true" aria-label={offering.title}>
        <header className="pmk-modal-head">
          <Logo o={offering} />
          <div>
            <h3>{offering.title}</h3>
            <p>through Plato · {offering.partner}</p>
          </div>
          <button type="button" className="pmk-x" onClick={onClose} aria-label="Close">×</button>
        </header>

        {done ? (
          <div className="pmk-done">
            <div className="pmk-done-tick">✓</div>
            <h4>Application sent to the Plato team</h4>
            <p>We'll call you on <strong>{form.phone}</strong> within 1 working day, explain {offering.partner}'s charges and help with the paperwork. Nothing is charged until you agree.</p>
            <button type="button" className="btn-primary" onClick={onClose}>Done</button>
          </div>
        ) : (
          <form onSubmit={submit} className="pmk-form">
            <div className={`pmk-link ${offering.plato.live ? "live" : ""}`}>
              <strong>{offering.plato.live ? "✓ Works with Plato today" : "Plato-linked machine"}</strong>
              <span>{offering.plato.text}</span>
            </div>
            <ul className="pmk-features">{offering.features.map(f => <li key={f}>{f}</li>)}</ul>

            <div className="pmk-row">
              <label className="pm-field"><span>Your name *</span>
                <input value={form.contactName} onChange={e => set({ contactName: e.target.value })} autoComplete="name" required /></label>
              <label className="pm-field"><span>Mobile *</span>
                <input value={form.phone} onChange={e => set({ phone: e.target.value })} inputMode="tel" autoComplete="tel" placeholder="98765 43210" required /></label>
            </div>
            <div className="pmk-row">
              <label className="pm-field"><span>Email <small>(optional)</small></span>
                <input type="email" value={form.email} onChange={e => set({ email: e.target.value })} autoComplete="email" /></label>
              {outlets.length > 1 ? (
                <label className="pm-field"><span>Outlet *</span>
                  <select value={form.outletId} onChange={e => set({ outletId: e.target.value })}>
                    {outlets.map(o => <option key={o.id} value={o.id}>{o.name}</option>)}
                  </select></label>
              ) : (
                <label className="pm-field"><span>Best time to call</span>
                  <select value={form.callTime} onChange={e => set({ callTime: e.target.value })}>
                    {callTimes.map(t => <option key={t}>{t}</option>)}
                  </select></label>
              )}
            </div>
            <div className="pmk-row">
              <label className="pm-field"><span>Card + UPI sales per month <small>(helps get a better rate)</small></span>
                <select value={form.monthlySales} onChange={e => set({ monthlySales: e.target.value })}>
                  <option value="">Not sure</option>
                  {salesRanges.map(r => <option key={r}>{r}</option>)}
                </select></label>
              {outlets.length > 1 && (
                <label className="pm-field"><span>Best time to call</span>
                  <select value={form.callTime} onChange={e => set({ callTime: e.target.value })}>
                    {callTimes.map(t => <option key={t}>{t}</option>)}
                  </select></label>
              )}
            </div>
            <label className="pm-field"><span>Anything we should know? <small>(optional)</small></span>
              <input value={form.note} onChange={e => set({ note: e.target.value })} placeholder="e.g. need 2 machines, already have a Paytm account" /></label>

            <label className="pm-check pmk-consent">
              <input type="checkbox" checked={form.consent} onChange={e => set({ consent: e.target.checked })} />
              <span>Plato may share my name, mobile and outlet with {offering.partner} for this application. Don't send PAN or bank details here — the partner collects them securely during KYC.</span>
            </label>

            {error && <p className="pm-err pmk-error">{error}</p>}
            <div className="pmk-actions">
              <button type="button" className="btn-outline" onClick={onClose}>Cancel</button>
              <button type="submit" className="btn-primary" disabled={busy}>{busy ? "Sending…" : "Send application"}</button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

export function PartnerMarketplace({ outlets, selectedOutletId, focusKind }) {
  const [data, setData]     = useState(null);
  const [kind, setKind]     = useState("card");
  const [applying, setApplying] = useState(null);

  useEffect(() => {
    api.get("/payments/partners").then(setData).catch(() => setData(null));
  }, []);
  useEffect(() => { if (focusKind?.kind) setKind(focusKind.kind); }, [focusKind]);

  if (!data) return null;
  const apps = data.applications || [];
  const openFor = (id) => apps.find(a => a.offeringId === id && OPEN.includes(a.status) && (!a.outletId || !selectedOutletId || a.outletId === selectedOutletId));
  const list = data.offerings.filter(o => o.kind === kind);

  return (
    <section className="pmk" id="pm-partners">
      <div className="pmk-head">
        <div>
          <h2>Get a machine or QR through Plato partners</h2>
          <p>Apply here in 2 minutes. The Plato team compares offers for you and sets it up to work with your POS.</p>
        </div>
        <ol className="pmk-how">
          <li><b>1</b>Apply here</li>
          <li><b>2</b>Plato calls you in 1 working day</li>
          <li><b>3</b>Partner does KYC & delivers — linked to Plato</li>
        </ol>
      </div>

      <div className="pmk-tabs" role="tablist">
        {Object.entries(data.kinds).map(([k, label]) => (
          <button key={k} type="button" role="tab" aria-selected={kind === k}
            className={kind === k ? "active" : ""} onClick={() => setKind(k)}>{label}s</button>
        ))}
      </div>

      <div className="pmk-grid">
        {list.map(o => {
          const open = openFor(o.id);
          return (
            <article key={o.id} className="pmk-card">
              <div className="pmk-card-top">
                <Logo o={o} />
                <span className={`pm-badge ${o.plato.live ? "ok" : "muted"}`}>{o.plato.live ? "Works with Plato" : "Plato link rolling out"}</span>
              </div>
              <h4>{o.title}</h4>
              <p>{o.summary}</p>
              {open ? (
                <span className={`pm-badge ${STATUS[open.status]?.[0] || "warn"} pmk-applied`}>{STATUS[open.status]?.[1] || open.status}</span>
              ) : (
                <button type="button" className="pmk-apply" onClick={() => setApplying(o)}>Apply through Plato</button>
              )}
            </article>
          );
        })}
      </div>

      {apps.length > 0 && (
        <div className="pmk-mine">
          <h3>Your applications</h3>
          {apps.map(a => (
            <div key={a.id} className="pmk-mine-row">
              <span><strong>{a.title}</strong>{a.outletName ? ` · ${a.outletName}` : ""}</span>
              <span className="pmk-date">{new Date(a.createdAt).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}</span>
              <span className={`pm-badge ${STATUS[a.status]?.[0] || "muted"}`}>{STATUS[a.status]?.[1] || a.status}</span>
            </div>
          ))}
        </div>
      )}

      {applying && (
        <ApplyModal offering={applying} outlets={outlets} defaultOutletId={selectedOutletId}
          salesRanges={data.salesRanges} callTimes={data.callTimes}
          onClose={() => setApplying(null)}
          onDone={(app) => setData(d => ({ ...d, applications: [app, ...(d.applications || [])] }))} />
      )}
    </section>
  );
}
