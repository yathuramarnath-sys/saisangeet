import { useEffect, useState } from "react";
import { PartnerMarketplace } from "./PartnerMarketplace";
import { api } from "../../lib/api";

/**
 * Payments — how customers pay at each outlet.
 * Each method explains what the customer sees, what changes for staff, and
 * how to connect an existing account or apply for one. Money always settles
 * to the restaurant's own bank account; Plato never holds it.
 */

const DEFAULT_CONFIG = {
  cash:   { enabled: true,  label: "Cash" },
  upi:    { enabled: true,  label: "UPI", mode: "static", staticUpiId: "", staticQrUrl: "", paytmMerchantId: "", paytmMerchantKey: "", paytmMerchantKeySet: false, paytmMode: "STAGING" },
  card:   { enabled: false, label: "Card", hasEdc: false, edcLabel: "Card Machine", provider: "" },
  credit: { enabled: false, label: "Credit" },
};

const CARD_PROVIDERS = ["Paytm", "Pine Labs", "Razorpay POS", "BharatPe", "PhonePe", "HDFC Bank", "ICICI Bank", "SBI", "Axis Bank", "Mswipe", "Other"];

function merge(saved) {
  if (!saved) return structuredClone(DEFAULT_CONFIG);
  return {
    cash:   { ...DEFAULT_CONFIG.cash,   ...saved.cash },
    upi:    { ...DEFAULT_CONFIG.upi,    ...saved.upi, paytmMerchantKey: "" },
    card:   { ...DEFAULT_CONFIG.card,   ...saved.card },
    credit: { ...DEFAULT_CONFIG.credit, ...saved.credit },
  };
}

const looksLikeMid = (v) => /^[A-Za-z0-9]{8,40}$/.test(String(v || "").trim());

function Toggle({ checked, onChange, label }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label}
      className={`pm-toggle ${checked ? "on" : ""}`} onClick={() => onChange(!checked)} />
  );
}

function Badge({ tone, children }) {
  return <span className={`pm-badge ${tone}`}>{children}</span>;
}

/** "What the customer sees / What changes for your staff" pair. */
function Impact({ customer, staff }) {
  return (
    <div className="pm-impact">
      <div><small>Customer</small><p>{customer}</p></div>
      <div><small>Your staff</small><p>{staff}</p></div>
    </div>
  );
}

function Steps({ items }) {
  return (
    <ol className="pm-steps">
      {items.map((t, i) => <li key={i}><b>{i + 1}</b><span>{t}</span></li>)}
    </ol>
  );
}

// ── PhonePe Business (account-wide, saved on its own) ──────────────────────

