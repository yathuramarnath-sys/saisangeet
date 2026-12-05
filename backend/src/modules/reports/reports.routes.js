const express = require("express");

const { requireAuth } = require("../../middleware/require-auth");
const { requirePermission } = require("../../middleware/require-permission");
const { asyncHandler } = require("../../utils/async-handler");
const {
  ownerSummaryHandler,
  approveClosingHandler,
  reopenBusinessDayHandler,
  listOrderHistoryHandler,
  listKotHistoryHandler,
} = require("./reports.controller");

const reportsRouter = express.Router();

reportsRouter.get(
  "/owner-summary",
  requireAuth,
  requirePermission("reports.view"),
  asyncHandler(ownerSummaryHandler)
);
reportsRouter.post(
  "/closing/approve",
  requireAuth,
  requirePermission("reports.view"),
  asyncHandler(approveClosingHandler)
);
reportsRouter.post(
  "/closing/reopen",
  requireAuth,
  requirePermission("reports.view"),
  asyncHandler(reopenBusinessDayHandler)
);

// GET /reports/orders — paginated bill list
reportsRouter.get(
  "/orders",
  requireAuth,
  requirePermission("reports.view"),
  asyncHandler(listOrderHistoryHandler)
);

// GET /reports/kots — paginated KOT round list
reportsRouter.get(
  "/kots",
  requireAuth,
  requirePermission("reports.view"),
  asyncHandler(listKotHistoryHandler)
);

// GET /reports/tips?dateFrom&dateTo&outletId — waiter tips (card / UPI) and payouts
reportsRouter.get(
  "/tips",
  requireAuth,
  requirePermission("reports.view"),
  asyncHandler(async (req, res) => {
    const { fetchTipsReport } = require("./reports.service");
    const { dateFrom, dateTo, outletId } = req.query;
    res.json(await fetchTipsReport(req.user.tenantId, { dateFrom, dateTo, outletId }));
  })
);

module.exports = {
  reportsRouter
};
