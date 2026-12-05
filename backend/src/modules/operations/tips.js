/**
 * tips.js
 * Waiter tips collected on card / UPI payments.
 *
 * A payment can carry { tip, tipWaiter } next to its { method, amount }.
 * `amount` is the bill share only (sales, GST and drawer totals never include
 * tips); `tip` is the extra the customer paid on top, owed to the waiter.
 * The cashier pays tips out in cash at day end, recorded as a shift cash-out
 * with reason TIP_PAYOUT_REASON and `waiter` set.
 */

const TIP_PAYOUT_REASON = "Tip payout";
const UNASSIGNED = "Unassigned";

const cleanName = (s) => String(s || "").trim().replace(/\s+/g, " ").slice(0, 60);
const key = (s) => cleanName(s).toLowerCase();
const round2 = (n) => Math.round(Number(n || 0) * 100) / 100;

/** Normalise tip fields on a payment coming from a device. */
function cleanTip(p = {}) {
  const tip = round2(Math.max(0, Number(p.tip) || 0));
  if (!tip) return {};
  return { tip, tipWaiter: cleanName(p.tipWaiter) || UNASSIGNED };
}

/**
 * @param {object[]} orders     closed orders
 * @param {object[]} movements  shift cash movements (only TIP_PAYOUT_REASON "out" ones count)
 * @returns {{ total, paid, due, byWaiter: [{ waiter, tips, bills, card, upi, paid, due }] }}
 */
function summarizeTips(orders = [], movements = []) {
  const map = new Map();
  const row = (name) => {
    const k = key(name) || key(UNASSIGNED);
    if (!map.has(k)) map.set(k, { waiter: cleanName(name) || UNASSIGNED, tips: 0, bills: 0, card: 0, upi: 0, paid: 0 });
    return map.get(k);
  };

  for (const o of orders) {
    if (o.isVoided || o.isCancelled) continue;
    const counted = new Set();
    for (const p of o.payments || []) {
      const tip = Number(p.tip) || 0;
      if (tip <= 0) continue;
      const r = row(p.tipWaiter || o.assignedWaiter || o.captainName);
      r.tips += tip;
      if (p.method === "card") r.card += tip;
      else if (p.method === "upi" || p.method === "phonepe") r.upi += tip;
      if (!counted.has(r)) { r.bills += 1; counted.add(r); }
    }
  }

  for (const m of movements) {
    if (m.type !== "out" || m.reason !== TIP_PAYOUT_REASON) continue;
    row(m.waiter || m.notes).paid += Number(m.amount) || 0;
  }

  const byWaiter = [...map.values()]
    .map(r => ({ ...r, tips: round2(r.tips), card: round2(r.card), upi: round2(r.upi), paid: round2(r.paid),
                 due: round2(Math.max(0, r.tips - r.paid)) }))
    .sort((a, b) => b.tips - a.tips);
  const total = round2(byWaiter.reduce((s, r) => s + r.tips, 0));
  const paid  = round2(byWaiter.reduce((s, r) => s + r.paid, 0));
  return { total, paid, due: round2(byWaiter.reduce((s, r) => s + r.due, 0)), byWaiter };
}

/** Movements on a given IST date (YYYY-MM-DD), optionally for one outlet. */
function movementsOn(movements = [], dateStr, outletId) {
  return movements.filter(m => {
    const d = new Date(m.time || 0).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    if (d !== dateStr) return false;
    return !outletId || !m.outletId || String(m.outletId) === String(outletId);
  });
}

module.exports = { TIP_PAYOUT_REASON, cleanTip, summarizeTips, movementsOn };
