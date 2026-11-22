// build: 2026-05-01
const cors = require("cors");
const { isActiveStoreDomain } = require("./db/store-domains.repository");
const express = require("express");
const helmet = require("helmet");
const { Sentry } = require("./config/sentry");

const { apiRouter } = require("./routes");
const { webhooksRouter }     = require("./modules/online-orders/online-orders.routes");
const { phonePeWebhook }     = require("./modules/phonepe/phonepe.routes");
const { paytmWebhook }       = require("./modules/paytm/paytm.routes");
const { borzoWebhook }       = require("./modules/borzo/borzo.routes");
const { dynoWebhookRouter }  = require("./modules/dynoapis/dynoapis.routes");
const { razorpayWebhook }    = require("./modules/billing/billing.routes");
const { errorHandler } = require("./middleware/error-handler");
const { notFoundHandler } = require("./middleware/not-found");
const { generalLimiter } = require("./middleware/rate-limit");

const ALLOWED_ORIGINS = [
  // Local dev — Vite default ports
  "http://localhost:5173",   // waiter-mobile (vite dev)
  "http://localhost:4173",   // vite preview
  "http://localhost:4174",
  "http://localhost:4175",
  "http://localhost:4176",
  // Capacitor / Ionic mobile WebView origins
  // Android and iOS Capacitor WebView always sends one of these as the Origin header.
  // Without them every fetch from the installed APK/IPA is rejected with a CORS error
  // even though the phone can reach the server — the browser-level check blocks it first.
  "capacitor://localhost",   // Capacitor Android & iOS WebView (primary)
  "https://localhost",       // Capacitor Android WebView on newer devices (confirmed via DevTools)
  "http://localhost",        // Capacitor live-reload / some Android WebView builds
  "ionic://localhost",       // Ionic-legacy / future-proofing
  // Production — dinexpos.in subdomains
  "https://dinexpos.in",
  "https://www.dinexpos.in",
  "https://app.dinexpos.in",
  "https://pos.dinexpos.in",
  "https://captain.dinexpos.in",
  "https://kds.dinexpos.in",
  "https://order.dinexpos.in",  // customer QR ordering
  // Allow any *.vercel.app preview deployments
];

// Online store: <slug>.dinexpos.in + restaurants' connected custom domains
function isStoreOrigin(origin) {
  let host;
  try { host = new URL(origin).hostname; } catch { return false; }
  if (!origin.startsWith("https://")) return false;
  return /^[a-z0-9-]+\.dinexpos\.in$/.test(host) || isActiveStoreDomain(host);
}

function createApp() {
  const app = express();

  // Trust the first proxy hop (Cloudflare → Railway → Express).
  // Required for express-rate-limit v8+ to correctly extract the client IP
  // from the X-Forwarded-For header and avoid ERR_ERL_UNEXPECTED_X_FORWARDED_FOR.
  // Value 1 (number) tells Express to trust exactly one upstream proxy.
  app.set("trust proxy", 1);

  app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
  app.use(cors({
    origin: (origin, cb) => {
      // Allow requests with no Origin header (curl, Postman, server-to-server calls).
      // Note: Capacitor mobile apps DO send an Origin header — handled via ALLOWED_ORIGINS above.
      if (!origin) return cb(null, true);
      if (
        ALLOWED_ORIGINS.includes(origin) ||
        /\.vercel\.app$/.test(origin) ||
        isStoreOrigin(origin)
      ) {
        return cb(null, true);
      }
      cb(new Error(`CORS: origin ${origin} not allowed`));
    },
    credentials: true,
  }));
  // Keep the raw bytes too — Razorpay webhooks (billing + online store) sign the raw body
  app.use(express.json({ limit: "10mb", verify: (req, _res, buf) => { req.rawBody = buf; } }));
  app.use(express.urlencoded({ extended: true, limit: "10mb" }));

  // ── Health endpoint — used by UptimeRobot + Railway health checks ────────
  app.get("/health", async (_req, res) => {
    const start = Date.now();
    let dbStatus = "ok";
    let dbLatencyMs = null;

    try {
      const { query } = require("./db/pool");
      await query("SELECT 1");
      dbLatencyMs = Date.now() - start;
    } catch {
      dbStatus = "error";
    }

    const { getAllCachedTenants } = require("./data/owner-setup-store");
    const tenantCache = getAllCachedTenants();
    const cachedTenantCount = tenantCache.size;

    // Always return 200 — the server is up regardless of DB state because
    // we have JSON-file fallback storage. Returning 503 on DB latency caused
    // Railway healthcheck to kill every deploy even when the app was healthy.
    const status = dbStatus === "ok" ? "ok" : "degraded";
    res.status(200).json({
      status,
      service:     "plato-pos-backend",
      version:     process.env.npm_package_version || "1.0.0",
      environment: process.env.NODE_ENV || "production",
      db:          { status: dbStatus, latencyMs: dbLatencyMs },
      cache:       { tenants: cachedTenantCount, warm: cachedTenantCount > 0 },
      uptime:      Math.floor(process.uptime()),
      timestamp:   new Date().toISOString(),
    });
  });

  // Public webhook routes — no JWT (UrbanPiper + PhonePe + Razorpay hit these directly)
  app.use("/webhooks", webhooksRouter);
  app.use("/webhooks", phonePeWebhook);
  app.use("/webhooks", paytmWebhook);
  app.use("/webhooks", borzoWebhook);
  app.use("/webhooks/dynoapis", dynoWebhookRouter);
  app.use("/webhooks/billing", razorpayWebhook);

  app.use("/api/v1", generalLimiter, apiRouter);
  app.use(notFoundHandler);

  // Sentry error handler — captures unhandled errors and forwards to errorHandler.
  // setupExpressErrorHandler(app) adds the error middleware correctly (takes `app`, not req/res/next).
  // expressErrorHandler() is the older v7 style; support both for safety.
  try {
    if (typeof Sentry.setupExpressErrorHandler === "function") {
      Sentry.setupExpressErrorHandler(app);
    } else if (typeof Sentry.expressErrorHandler === "function") {
      app.use(Sentry.expressErrorHandler());
    }
  } catch (_) {
    // Sentry not configured — silent no-op
  }

  app.use(errorHandler);

  return app;
}

module.exports = {
  createApp
};
// redeploy Sat May 02 IST 2026
