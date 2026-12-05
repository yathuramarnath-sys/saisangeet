const test = require("node:test");
const assert = require("node:assert/strict");
const { publicPaymentConfig, mergePaymentConfig } = require("../src/modules/outlets/outlets.service");

const saved = { upi: { mode: "paytm_dynamic", paytmMerchantId: "AbCdEf12345678", paytmMerchantKey: "secretkey", paytmMode: "PRODUCTION" } };

test("publicPaymentConfig never returns the Paytm merchant key", () => {
  const out = publicPaymentConfig(saved);
  assert.equal(out.upi.paytmMerchantKey, undefined);
  assert.equal(out.upi.paytmMerchantKeySet, true);
  assert.equal(out.upi.paytmMerchantId, "AbCdEf12345678");
  assert.equal(publicPaymentConfig({ upi: { mode: "static" } }).upi.paytmMerchantKeySet, false);
});

test("mergePaymentConfig keeps the saved key when left blank for the same MID", () => {
  const next = mergePaymentConfig(saved, { upi: { mode: "paytm_dynamic", paytmMerchantId: " AbCdEf12345678 ", paytmMerchantKey: "", paytmMerchantKeySet: true } });
  assert.equal(next.upi.paytmMerchantKey, "secretkey");
  assert.equal(next.upi.paytmMerchantId, "AbCdEf12345678");
  assert.equal(next.upi.paytmMerchantKeySet, undefined);
});

test("mergePaymentConfig asks for a key when the MID changes", () => {
  assert.throws(() => mergePaymentConfig(saved, { upi: { mode: "paytm_dynamic", paytmMerchantId: "NewMid12345678", paytmMerchantKey: "" } }),
    (e) => e.statusCode === 400 && /Merchant Key/.test(e.message));
});

test("mergePaymentConfig rejects an email or phone as the MID", () => {
  for (const bad of ["owner@gmail.com", "98765", ""]) {
    assert.throws(() => mergePaymentConfig({}, { upi: { mode: "paytm_dynamic", paytmMerchantId: bad, paytmMerchantKey: "k" } }),
      (e) => e.statusCode === 400);
  }
});

test("mergePaymentConfig leaves non-Paytm modes alone", () => {
  const next = mergePaymentConfig(saved, { upi: { mode: "static", staticUpiId: "shop@upi" } });
  assert.equal(next.upi.staticUpiId, "shop@upi");
});
