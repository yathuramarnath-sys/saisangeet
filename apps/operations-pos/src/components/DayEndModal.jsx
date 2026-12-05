/**
 * DayEndModal — Day End Report
 *
 * Pre-checks before showing report:
 *  1. No active table orders
 *  2. No hold orders
 *  3. No unsent KOT items
 *
 * Report shows:
 *  - Total bills / sales / discounts
 *  - Payment breakdown
 *  - Top 5 selling items
 *  - Category-wise sales
 *  - Print to bill printer
 */
import { useState, useEffect } from "react";
import { api } from "../lib/api";
import { lsGet } from "../lib/ls";

function fmt(n) {
  return Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const METHOD_LABELS = {
  cash:    "Cash",
  card:    "Card",
  upi:     "UPI",
  phonepe: "PhonePe",
  credit:  "Credit",
  online:  "Online",
};

// ── Local fallback: compute Day End figures from pos_closed_orders ─────────
// Used when the server is unreachable so the cashier can still print a summary.
// Covers POS-terminal bills only (online orders via UrbanPiper are server-side).
function computeLocalReport(outletId) {
  const allClosed = lsGet("pos_closed_orders", []);

  // Business day starts at midnight
  const dayStart = new Date();
  dayStart.setHours(0, 0, 0, 0);
  const dayStartMs = dayStart.getTime();

  const todayOrders = allClosed.filter(o => {
    const ts = o.closedAt ? new Date(o.closedAt).getTime() : 0;
    if (ts < dayStartMs) return false;
    if (!outletId) return true;
    const oid = o._outletId ?? o.outletId;
    return String(oid) === String(outletId);
  });

  let totalSales = 0, totalDiscount = 0, totalVoidComp = 0;
  const paymentMap = {};
  const itemMap    = {};   // name → { qty, revenue }
  const catMap     = {};   // category → revenue

  for (const order of todayOrders) {
    const sale = Number(order.finalAmount ?? order.total ?? 0);
    totalSales    += sale;
    totalDiscount += Number(order.discount ?? order.discountAmount ?? 0);

    // Payment breakdown — split payments stored as object; single as paymentMethod string
    const pmts = order.payments;
    if (pmts && typeof pmts === "object" && !Array.isArray(pmts)) {
      for (const [method, amt] of Object.entries(pmts)) {
        if (Number(amt) > 0) paymentMap[method] = (paymentMap[method] || 0) + Number(amt);
      }
    } else if (order.paymentMethod) {
      const m = String(order.paymentMethod).toLowerCase();
      paymentMap[m] = (paymentMap[m] || 0) + sale;
    }

    for (const item of (order.items || [])) {
      if (item.isGhostVoid) continue;
      const qty     = Number(item.quantity ?? 1);
      const revenue = Number(item.price ?? item.basePrice ?? 0) * qty;

      if (item.isVoided || item.isComp) {
        totalVoidComp += revenue;
        continue;
      }

      const name = item.name || "Unknown";
      if (!itemMap[name]) itemMap[name] = { qty: 0, revenue: 0 };
      itemMap[name].qty     += qty;
      itemMap[name].revenue += revenue;

      const cat = item.categoryName || item.category || "Uncategorized";
      catMap[cat] = (catMap[cat] || 0) + revenue;
    }
  }

  const top5 = Object.entries(itemMap)
    .sort((a, b) => b[1].qty - a[1].qty)
    .slice(0, 5)
    .map(([name, { qty, revenue }]) => ({ name, qty, revenue }));

  const categories = Object.entries(catMap)
    .sort((a, b) => b[1] - a[1])
    .map(([name, revenue]) => ({ name, revenue }));

  return {
    date:          new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" }),
    totalBills:    todayOrders.length,
    totalSales,
    totalDiscount,
    totalVoidComp,
    paymentTotals: paymentMap,
    top5,
    categories,
    _isLocal:      true,
  };
}

export function DayEndModal({ orders, outlet, outletId: outletIdProp, tableAreas, onClose, onPrint, onTipPayout }) {
  const [stage,   setStage]   = useState("checking"); // checking | blocked | loading | ready | error
  const [blocks,  setBlocks]  = useState([]);
  const [report,  setReport]  = useState(null);
  const [printing,setPrinting]= useState(false);
  const [payingTip, setPayingTip] = useState("");

  /** Pay a waiter's outstanding tips in cash → cash-out movement; update the report in place. */
  async function payTip(w) {
    if (!window.confirm(`Pay ₹${fmt(w.due)} tips to ${w.waiter} in cash from the drawer?`)) return;
    setPayingTip(w.waiter);
    try {
      await onTipPayout(w.waiter, w.due);
      setReport(r => {
        const byWaiter = r.tips.byWaiter.map(x => x.waiter === w.waiter ? { ...x, paid: x.paid + x.due, due: 0 } : x);
        return { ...r, tips: { ...r.tips, byWaiter, paid: r.tips.paid + w.due, due: Math.max(0, r.tips.due - w.due) } };
      });
    } finally {
      setPayingTip("");
    }
  }

  useEffect(() => {
    runPreChecks();
  }, []);

  function runPreChecks() {
    setStage("checking");
    const issues = [];

    const knownTableIds = tableAreas?.length
      ? new Set(tableAreas.flatMap(a => a.tables.map(t => t.id)))
      : null;

    // Track seen table numbers to prevent duplicate blocking entries when both an
    // old-ID and a new-ID entry exist in localStorage for the same physical table.
    const seenTableNumbers = new Set();

    for (const [tableId, order] of Object.entries(orders)) {
      if (order.isClosed) continue;
      // Mirror-bill slots (_mb_N) are pending-bill display entries, not real orders.
      // Always skip them — they should never block Day End.
      if (tableId.startsWith("_mb_")) continue;
      // Skip ghost orders — IDs that aren't a real table, counter, or online order.
      // Use the presence of knownTableIds (not its size) so this filter always applies
      // when tableAreas is populated, even if a table has been removed.
      if (
        !tableId.startsWith("counter-") &&
        !tableId.startsWith("online-") &&
        knownTableIds != null &&
        !knownTableIds.has(tableId)
      ) continue;
      // Deduplicate by tableNumber — multiple stale localStorage entries (old-ID + new-ID)
      // for the same table should only produce one blocking entry.
      if (order.tableNumber != null) {
        const tnKey = `tn:${order.tableNumber}`;
        if (seenTableNumbers.has(tnKey)) continue;
        seenTableNumbers.add(tnKey);
      }
      const activeItems = (order.items || []).filter(i => !i.isVoided && !i.isGhostVoid);
      if (activeItems.length === 0) continue;

      const label = order.tableNumber
        ? `Table ${order.tableNumber}`
        : tableId.startsWith("counter-") ? `Counter #${order.orderNumber || tableId}`
        : tableId.startsWith("online-")  ? `Online order`
        : `Table ${order.tableNumber || tableId}`;

      if (order.isOnHold) {
        issues.push(`${label} — on hold`);
        continue;
      }

      const unsentItems = activeItems.filter(i => !i.sentToKot);
      if (unsentItems.length > 0) {
        issues.push(`${label} — ${unsentItems.length} item(s) not sent to KOT`);
        continue;
      }

      issues.push(`${label} — order not settled (${activeItems.length} item(s))`);
    }

    if (issues.length > 0) {
      setBlocks(issues);
      setStage("blocked");
    } else {
      loadReport();
    }
  }

  async function loadReport() {
    setStage("loading");
    const outletId = outletIdProp || outlet?.id || "";
    try {
      const data = await api.get(`/operations/day-end?outletId=${outletId}`);
      setReport(data);
      setStage("ready");
    } catch (_err) {
      // Server unreachable — build report from pos_closed_orders in localStorage.
      // Covers POS-terminal bills only; online orders are excluded (server-side only).
      try {
        const local = computeLocalReport(outletId);
        setReport(local);
        setStage("ready");
      } catch {
        setStage("error");
      }
    }
  }

  async function handlePrint() {
    if (!report) return;
    setPrinting(true);
    try {
      await onPrint(report);
    } finally {
      setPrinting(false);
    }
  }

  return (
    <div className="dayend-overlay" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="dayend-modal">

        {/* Header */}
        <div className="dayend-head">
          <div>
            <h2>📊 Day End Report</h2>
            {report && <p className="dayend-date">{report.date}</p>}
          </div>
          <button type="button" className="dayend-close" onClick={onClose}>✕</button>
        </div>

        {/* ── Checking ── */}
        {stage === "checking" && (
          <div className="dayend-center">
            <span className="pos-spinner" />
            <p>Checking all orders…</p>
          </div>
        )}

        {/* ── Blocked ── */}
        {stage === "blocked" && (
          <div className="dayend-blocked">
            <div className="dayend-blocked-icon">⚠️</div>
            <h3>Cannot close day yet</h3>
            <p>Please clear the following before printing Day End:</p>
            <ul className="dayend-block-list">
              {blocks.map((b, i) => <li key={i}>• {b}</li>)}
            </ul>
            <button type="button" className="dayend-retry-btn" onClick={onClose}>
              Go back and clear
            </button>
          </div>
        )}

        {/* ── Loading ── */}
        {stage === "loading" && (
          <div className="dayend-center">
            <span className="pos-spinner" />
            <p>Loading today's report…</p>
          </div>
        )}

        {/* ── Error ── */}
        {stage === "error" && (
          <div className="dayend-center">
            <p>❌ Failed to load report. Check connection.</p>
            <button type="button" className="dayend-retry-btn" onClick={loadReport}>Retry</button>
          </div>
        )}

        {/* ── Ready ── */}
        {stage === "ready" && report && (
          <>
            {report._isLocal && (
              <div className="dayend-offline-notice">
                📡 Offline — showing this terminal's local data only · Online orders excluded
              </div>
            )}
            <div className="dayend-body">

              {/* Summary row */}
              <div className="dayend-summary-row">
                <div className="dayend-summary-box">
                  <span className="dayend-summary-label">Total Bills</span>
                  <span className="dayend-summary-value">{report.totalBills}</span>
                </div>
                <div className="dayend-summary-box green">
                  <span className="dayend-summary-label">Total Sales</span>
                  <span className="dayend-summary-value">{fmt(report.totalSales)}</span>
                </div>
                <div className="dayend-summary-box red">
                  <span className="dayend-summary-label">Discounts</span>
                  <span className="dayend-summary-value">{fmt(report.totalDiscount)}</span>
                </div>
                <div className="dayend-summary-box orange">
                  <span className="dayend-summary-label">Void / Comp</span>
                  <span className="dayend-summary-value">{fmt(report.totalVoidComp)}</span>
                </div>
              </div>

              <div className="dayend-columns">

                {/* Payment breakdown */}
                <div className="dayend-section">
                  <div className="dayend-section-title">💳 Payment Breakdown</div>
                  {Object.entries(report.paymentTotals || {}).length === 0
                    ? <p className="dayend-empty">No payments today</p>
                    : Object.entries(report.paymentTotals).map(([method, amount]) => (
                      <div key={method} className="dayend-row">
                        <span>{METHOD_LABELS[method] || method}</span>
                        <span className="dayend-row-val">{fmt(amount)}</span>
                      </div>
                    ))
                  }
                </div>

                {/* Waiter tips (card / UPI) — cashier pays them out in cash */}
                {report.tips?.total > 0 && (
                  <div className="dayend-section dayend-tips">
                    <div className="dayend-section-title">🙏 Waiter Tips (card / UPI)</div>
                    {report.tips.byWaiter.map(w => (
                      <div key={w.waiter} className="dayend-row dayend-tip-row">
                        <span>{w.waiter} <small>· {w.bills} bill{w.bills === 1 ? "" : "s"}</small></span>
                        <span className="dayend-row-val">{fmt(w.tips)}</span>
                        {w.due > 0 && onTipPayout ? (
                          <button type="button" className="dayend-tip-pay" disabled={payingTip === w.waiter}
                            onClick={() => payTip(w)}>
                            {payingTip === w.waiter ? "…" : `Pay ₹${fmt(w.due)}`}
                          </button>
                        ) : (
                          <span className="dayend-tip-paid">{w.due > 0 ? `Due ₹${fmt(w.due)}` : "✓ Paid"}</span>
                        )}
                      </div>
                    ))}
                    <div className="dayend-row dayend-tip-total">
                      <span>Total tips · paid {fmt(report.tips.paid)}</span>
                      <span className="dayend-row-val">{fmt(report.tips.total)}</span>
                    </div>
                    <p className="dayend-tip-note">Tips are not part of sales. Paying out records a "Tip payout" cash-out from the drawer.</p>
                  </div>
                )}

                {/* Top 5 items */}
                <div className="dayend-section">
                  <div className="dayend-section-title">🏆 Top 5 Items</div>
                  {(report.top5 || []).length === 0
                    ? <p className="dayend-empty">No items sold today</p>
                    : report.top5.map((item, i) => (
                      <div key={i} className="dayend-row">
                        <span className="dayend-item-name">
                          <span className="dayend-rank">#{i + 1}</span> {item.name}
                          <span className="dayend-qty"> ×{item.qty}</span>
                        </span>
                        <span className="dayend-row-val">{fmt(item.revenue)}</span>
                      </div>
                    ))
                  }
                </div>

                {/* Category sales */}
                <div className="dayend-section">
                  <div className="dayend-section-title">📂 Category Sales</div>
                  {(report.categories || []).length === 0
                    ? <p className="dayend-empty">No sales today</p>
                    : report.categories.map((cat, i) => (
                      <div key={i} className="dayend-row">
                        <span>{cat.name}</span>
                        <span className="dayend-row-val">{fmt(cat.revenue)}</span>
                      </div>
                    ))
                  }
                  <div className="dayend-row total">
                    <span>TOTAL</span>
                    <span className="dayend-row-val">{fmt(report.totalSales)}</span>
                  </div>
                </div>

              </div>
            </div>

            {/* Footer */}
            <div className="dayend-footer">
              <button type="button" className="dayend-print-btn"
                onClick={handlePrint} disabled={printing}>
                {printing ? <><span className="pos-spinner" /> Printing…</> : "🖨 Print Day End"}
              </button>
              <button type="button" className="dayend-close-btn" onClick={onClose}>
                Close
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
