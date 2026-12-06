const express = require("express");

const { requireAuth } = require("../../middleware/require-auth");
const { asyncHandler } = require("../../utils/async-handler");
const { requirePermission } = require("../../middleware/require-permission");
const {
  listDiscountSettingsHandler,
  createDiscountRuleHandler,
  updateDiscountRuleHandler,
  deleteDiscountRuleHandler,
  updateDiscountApprovalPolicyHandler,
  updateDiscountDefaultsHandler
} = require("./discounts.controller");

const discountsRouter = express.Router();

discountsRouter.get("/", requireAuth, asyncHandler(listDiscountSettingsHandler));
discountsRouter.post("/", requireAuth, requirePermission("menu.manage"), asyncHandler(createDiscountRuleHandler));
discountsRouter.patch("/:ruleId", requireAuth, requirePermission("menu.manage"), asyncHandler(updateDiscountRuleHandler));
discountsRouter.delete("/:ruleId", requireAuth, requirePermission("menu.manage"), asyncHandler(deleteDiscountRuleHandler));
discountsRouter.patch(
  "/approval/:policyId",
  requireAuth,
  asyncHandler(updateDiscountApprovalPolicyHandler)
);
discountsRouter.patch(
  "/defaults/config",
  requireAuth,
  asyncHandler(updateDiscountDefaultsHandler)
);

module.exports = {
  discountsRouter
};
