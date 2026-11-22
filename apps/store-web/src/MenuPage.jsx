/**
 * MenuPage — branch menu, cart bar and checkout sheet.
 * Prices shown here are for display; the backend quote is the source of truth.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { api, load, save, session, rupees, prettyTime, prettyPhone } from "./api";
import { BrandMark } from "./App";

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

export function LoginBox({ onDone }) {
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

  return (
    <div className="login-box">
      {!sent ? (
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

// ── checkout sheet ───────────────────────────────────────────────────────────

function Checkout({ store, branch, menu, cart, setQty, mode, setMode, onClose, onPlaced }) {
  const [quote, setQuote]     = useState(null);
  const [quoting, setQuoting] = useState(false);
  const [profile, setProfile] = useState(session.profile);
  const [notes, setNotes]     = useState("");
  const [loggedIn, setLoggedIn] = useState(!!session.token);
  const [placing, setPlacing] = useState(false);
  const [error, setError]     = useState("");

  const items = useMemo(() => Object.entries(cart).map(([id, qty]) => ({ id, qty })), [cart]);
  const byId  = useMemo(() => Object.fromEntries(menu.items.map(i => [i.id, i])), [menu.items]);

  useEffect(() => {
    if (!items.length) { setQuote(null); return; }
    let alive = true;
    setQuoting(true);
    const t = setTimeout(() => {
      api.quote(store.slug, branch.slug, { mode, items })
        .then(q => alive && setQuote(q))
        .catch(err => alive && setError(err.message))
        .finally(() => alive && setQuoting(false));
    }, 250);
    return () => { alive = false; clearTimeout(t); };
  }, [store.slug, branch.slug, mode, items]);

  const needsAddress = mode === "delivery";
  const detailsOk = profile.name.trim() && (!needsAddress || profile.address.trim().length >= 8);
  const canPlace  = quote?.canOrder && loggedIn && detailsOk && !placing && !quoting;

  async function place() {
    setPlacing(true); setError("");
    session.saveProfile(profile);
    try {
      const order = await api.placeOrder(store.slug, branch.slug, {
        mode, items, payment: "cash", notes,
        name: profile.name, address: profile.address, landmark: profile.landmark,
      });
      onPlaced(order);
    } catch (err) {
      if (err.status === 401) setLoggedIn(false);
      setError(err.message);
    } finally {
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

        {quote && (
          <section className="card bill">
            <h3>Bill details</h3>
            <div><span>Item total</span><span>{rupees(quote.subtotal)}</span></div>
            {quote.packing > 0 && <div><span>Packing</span><span>{rupees(quote.packing)}</span></div>}
            {quote.tax > 0 && <div><span>GST</span><span>{rupees(quote.tax)}</span></div>}
            {mode === "delivery" && (
              <div><span>Delivery fee</span><span>{quote.deliveryFee > 0 ? rupees(quote.deliveryFee) : "FREE"}</span></div>
            )}
            <div className="bill-total"><span>To pay</span><span>{rupees(quote.total)}</span></div>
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
          <label className="field">
            <span>Your name</span>
            <input value={profile.name} onChange={set("name")} autoComplete="name" maxLength={60} />
          </label>
          {needsAddress && (
            <>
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
        </section>

        <section className="card">
          <h3>Login</h3>
          {loggedIn ? (
            <p className="logged-in">
              ✅ {prettyPhone(session.phone)}
              <button type="button" className="btn btn-link" onClick={() => { session.clear(); setLoggedIn(false); }}>Change</button>
            </p>
          ) : (
            <LoginBox onDone={() => setLoggedIn(true)} />
          )}
        </section>

        <section className="card">
          <h3>Payment</h3>
          <label className="pay-opt selected">
            <input type="radio" checked readOnly />
            <span>{mode === "delivery" ? "Cash on delivery" : "Pay at counter"}</span>
          </label>
          <label className="pay-opt disabled">
            <input type="radio" disabled />
            <span>UPI / Card <em>Coming soon</em></span>
          </label>
        </section>

        {error && <p className="form-error">{error}</p>}
      </div>

      <footer className="sheet-foot">
        <button type="button" className="btn btn-primary btn-block" disabled={!canPlace} onClick={place}>
          {placing ? "Placing order…"
            : !loggedIn ? "Login to place order"
            : !detailsOk ? (needsAddress ? "Add name & address" : "Add your name")
            : quote ? `Place order · ${rupees(quote.total)}` : "Place order"}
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
  const count   = Object.values(cart).reduce((a, q) => a + q, 0);
  const byId    = Object.fromEntries(menu.items.map(i => [i.id, i]));
  const approx  = Object.entries(cart).reduce((a, [id, q]) => a + (byId[id]?.price || 0) * q, 0);

  function jumpTo(catId) {
    setActiveCat(catId);
    sectionRefs.current[catId]?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  return (
    <div className="page has-cart-bar">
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
          {b.open ? <span>● Open now · till {prettyTime(b.hours.close)}</span> : <span>{b.reason}</span>}
          {b.minOrder > 0 && <span>Min order {rupees(b.minOrder)}</span>}
        </div>

        <ModeToggle branch={b} mode={mode} setMode={setMode} />
        <p className="mode-info">
          {mode === "pickup"
            ? `Ready in ~${b.pickup.prepMins} min · No delivery fee`
            : `Delivery in ~${b.delivery.etaMins} min · ${b.delivery.charge > 0 ? `${rupees(b.delivery.charge)} fee` : "Free delivery"}${b.delivery.freeAbove > 0 && b.delivery.charge > 0 ? ` (free above ${rupees(b.delivery.freeAbove)})` : ""}`}
        </p>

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
                <ItemRow key={i.id} item={i} qty={cart[i.id] || 0} onQty={q => setQty(i.id, q)} canOrder={b.open} />
              ))}
            </ul>
          </section>
        ))}
        <footer className="powered">Ordering by Plato</footer>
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
          onClose={() => setShowCart(false)}
          onPlaced={order => { clear(); navigate(`/order/${order.id}`); }}
        />
      )}
    </div>
  );
}
