import { useEffect, useState, useCallback } from "react";
import { api } from "../lib/api";
import { BorzoDispatchModal } from "./BorzoDispatchModal";

/* ══════════════════════════════════════════════════════════════════════════════
   Online Orders Panel
   Pulls live orders from backend (GET /online-orders).
   Socket event "online:order:new" pushes new orders in real-time.
   Accept  → creates POS order + auto-sends KOT + auto-generates bill
   Reject  → asks reason, marks rejected on backend
   ══════════════════════════════════════════════════════════════════════════════ */

const REJECT_REASONS = [
  "Kitchen busy",
  "Item unavailable",
  "Closing soon",
  "Too far to deliver",
  "Other"
];

const PLATFORM_STYLES = {
  Swiggy:  { bg: "#FF5733", light: "#FFF0ED", emoji: "🟠" },
  Zomato:  { bg: "#E23744", light: "#FDEDEC", emoji: "🔴" },
  Direct:  { bg: "#2980B9", light: "#EBF5FB", emoji: "🔵" },
  Store:   { bg: "#25D366", light: "#E9FBF0", emoji: "🟢" },
  Dunzo:   { bg: "#00B140", light: "#E9F7EF", emoji: "🟢" },
  Online:  { bg: "#6B46C1", light: "#F3E8FF", emoji: "📦" },
};

/* ── Countdown timer ────────────────────────────────────────────────────── */
function TimeAgo({ isoDate }) {
  const [label, setLabel] = useState("");
  useEffect(() => {
    function calc() {
      const secs = Math.floor((Date.now() - new Date(isoDate)) / 1000);
      if (secs < 60) setLabel(`${secs}s ago`);
      else setLabel(`${Math.floor(secs / 60)}m ago`);
    }
    calc();
    const id = setInterval(calc, 10000);
    return () => clearInterval(id);
  }, [isoDate]);
  return <span className="oo-time">{label}</span>;
}

