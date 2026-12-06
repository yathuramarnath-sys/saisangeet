/**
 * OrderPages — live tracking for one order + the customer's order history.
 */

import { useEffect, useState } from "react";
import { api, session, rupees, save, directionsUrl } from "./api";
import { LoginBox } from "./MenuPage";

const ACTIVE = new Set(["scheduled", "pending", "accepted", "preparing", "food_ready", "ready", "dispatched"]);

function steps(order) {
  const delivery = order.mode === "delivery";
  const reached = delivery
    ? { pending: 1, accepted: 2, preparing: 2, food_ready: 2, ready: 2, dispatched: 3, delivered: 4, completed: 4 }[order.status] || 1
    : { pending: 1, accepted: 2, preparing: 2, food_ready: 3, ready: 3, completed: 4 }[order.status] || 1;
  return [
    { label: "Order placed", done: reached >= 1 },
    { label: "Accepted by restaurant", done: reached >= 2 },
    { label: delivery ? "Out for delivery" : "Ready for pickup", done: reached >= 3 },
    { label: delivery ? "Delivered" : "Picked up", done: reached >= 4 },
  ];
}

function timeOf(iso) {
  return iso ? new Date(iso).toLocaleString("en-IN", { hour: "numeric", minute: "2-digit", day: "numeric", month: "short" }) : "";
}

function TopBar({ title, onBack }) {
  return (
    <header className="sheet-head static">
      <button type="button" className="icon-btn" onClick={onBack} aria-label="Back">←</button>
      <h2>{title}</h2>
    </header>
  );
}

export function TrackPage({ store, orderId, navigate }) {
  const [order, setOrder] = useState(null);
  const [error, setError] = useState("");
  const [cancelling, setCancelling] = useState(false);   // false | "ask" | "busy"
  const [cancelError, setCancelError] = useState("");

  async function cancelOrder() {
    setCancelling("busy");
    setCancelError("");
    try {
      const r = await api.cancelOrder(store.slug, orderId);
      setOrder(r.order);
      setCancelling(false);
    } catch (err) {
      setCancelError(err.message || "Could not cancel. Please call the restaurant.");
      setCancelling(false);
      api.order(store.slug, orderId).then(setOrder).catch(() => {});
    }
  }

  useEffect(() => {
    if (!session.token) { setError("Please log in on this phone to see this order."); return; }
    let alive = true, timer;
    async function poll() {
      try {
        const o = await api.order(store.slug, orderId);
        if (!alive) return;
        setOrder(o);
        if (ACTIVE.has(o.status)) timer = setTimeout(poll, 10000);
      } catch (err) {
        if (alive) setError(err.message);
      }
    }
    poll();
    return () => { alive = false; clearTimeout(timer); };
  }, [store.slug, orderId]);

  const branch = order && store.branches.find(b => b.slug === order.branchSlug);

  function orderAgain() {
    const cart = Object.fromEntries(order.items.map(i => [i.menuItemId, i.qty]));
    save(`plato-cart:${store.slug}:${order.branchSlug}`, cart);
    navigate(`/${order.branchSlug}`);
  }

  if (error) {
    return (
      <div className="page">
        <TopBar title="Order" onBack={() => navigate("/")} />
        <div className="center-screen short"><p className="muted">{error}</p></div>
      </div>
    );
  }
  if (!order) return <div className="center-screen"><span className="spinner" /></div>;

  const rejected = order.status === "rejected" || order.status === "cancelled";

  return (
    <div className="page">
      <TopBar title={`Order #${order.orderNo}`} onBack={() => navigate(branch ? `/${branch.slug}` : "/")} />

      <div className="sheet-body">
        <section className={`card track-hero${rejected ? " bad" : ""}`}>
          <div className="track-icon">
            {rejected ? "❌" : order.status === "scheduled" ? "⏰" : order.status === "pending" ? "⏳" : order.status === "dispatched" ? "🛵"
              : order.status === "completed" ? "✅" : order.status === "food_ready" ? "🛍️" : "👨‍🍳"}
          </div>
          <h2>{order.statusLabel}</h2>
          {order.status === "rejected" && order.rejectReason && <p className="muted">Reason: {order.rejectReason}</p>}
          {order.status === "cancelled" && order.cancelledBy === "customer" && <p className="muted">You cancelled this order.</p>}
          {rejected && order.paid && (
            <p className="refund-note">
              {order.refunded
                ? `💸 Refund of ${rupees(order.total)} started — it reaches your account in 2–5 working days.`
                : "Your payment will be refunded in full."}
            </p>
          )}
          {order.scheduledLabel && !rejected && (
            <p className="track-when">⏰ {order.mode === "delivery" ? "Delivery at" : "Ready at"} {order.scheduledLabel}</p>
          )}
          {order.status === "scheduled" && <p className="muted">The restaurant gets your order shortly before that time.</p>}
          {order.status === "pending" && <p className="muted">The restaurant will confirm your order shortly.</p>}
          {order.canCancel && cancelling !== "ask" && (
            <button type="button" className="btn btn-outline btn-cancel" disabled={cancelling === "busy"}
              onClick={() => setCancelling("ask")}>
              {cancelling === "busy" ? "Cancelling…" : "Cancel order"}
            </button>
          )}
          {order.canCancel && cancelling === "ask" && (
            <div className="cancel-ask">
              <p>Cancel order #{order.orderNo}?{order.paid ? " Your payment will be refunded in full." : ""}</p>
              <div className="cancel-ask-btns">
                <button type="button" className="btn btn-outline" onClick={() => setCancelling(false)}>Keep order</button>
                <button type="button" className="btn btn-danger" onClick={cancelOrder}>Yes, cancel</button>
              </div>
            </div>
          )}
          {cancelError && <p className="form-error">{cancelError}</p>}
          {!rejected && !order.scheduledLabel && ACTIVE.has(order.status) && order.status !== "pending" &&
            !(order.mode === "pickup" && order.status === "food_ready") && order.etaMins && (
            <p className="muted">
              {order.mode === "delivery" ? "Arriving" : "Ready"} in about {order.etaMins} min
            </p>
          )}
          {!rejected && (
            <ol className="steps">
              {steps(order).map(s => <li key={s.label} className={s.done ? "done" : ""}>{s.label}</li>)}
            </ol>
          )}
        </section>

        <section className="card">
          <h3>{order.branchName}</h3>
          <p className="muted small">
            {order.mode === "delivery" ? `🛵 Delivery to ${order.address}` : `🛍️ Pickup${branch?.address ? ` — ${branch.address}` : ""}`}
          </p>
          <p className="muted small">Placed {timeOf(order.receivedAt)}</p>
          {order.mode === "pickup" && branch?.location && (
            <a className="btn btn-outline" href={directionsUrl(branch.location)} target="_blank" rel="noreferrer">🧭 Get directions</a>
          )}
          {branch?.phone && <a className="btn btn-outline" href={`tel:${branch.phone.replace(/\s/g, "")}`}>📞 Call restaurant</a>}
        </section>

        <section className="card bill">
          <h3>Order summary</h3>
          {order.items.map(i => (
            <div key={i.menuItemId}><span>{i.qty} × {i.name}</span><span>{rupees(i.price * i.qty)}</span></div>
          ))}
          {order.discount > 0 && <div className="sub bill-discount"><span>🏷️ {order.offerName || "Offer"}</span><span>−{rupees(order.discount)}</span></div>}
          {order.packing > 0 && <div className="sub"><span>Packing</span><span>{rupees(order.packing)}</span></div>}
          {order.tax > 0 && <div className="sub"><span>GST</span><span>{rupees(order.tax)}</span></div>}
          {order.mode === "delivery" && (
            <div className="sub"><span>Delivery fee</span><span>{order.deliveryFee > 0 ? rupees(order.deliveryFee) : "FREE"}</span></div>
          )}
          <div className="bill-total">
            <span>{order.paid ? "Paid online ✅" : order.mode === "delivery" ? "Pay on delivery" : "Pay at counter"}</span>
            <span>{rupees(order.total)}</span>
          </div>
        </section>

        {!ACTIVE.has(order.status) && branch && (
          <button type="button" className="btn btn-primary btn-block" onClick={orderAgain}>Order again</button>
        )}
      </div>
    </div>
  );
}

