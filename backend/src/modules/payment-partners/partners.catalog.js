/**
 * partners.catalog.js
 * What an owner can apply for from Owner Web → Payment Methods → "Get a new
 * machine or QR". Every application goes to the Plato team first (our
 * partner/referral channel), never straight to the provider, so Plato can
 * compare offers, help with KYC and earn the referral commission.
 *
 * `plato.live` says whether the Plato link works today. Keep the copy factual: no prices, rental or fee promises until a partner
 * agreement says so.
 */

const OFFERINGS = [
  // ── Card machines (EDC) ────────────────────────────────────────────────────
  { id: "pinelabs_edc", kind: "card", plato: { live: false, text: "The bill amount goes from the POS to the machine and the bill settles itself. Rolling out with this partner — until then the cashier taps Card in the POS." }, partner: "Pine Labs", color: "#0B7A3E", title: "Pine Labs card machine",
    summary: "Android card machine for cards, tap-to-pay and UPI.",
    features: ["Cards, tap-to-pay and UPI on one machine", "Built-in receipt printer", "Settles to your own bank account"] },
  { id: "razorpay_edc", kind: "card", plato: { live: false, text: "The bill amount goes from the POS to the machine and the bill settles itself. Rolling out with this partner — until then the cashier taps Card in the POS." }, partner: "Razorpay", color: "#0C2451", title: "Razorpay POS machine",
    summary: "Android card machine for cards, tap-to-pay and UPI.",
    features: ["Cards, tap-to-pay and UPI on one machine", "Built-in receipt printer", "Settles to your own bank account"] },
  { id: "paytm_edc", kind: "card", plato: { live: false, text: "The bill amount goes from the POS to the machine and the bill settles itself. Rolling out with this partner — until then the cashier taps Card in the POS." }, partner: "Paytm", color: "#00B9F1", title: "Paytm card machine",
    summary: "Paytm card machine for cards, tap-to-pay and UPI.",
    features: ["Cards, tap-to-pay and UPI on one machine", "Works with your Paytm for Business account", "Settles to your own bank account"] },
  { id: "phonepe_edc", kind: "card", plato: { live: false, text: "The bill amount goes from the POS to the machine and the bill settles itself. Rolling out with this partner — until then the cashier taps Card in the POS." }, partner: "PhonePe", color: "#5F259F", title: "PhonePe card machine",
    summary: "PhonePe card machine for cards, tap-to-pay and UPI.",
    features: ["Cards, tap-to-pay and UPI on one machine", "Works with your PhonePe Business account", "Settles to your own bank account"] },

  // ── UPI QR / business accounts ─────────────────────────────────────────────
  { id: "paytm_qr", kind: "qr", plato: { live: true, text: "Linked to Plato today: payment confirms the bill in the POS automatically." }, partner: "Paytm", color: "#00B9F1", title: "Paytm for Business + Smart QR",
    summary: "Open a Paytm for Business account and get exact-amount QR on every Plato bill.",
    features: ["QR with the bill amount printed on each bill", "Bill turns Paid in the POS by itself", "Soundbox available on request"] },
  { id: "phonepe_qr", kind: "qr", plato: { live: true, text: "Linked to Plato today: payment confirms the bill in the POS automatically." }, partner: "PhonePe", color: "#5F259F", title: "PhonePe Business + QR",
    summary: "Open a PhonePe Business account and take PhonePe QR payments in the POS.",
    features: ["PhonePe QR button in the POS", "Payment confirmed automatically", "Soundbox available on request"] },
];

const KINDS = { card: "Card machine", qr: "UPI QR account" };

const getOffering = (id) => OFFERINGS.find(o => o.id === id) || null;

module.exports = { OFFERINGS, KINDS, getOffering };