function PhonePeConnect({ phonePe, onSaved }) {
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({ merchantId: "", saltKey: "", saltIndex: "1", mode: "UAT" });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg]   = useState(null);
  const set = (p) => setForm(f => ({ ...f, ...p }));

  useEffect(() => {
    if (phonePe) setForm({ merchantId: phonePe.merchantId || "", saltKey: "", saltIndex: phonePe.saltIndex || "1", mode: phonePe.mode || "UAT" });
  }, [phonePe]);

  async function save(enabled) {
    setMsg(null);
    if (enabled) {
      if (!looksLikeMid(form.merchantId)) { setMsg(["err", "PhonePe Merchant ID looks wrong — copy it from PhonePe Business → Developer settings."]); return; }
      if (!form.saltKey.trim() && !phonePe?.saltKeySet) { setMsg(["err", "Paste the Salt Key."]); return; }
    }
    setBusy(true);
    try {
      await api.post("/payments/phonepe/config", { ...form, merchantId: form.merchantId.trim(), enabled });
      const fresh = await api.get("/payments/phonepe/config");
      onSaved(fresh);
      setForm(f => ({ ...f, saltKey: "" }));
      setMsg(["ok", enabled ? "✓ PhonePe connected — the POS shows a PhonePe QR button" : "PhonePe turned off"]);
      if (enabled) setOpen(false);
    } catch (err) {
      setMsg(["err", err?.message || "Could not save"]);
    } finally {
      setBusy(false);
    }
  }

  const connected = !!phonePe?.configured;
  return (
    <div className="pm-provider pm-provider-alt">
      <div className="pm-provider-head">
        <strong>PhonePe Business</strong>
        {connected ? <Badge tone={phonePe.mode === "PRODUCTION" ? "ok" : "warn"}>{phonePe.mode === "PRODUCTION" ? "Connected" : "Connected · Test"}</Badge> : <Badge tone="muted">Not connected</Badge>}
      </div>
      <p>Already use PhonePe Business? Connect it and the POS shows a PhonePe QR that confirms the bill by itself. Works for all outlets.</p>
      {!open && (
        <button type="button" className="pm-link pm-link-btn" onClick={() => setOpen(true)}>{connected ? "Change PhonePe keys →" : "Connect PhonePe →"}</button>
      )}
      {open && (
        <div className="pm-pp-form">
          <details className="pm-help">
            <summary>Where do I find these? (2 min)</summary>
            <Steps items={[
              "Log in to business.phonepe.com on a computer.",
              "Open Developer settings / API keys and choose Production.",
              "Copy the Merchant ID, Salt Key and Salt Index here.",
            ]} />
          </details>
          <label className="pm-field"><span>Merchant ID</span>
            <input value={form.merchantId} onChange={e => set({ merchantId: e.target.value })} autoComplete="off" name="phonepe-mid" placeholder="e.g. PLATOSHOP123" /></label>
          <div className="pmk-row">
            <label className="pm-field"><span>Salt Key</span>
              <input type="password" value={form.saltKey} onChange={e => set({ saltKey: e.target.value })} autoComplete="new-password" name="phonepe-key"
                placeholder={phonePe?.saltKeySet ? "•••••••• saved — leave empty to keep" : "Paste the salt key"} /></label>
            <label className="pm-field pm-field-xs"><span>Salt Index</span>
              <input value={form.saltIndex} onChange={e => set({ saltIndex: e.target.value.replace(/\D/g, "").slice(0, 3) })} inputMode="numeric" /></label>
          </div>
          <div className="pm-env">
            <span>Mode</span>
            <div className="pm-seg">
              <button type="button" className={form.mode === "PRODUCTION" ? "active" : ""} onClick={() => set({ mode: "PRODUCTION" })}>Live</button>
              <button type="button" className={form.mode !== "PRODUCTION" ? "active" : ""} onClick={() => set({ mode: "UAT" })}>Test</button>
            </div>
          </div>
          <div className="pm-pp-actions">
            {connected && <button type="button" className="btn-outline" disabled={busy} onClick={() => save(false)}>Turn off</button>}
            <button type="button" className="btn-outline" onClick={() => { setOpen(false); setMsg(null); }}>Cancel</button>
            <button type="button" className="btn-primary" disabled={busy} onClick={() => save(true)}>{busy ? "Saving…" : "Connect PhonePe"}</button>
          </div>
        </div>
      )}
      {msg && <p className={msg[0] === "ok" ? "pm-ok" : "pm-err"}>{msg[1]}</p>}
    </div>
  );
}

// ── UPI / QR ─────────────────────────────────────────────────────────────────

