/**
 * MenuPage — branch menu, cart bar and checkout sheet.
 * Prices shown here are for display; the backend quote is the source of truth.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { api, load, save, session, rupees, prettyTime, prettyPhone, loadRazorpay, directionsUrl } from "./api";
import { BrandMark, BrandBanner, SellerFooter } from "./App";
import { LocationPicker } from "./LocationPicker";

// ── cart (per brand + branch, in localStorage) ────────────────────────────────

function useCart(storeSlug, branchSlug) {
  const key = `plato-cart:${storeSlug}:${branchSlug}`;
  const [cart, setCart] = useState(() => load(key, {}));   // { [itemId]: qty }
  useEffect(() => { save(key, Object.keys(cart).length ? cart : null); }, [key, cart]);
  const setQty = (id, qty) => setCart(c => {
    const next = { ...c };
    if (qty > 0) next[id] = Math.min(qty, 50); else delete next[id];
    return next;
  });
  // Clear storage directly too — the page navigates away before the effect above runs
  const clear = () => { save(key, null); setCart({}); };
  return { cart, setQty, clear };
}

// ── pieces ───────────────────────────────────────────────────────────────────

function FoodMark({ item }) {
  const kind = item.veg ? "veg" : item.egg ? "egg" : "nonveg";
  return <span className={`food-mark ${kind}`} aria-label={kind === "veg" ? "Veg" : kind === "egg" ? "Egg" : "Non-veg"} />;
}

function Stepper({ qty, onChange, small }) {
  return (
    <div className={`stepper${small ? " small" : ""}`}>
      <button type="button" aria-label="Remove one" onClick={() => onChange(qty - 1)}>−</button>
      <span>{qty}</span>
      <button type="button" aria-label="Add one" onClick={() => onChange(qty + 1)}>+</button>
    </div>
  );
}

function ItemRow({ item, qty, onQty, canOrder }) {
  return (
    <li className={`item${item.available ? "" : " item-off"}`}>
      <div className="item-info">
        <FoodMark item={item} />
        <h4>{item.name}</h4>
        <div className="item-price">{rupees(item.price)}</div>
        {item.description && <p className="item-desc">{item.description}</p>}
      </div>
      <div className="item-side">
        {item.imageUrl && <img src={item.imageUrl} alt="" loading="lazy" />}
        {!item.available ? (
          <span className="item-note">
            {item.soldOut ? "Sold out" : item.availableFrom ? `From ${prettyTime(item.availableFrom)}` : "Unavailable"}
          </span>
        ) : qty > 0 ? (
          <Stepper qty={qty} onChange={onQty} />
        ) : (
          <button type="button" className="add-btn" disabled={!canOrder} onClick={() => onQty(1)}>ADD</button>
        )}
      </div>
    </li>
  );
}

function ModeToggle({ branch, mode, setMode }) {
  if (!(branch.pickup.enabled && branch.delivery.enabled)) return null;
  return (
    <div className="mode-toggle" role="tablist">
      {["pickup", "delivery"].map(m => (
        <button key={m} type="button" role="tab" aria-selected={mode === m}
          className={mode === m ? "active" : ""} onClick={() => setMode(m)}>
          {m === "pickup" ? "🛍️ Pickup" : "🛵 Delivery"}
        </button>
      ))}
    </div>
  );
}

// ── login (phone + OTP) ──────────────────────────────────────────────────────

/**
 * "Continue with WhatsApp": the customer sends one pre-filled message to the
 * Plato number; that message proves the number, and this page logs in by
 * itself (polling). No SMS / template needed. OTP stays as a fallback.
 */
