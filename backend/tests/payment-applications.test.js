const test = require("node:test");
const assert = require("node:assert/strict");
const { validateApplication, submitApplication, ownerView } = require("../src/modules/payment-partners/payment-applications.service");
const { OFFERINGS } = require("../src/modules/payment-partners/partners.catalog");

const outlets = [{ id: "o1", name: "Ambur" }, { id: "o2", name: "Vaniyambadi" }];
const good = { offeringId: "pinelabs_edc", contactName: "Ravi", phone: "+91 98765 43210", outletId: "o2", consent: true, monthlySales: "₹1–5 lakh" };

test("catalog: every offering has partner, kind and an honest Plato-link status", () => {
  for (const o of OFFERINGS) {
    assert.ok(o.id && o.partner && ["card", "qr"].includes(o.kind) && typeof o.plato?.live === "boolean", o.id);
  }
  assert.equal(OFFERINGS.filter(o => o.kind === "card").every(o => o.plato.live === false), true);
});

test("valid application is cleaned (phone normalised, outlet name attached)", () => {
  const { value, errors } = validateApplication(good, outlets);
  assert.equal(errors, undefined);
  assert.equal(value.details.phone, "9876543210");
  assert.equal(value.details.outletName, "Vaniyambadi");
  assert.equal(value.offering.partner, "Pine Labs");
});

test("application needs consent, a real mobile and a known offering", () => {
  assert.match(validateApplication({ ...good, consent: false }, outlets).errors.join(), /share your contact/);
  assert.match(validateApplication({ ...good, phone: "12345" }, outlets).errors.join(), /mobile/);
  assert.match(validateApplication({ ...good, offeringId: "nope" }, outlets).errors.join(), /Choose what/);
  assert.match(validateApplication({ ...good, outletId: "x" }, outlets).errors.join(), /outlet/);
});

test("submit stores it, emails Plato, and blocks a duplicate open request", async () => {
  const sent = [];
  const tenantId = `t_${Date.now()}`;
  const app = await submitApplication({ tenantId, restaurant: "Saisangeet", outlets, input: good, notify: (m) => sent.push(m) });
  assert.equal(app.status, "new");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].offering.id, "pinelabs_edc");
  const view = ownerView(app);
  assert.equal(view.admin, undefined);
  assert.equal(view.title, "Pine Labs card machine");
  await assert.rejects(submitApplication({ tenantId, restaurant: "Saisangeet", outlets, input: good }), (e) => e.statusCode === 409);
});
