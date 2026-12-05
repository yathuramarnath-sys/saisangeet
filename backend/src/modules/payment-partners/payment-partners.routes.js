/**
 * payment-partners.routes.js
 *   Owner (tenant):  GET  /payments/partners               — catalog + my applications
 *                    POST /payments/partners/applications  — apply
 *   Plato admin:     GET   /admin/payment-applications      — all applications
 *                    PATCH /admin/payment-applications/:id  — status / partner ref / note
 */

const express = require("express");
const { requireAuth } = require("../../middleware/require-auth");
const { requirePermission } = require("../../middleware/require-permission");
const { asyncHandler } = require("../../utils/async-handler");
const { ApiError } = require("../../utils/api-error");
const { getOwnerSetupData } = require("../../data/owner-setup-store");
const repo = require("../../db/payment-applications.repository");
const { OFFERINGS, KINDS, getOffering } = require("./partners.catalog");
const svc = require("./payment-applications.service");
const { sendPaymentApplicationNotification } = require("../../utils/email");

const paymentPartnersRouter = express.Router();

paymentPartnersRouter.get("/", requireAuth, asyncHandler(async (req, res) => {
  const mine = await repo.listForTenant(req.user.tenantId);
  res.json({ offerings: OFFERINGS, kinds: KINDS, salesRanges: svc.SALES_RANGES, callTimes: svc.CALL_TIMES,
             applications: mine.map(svc.ownerView) });
}));

paymentPartnersRouter.post("/applications", requireAuth, requirePermission("outlets.manage"), asyncHandler(async (req, res) => {
  const data = getOwnerSetupData();
  const restaurant = data.businessProfile?.tradeName || data.businessProfile?.legalName || data.businessProfile?.name || req.user.tenantId;
  const app = await svc.submitApplication({
    tenantId: req.user.tenantId, restaurant, outlets: data.outlets || [], input: req.body || {},
    notify: sendPaymentApplicationNotification,
  });
  res.status(201).json({ application: svc.ownerView(app) });
}));

// ── Plato admin console ──────────────────────────────────────────────────────
const adminPaymentApplicationsRouter = express.Router();

function requirePlatformOwner(req) {
  if (!req.user || req.user.tenantId !== "default" || !(req.user.roles || []).includes("Owner"))
    throw new ApiError(403, "FORBIDDEN", "Admin access required");
}

adminPaymentApplicationsRouter.get("/", asyncHandler(async (req, res) => {
  requirePlatformOwner(req);
  const status = repo.STATUSES.includes(req.query.status) ? req.query.status : undefined;
  const apps = await repo.listAll({ status });
  res.json({ statuses: repo.STATUSES, applications: apps.map(a => ({ ...a, offering: getOffering(a.offeringId) })) });
}));

adminPaymentApplicationsRouter.patch("/:id", asyncHandler(async (req, res) => {
  requirePlatformOwner(req);
  const { status, partnerRef, note } = req.body || {};
  if (status && !repo.STATUSES.includes(status)) throw new ApiError(400, "BAD_STATUS", "Unknown status");
  const admin = {};
  if (partnerRef !== undefined) admin.partnerRef = String(partnerRef).slice(0, 120);
  if (note !== undefined)       admin.note       = String(note).slice(0, 1000);
  const app = await repo.updateApplication(req.params.id, { status, admin });
  if (!app) throw new ApiError(404, "NOT_FOUND", "Application not found");
  res.json({ application: { ...app, offering: getOffering(app.offeringId) } });
}));

module.exports = { paymentPartnersRouter, adminPaymentApplicationsRouter };
