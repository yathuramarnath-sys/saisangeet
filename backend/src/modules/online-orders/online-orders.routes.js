/**
 * online-orders.routes.js
 *
 * Two route groups:
 *
 * PUBLIC (no JWT) — webhook receiver:
 *   POST /webhooks/online-order/:tenantId
 *   POST /webhooks/online-order/:tenantId/:outletId
 *
 * PRIVATE (JWT required) — POS/Captain actions:
 *   GET  /online-orders?outletId=&status=
 *   POST /online-orders/:orderId/accept
 *   POST /online-orders/:orderId/reject
 *   POST /online-orders/webhook-secret/regenerate
 */

const express  = require("express");
const crypto   = require("crypto");
const { requireAuth }       = require("../../middleware/require-auth");
const { asyncHandler }      = require("../../utils/async-handler");
const { runWithTenant }     = require("../../data/tenant-context");
const {
  addOnlineOrder,
  updateOnlineOrderStatus,
  getOnlineOrders,
} = require("./online-orders.store");
const {
  getOwnerSetupData,
  updateOwnerSetupData,
  getAllCachedTenants,
} = require("../../data/owner-setup-store");
const {
  acceptOrder: upAccept,
  rejectOrder: upReject,
  markFoodReady: upMarkFoodReady,
  getUpCreds,
} = require("./urbanpiper.service");
const {
  saveOnlineOrder,
  updateOnlineOrderInDB,
  listOnlineOrderHistory,
} = require("./online-orders.repository");
const { queueDynoOrderAction } = require("../dynoapis/dynoapis.actions");

const onlineOrdersRouter  = express.Router();   // private (JWT)

/** WhatsApp update to a Plato online-store customer (non-blocking, never throws). */
function notifyStoreCustomer(tenantId, order, event) {
  const { notifyOrder } = require("../online-store/store-notify.service");
  notifyOrder(tenantId, order, event).catch(() => {});
}
const webhooksRouter      = express.Router();   // public (no JWT, no rate-limit override)

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

/** Look up tenantId by slug/id — handles both "tenant-abc" and raw UUID. */
function resolveTenant(tenantIdParam) {
  // Check all cached tenants for a match by id or slug
  for (const [tid] of getAllCachedTenants()) {
    if (tid === tenantIdParam) return tid;
  }
  // Fallback: treat param as literal tenantId (single-tenant / dev)
  return tenantIdParam || "default";
}

/** Verify HMAC-SHA256 signature from UrbanPiper / custom webhook senders. */
function verifySignature(rawBody, secret, sigHeader) {
  if (!secret || !sigHeader) return false;
  // UrbanPiper sends:  X-Hub-Signature-256: sha256=<hex>
  const expected = `sha256=${crypto
    .createHmac("sha256", secret)
    .update(rawBody)
    .digest("hex")}`;
  try {
    return crypto.timingSafeEqual(Buffer.from(sigHeader), Buffer.from(expected));
  } catch {
    return false;
  }
}

