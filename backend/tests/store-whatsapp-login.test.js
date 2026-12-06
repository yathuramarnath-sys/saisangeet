const test = require("node:test");
const assert = require("node:assert/strict");
const { env } = require("../src/config/env");
env.platoWhatsAppNumber = env.platoWhatsAppNumber || "919344589099";

const jwt = require("jsonwebtoken");
const { startWhatsAppLogin, confirmWhatsAppLogin, pollWhatsAppLogin } = require("../src/modules/online-store/store-auth.service");
const { branchFromText } = require("../src/modules/online-store/store-chat.service");

const ctx = { tenantId: "t1", storeName: "Cafe Saisangeet", slug: "saisangeet", branch: "dharmapuri", returnUrl: "https://saisangeet.dinexpos.in/dharmapuri" };

test("Continue with WhatsApp: message from the phone logs the page in", () => {
  const s = startWhatsAppLogin(ctx);
  assert.match(s.code, /^PL\d{6}$/);
  const text = decodeURIComponent(s.waLink.split("text=")[1]);
  assert.ok(text.includes(s.code) && text.includes("(saisangeet/dharmapuri)"));

  assert.deepEqual(pollWhatsAppLogin(s.code, s.pollKey), { status: "waiting" });
  const hit = confirmWhatsAppLogin(text, "9876543210");
  assert.equal(hit.ctx.branch, "dharmapuri");
  assert.equal(hit.phone, "919876543210");

  const done = pollWhatsAppLogin(s.code, s.pollKey);
  assert.equal(done.status, "done");
  assert.equal(done.phone, "919876543210");
  const payload = jwt.verify(done.token, env.jwtSecret);
  assert.equal(payload.scope, "store");
  assert.equal(payload.phone, "919876543210");
  // single use
  assert.throws(() => pollWhatsAppLogin(s.code, s.pollKey));
});

test("wrong poll key never gets the token", () => {
  const s = startWhatsAppLogin(ctx);
  confirmWhatsAppLogin(`Code ${s.code}`, "9876500001");
  assert.throws(() => pollWhatsAppLogin(s.code, "x".repeat(s.pollKey.length)), /Invalid/);
  assert.throws(() => pollWhatsAppLogin(s.code, "short"), /Invalid/);
});

test("a code claimed by one number can't be taken by another", () => {
  const s = startWhatsAppLogin(ctx);
  assert.ok(confirmWhatsAppLogin(`Code ${s.code}`, "9876500002").ctx);
  assert.equal(confirmWhatsAppLogin(`Code ${s.code}`, "9876500003"), null);
  assert.equal(pollWhatsAppLogin(s.code, s.pollKey).phone, "919876500002");
});

test("guessing codes gets the number blocked", () => {
  for (let i = 0; i < 5; i++) assert.ok(confirmWhatsAppLogin("Code PL000000", "9876500009").expired);
  const s = startWhatsAppLogin(ctx);
  assert.ok(confirmWhatsAppLogin(`Code ${s.code}`, "9876500009").blocked);
});

test("plain messages are not login codes", () => {
  assert.equal(confirmWhatsAppLogin("Hi! I'd like to order (saisangeet/dharmapuri)", "9876500004"), null);
});

test("branch is read from the WhatsApp 'Hi' text", () => {
  assert.equal(branchFromText("Hi! I'd like to order from Cafe - Main (saisangeet/dharmapuri)"), "dharmapuri");
  assert.equal(branchFromText("Hi (saisangeet)"), "");
});
