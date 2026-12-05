/**
 * payment-applications.service.js
 * Owner applies for a card machine / UPI QR account through Plato's partners.
 * The application comes to the Plato team (email + admin console); Plato calls
 * the owner and submits it via our partner/referral account.
 *
 * We collect only contact details here. KYC (PAN, bank, shop photos) is done
 * by the partner directly with the owner — Plato never stores it.
 */

const repo = require("../../db/payment-applications.repository");
const { getOffering } = require("./partners.catalog");
const { ApiError } = require("../../utils/api-error");

const SALES_RANGES = ["Below ₹1 lakh", "₹1–5 lakh", "₹5–15 lakh", "Above ₹15 lakh"];
const CALL_TIMES   = ["Morning (10–12)", "Afternoon (3–5)", "Evening (after 6)", "Any time"];
const DAILY_LIMIT  = 10;

const clean = (v, max = 120) => String(v ?? "").trim().replace(/\s+/g, " ").slice(0, max);

/** @returns {{ errors?: string[], value?: object }} */
function validateApplication(input = {}, outlets = []) {
  const offering = getOffering(input.offeringId);
  const v = {
    contactName:  clean(input.contactName, 80),
    phone:        String(input.phone || "").replace(/\D/g, "").replace(/^91(?=\d{10}$)/, ""),
    email:        clean(input.email, 120),
    outletId:     clean(input.outletId, 80),
    monthlySales: SALES_RANGES.includes(input.monthlySales) ? input.monthlySales : "",
    callTime:     CALL_TIMES.includes(input.callTime) ? input.callTime : "Any time",
    note:         clean(input.note, 500),
  };
  const errors = [];
  if (!offering)                           errors.push("Choose what you want to apply for.");
  if (v.contactName.length < 2)            errors.push("Enter your name.");
  if (!/^[6-9]\d{9}$/.test(v.phone))       errors.push("Enter a valid 10-digit mobile number.");
  if (v.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.email)) errors.push("Email looks wrong — fix it or leave it empty.");
  if (input.consent !== true)              errors.push("Please allow Plato to share your contact details with the partner.");
  const outlet = outlets.find(o => o.id === v.outletId) || (outlets.length === 1 ? outlets[0] : null);
  if (!outlet)                             errors.push("Choose the outlet.");
  if (errors.length) return { errors };
  return { value: { offering, details: { ...v, outletId: outlet.id, outletName: outlet.name || "" } } };
}

async function submitApplication({ tenantId, restaurant, outlets, input, notify }) {
  const { errors, value } = validateApplication(input, outlets);
  if (errors) throw new ApiError(400, "INVALID_APPLICATION", errors[0], { errors });

  const mine = await repo.listForTenant(tenantId);
  const dup = mine.find(a => a.offeringId === value.offering.id && a.details?.outletId === value.details.outletId && repo.OPEN.includes(a.status));
  if (dup) throw new ApiError(409, "ALREADY_APPLIED", "You already applied for this — the Plato team will call you soon.");

  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  if (await repo.countSince(tenantId, since) >= DAILY_LIMIT)
    throw new ApiError(429, "TOO_MANY", "Too many applications today. Please call the Plato team.");

  const app = await repo.createApplication({
    tenantId, offeringId: value.offering.id,
    details: { ...value.details, restaurant, consentAt: new Date().toISOString() },
  });
  if (notify) {
    Promise.resolve(notify({ restaurant, offering: value.offering, details: app.details }))
      .catch(err => console.warn(`[payment-applications] email failed | ${app.id} | ${err.message}`));
  }
  return app;
}

/** What the owner sees: no internal admin notes. */
function ownerView(a) {
  const o = getOffering(a.offeringId);
  return { id: a.id, offeringId: a.offeringId, title: o?.title || a.offeringId, partner: o?.partner || "",
           status: a.status, outletId: a.details?.outletId || "", outletName: a.details?.outletName || "", createdAt: a.createdAt, updatedAt: a.updatedAt };
}

module.exports = { SALES_RANGES, CALL_TIMES, validateApplication, submitApplication, ownerView };
