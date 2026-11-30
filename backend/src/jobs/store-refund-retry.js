/**
 * store-refund-retry.js
 * Every 15 minutes, retry online-store refunds that Razorpay rejected or that
 * failed on a network error, so a customer's money is never left behind.
 * After 12 attempts the refund stays listed in Owner Web → Online Store for the
 * owner to handle manually.
 */

const INTERVAL_MS = 15 * 60 * 1000;

function scheduleStoreRefundRetry() {
  const run = () => {
    const { retryFailedRefunds } = require("../modules/online-store/store-payments.service");
    retryFailedRefunds().catch(err => console.error("[store-pay] refund retry job error:", err.message));
  };
  setTimeout(run, 60 * 1000);          // first pass a minute after startup
  setInterval(run, INTERVAL_MS).unref?.();
  console.log("[store-pay] Refund retry scheduled every 15 min");
}

module.exports = { scheduleStoreRefundRetry };