function UpiCard({ upi, set, phonePe, setPhonePe, onApply }) {
  const mode = upi.mode;
  const paytmReady = mode === "paytm_dynamic" && looksLikeMid(upi.paytmMerchantId) && (upi.paytmMerchantKeySet || upi.paytmMerchantKey);
  const status = !upi.enabled ? ["off", "Off"]
    : mode === "paytm_dynamic" ? (paytmReady ? (upi.paytmMode === "PRODUCTION" ? ["ok", "Auto-confirm · Live"] : ["warn", "Test mode"]) : ["warn", "Finish setup"])
    : ["muted", "Manual check"];
  const midWrong = mode === "paytm_dynamic" && upi.paytmMerchantId && !looksLikeMid(upi.paytmMerchantId);

  return (
    <section className={`pm-card ${upi.enabled ? "" : "is-off"}`}>
      <header className="pm-card-head">
        <span className="pm-icon">📲</span>
        <div>
          <h3>UPI QR <Badge tone={status[0]}>{status[1]}</Badge></h3>
          <p>GPay, PhonePe, Paytm, any UPI app · <strong>usually 0% fee</strong></p>
        </div>
        <Toggle checked={upi.enabled} onChange={v => set({ enabled: v })} label="UPI on/off" />
      </header>

      {upi.enabled && (
        <div className="pm-card-body">
          <p className="pm-q">How should customers pay by UPI?</p>
          <div className="pm-options">
            <button type="button" className={`pm-option ${mode === "paytm_dynamic" ? "selected" : ""}`}
              onClick={() => set({ mode: "paytm_dynamic" })}>
              <span className="pm-option-title">Smart QR on the bill <Badge tone="ok">Recommended</Badge></span>
              <span>QR with the exact amount is printed on every bill. Bill closes itself when paid.</span>
            </button>
            <button type="button" className={`pm-option ${mode === "static" ? "selected" : ""}`}
              onClick={() => set({ mode: "static" })}>
              <span className="pm-option-title">Your shop QR sticker</span>
              <span>Customer types the amount. Cashier checks the phone screen and marks paid.</span>
            </button>
          </div>

          {mode === "paytm_dynamic" && (
            <>
              <Impact
                customer="Scans the QR on the bill — amount is already filled in. No typing, no wrong amounts."
                staff="Nothing to check. The bill turns Paid in the POS by itself, with the UPI reference saved."
              />

              <div className="pm-provider">
                <div className="pm-provider-head">
                  <strong>Paytm for Business</strong>
                  {upi.paytmMerchantKeySet && looksLikeMid(upi.paytmMerchantId) && <Badge tone="ok">Connected</Badge>}
                </div>

                <details className="pm-help" open={!upi.paytmMerchantKeySet}>
                  <summary>Already have Paytm for Business? Find your keys (2 min)</summary>
                  <Steps items={[
                    "Log in to your Paytm for Business dashboard on a computer.",
                    "Go to Developer Settings → API Keys and choose Production (live) keys.",
                    "Copy the Merchant ID (MID) and Merchant Key and paste them below.",
                  ]} />
                  <p className="pm-help-note">
                    No Paytm business account yet? Apply at <a href="https://business.paytm.com/" target="_blank" rel="noreferrer">business.paytm.com</a> with
                    your PAN, GST and bank details — or ask the Plato team to help you apply. Money settles to your own bank account.
                  </p>
                </details>

                <div className="pm-fields">
                  <label className="pm-field">
                    <span>Merchant ID (MID)</span>
                    <input value={upi.paytmMerchantId} autoComplete="off" name="paytm-mid" spellCheck={false}
                      onChange={e => set({ paytmMerchantId: e.target.value.trim() })} placeholder="e.g. AbCdEf12345678901234" />
                    {midWrong && <em className="pm-err">This doesn't look like a Paytm MID — it's a code of letters and numbers, not an email or phone.</em>}
                  </label>
                  <label className="pm-field">
                    <span>Merchant Key</span>
                    <input type="password" value={upi.paytmMerchantKey} autoComplete="new-password" name="paytm-key"
                      onChange={e => set({ paytmMerchantKey: e.target.value })}
                      placeholder={upi.paytmMerchantKeySet ? "•••••••• saved — leave empty to keep" : "Paste the merchant key"} />
                  </label>
                </div>

                <div className="pm-env">
                  <span>Mode</span>
                  <div className="pm-seg">
                    <button type="button" className={upi.paytmMode === "PRODUCTION" ? "active" : ""} onClick={() => set({ paytmMode: "PRODUCTION" })}>Live</button>
                    <button type="button" className={upi.paytmMode !== "PRODUCTION" ? "active" : ""} onClick={() => set({ paytmMode: "STAGING" })}>Test</button>
                  </div>
                </div>
                {upi.paytmMode !== "PRODUCTION" && (
                  <p className="pm-warn">⚠️ Test mode uses Paytm's sandbox — <strong>no real money</strong>. Switch to Live with your production keys before customers pay.</p>
                )}
              </div>

              <PhonePeConnect phonePe={phonePe} onSaved={setPhonePe} />
              <p className="pm-help-note">No Paytm or PhonePe business account? <button type="button" className="pm-link pm-link-btn" onClick={() => onApply("qr")}>Apply through Plato →</button></p>
            </>
          )}

          {mode === "static" && (
            <>
              <Impact
                customer="Scans your shop QR and types the amount."
                staff="Must check the customer's phone screen, then tap UPI in the POS. Wrong amounts and fake screenshots are possible."
              />
              <label className="pm-field">
                <span>Your UPI ID <small>(printed on the bill)</small></span>
                <input value={upi.staticUpiId} onChange={e => set({ staticUpiId: e.target.value.trim() })} placeholder="yourshop@paytm" />
              </label>
              <p className="pm-tip">💡 Switch to <strong>Smart QR on the bill</strong> to stop checking screens and close bills automatically.</p>
            </>
          )}

          <label className="pm-field pm-field-inline">
            <span>POS button name</span>
            <input value={upi.label} onChange={e => set({ label: e.target.value })} placeholder="UPI" />
          </label>
        </div>
      )}
    </section>
  );
}