export function HistoryPage({ store, navigate }) {
  const [orders, setOrders]     = useState(null);
  const [loggedIn, setLoggedIn] = useState(!!session.token);
  const [error, setError]       = useState("");

  useEffect(() => {
    if (!loggedIn) return;
    api.myOrders(store.slug)
      .then(setOrders)
      .catch(err => { if (err.status === 401) setLoggedIn(false); else setError(err.message); });
  }, [store.slug, loggedIn]);

  return (
    <div className="page">
      <TopBar title="My orders" onBack={() => window.history.length > 1 ? window.history.back() : navigate("/")} />
      <div className="sheet-body">
        {!loggedIn && (
          <section className="card">
            <h3>Log in to see your orders</h3>
            <LoginBox onDone={() => setLoggedIn(true)} slug={store.slug} />
          </section>
        )}
        {error && <p className="form-error">{error}</p>}
        {loggedIn && !orders && !error && <div className="center-screen short"><span className="spinner" /></div>}
        {orders?.length === 0 && <p className="muted center">No orders yet.</p>}
        {orders?.map(o => (
          <button key={o.id} type="button" className="card order-row" onClick={() => navigate(`/order/${o.id}`)}>
            <span className="order-row-top">
              <strong>#{o.orderNo} · {o.branchName}</strong>
              <span className={`pill ${o.status === "rejected" ? "pill-closed" : ACTIVE.has(o.status) ? "pill-live" : "pill-open"}`}>
                {o.statusLabel}
              </span>
            </span>
            <span className="muted small">{o.items.map(i => `${i.qty} × ${i.name}`).join(", ")}</span>
            <span className="order-row-bottom">
              <span className="muted small">{timeOf(o.receivedAt)}</span>
              <strong>{rupees(o.total)}</strong>
            </span>
          </button>
        ))}
        {loggedIn && (
          <button type="button" className="btn btn-link center" onClick={() => { session.clear(); setLoggedIn(false); setOrders(null); }}>
            Log out
          </button>
        )}
      </div>
    </div>
  );
}