/* ── Main component ─────────────────────────────────────────────────────── */
export function OnlineOrdersPanel({ outletId, outletName, outletAddress, socket, onAccept, onClose }) {
  const PREP_TIMES = [15, 20, 30, 45];

  const [orders,        setOrders]        = useState([]);
  const [loading,       setLoading]       = useState(true);
  const [rejectTarget,  setRejectTarget]  = useState(null);
  const [rejectReason,  setRejectReason]  = useState(REJECT_REASONS[0]);
  const [filter,        setFilter]        = useState("pending");
  const [dispatchOrder, setDispatchOrder] = useState(null);  // order being dispatched via Borzo
  // Track which orders have active Borzo deliveries: orderId → { borzoOrderId, status, ... }
  const [deliveries,    setDeliveries]    = useState({});
  // Prep time selector: orderId → chosen minutes (shown while cashier picks time)
  const [prepTimes,     setPrepTimes]     = useState({});
  // Mark-as-ready in-flight: Set<orderId>
  const [markingReady,  setMarkingReady]  = useState(new Set());

  // ── Fetch from backend ──────────────────────────────────────────────────
  const fetchOrders = useCallback(() => {
    if (!outletId) return;
    api.get(`/online-orders?outletId=${outletId}`)
      .then(data => { setOrders(Array.isArray(data) ? data : []); setLoading(false); })
      .catch(() => setLoading(false));
  }, [outletId]);

  useEffect(() => { fetchOrders(); }, [fetchOrders]);

  // ── Real-time push from backend ─────────────────────────────────────────
  useEffect(() => {
    if (!socket) return;
    function handleNew({ order }) {
      setOrders(prev => {
        // Deduplicate by id (an order for later arrives again when it is due → take the new status)
        if (prev.some(o => o.id === order.id)) return prev.map(o => (o.id === order.id ? { ...o, ...order } : o));
        return [order, ...prev];
      });
      // Play alert sound
      try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain); gain.connect(ctx.destination);
        osc.frequency.value = 880;
        gain.gain.setValueAtTime(0.3, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.6);
        osc.start(ctx.currentTime);
        osc.stop(ctx.currentTime + 0.6);
      } catch (_) {}
    }
    // Status changes from the kitchen (auto Ready), the customer (cancel) or another terminal
    function handleUpdate({ order }) {
      if (!order?.id) return;
      setOrders(prev => prev.some(o => o.id === order.id)
        ? prev.map(o => (o.id === order.id ? { ...o, ...order } : o))
        : [order, ...prev]);
    }
    socket.on("online:order:new", handleNew);
    socket.on("online:order:update", handleUpdate);
    return () => { socket.off("online:order:new", handleNew); socket.off("online:order:update", handleUpdate); };
  }, [socket]);

  // ── Borzo delivery status updates ───────────────────────────────────────
  useEffect(() => {
    if (!socket) return;
    function onDeliveryStatus(payload) {
      const { onlineOrderId, borzoOrderId, status, courierName, courierPhone, trackingUrl } = payload;
      if (!onlineOrderId) return;
      setDeliveries(prev => ({
        ...prev,
        [onlineOrderId]: { borzoOrderId, status, courierName, courierPhone, trackingUrl },
      }));
    }
    socket.on("delivery:borzo:status", onDeliveryStatus);
    return () => socket.off("delivery:borzo:status", onDeliveryStatus);
  }, [socket]);

  // ── Accept ──────────────────────────────────────────────────────────────
  function handleAccept(order) {
    const prepMins = prepTimes[order.id] ?? 20;
    // Optimistic update
    setOrders(prev => prev.map(o =>
      o.id === order.id ? { ...o, status: "accepted", acceptedAt: new Date().toISOString() } : o
    ));
    // Clear prep time choice
    setPrepTimes(prev => { const n = { ...prev }; delete n[order.id]; return n; });
    // Tell backend (includes prep time for UrbanPiper), then create the POS order + KOT.
    // 409 = another terminal (or auto-accept) already took it → no second KOT.
    // Network errors still accept locally so the POS keeps working offline.
    api.post(`/online-orders/${order.id}/accept`, { outletId, prepMins })
      .then(() => onAccept(order))
      // 409 can also mean the customer just cancelled → reload the real status
      .catch(err => { if (err?.status !== 409) onAccept(order); else fetchOrders(); });
  }

  // ── Mark food ready ──────────────────────────────────────────────────────
  function handleMarkReady(order) {
    setMarkingReady(prev => new Set(prev).add(order.id));
    setOrders(prev => prev.map(o =>
      o.id === order.id ? { ...o, status: "food_ready", foodReadyAt: new Date().toISOString() } : o
    ));
    api.post(`/online-orders/${order.id}/food-ready`, { outletId })
      .catch(() => {})
      .finally(() => setMarkingReady(prev => { const n = new Set(prev); n.delete(order.id); return n; }));
  }

  // ── Plato store orders: out for delivery / delivered / picked up ─────────
  function handleStoreStatus(order, status) {
    setMarkingReady(prev => new Set(prev).add(order.id));
    setOrders(prev => prev.map(o => (o.id === order.id ? { ...o, status } : o)));
    api.post(`/online-orders/${order.id}/status`, { outletId, status })
      .catch(() => {})
      .finally(() => setMarkingReady(prev => { const n = new Set(prev); n.delete(order.id); return n; }));
  }

  // ── Reject ──────────────────────────────────────────────────────────────
  function handleReject() {
    const order = rejectTarget;
    setOrders(prev => prev.map(o =>
      o.id === order.id
        ? { ...o, status: "rejected", rejectReason, rejectedAt: new Date().toISOString() }
        : o
    ));
    api.post(`/online-orders/${order.id}/reject`, { outletId, reason: rejectReason }).catch(() => {});
    setRejectTarget(null);
  }

  // "Ready" also holds store orders that are out for delivery
  // "Rejected" also holds orders the customer cancelled before accept
  const inTab        = (o, t) => o.status === t || (t === "food_ready" && o.status === "dispatched") ||
    (t === "rejected" && o.status === "cancelled");
  const visible      = orders.filter(o => inTab(o, filter));
  const pendingCount = orders.filter(o => o.status === "pending").length;

  return (
    <>
      <div className="sm-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
        <div className="oo-modal sm-modal wide" style={{ maxWidth: 640, maxHeight: "88vh" }}>

          {/* Header */}
          <div className="sm-head">
            <div>
              <h3>📦 Online Orders</h3>
              <p className="sm-sub">
                Swiggy · Zomato · Direct orders
                {pendingCount > 0 && <span className="oo-pending-badge">{pendingCount} pending</span>}
              </p>
            </div>
            <button type="button" className="sm-close-btn" onClick={onClose}>✕</button>
          </div>

          {/* Status tabs */}
          <div className="oo-tabs">
            {["pending","accepted","food_ready","completed","rejected",
              ...(orders.some(o => o.status === "scheduled") ? ["scheduled"] : [])].map(t => (
              <button key={t} type="button"
                className={`oo-tab${filter === t ? " active" : ""}`}
                onClick={() => setFilter(t)}>
                {t === "food_ready" ? "Ready" : t === "completed" ? "Done" : t === "rejected" ? "Cancelled" : t === "scheduled" ? "⏰ Later" : t.charAt(0).toUpperCase() + t.slice(1)}
                <span className="oo-tab-count">
                  {orders.filter(o => inTab(o, t)).length}
                </span>
              </button>
            ))}
          </div>

          {/* Order list */}
          <div className="oo-list">
            {loading ? (
              <div className="pset-empty" style={{ padding: 40 }}>Loading orders…</div>
            ) : visible.length === 0 ? (
              <div className="pset-empty" style={{ padding: 40 }}>
                No {filter === "scheduled" ? "orders for later" : `${filter} orders`} right now
              </div>
            ) : (
              visible.map(order => {
                const plt   = PLATFORM_STYLES[order.platform] || PLATFORM_STYLES.Online;
                const total = order.items.reduce((s, i) => s + i.price * i.quantity, 0);

                const delivery = deliveries[order.id];

                return (
                  <div key={order.id} className="oo-card">
                    {/* Platform badge + order ID */}
                    <div className="oo-card-head">
                      <div className="oo-platform-badge"
                        style={{ background: plt.light, color: plt.bg, borderColor: plt.bg }}>
                        {plt.emoji} {order.platform}
                      </div>
                      <div className="oo-order-id">{order.orderId}</div>
                      <TimeAgo isoDate={order.receivedAt || order.createdAt} />
                      {order.etaMin && filter === "pending" && (
                        <span className="oo-eta">🕐 {order.etaMin} min ETA</span>
                      )}
                    </div>

                    {/* Order for later */}
                    {order.meta?.scheduledLabel && (
                      <div className="oo-notes" style={{ background: "#fef3c7", color: "#92400e", fontWeight: 700 }}>
                        ⏰ {order.meta.mode === "delivery" ? "Deliver at" : "Pickup at"} {order.meta.scheduledLabel}
                      </div>
                    )}

                    {/* Customer */}
                    <div className="oo-customer">
                      <span className="oo-cust-name">👤 {order.customer?.name}</span>
                      {order.customer?.phone && <span className="oo-cust-phone">{order.customer.phone}</span>}
                      {order.meta?.customerOrderCount > 0 && (
                        <span className="oo-cust-phone">
                          {order.meta.customerOrderCount === 1 ? "🆕 First order" : `⭐ Regular · ${order.meta.customerOrderCount} orders`}
                        </span>
                      )}
                      {order.customer?.address && (
                        <span className="oo-cust-addr">📍 {order.customer.address}</span>
                      )}
                    </div>

                    {/* Items */}
                    <div className="oo-items">
                      {order.items.map((item, i) => (
                        <div key={i} className="oo-item-row">
                          <span>
                            {item.name} × {item.quantity}
                            {item.note && <em className="oo-item-note"> — {item.note}</em>}
                          </span>
                          <span>₹{item.price * item.quantity}</span>
                        </div>
                      ))}
                    </div>

                    {/* Notes */}
                    {order.notes && <div className="oo-notes">📝 {order.notes}</div>}

                    {/* Borzo delivery status (if dispatched) */}
                    {delivery && (
                      <div className="oo-delivery-status"
                        style={{ borderColor: delivery.status === "completed" ? "#16a34a" : "#3b82f6" }}>
                        <span>🛵 Borzo</span>
                        <span className="oo-delivery-badge" style={{
                          background: delivery.status === "completed" ? "#dcfce7"
                            : delivery.status === "canceled" ? "#fee2e2" : "#eff6ff",
                          color: delivery.status === "completed" ? "#16a34a"
                            : delivery.status === "canceled" ? "#dc2626" : "#1d4ed8",
                        }}>
                          {delivery.status}
                        </span>
                        {delivery.courierName && <span>· {delivery.courierName}</span>}
                        <button type="button" className="oo-dispatch-track-btn"
                          onClick={() => setDispatchOrder(order)}>
                          View
                        </button>
                      </div>
                    )}

                    {/* Total + actions */}
                    <div className="oo-card-footer">
                      <span className="oo-total">₹{total.toLocaleString("en-IN")}</span>
                      {filter === "pending" && (
                        <div className="oo-actions" style={{ flexDirection: "column", gap: 6 }}>
                          {/* Prep time selector */}
                          <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
                            <span style={{ fontSize: 11, color: "#6b7280", whiteSpace: "nowrap" }}>Prep:</span>
                            {PREP_TIMES.map(t => (
                              <button key={t} type="button"
                                style={{
                                  padding: "2px 8px", fontSize: 12, borderRadius: 12,
                                  border: "1px solid",
                                  borderColor: (prepTimes[order.id] ?? 20) === t ? plt.bg : "#d1d5db",
                                  background: (prepTimes[order.id] ?? 20) === t ? plt.light : "transparent",
                                  color: (prepTimes[order.id] ?? 20) === t ? plt.bg : "#374151",
                                  cursor: "pointer",
                                }}
                                onClick={() => setPrepTimes(prev => ({ ...prev, [order.id]: t }))}>
                                {t}m
                              </button>
                            ))}
                          </div>
                          <div style={{ display: "flex", gap: 8 }}>
                            <button type="button" className="oo-reject-btn"
                              onClick={() => { setRejectTarget(order); setRejectReason(REJECT_REASONS[0]); }}>
                              Reject
                            </button>
                            <button type="button" className="oo-accept-btn"
                              style={{ background: plt.bg }}
                              onClick={() => handleAccept(order)}>
                              ✓ Accept &amp; Send KOT
                            </button>
                          </div>
                        </div>
                      )}
                      {filter === "accepted" && (
                        <div className="oo-actions">
                          <span className="oo-status-pill accepted">✓ Accepted · KOT sent</span>
                          <button type="button" className="oo-dispatch-btn"
                            style={{ background: "#16a34a", color: "#fff" }}
                            disabled={markingReady.has(order.id)}
                            onClick={() => handleMarkReady(order)}>
                            {markingReady.has(order.id) ? "Marking…" : "✓ Food Ready"}
                          </button>
                          {!delivery && (
                            <button type="button" className="oo-dispatch-btn"
                              onClick={() => setDispatchOrder(order)}>
                              🛵 Dispatch Rider
                            </button>
                          )}
                        </div>
                      )}
                      {filter === "food_ready" && order.platform === "Store" && (
                        <div className="oo-actions">
                          <span className="oo-status-pill accepted" style={{ background: "#dcfce7", color: "#16a34a" }}>
                            {order.status === "dispatched" ? "🛵 Out for delivery"
                              : order.meta?.mode === "delivery" ? "✓ Packed" : "✓ Ready for pickup"}
                          </span>
                          {order.meta?.mode === "delivery" && order.status === "food_ready" && (
                            <button type="button" className="oo-dispatch-btn" disabled={markingReady.has(order.id)}
                              onClick={() => handleStoreStatus(order, "dispatched")}>
                              🛵 Out for delivery
                            </button>
                          )}
                          <button type="button" className="oo-dispatch-btn"
                            style={{ background: "#16a34a", color: "#fff" }}
                            disabled={markingReady.has(order.id) || (order.meta?.mode === "delivery" && order.status !== "dispatched")}
                            onClick={() => handleStoreStatus(order, "completed")}>
                            {order.meta?.mode === "delivery" ? "✓ Delivered" : "✓ Picked up"}
                          </button>
                        </div>
                      )}
                      {filter === "food_ready" && order.platform !== "Store" && (
                        <div className="oo-actions">
                          <span className="oo-status-pill accepted" style={{ background: "#dcfce7", color: "#16a34a" }}>
                            ✓ Ready for pickup
                          </span>
                          {!delivery && (
                            <button type="button" className="oo-dispatch-btn"
                              onClick={() => setDispatchOrder(order)}>
                              🛵 Dispatch Rider
                            </button>
                          )}
                        </div>
                      )}
                      {filter === "completed" && (
                        <span className="oo-status-pill accepted" style={{ background: "#dcfce7", color: "#16a34a" }}>
                          ✓ {order.meta?.mode === "delivery" ? "Delivered" : "Picked up"}
                        </span>
                      )}
                      {filter === "scheduled" && (
                        <div className="oo-actions">
                          <span className="oo-status-pill accepted" style={{ background: "#fef3c7", color: "#92400e" }}>
                            Comes to Pending {order.meta?.releaseAt
                              ? new Date(order.meta.releaseAt).toLocaleString("en-IN", { hour: "numeric", minute: "2-digit", day: "numeric", month: "short" })
                              : "before the time"}
                          </span>
                          <button type="button" className="oo-reject-btn"
                            onClick={() => { setRejectTarget(order); setRejectReason(REJECT_REASONS[0]); }}>
                            Reject
                          </button>
                        </div>
                      )}
                      {filter === "rejected" && (
                        <span className="oo-status-pill rejected">
                          ✕ {order.status === "cancelled" ? "Cancelled by customer" : order.rejectReason}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Reject reason modal */}
      {rejectTarget && (
        <div className="sm-overlay" onClick={e => e.target === e.currentTarget && setRejectTarget(null)}>
          <div className="sm-modal" style={{ maxWidth: 360 }}>
            <div className="sm-head">
              <div><h3>Reject Order</h3><p className="sm-sub">{rejectTarget.orderId}</p></div>
              <button type="button" className="sm-close-btn" onClick={() => setRejectTarget(null)}>✕</button>
            </div>
            <div className="sm-body">
              <label style={{ fontSize: 12, fontWeight: 700, color: "var(--sq-muted)", display: "block", marginBottom: 8 }}>
                Reason
              </label>
              <div className="sm-reason-pills">
                {REJECT_REASONS.map(r => (
                  <button key={r} type="button"
                    className={`sm-reason-pill${rejectReason === r ? " active" : ""}`}
                    onClick={() => setRejectReason(r)}>
                    {r}
                  </button>
                ))}
              </div>
            </div>
            <div className="sm-footer">
              <button type="button" className="sm-btn-cancel" onClick={() => setRejectTarget(null)}>Cancel</button>
              <button type="button" className="sm-btn-action close-warn" onClick={handleReject}>
                Reject Order
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Borzo dispatch / tracking modal */}
      {dispatchOrder && (
        <BorzoDispatchModal
          order={dispatchOrder}
          outletId={outletId}
          outletName={outletName}
          outletAddress={outletAddress}
          socket={socket}
          onClose={() => setDispatchOrder(null)}
        />
      )}
    </>
  );
}