// ── Card machine ─────────────────────────────────────────────────────────────

function CardCard({ card, set, onApply }) {
  const status = !card.enabled ? ["off", "Off"] : card.hasEdc ? ["muted", "Manual entry"] : ["warn", "Add machine"];
  return (
    <section className={`pm-card ${card.enabled ? "" : "is-off"}`}>
      <header className="pm-card-head">
        <span className="pm-icon">💳</span>
        <div>
          <h3>Card machine <Badge tone={status[0]}>{status[1]}</Badge></h3>
          <p>Debit / credit cards, tap & pay · fee charged by your bank or provider</p>
        </div>
        <Toggle checked={card.enabled} onChange={v => set({ enabled: v })} label="Card on/off" />
      </header>

      {!card.enabled && (
        <div className="pm-card-foot">
          <span>No card machine yet?</span>
          <button type="button" className="pm-link pm-link-btn" onClick={() => onApply("card")}>Get a Plato-linked machine →</button>
        </div>
      )}

      {card.enabled && (
        <div className="pm-card-body">
          <label className="pm-check">
            <input type="checkbox" checked={!!card.hasEdc} onChange={e => set({ hasEdc: e.target.checked })} />
            <span>We have a card machine (EDC)</span>
          </label>

          {card.hasEdc && (
            <label className="pm-field">
              <span>Whose machine?</span>
              <select value={card.provider || ""} onChange={e => set({ provider: e.target.value, edcLabel: e.target.value ? `${e.target.value} EDC` : card.edcLabel })}>
                <option value="">Choose provider…</option>
                {CARD_PROVIDERS.map(p => <option key={p} value={p}>{p}</option>)}
              </select>
            </label>
          )}

          <Impact
            customer="Taps or inserts the card on your machine. Can add a tip."
            staff="Enter the bill amount on the machine, then tap Card in the POS and type the slip reference (and tip). Tips go to the waiter's account."
          />

          <div className="pm-soon">
            <strong>Coming soon — no typing on the machine</strong>
            <p>With a Plato-linked machine the bill amount goes from the POS to the machine and the bill closes itself after payment. Rolling out partner by partner.</p>
          </div>

          <div className="pm-apply-cta">
            <div>
              <strong>{card.hasEdc ? "Want a Plato-linked machine?" : "Need a card machine?"}</strong>
              <p>Apply through Plato — we compare partner offers and set the machine up to work with your POS.</p>
            </div>
            <button type="button" className="btn-primary" onClick={() => onApply("card")}>See machines</button>
          </div>

          <label className="pm-field pm-field-inline">
            <span>POS button name</span>
            <input value={card.label} onChange={e => set({ label: e.target.value })} placeholder="Card" />
          </label>
        </div>
      )}
    </section>
  );
}

