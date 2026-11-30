const dotenv = require("dotenv");

dotenv.config();

if (!process.env.JWT_SECRET && process.env.NODE_ENV === "production") {
  throw new Error("JWT_SECRET environment variable must be set in production");
}

const env = {
  nodeEnv: process.env.NODE_ENV || "development",
  port: Number(process.env.PORT || 4000),
  jwtSecret: process.env.JWT_SECRET || "dev-secret-change-in-production-a8f3k2m9",
  databaseUrl:
    process.env.DATABASE_URL ||
    "postgresql://postgres:postgres@localhost:5432/restaurant_pos",

  // Set ENABLE_DATABASE=true in Railway to persist data across restarts
  enableDatabase: process.env.ENABLE_DATABASE === "true",

  // Email (Resend)
  resendApiKey: process.env.RESEND_API_KEY || "",
  emailFrom:    process.env.EMAIL_FROM || "DineXPOS <info@dinexpos.in>",
  appUrl:       process.env.APP_URL    || "https://app.dinexpos.in",

  // Daily backup — set this to the owner's email in Railway variables
  backupEmail:  process.env.BACKUP_EMAIL || "",

  // Razorpay
  razorpayKeyId:       process.env.RAZORPAY_KEY_ID       || "",
  razorpayKeySecret:   process.env.RAZORPAY_KEY_SECRET   || "",
  razorpayWebhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || "",

  // Google OAuth
  googleClientId:     process.env.GOOGLE_CLIENT_ID     || "",
  googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || "",

  // Plato Attendance (separate app) — single sign-on from the owner console.
  // Both must be set to enable it; the same secret is set in the Attendance backend.
  attendanceSsoSecret: process.env.ATTENDANCE_SSO_SECRET || "",
  attendanceAppUrl:    process.env.ATTENDANCE_APP_URL    || "",
  // Attendance API for the owner app's read-only Attendance tab (defaults to the live server).
  attendanceApiUrl:    process.env.ATTENDANCE_API_URL    || "https://attendance-api.dinexpos.in",

  // Plato Purchase & Expenses (separate app) — owner console link + read-only sales /
  // cash-out links. Uses PLATO_LINK_SECRET, or the Attendance secret when not set.
  platoLinkSecret:     (process.env.PLATO_LINK_SECRET || "").trim(),
  purchaseAppUrl:      process.env.PURCHASE_APP_URL      || "https://purchase.dinexpos.in",

  // MSG91 SMS
  msg91AuthKey: process.env.MSG91_AUTH_KEY || "",
  msg91Sender:  process.env.MSG91_SENDER   || "PLATOPOS",

  // Online store — <slug>.dinexpos.in + restaurant custom domains
  storeBaseDomain:    process.env.STORE_BASE_DOMAIN    || "dinexpos.in",
  // Plato's WhatsApp number in international format without + (e.g. 9190xxxxxxxx), for wa.me links
  platoWhatsAppNumber: String(process.env.META_WA_DISPLAY_NUMBER || "").replace(/\D/g, ""),
  vercelToken:        process.env.VERCEL_TOKEN         || "",
  vercelTeamId:       process.env.VERCEL_TEAM_ID       || "",
  vercelStoreProject: process.env.VERCEL_STORE_PROJECT || "",   // Vercel project serving apps/store-web
  cloudflareApiToken: process.env.CLOUDFLARE_API_TOKEN || "",   // DNS edit on the dinexpos.in zone
  cloudflareZoneId:   process.env.CLOUDFLARE_ZONE_ID   || "",
};

module.exports = {
  env
};