function WhatsAppLogin({ slug, branch, onDone, onOff }) {
  const [wa, setWa]       = useState(null);
  const [state, setState] = useState("loading");   // loading | ready | waiting | expired | off
  const doneRef = useRef(false);
  useEffect(() => { if (state === "off") onOff?.(); }, [state]);   // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let alive = true;
    api.startWaLogin(slug, branch)
      .then(r => { if (alive) { setWa(r); setState("ready"); } })
      .catch(() => alive && setState("off"));
    return () => { alive = false; };
  }, [slug, branch]);

  useEffect(() => {
    if (!wa) return undefined;
    let timer;
    const check = async () => {
      if (doneRef.current) return;
      try {
        const r = await api.pollWaLogin(wa.code, wa.pollKey);
        if (r.status === "done" && !doneRef.current) {
          doneRef.current = true;
          const auth = { token: r.token, phone: r.phone };
          session.set(auth);
          onDone(auth);
        }
      } catch (err) {
        if (err.status === 400 || err.status === 404) { setWa(null); setState("expired"); }
      }
    };
    timer = setInterval(check, 2500);
    const onVis = () => document.visibilityState === "visible" && check();
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("focus", onVis);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("focus", onVis);
    };
  }, [wa, onDone]);

  if (state === "off") return null;
  if (state === "expired") {
    return (
      <button type="button" className="btn btn-wa" onClick={() => { setWa(null); setState("loading");
        api.startWaLogin(slug, branch).then(r => { setWa(r); setState("ready"); }).catch(() => setState("off")); }}>
        Try WhatsApp login again
      </button>
    );
  }
  return (
    <div className="wa-login">
      <a className={`btn btn-wa${!wa ? " disabled" : ""}`} href={wa?.waLink || undefined}
        target="_blank" rel="noopener noreferrer" aria-disabled={!wa}
        onClick={() => setState("waiting")}>
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2c-1.5 0-3-.4-4.3-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5c-.2 0-.4.1-.7.3-.2.3-.9.9-.9 2.2s.9 2.5 1 2.7c.1.2 1.8 2.8 4.4 3.9 1.6.7 2.3.8 3.1.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.3-.2-.5-.3Z"/></svg>
        {wa ? "Continue with WhatsApp" : "Loading…"}
      </a>
      {state === "waiting"
        ? <small className="muted">Tap <b>Send</b> in WhatsApp, then come back here — you'll be logged in automatically.</small>
        : <small className="muted">Opens WhatsApp with a message ready. Just tap Send. Order updates come to this WhatsApp number.</small>}
    </div>
  );
}

export function LoginBox({ onDone, slug, branch }) {
  const [phone, setPhone] = useState("");
  const [code, setCode]   = useState("");
  const [sent, setSent]   = useState(null);
  const [busy, setBusy]   = useState(false);
  const [error, setError] = useState("");

  async function send(e) {
    e?.preventDefault();
    setBusy(true); setError("");
    try {
      const r = await api.sendOtp(phone);
      setSent(r);
      if (r.devCode) setCode(r.devCode);   // development only
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  async function verify(e) {
    e.preventDefault();
    setBusy(true); setError("");
    try {
      const auth = await api.verifyOtp(phone, code);
      session.set(auth);
      onDone(auth);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }

  // WhatsApp login is the way in; the SMS code shows only if WhatsApp login can't start
  const [waOff, setWaOff] = useState(!slug);

  return (
    <div className="login-box">
      {slug && !sent && !waOff && <WhatsAppLogin slug={slug} branch={branch} onDone={onDone} onOff={() => setWaOff(true)} />}
      {!waOff ? null : !sent ? (
        <form onSubmit={send}>
          <label className="field">
            <span>Mobile number</span>
            <div className="phone-input">
              <em>+91</em>
              <input type="tel" inputMode="numeric" autoComplete="tel-national" maxLength={14}
                placeholder="98765 43210" value={phone} onChange={e => setPhone(e.target.value)} />
            </div>
          </label>
          <button type="submit" className="btn btn-dark" disabled={busy || phone.replace(/\D/g, "").length < 10}>
            {busy ? "Sending…" : "Get OTP"}
          </button>
        </form>
      ) : (
        <form onSubmit={verify}>
          <label className="field">
            <span>Enter the 6-digit OTP sent to +91 {phone}</span>
            <input className="otp-input" type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={6}
              value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ""))} autoFocus />
          </label>
          {sent.devCode && <small className="muted">Test mode — OTP filled in automatically.</small>}
          <div className="row-gap">
            <button type="submit" className="btn btn-dark" disabled={busy || code.length !== 6}>
              {busy ? "Checking…" : "Verify"}
            </button>
            <button type="button" className="btn btn-link" onClick={() => { setSent(null); setCode(""); }}>Change number</button>
          </div>
        </form>
      )}
      {error && <p className="form-error">{error}</p>}
    </div>
  );
}