// ── Cash / Credit (simple) ───────────────────────────────────────────────────

function SimpleCard({ icon, title, sub, cfg, set, customer, staff, placeholder }) {
  return (
    <section className={`pm-card pm-card-sm ${cfg.enabled ? "" : "is-off"}`}>
      <header className="pm-card-head">
        <span className="pm-icon">{icon}</span>
        <div>
          <h3>{title} <Badge tone={cfg.enabled ? "ok" : "off"}>{cfg.enabled ? "On" : "Off"}</Badge></h3>
          <p>{sub}</p>
        </div>
        <Toggle checked={cfg.enabled} onChange={v => set({ enabled: v })} label={`${title} on/off`} />
      </header>
      {cfg.enabled && (
        <div className="pm-card-body">
          <Impact customer={customer} staff={staff} />
          <label className="pm-field pm-field-inline">
            <span>POS button name</span>
            <input value={cfg.label} onChange={e => set({ label: e.target.value })} placeholder={placeholder} />
          </label>
        </div>
      )}
    </section>
  );
}

// ── Page ─────────────────────────────────────────────────────────────────────

export function PaymentConfigPage() {
  const [outlets, setOutlets]       = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [config, setConfig]         = useState(DEFAULT_CONFIG);
  const [dirty, setDirty]           = useState(false);
  const [saving, setSaving]         = useState(false);
  const [saved, setSaved]           = useState(false);
  const [error, setError]           = useState(null);
  const [loading, setLoading]       = useState(true);
  const [phonePe, setPhonePe]       = useState(null);
  const [applyFocus, setApplyFocus] = useState(null);

  useEffect(() => {
    api.get("/outlets").then(list => {
      setOutlets(list || []);
      if (list?.length > 0) setSelectedId(list[0].id);
    }).catch(() => {}).finally(() => setLoading(false));
    api.get("/payments/phonepe/config").then(setPhonePe).catch(() => setPhonePe(null));
  }, []);

  useEffect(() => {
    if (!selectedId) return;
    const outlet = outlets.find(o => o.id === selectedId);
    setConfig(merge(outlet?.paymentConfig));
    setSaved(false); setDirty(false); setError(null);
  }, [selectedId, outlets]);

  const setMethod = (method) => (patch) => {
    setConfig(c => ({ ...c, [method]: { ...c[method], ...patch } }));
    setSaved(false); setDirty(true);
  };

  async function handleSave() {
    if (!selectedId) return;
    const u = config.upi;
    if (u.enabled && u.mode === "paytm_dynamic") {
      if (!looksLikeMid(u.paytmMerchantId)) { setError("Enter a valid Paytm Merchant ID (letters and numbers, not an email)."); return; }
      if (!u.paytmMerchantKeySet && !u.paytmMerchantKey) { setError("Enter the Paytm Merchant Key."); return; }
    }
    setSaving(true); setError(null);
    try {
      const paytm = u.mode === "paytm_dynamic";
      const cleaned = {
        cash:   { enabled: config.cash.enabled, label: config.cash.label || "Cash" },
        upi: {
          enabled:          u.enabled,
          label:            u.label || "UPI",
          mode:             u.mode,
          staticUpiId:      u.mode === "static" ? u.staticUpiId : "",
          staticQrUrl:      u.mode === "static" ? u.staticQrUrl : "",
          paytmMerchantId:  paytm ? u.paytmMerchantId.trim() : "",
          paytmMerchantKey: paytm ? u.paytmMerchantKey.trim() : "",   // empty = keep the saved key
          paytmMode:        paytm ? u.paytmMode : "STAGING",
        },
        card: {
          enabled:  config.card.enabled,
          label:    config.card.label || "Card",
          hasEdc:   config.card.hasEdc,
          provider: config.card.hasEdc ? (config.card.provider || "") : "",
          edcLabel: config.card.hasEdc ? (config.card.edcLabel || "Card Machine") : "",
        },
        credit: { enabled: config.credit.enabled, label: config.credit.label || "Credit" },
      };
      const res = await api.patch(`/outlets/${selectedId}/payment-config`, { paymentConfig: cleaned });
      const nextCfg = res?.paymentConfig || { ...cleaned, upi: { ...cleaned.upi, paytmMerchantKey: "", paytmMerchantKeySet: paytm } };
      setOutlets(prev => prev.map(o => o.id === selectedId ? { ...o, paymentConfig: nextCfg } : o));
      setSaved(true); setDirty(false);
    } catch (e) {
      setError(e?.message || "Could not save. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  const outlet = outlets.find(o => o.id === selectedId);

  function openApply(kind) {
    setApplyFocus({ kind, at: Date.now() });
    requestAnimationFrame(() => document.getElementById("pm-partners")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }

  return (
    <div className="page-shell pm-page">
      <header className="pm-hero">
        <div>
          <p className="pm-eyebrow">Payments</p>
          <h1>How your customers pay</h1>
          <p className="pm-sub">Use your existing bank, Paytm or PhonePe account — or apply through our partners. <strong>Money goes straight to your bank. Plato never holds it.</strong></p>
        </div>
        <ol className="pm-flow">
          <li><span>1</span><div><strong>Customer pays</strong><small>Cash, UPI QR or card</small></div></li>
          <li><span>2</span><div><strong>Bill settles</strong><small>Auto with Smart QR</small></div></li>
          <li><span>3</span><div><strong>Reports match</strong><small>Reference saved per bill</small></div></li>
        </ol>
      </header>

      {outlets.length > 1 && (
        <div className="pm-outlets">
          {outlets.map(o => (
            <button key={o.id} type="button" className={`pm-outlet ${o.id === selectedId ? "active" : ""}`}
              onClick={() => setSelectedId(o.id)}>{o.name}</button>
          ))}
        </div>
      )}

      {loading ? (
        <div className="pm-empty">Loading…</div>
      ) : !outlet ? (
        <div className="pm-empty">No outlets yet. Add an outlet first.</div>
      ) : (
        <>
          <p className="pm-outlet-label">Settings for <strong>{outlet.name}</strong></p>

          <div className="pm-grid">
            <UpiCard upi={config.upi} set={setMethod("upi")} phonePe={phonePe} setPhonePe={setPhonePe} onApply={openApply} />
            <CardCard card={config.card} set={setMethod("card")} onApply={openApply} />
            <SimpleCard icon="💵" title="Cash" sub="Counted in the drawer at shift close"
              cfg={config.cash} set={setMethod("cash")} placeholder="Cash"
              customer="Pays cash at the counter or table."
              staff="POS shows change to return; cash is counted at shift close." />
            <SimpleCard icon="📒" title="Credit / Due" sub="Bill now, collect later"
              cfg={config.credit} set={setMethod("credit")} placeholder="Credit"
              customer="Regular / corporate customers pay later."
              staff="Pick the customer when billing. Dues show in Credit Ledger until collected." />
          </div>

          <PartnerMarketplace outlets={outlets} selectedOutletId={selectedId} focusKind={applyFocus} />

          <div className={`pm-save ${dirty ? "dirty" : ""}`}>
            <span className="pm-save-msg">
              {error ? <span className="pm-err">{error}</span>
                : saved ? <span className="pm-ok">✓ Saved — POS devices update in a few seconds</span>
                : dirty ? "You have unsaved changes" : "All changes saved"}
            </span>
            <button type="button" className="btn-primary pm-save-btn" onClick={handleSave} disabled={saving || !dirty}>
              {saving ? "Saving…" : "Save changes"}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