/** Normalise the UrbanPiper order payload into our internal format. */
function normaliseUrbanPiper(body) {
  // UrbanPiper webhook body reference:
  // https://urbanpiper.com/docs/webhook-reference
  const order = body.order || body;

  const platform = (() => {
    const ch = String(order.channel || body.channel || "").toLowerCase();
    if (ch.includes("swiggy")) return "Swiggy";
    if (ch.includes("zomato")) return "Zomato";
    if (ch.includes("dunzo")) return "Dunzo";
    return "Online";
  })();

  const items = (order.items || order.ordered_items || []).map(i => ({
    name:     i.title || i.name || i.item_title || "Item",
    price:    Number(i.price || i.item_price || 0),
    quantity: Number(i.quantity || i.count || 1),
    note:     i.note || i.instructions || "",
  }));

  const customer = {
    name:    order.customer?.name  || order.user?.name    || "Guest",
    phone:   order.customer?.phone || order.user?.phone   || "",
    address: order.address?.address_1 || order.delivery_address || "",
  };

  return {
    id:       String(order.id || order.order_id || `up-${Date.now()}`),
    orderId:  String(order.ext_platforms?.[0]?.order_id || order.order_id || order.id),
    platform,
    customer,
    items,
    total:    Number(order.total || order.order_total || 0),
    etaMin:   Number(order.eta_in_secs ? Math.ceil(order.eta_in_secs / 60) : (order.eta_minutes || 30)),
    notes:    order.instructions || order.notes || "",
    source:   "urbanpiper",
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// PUBLIC — Webhook receiver
// POST /webhooks/online-order/:tenantId
// POST /webhooks/online-order/:tenantId/:outletId
// ─────────────────────────────────────────────────────────────────────────────
webhooksRouter.post(
  "/online-order/:tenantId/:outletId?",
  express.raw({ type: "*/*", limit: "512kb" }),   // raw body for HMAC verification
  asyncHandler(async (req, res) => {
    const { tenantId: tenantParam, outletId: outletParam } = req.params;
    const tenantId = resolveTenant(tenantParam);

    // Load tenant data to get webhook secret + outlet list
    const tenantData = await runWithTenant(tenantId, () => getOwnerSetupData());

    // Verify HMAC signature if a secret is configured
    const secret    = tenantData?.onlineOrders?.webhookSecret;
    const sigHeader = req.headers["x-hub-signature-256"] ||
                      req.headers["x-urbanpiper-signature"] ||
                      req.headers["x-signature"];

    if (secret) {
      // Secret is configured — signature header is mandatory
      if (!sigHeader) {
        return res.status(401).json({ error: "Webhook signature missing" });
      }
      const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || "");
      if (!verifySignature(rawBody, secret, sigHeader)) {
        return res.status(401).json({ error: "Invalid webhook signature" });
      }
    }

    // Parse body
    let body;
    try {
      const raw = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : String(req.body || "{}");
      body = JSON.parse(raw);
    } catch {
      return res.status(400).json({ error: "Invalid JSON body" });
    }

    // Resolve outletId — use URL param, or first outlet in tenant, or body field
    const outlets  = tenantData?.outlets || [];
    const outletId = outletParam ||
                     body.outlet_id || body.outletId ||
                     outlets[0]?.id ||
                     "default";

    // Normalise payload
    const order = normaliseUrbanPiper(body);

    // Store in memory
    const stored = await runWithTenant(tenantId, () =>
      addOnlineOrder(tenantId, outletId, order)
    );

    // Persist to Postgres (fire-and-forget — don't block the webhook response)
    saveOnlineOrder(tenantId, outletId, stored).catch(err =>
      console.error("[online-orders] DB save failed:", err.message)
    );

    // Push to all POS/Captain screens in that outlet via socket
    const io = req.app.locals.io;
    if (io) {
      io.to(`outlet:${tenantId}:${outletId}`).emit("online:order:new", {
        order: stored,
        outletId,
      });
    }

    console.log(`[webhook] online order received | tenant=${tenantId} | outlet=${outletId} | platform=${stored.platform} | id=${stored.id}`);
    res.json({ ok: true, id: stored.id });
  })
);

// ─────────────────────────────────────────────────────────────────────────────
// PRIVATE — POS/Captain actions
// ─────────────────────────────────────────────────────────────────────────────

/** GET /online-orders?outletId=&status= */
onlineOrdersRouter.get(
  "/",
  requireAuth,
  asyncHandler(async (req, res) => {
    const tenantId = req.user?.tenantId || "default";
    const { outletId, status } = req.query;
    if (!outletId) return res.status(400).json({ error: "outletId required" });
    const orders = getOnlineOrders(tenantId, outletId, status || null);
    res.json(orders);
  })
);

/**
 * GET /online-orders/history?dateFrom=&dateTo=&outletId=&platform=&status=&page=1&pageSize=50
 * Paginated online order history from Postgres for Owner Web.
 */
onlineOrdersRouter.get(
  "/history",
  requireAuth,
  asyncHandler(async (req, res) => {
    const tenantId = req.user?.tenantId || "default";
    const { dateFrom, dateTo, outletId, platform, status } = req.query;
    const page     = Math.max(1, parseInt(req.query.page     || "1",  10));
    const pageSize = Math.min(200, Math.max(1, parseInt(req.query.pageSize || "50", 10)));
    const result = await listOnlineOrderHistory(tenantId, { dateFrom, dateTo, outletId, platform, status, page, pageSize });
    res.json(result);
  })
);

/** POST /online-orders/:orderId/accept */
onlineOrdersRouter.post(
  "/:orderId/accept",
  requireAuth,
  asyncHandler(async (req, res) => {
    const tenantId = req.user?.tenantId || "default";
    const { outletId, prepMins } = req.body;
    if (!outletId) return res.status(400).json({ error: "outletId required" });

    // Exactly one accept wins: a second terminal (or auto-accept on another POS)
    // gets 409 and must not create another KOT. Check + update run in the same
    // synchronous step, so no other request can interleave.
    const existing = getOnlineOrders(tenantId, outletId)
      .find(o => o.id === req.params.orderId || o.orderId === req.params.orderId);
    if (!existing) return res.status(404).json({ error: "Order not found" });
    if (existing.status !== "pending") {
      return res.status(409).json({ error: "Order already handled", status: existing.status, alreadyAccepted: existing.status === "accepted" });
    }
    const updated = updateOnlineOrderStatus(tenantId, outletId, existing.id, "accepted", {
      acceptedAt: new Date().toISOString(),
      acceptedBy: req.user?.name || "POS",
    });

    // Persist status change (fire-and-forget)
    updateOnlineOrderInDB(updated.id, {
      status: "accepted",
      acceptedAt: updated.acceptedAt,
      acceptedBy: updated.acceptedBy,
    }).catch(() => {});

    let upCallbackFired = false;
    let dynoQueued = false;

    if (updated.platform === "Store") {
      // Plato online-store order — no aggregator to notify. If paid online, the
      // restaurant's share is transferred now that it has accepted (non-blocking).
      if (updated.meta?.paymentStatus === "paid") {
        const { settleForOrder } = require("../online-store/store-payments.service");
        settleForOrder(tenantId, updated.id).catch(() => {});
      }
      notifyStoreCustomer(tenantId, updated, "accepted");
    } else if (updated.source === "dyno") {
      // Dyno is a poll model — queue the action for its next /orders/status poll.
      queueDynoOrderAction(tenantId, outletId, {
        orderId: updated.orderId,
        resId: updated.resId,
        status: "accepted",
        prepTime: prepMins || 20,
      });
      dynoQueued = true;
    } else {
      // ── Fire UrbanPiper callback (non-blocking) ──────────────────────────
      const tenantData = await runWithTenant(tenantId, () => getOwnerSetupData());
      upAccept(updated.id, tenantData, { prepMins: prepMins || 20 }).catch(() => {});
      upCallbackFired = !!getUpCreds(tenantData);
    }

    res.json({ ok: true, order: updated, upCallbackFired, dynoQueued });
  })
);

/** POST /online-orders/:orderId/reject */
onlineOrdersRouter.post(
  "/:orderId/reject",
  requireAuth,
  asyncHandler(async (req, res) => {
    const tenantId = req.user?.tenantId || "default";
    const { outletId, reason } = req.body;
    if (!outletId) return res.status(400).json({ error: "outletId required" });

    const updated = updateOnlineOrderStatus(tenantId, outletId, req.params.orderId, "rejected", {
      rejectReason: reason || "Rejected",
      rejectedAt:   new Date().toISOString(),
    });
    if (!updated) return res.status(404).json({ error: "Order not found" });

    // Persist status change (fire-and-forget)
    updateOnlineOrderInDB(updated.id, {
      status: "rejected",
      rejectedAt:   updated.rejectedAt,
      rejectReason: updated.rejectReason,
    }).catch(() => {});

    let upCallbackFired = false;
    let dynoQueued = false;
    let refund = null;

    if (updated.platform === "Store") {
      // Plato online-store order: paid by Razorpay → refund the customer in full
      if (updated.meta?.paymentStatus === "paid") {
        const { refundForOrder } = require("../online-store/store-payments.service");
        refund = await refundForOrder(tenantId, outletId, updated.id)
          .catch(err => { console.error("[store-pay] refund failed:", err.message); return { refunded: false, error: err.message }; });
      }
      notifyStoreCustomer(tenantId, updated, "rejected");
    } else if (updated.source === "dyno") {
      queueDynoOrderAction(tenantId, outletId, {
        orderId: updated.orderId,
        resId: updated.resId,
        status: "rejected",
        rejectReason: reason || "Restaurant busy",
      });
      dynoQueued = true;
    } else {
      // ── Fire UrbanPiper callback (non-blocking) ──────────────────────────
      const tenantData = await runWithTenant(tenantId, () => getOwnerSetupData());
      upReject(updated.id, tenantData, { reason: reason || "Restaurant busy" }).catch(() => {});
      upCallbackFired = !!getUpCreds(tenantData);
    }

    res.json({ ok: true, order: updated, refund, upCallbackFired, dynoQueued });
  })
);

/** POST /online-orders/:orderId/food-ready — cashier marks parcel ready at counter */
onlineOrdersRouter.post(
  "/:orderId/food-ready",
  requireAuth,
  asyncHandler(async (req, res) => {
    const tenantId = req.user?.tenantId || "default";
    const { outletId } = req.body;
    if (!outletId) return res.status(400).json({ error: "outletId required" });

    const updated = updateOnlineOrderStatus(tenantId, outletId, req.params.orderId, "food_ready", {
      foodReadyAt: new Date().toISOString(),
    });
    if (!updated) return res.status(404).json({ error: "Order not found" });

    // Persist (fire-and-forget)
    updateOnlineOrderInDB(updated.id, {
      status:      "food_ready",
      foodReadyAt: updated.foodReadyAt,
    }).catch(() => {});

    let upCallbackFired = false;
    let dynoQueued = false;

    if (updated.platform === "Store") {
      // Plato online-store order — no aggregator; tell the customer on WhatsApp
      notifyStoreCustomer(tenantId, updated, "food_ready");
    } else if (updated.source === "dyno") {
      queueDynoOrderAction(tenantId, outletId, {
        orderId: updated.orderId,
        resId: updated.resId,
        status: "food_ready",
      });
      dynoQueued = true;
    } else {
      // Notify UrbanPiper to dispatch the rider (non-blocking)
      const tenantData = await runWithTenant(tenantId, () => getOwnerSetupData());
      upMarkFoodReady(updated.id, tenantData).catch(() => {});
      upCallbackFired = !!getUpCreds(tenantData);
    }

    res.json({ ok: true, order: updated, upCallbackFired, dynoQueued });
  })
);

/**
 * POST /online-orders/:orderId/status — Plato online-store orders only.
 * Moves the order forward after Food Ready: "dispatched" (out for delivery)
 * and "completed" (delivered / picked up). The customer's tracking page follows.
 */
const STORE_FLOW = { accepted: 1, food_ready: 2, dispatched: 3, completed: 4 };
onlineOrdersRouter.post(
  "/:orderId/status",
  requireAuth,
  asyncHandler(async (req, res) => {
    const tenantId = req.user?.tenantId || "default";
    const { outletId, status } = req.body || {};
    if (!outletId) return res.status(400).json({ error: "outletId required" });
    if (!["dispatched", "completed"].includes(status)) return res.status(400).json({ error: "status must be dispatched or completed" });

    const current = getOnlineOrders(tenantId, outletId).find(o => o.id === req.params.orderId || o.orderId === req.params.orderId);
    if (!current) return res.status(404).json({ error: "Order not found" });
    if (current.platform !== "Store") return res.status(400).json({ error: "Only online-store orders use this action" });
    if (status === "dispatched" && current.meta?.mode !== "delivery") return res.status(400).json({ error: "Pickup orders are not dispatched" });
    if ((STORE_FLOW[current.status] || 0) >= STORE_FLOW[status] || !STORE_FLOW[current.status]) {
      return res.status(409).json({ error: `Order is ${current.status}; it can't move to ${status}` });
    }

    const at = new Date().toISOString();
    const updated = updateOnlineOrderStatus(tenantId, outletId, current.id, status,
      status === "dispatched" ? { dispatchedAt: at } : { completedAt: at });

    updateOnlineOrderInDB(updated.id, {
      status,
      meta: status === "dispatched" ? { dispatchedAt: at } : { completedAt: at },
    }).catch(() => {});

    notifyStoreCustomer(tenantId, updated, status);
    res.json({ ok: true, order: updated });
  })
);

/** POST /online-orders/webhook-secret/regenerate — generate/rotate secret */
onlineOrdersRouter.post(
  "/webhook-secret/regenerate",
  requireAuth,
  asyncHandler(async (req, res) => {
    const tenantId = req.user?.tenantId || "default";
    const secret   = `wh_live_${crypto.randomBytes(24).toString("hex")}`;

    await runWithTenant(tenantId, () =>
      updateOwnerSetupData(data => ({
        ...data,
        onlineOrders: { ...(data.onlineOrders || {}), webhookSecret: secret }
      }))
    );

    res.json({ ok: true, secret });
  })
);

/** GET /online-orders/config — webhook URL + masked secret + UP credentials status */
onlineOrdersRouter.get(
  "/config",
  requireAuth,
  asyncHandler(async (req, res) => {
    const tenantId = req.user?.tenantId || "default";
    const data     = await runWithTenant(tenantId, () => getOwnerSetupData());
    const outlets  = (data?.outlets || []).filter(o => o.isActive !== false);
    const secret   = data?.onlineOrders?.webhookSecret || null;
    const upCfg    = data?.onlineOrders?.urbanPiper    || {};
    const baseUrl  = process.env.PUBLIC_API_URL || "https://api.dinexpos.in";

    res.json({
      webhookUrl:    `${baseUrl}/webhooks/online-order/${tenantId}`,
      outletUrls:    outlets.map(o => ({
        outletId:   o.id,
        outletName: o.name,
        url:        `${baseUrl}/webhooks/online-order/${tenantId}/${o.id}`,
      })),
      secretConfigured: !!secret,
      secretMasked: secret
        ? `wh_live_${"•".repeat(Math.max(0, secret.length - 12))}${secret.slice(-6)}`
        : null,
      // UrbanPiper API credentials status (never return the actual apiKey)
      urbanPiper: {
        enabled:       !!upCfg.enabled,
        bizId:         upCfg.bizId || "",
        apiKeySet:     !!upCfg.apiKey,
        callbacksLive: !!(upCfg.enabled && upCfg.bizId && upCfg.apiKey),
      },
      // Aggregator-partner webhook (single URL — Swiggy/Zomato id in the payload routes to the right outlet)
      aggregator: {
        webhookUrl: `${baseUrl}/webhooks/dynoapis/orders`,
        outlets: outlets.map(o => ({
          outletId:   o.id,
          outletName: o.name,
          swiggySet:  !!o.dynoSwiggyId,
          zomatoSet:  !!o.dynoZomatoId,
        })),
      },
    });
  })
);

/**
 * POST /online-orders/urbanpiper-config
 * Save UrbanPiper API credentials (bizId + apiKey).
 * Called from Owner Console → Integrations page.
 */
onlineOrdersRouter.post(
  "/urbanpiper-config",
  requireAuth,
  asyncHandler(async (req, res) => {
    const tenantId = req.user?.tenantId || "default";
    const { bizId, apiKey, enabled } = req.body;

    await runWithTenant(tenantId, () =>
      updateOwnerSetupData(data => ({
        ...data,
        onlineOrders: {
          ...(data.onlineOrders || {}),
          urbanPiper: {
            bizId:   bizId   ?? data.onlineOrders?.urbanPiper?.bizId   ?? "",
            // Only overwrite apiKey if a new one is provided (empty string = clear)
            apiKey:  apiKey !== undefined
              ? apiKey
              : (data.onlineOrders?.urbanPiper?.apiKey ?? ""),
            enabled: enabled ?? data.onlineOrders?.urbanPiper?.enabled ?? false,
          },
        },
      }))
    );

    res.json({ ok: true });
  })
);

module.exports = { onlineOrdersRouter, webhooksRouter };