// ── offers (Owner → Discounts, switched on for website / WhatsApp) ───────────

function minutesLeft(iso) {
  return iso ? Math.max(0, Math.round((new Date(iso).getTime() - Date.now()) / 60000)) : null;
}

function OfferBanners({ offers }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!offers?.some(o => o.endsAt)) return undefined;
    const t = setInterval(() => tick(n => n + 1), 30000);
    return () => clearInterval(t);
  }, [offers]);
  const live = (offers || []).filter(o => minutesLeft(o.endsAt) !== 0);
  if (!live.length) return null;
  return (
    <div className="offers">
      {live.map(o => {
        const mins = minutesLeft(o.endsAt);
        const deal = mins !== null && mins <= 90;
        return (
          <div key={o.id} className={`offer${deal ? " deal" : ""}`}>
            <strong>{o.firstOrder ? "👋 " : deal ? "⏰ " : "🏷️ "}{o.name} · {o.text}</strong>
            <small>
              {o.firstOrder ? "On your first order here" : deal ? `Ends in ${mins} min` : o.till ? `Till ${o.till}` : "Applied automatically in your cart"}
            </small>
          </div>
        );
      })}
    </div>
  );
}

// ── checkout sheet ───────────────────────────────────────────────────────────

const NEW_ADDRESS = "new";

function Checkout({ store, branch, menu, cart, setQty, mode, setMode, customer, onLogin, onLogout, onClose, onPlaced }) {
  const [quote, setQuote]     = useState(null);
  const [quoting, setQuoting] = useState(false);
  const [profile, setProfile] = useState(() => ({ addressLabel: "Home", ...session.profile }));
  const [notes, setNotes]     = useState("");
  const [addressId, setAddressId] = useState(NEW_ADDRESS);
  const pay = menu.branch.payment;
  const [method, setMethod] = useState(pay.online ? "online" : "cash");
  const [payNote, setPayNote] = useState("");
  const loggedIn = !!customer || !!session.token;
  // Now or later ("order for later" — the branch offers time slots)
  const slots    = menu.branch.schedule?.[mode] || [];
  const [when, setWhen] = useState(menu.branch.open ? "now" : "later");
  const [slotAt, setSlotAt] = useState("");
  const scheduledFor = when === "later" ? (slots.find(sl => sl.at === slotAt)?.at || slots[0]?.at || "") : "";

  // Saved details fill in automatically once the profile arrives
  useEffect(() => {
    if (!customer) return;
    setProfile(p => ({ ...p, name: p.name || customer.name || "" }));
    setNotes(n => n || customer.preferences?.notes || "");
    const first = customer.addresses?.[0];
    if (first) chooseAddress(first);
  }, [customer]);   // eslint-disable-line react-hooks/exhaustive-deps

  function chooseAddress(a) {
    if (a === NEW_ADDRESS) {
      setAddressId(NEW_ADDRESS);
      setProfile(p => ({ ...p, address: "", landmark: "", lat: null, lng: null, addressLabel: "Other" }));
      return;
    }
    setAddressId(a.id);
    setProfile(p => ({ ...p, address: a.address, landmark: a.landmark || "", lat: a.lat, lng: a.lng, addressLabel: a.label }));
  }
  const [placing, setPlacing] = useState(false);
  const [error, setError]     = useState("");

  const items = useMemo(() => Object.entries(cart).map(([id, qty]) => ({ id, qty })), [cart]);
  const byId  = useMemo(() => Object.fromEntries(menu.items.map(i => [i.id, i])), [menu.items]);

  useEffect(() => {
    if (!items.length) { setQuote(null); return; }
    let alive = true;
    setQuoting(true);
    const t = setTimeout(() => {
      api.quote(store.slug, branch.slug, { mode, items, lat: profile.lat, lng: profile.lng, scheduledFor: scheduledFor || undefined })
        .then(q => alive && setQuote(q))
        .catch(err => alive && setError(err.message))
        .finally(() => alive && setQuoting(false));
    }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [store.slug, branch.slug, mode, items, profile.lat, profile.lng, loggedIn, scheduledFor]);   // login → first-order offer

  const needsAddress = mode === "delivery";
  const detailsOk = profile.name.trim() && (!needsAddress || profile.address.trim().length >= 8);
  const canPlace  = quote?.canOrder && loggedIn && detailsOk && !placing && !quoting;

  const orderBody = () => ({
    mode, items, payment: method, notes,
    scheduledFor: scheduledFor || undefined,
    name: profile.name, address: profile.address, landmark: profile.landmark,
    lat: profile.lat, lng: profile.lng,
    addressId: addressId === NEW_ADDRESS ? undefined : addressId,
    addressLabel: profile.addressLabel,
  });

  /** Razorpay confirmed on the customer's side → backend verifies and sends the order to the restaurant. */
  async function confirmPayment(resp, attempt = 0) {
    setPayNote("Payment received — confirming your order…");
    try {
      const order = await api.verifyPayment(store.slug, resp);
      if (order.pending && attempt < 6) return setTimeout(() => confirmPayment(resp, attempt + 1), 2000);
      if (order.pending) { setPayNote(""); setPlacing(false); onPlaced(null); return; }
      onPlaced(order);
    } catch (err) {
      setPayNote("");
      setPlacing(false);
      setError(err.message);
    }
  }

  async function payOnline() {
    const { payment } = await api.placeOrder(store.slug, branch.slug, orderBody());
    const Razorpay = await loadRazorpay();
    const rzp = new Razorpay({
      key:         payment.keyId,
      order_id:    payment.orderId,
      amount:      payment.amount,
      currency:    payment.currency,
      name:        payment.name,
      description: payment.description,
      prefill:     payment.prefill,
      theme:       { color: "#0f7a55" },
      handler:     (resp) => confirmPayment(resp),
      modal:       { ondismiss: () => { setPlacing(false); setError("Payment cancelled. Your order was not placed."); } },
    });
    rzp.on("payment.failed", (e) => setError(e?.error?.description || "Payment failed. Please try again."));
    rzp.open();
  }

  async function place() {
    setPlacing(true); setError("");
    session.saveProfile({ name: profile.name, address: profile.address, landmark: profile.landmark });
    try {
      if (method === "online") return await payOnline();   // placing stays true until Razorpay finishes
      const order = await api.placeOrder(store.slug, branch.slug, orderBody());
      onPlaced(order);
      setPlacing(false);
    } catch (err) {
      if (err.status === 401) onLogout();
      setError(err.message);
      setPlacing(false);
    }
  }

  const set = (k) => (e) => setProfile(p => ({ ...p, [k]: e.target.value }));

  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-label="Your order">
      <header className="sheet-head">
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Back to menu">←</button>
        <div>
          <h2>Your order</h2>
          <small>{store.name} · {branch.name}</small>
        </div>
      </header>

      <div className="sheet-body">
        {!items.length && <p className="muted center">Your cart is empty.</p>}

        <ModeToggle branch={menu.branch} mode={mode} setMode={setMode} />

        {items.length > 0 && (
          <section className="card">
            <ul className="cart-lines">
              {items.map(({ id, qty }) => {
                const item = byId[id];
                if (!item) return null;
                return (
                  <li key={id}>
                    <FoodMark item={item} />
                    <span className="cart-name">{item.name}</span>
                    <Stepper small qty={qty} onChange={q => setQty(id, q)} />
                    <span className="cart-amt">{rupees(item.price * qty)}</span>
                  </li>
                );
              })}
            </ul>
            <textarea className="notes" rows={2} maxLength={300} placeholder="Cooking instructions (optional) — e.g. less spicy"
              value={notes} onChange={e => setNotes(e.target.value)} />
          </section>
        )}

        {items.length > 0 && (menu.branch.schedule?.enabled) && (
          <section className="card when-card">
            <h3>When?</h3>
            <div className="mode-toggle when-seg" role="tablist">
              <button type="button" role="tab" aria-selected={when === "now"} className={when === "now" ? "active" : ""}
                disabled={!menu.branch.open} onClick={() => setWhen("now")}>
                {menu.branch.open ? `Now · ~${mode === "delivery" ? menu.branch.delivery.etaMins : menu.branch.pickup.prepMins} min` : "Now · closed"}
              </button>
              <button type="button" role="tab" aria-selected={when === "later"} className={when === "later" ? "active" : ""}
                disabled={!slots.length} onClick={() => setWhen("later")}>
                ⏰ Later
              </button>
            </div>
            {when === "later" && (slots.length ? (
              <label className="field">
                <span>{mode === "delivery" ? "Deliver at" : "Ready for pickup at"}</span>
                <select value={scheduledFor} onChange={e => setSlotAt(e.target.value)}>
                  {["Today", "Tomorrow"].map(day => {
                    const list = slots.filter(sl => sl.day === day);
                    return list.length ? (
                      <optgroup key={day} label={day}>
                        {list.map(sl => <option key={sl.at} value={sl.at}>{day} · {sl.time}</option>)}
                      </optgroup>
                    ) : null;
                  })}
                </select>
              </label>
            ) : <p className="form-error">No {mode} times left — try {mode === "delivery" ? "pickup" : "delivery"}.</p>)}
          </section>
        )}

        {quote && (
          <section className="card bill">
            <h3>Bill details</h3>
            <div><span>Item total</span><span>{rupees(quote.subtotal)}</span></div>
            {quote.discount > 0 && (
              <div className="bill-discount"><span>🏷️ {quote.offer?.name || "Offer"}</span><span>−{rupees(quote.discount)}</span></div>
            )}
            {quote.packing > 0 && <div><span>Packing</span><span>{rupees(quote.packing)}</span></div>}
            {quote.tax > 0 && <div><span>GST</span><span>{rupees(quote.tax)}</span></div>}
            {mode === "delivery" && (
              <div><span>Delivery fee{quote.distanceKm != null && quote.deliveryFee > 0 ? ` (${quote.distanceKm} km)` : ""}</span><span>{quote.deliveryFee > 0 ? rupees(quote.deliveryFee) : "FREE"}</span></div>
            )}
            <div className="bill-total"><span>To pay</span><span>{rupees(quote.total)}</span></div>
            {mode === "delivery" && quote.deliveryFee > 0 && menu.branch.delivery?.freeAbove > quote.subtotal && (
              <p className="bill-hint">Add {rupees(menu.branch.delivery.freeAbove - quote.subtotal)} more for free delivery</p>
            )}
            {quote.nextOffer && (
              <p className="bill-hint">Add {rupees(quote.nextOffer.addMore)} more to get {quote.nextOffer.text.split(" · ")[0]} ({quote.nextOffer.name})</p>
            )}
            {quote.loginOffer && !loggedIn && (
              <p className="bill-hint">👋 New here? Log in below — {quote.loginOffer.text} on your first order</p>
            )}
            {quote.compare && (
              <div className="save-box">
                <strong>💰 You save {rupees(quote.compare.savings)} by ordering here</strong>
                <span>On delivery apps this order costs about {rupees(quote.compare.appTotal)} · Here {rupees(quote.total)}</span>
              </div>
            )}
            {quote.errors?.map(e => <p key={e} className="form-error">{e}</p>)}
          </section>
        )}

        <section className="card">
          <h3>{mode === "delivery" ? "Delivery details" : "Pickup details"}</h3>
          {mode === "pickup" && (
            <p className="muted small">
              Collect from <strong>{branch.name}</strong>{menu.branch.address ? ` — ${menu.branch.address}` : ""}.
              Ready in about {menu.branch.pickup.prepMins} min.
            </p>
          )}
          {mode === "pickup" && menu.branch.location && (
            <a className="btn btn-outline directions-btn" href={directionsUrl(menu.branch.location)} target="_blank" rel="noreferrer">
              🧭 Get directions
            </a>
          )}
          <label className="field">
            <span>Your name</span>
            <input value={profile.name} onChange={set("name")} autoComplete="name" maxLength={60} />
          </label>
          {needsAddress && customer?.addresses?.length > 0 && (
            <div className="saved-addresses" role="radiogroup" aria-label="Saved addresses">
              {customer.addresses.map(a => (
                <button key={a.id} type="button" role="radio" aria-checked={addressId === a.id}
                  className={`addr-card${addressId === a.id ? " selected" : ""}`} onClick={() => chooseAddress(a)}>
                  <strong>{a.label === "Home" ? "🏠" : a.label === "Work" ? "🏢" : "📍"} {a.label}</strong>
                  <span>{a.address}{a.landmark ? ` · ${a.landmark}` : ""}</span>
                </button>
              ))}
              <button type="button" role="radio" aria-checked={addressId === NEW_ADDRESS}
                className={`addr-card add${addressId === NEW_ADDRESS ? " selected" : ""}`} onClick={() => chooseAddress(NEW_ADDRESS)}>
                <strong>＋ New address</strong>
              </button>
            </div>
          )}
          {needsAddress && addressId === NEW_ADDRESS && (
            <>
              <div className="label-chips" role="radiogroup" aria-label="Save address as">
                {["Home", "Work", "Other"].map(l => (
                  <button key={l} type="button" role="radio" aria-checked={profile.addressLabel === l}
                    className={profile.addressLabel === l ? "on" : ""} onClick={() => setProfile(p => ({ ...p, addressLabel: l }))}>
                    {l}
                  </button>
                ))}
              </div>
              <label className="field">
                <span>Full address</span>
                <textarea rows={2} value={profile.address} onChange={set("address")} autoComplete="street-address"
                  maxLength={300} placeholder="House no, street, area" />
              </label>
              <label className="field">
                <span>Landmark (optional)</span>
                <input value={profile.landmark} onChange={set("landmark")} maxLength={120} />
              </label>
            </>
          )}
          {needsAddress && (addressId === NEW_ADDRESS || profile.lat == null) && (
            <LocationPicker
              value={profile.lat != null ? { lat: profile.lat, lng: profile.lng } : null}
              shop={menu.branch.location}
              distanceKm={quote?.distanceKm}
              radiusKm={menu.branch.delivery?.radiusKm}
              onChange={({ lat, lng }) => setProfile(p => ({ ...p, lat, lng }))}
            />
          )}
        </section>

        <section className="card">
          <h3>Login</h3>
          {loggedIn ? (
            <p className="logged-in">
              ✅ {prettyPhone(session.phone)}
              <button type="button" className="btn btn-link" onClick={onLogout}>Change</button>
            </p>
          ) : (
            <LoginBox onDone={onLogin} slug={store.slug} branch={branch.slug} />
          )}
        </section>

        <section className="card">
          <h3>Payment</h3>
          {pay.online && (
            <label className={`pay-opt${method === "online" ? " selected" : ""}`}>
              <input type="radio" name="pay" checked={method === "online"} onChange={() => setMethod("online")} />
              <span>UPI / Card / Net banking <em>Pay now</em></span>
            </label>
          )}
          {pay.cash && (
            <label className={`pay-opt${method === "cash" ? " selected" : ""}`}>
              <input type="radio" name="pay" checked={method === "cash"} onChange={() => setMethod("cash")} />
              <span>{mode === "delivery" ? "Cash on delivery" : "Pay at counter"}</span>
            </label>
          )}
          {payNote && <p className="muted small">{payNote}</p>}
          <p className="payee-note">
            Your payment goes to <strong>{store.seller?.legalName || store.name}</strong>
            {store.seller?.gstin ? ` (GSTIN ${store.seller.gstin})` : ""}, who prepares and supplies this order.
            {method === "online" ? " Processed securely by Razorpay." : ""}
          </p>
        </section>

        {error && <p className="form-error">{error}</p>}
      </div>

      <footer className="sheet-foot">
        <button type="button" className="btn btn-primary btn-block" disabled={!canPlace} onClick={place}>
          {placing ? (method === "online" ? "Waiting for payment…" : "Placing order…")
            : !loggedIn ? "Login to place order"
            : !detailsOk ? (needsAddress ? "Add name & address" : "Add your name")
            : !quote ? "Place order"
            : method === "online" ? `Pay ${rupees(quote.total)}` : `Place order · ${rupees(quote.total)}`}
        </button>
      </footer>
    </div>
  );
}

// ── page ─────────────────────────────────────────────────────────────────────

export function MenuPage({ store, branch, navigate }) {
  const [menu, setMenu]       = useState(null);
  const [error, setError]     = useState("");
  const [search, setSearch]   = useState("");
  const [vegOnly, setVegOnly] = useState(false);
  const [mode, setMode]       = useState(() => (branch.pickup.enabled ? "pickup" : "delivery"));
  const [showCart, setShowCart] = useState(false);
  const [activeCat, setActiveCat] = useState("");
  const { cart, setQty, clear } = useCart(store.slug, branch.slug);
  const sectionRefs = useRef({});
  const [customer, setCustomer] = useState(null);   // saved profile (logged in only)

  const loadCustomer = () => {
    if (!session.token) return;
    api.me(store.slug)
      .then(setCustomer)
      .catch(err => { if (err.status === 401) setCustomer(null); });
  };
  useEffect(loadCustomer, [store.slug]);   // eslint-disable-line react-hooks/exhaustive-deps

  // Start in the customer's usual mode (pickup / delivery) when this branch offers it
  const preferredMode = customer?.preferences?.mode;
  useEffect(() => {
    if (preferredMode && menu?.branch?.[preferredMode]?.enabled) setMode(preferredMode);
  }, [preferredMode, menu]);

  useEffect(() => {
    api.menu(store.slug, branch.slug)
      .then(m => { setMenu(m); setActiveCat(m.categories[0]?.id || ""); })
      .catch(err => setError(err.message));
  }, [store.slug, branch.slug]);

  // Drop cart items that are no longer on the menu
  useEffect(() => {
    if (!menu) return;
    const ids = new Set(menu.items.map(i => i.id));
    Object.keys(cart).forEach(id => { if (!ids.has(id)) setQty(id, 0); });
  }, [menu]);   // eslint-disable-line react-hooks/exhaustive-deps

  const sections = useMemo(() => {
    if (!menu) return [];
    const q = search.trim().toLowerCase();
    return menu.categories
      .map(c => ({
        ...c,
        items: menu.items.filter(i =>
          i.categoryId === c.id &&
          (!vegOnly || i.veg) &&
          (!q || i.name.toLowerCase().includes(q) || i.description.toLowerCase().includes(q))
        ),
      }))
      .filter(c => c.items.length);
  }, [menu, search, vegOnly]);

  const usualItems = useMemo(() => {
    if (!menu || !customer?.usualItemIds?.length || search) return [];
    const byId = Object.fromEntries(menu.items.map(i => [i.id, i]));
    return customer.usualItemIds.map(id => byId[id]).filter(i => i && i.available && (!vegOnly || i.veg)).slice(0, 4);
  }, [menu, customer, search, vegOnly]);

  const lastOrder = customer?.lastOrder?.branchSlug === branch.slug ? customer.lastOrder : null;

  function repeatLast() {
    const avail = new Set(menu.items.filter(i => i.available).map(i => i.id));
    lastOrder.items.forEach(i => { if (avail.has(i.menuItemId)) setQty(i.menuItemId, (cart[i.menuItemId] || 0) + i.qty); });
    setShowCart(true);
  }

  if (error) {
    return (
      <div className="center-screen">
        <h2>Menu not available</h2>
        <p className="muted">{error}</p>
        {store.branches.length > 1 && <button type="button" className="btn btn-primary" onClick={() => navigate("/")}>Other branches</button>}
      </div>
    );
  }
  if (!menu) return <div className="center-screen"><span className="spinner" /></div>;

  const b       = menu.branch;
  // Closed now, but customers can order for later
  const preorder = !b.open && !!(b.schedule?.pickup?.length || b.schedule?.delivery?.length);
  const canOrder = b.open || preorder;
  const count   = Object.values(cart).reduce((a, q) => a + q, 0);
  const byId    = Object.fromEntries(menu.items.map(i => [i.id, i]));
  const approx  = Object.entries(cart).reduce((a, [id, q]) => a + (byId[id]?.price || 0) * q, 0);

  function jumpTo(catId) {
    setActiveCat(catId);
    sectionRefs.current[catId]?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <div className="page has-cart-bar">
      <BrandBanner store={store} />
      <header className="store-head">
        <div className="store-id">
          <BrandMark store={store} />
          <div>
            <h1>{store.name}</h1>
            <p>
              📍 {branch.name}
              {store.branches.length > 1 && <button type="button" className="link-btn" onClick={() => navigate("/")}>Change</button>}
            </p>
          </div>
          <button type="button" className="icon-btn" aria-label="My orders" onClick={() => navigate("/orders")}>🧾</button>
        </div>

        <div className={`status-bar ${b.open ? "open" : "closed"}`}>
          {b.open ? <span>● Open now · till {prettyTime(b.hours.close)}</span> : <span>{b.reason}{preorder ? " · ⏰ You can order now for later" : ""}</span>}
          {b.minOrder > 0 && <span>Min order {rupees(b.minOrder)}</span>}
        </div>

        <ModeToggle branch={b} mode={mode} setMode={setMode} />
        <p className="mode-info">
          {mode === "pickup"
            ? `Ready in ~${b.pickup.prepMins} min · No delivery fee`
            : b.delivery.chargeMode === "distance"
              ? `Delivery in ~${b.delivery.etaMins} min · ${rupees(b.delivery.baseCharge)} up to ${b.delivery.baseKm} km, then ${rupees(b.delivery.perKm)}/km${b.delivery.freeAbove > 0 ? ` (free above ${rupees(b.delivery.freeAbove)})` : ""}`
              : `Delivery in ~${b.delivery.etaMins} min · ${b.delivery.charge > 0 ? `${rupees(b.delivery.charge)} fee` : "Free delivery"}${b.delivery.freeAbove > 0 && b.delivery.charge > 0 ? ` (free above ${rupees(b.delivery.freeAbove)})` : ""}`}
        </p>
        <OfferBanners offers={menu.offers} />

        <div className="search-row">
          <input type="search" placeholder={`Search ${menu.items.length} items…`} value={search} onChange={e => setSearch(e.target.value)} />
          <button type="button" className={`veg-btn${vegOnly ? " on" : ""}`} aria-pressed={vegOnly} onClick={() => setVegOnly(v => !v)}>
            <span className="food-mark veg" /> Veg
          </button>
        </div>
      </header>

      <nav className="cat-tabs" aria-label="Categories">
        {sections.map(c => (
          <button key={c.id} type="button" className={activeCat === c.id ? "active" : ""} onClick={() => jumpTo(c.id)}>
            {c.name}
          </button>
        ))}
      </nav>

      <main className="menu">
        {customer?.name && !search && (
          <section className="welcome">
            <p>👋 Welcome back, <strong>{customer.name.split(" ")[0]}</strong></p>
            {lastOrder && canOrder && (
              <button type="button" className="repeat-btn" onClick={repeatLast}>
                <span>
                  <strong>Repeat last order</strong>
                  <small>{lastOrder.items.map(i => `${i.qty} × ${i.name}`).join(", ")}</small>
                </span>
                <span aria-hidden>↻</span>
              </button>
            )}
          </section>
        )}
        {usualItems.length > 0 && (
          <section className="cat-section">
            <h3>⭐ Your usual</h3>
            <ul className="items">
              {usualItems.map(i => (
                <ItemRow key={i.id} item={i} qty={cart[i.id] || 0} onQty={q => setQty(i.id, q)} canOrder={canOrder} />
              ))}
            </ul>
          </section>
        )}
        {sections.length === 0 && <p className="muted center">No items match “{search}”.</p>}
        {sections.map(c => (
          <section key={c.id} ref={el => { sectionRefs.current[c.id] = el; }} className="cat-section">
            <h3>
              {c.name} <span className="cat-count">({c.items.length})</span>
            </h3>
            {!c.availableNow && c.availableFrom && (
              <p className="cat-time">Available {prettyTime(c.availableFrom)} – {prettyTime(c.availableTo)}</p>
            )}
            <ul className="items">
              {c.items.map(i => (
                <ItemRow key={i.id} item={i} qty={cart[i.id] || 0} onQty={q => setQty(i.id, q)} canOrder={canOrder} />
              ))}
            </ul>
          </section>
        ))}
        <SellerFooter store={store} branch={branch} />
      </main>

      {count > 0 && !showCart && (
        <button type="button" className="cart-bar" onClick={() => setShowCart(true)}>
          <span>{count} item{count > 1 ? "s" : ""} · {rupees(approx)}</span>
          <strong>View cart →</strong>
        </button>
      )}

      {showCart && (
        <Checkout
          store={store} branch={branch} menu={menu} cart={cart} setQty={setQty}
          mode={mode} setMode={setMode}
          customer={customer}
          onLogin={loadCustomer}
          onLogout={() => { session.clear(); setCustomer(null); }}
          onClose={() => setShowCart(false)}
          onPlaced={order => { clear(); navigate(order ? `/order/${order.id}` : "/orders"); }}
        />
      )}
    </div>
  );
}
