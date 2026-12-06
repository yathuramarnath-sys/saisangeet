const test = require("node:test");
const assert = require("node:assert/strict");
const { cleanOnlineFields, validateRule, isLiveOnline, liveOffers, bestOffer } = require("../src/modules/discounts/online-offers");

// Fixed "now" objects (IST) — day: 0 = Sun … 6 = Sat; 7 Dec 2026 is a Monday
const MON_4PM = { ymd: "2026-12-07", hhmm: "16:00", day: 1 };
const MON_7PM = { ymd: "2026-12-07", hhmm: "19:00", day: 1 };
const SAT_4PM = { ymd: "2026-12-12", hhmm: "16:00", day: 6 };

const rule = (over = {}) => ({
  id: "r1", name: "Happy hours", discountType: "percentage", value: 15, isActive: true,
  outletScope: "All Outlets", triggerType: "manual",
  ...cleanOnlineFields({ channels: { pos: false, online: true }, days: [1, 2, 3, 4, 5], fromTime: "15:00", toTime: "18:00", ...over }),
  ...over.top,
});
const lines = [
  { categoryId: "snacks", lineTotal: 200 },
  { categoryId: "meals",  lineTotal: 160 },
];

test("old rules (no channels) stay POS-only", () => {
  const f = cleanOnlineFields({});
  assert.deepEqual(f.channels, { pos: true, online: false });
  assert.equal(isLiveOnline({ name: "Staff", value: 10, ...f }, { now: MON_4PM }), false);
});

test("happy hours: only on chosen days and times", () => {
  const r = rule();
  assert.equal(isLiveOnline(r, { now: MON_4PM }), true);
  assert.equal(isLiveOnline(r, { now: MON_7PM }), false);
  assert.equal(isLiveOnline(r, { now: SAT_4PM }), false);
});

test("overnight window 22:00–02:00", () => {
  const r = rule({ days: [], fromTime: "22:00", toTime: "02:00" });
  assert.equal(isLiveOnline(r, { now: { ...MON_4PM, hhmm: "23:30" } }), true);
  assert.equal(isLiveOnline(r, { now: { ...MON_4PM, hhmm: "01:00" } }), true);
  assert.equal(isLiveOnline(r, { now: { ...MON_4PM, hhmm: "12:00" } }), false);
});

test("start / end dates and branch scope", () => {
  const r = rule({ startDate: "2026-12-10", endDate: "2026-12-31" });
  assert.equal(isLiveOnline(r, { now: MON_4PM }), false);
  const branchOnly = { ...rule(), outletScope: "Dharmapuri" };
  assert.equal(isLiveOnline(branchOnly, { outletName: "Ambur", now: MON_4PM }), false);
  assert.equal(isLiveOnline(branchOnly, { outletName: "Dharmapuri", now: MON_4PM }), true);
});

test("category offer, max discount and minimum order", () => {
  const r = rule({ categoryIds: ["snacks"], maxDiscount: 25, minOrder: 300 });
  assert.deepEqual(bestOffer([r], lines, { now: MON_4PM }).applied, { id: "r1", name: "Happy hours", amount: 25 });   // 15% of 200 = 30 → capped 25
  const small = bestOffer([r], [{ categoryId: "snacks", lineTotal: 200 }], { now: MON_4PM });
  assert.equal(small.applied, null);
  assert.equal(small.next.addMore, 100);
});

test("one offer per order: the biggest saving wins", () => {
  const pct  = rule();                                                             // 15% of 360 = 54
  const flat = { ...rule({ days: [], fromTime: "", toTime: "" }), id: "r2", name: "Deal", discountType: "flat", value: 40 };
  assert.equal(bestOffer([flat, pct], lines, { now: MON_4PM }).applied.id, "r1");
  assert.equal(bestOffer([flat, pct], lines, { now: MON_7PM }).applied.id, "r2");   // happy hours over
});

test("nudge goes to the nearest offer that beats the current one", () => {
  const deal = { ...rule({ days: [], fromTime: "", toTime: "" }), id: "d", name: "Deal", discountType: "flat", value: 20 };
  const hh   = { ...rule({ minOrder: 150 }), id: "h" };                                   // 15% → ~₹22 at ₹150
  const welcome = { ...rule({ days: [], fromTime: "", toTime: "", minOrder: 199 }), id: "w", name: "Welcome",
                    discountType: "flat", value: 50, triggerType: "first_order", channels: { pos: false, online: true } };
  const cart = [{ categoryId: "snacks", lineTotal: 110 }];
  const r = bestOffer([deal, hh, welcome], cart, { now: MON_4PM, firstOrder: true });
  assert.equal(r.applied.id, "d");
  assert.equal(r.next.id, "h");          // ₹40 more → ~₹22.5 beats ₹20
  const r2 = bestOffer([deal, { ...hh, value: 10 }, welcome], cart, { now: MON_4PM, firstOrder: true });
  assert.equal(r2.next.id, "w");         // 10% of ₹150 = ₹15 doesn't beat ₹20 → Welcome (₹89 more)
});

test("flat discount never exceeds the items", () => {
  const flat = { ...rule({ days: [], fromTime: "", toTime: "" }), discountType: "flat", value: 500 };
  assert.equal(bestOffer([flat], lines, { now: MON_4PM }).applied.amount, 360);
});

test("first-order rule without channels is online-only", () => {
  assert.deepEqual(cleanOnlineFields({ triggerType: "first_order" }).channels, { pos: false, online: true });
});

test("first-order offer: once per number, asks to log in", () => {
  const first = { ...rule({ days: [], fromTime: "", toTime: "" }), id: "f1", name: "Welcome", discountType: "flat", value: 50, triggerType: "first_order",
                  channels: { pos: false, online: true } };
  assert.equal(bestOffer([first], lines, { now: MON_4PM, firstOrder: true }).applied.amount, 50);
  assert.equal(bestOffer([first], lines, { now: MON_4PM, firstOrder: false }).applied, null);
  const guest = bestOffer([first], lines, { now: MON_4PM, firstOrder: null });
  assert.equal(guest.applied, null);
  assert.equal(guest.loginFor.name, "Welcome");
});

test("visit stamp / birthday never apply online", () => {
  const r = { ...rule({ days: [], fromTime: "", toTime: "" }), triggerType: "birthday" };
  assert.equal(isLiveOnline(r, { now: MON_4PM }), false);
});

test("menu banner shows when a deal ends", () => {
  const r = rule();
  const [o] = liveOffers([r], { now: MON_4PM, date: new Date("2026-12-07T10:30:00Z") });
  assert.equal(o.till, "6:00 pm");
  assert.equal(o.endsAt, new Date("2026-12-07T12:30:00Z").toISOString());   // 2 h later
  assert.match(o.text, /15% off/);
});

test("validation catches owner mistakes", () => {
  assert.match(validateRule({ name: "X", value: 120, discountType: "percentage" }), /100/);
  assert.match(validateRule({ name: "X", value: 10, channels: { pos: false, online: false } }), /Choose where/);
  assert.match(validateRule({ name: "X", value: 10, fromTime: "15:00", toTime: "" }), /both/);
  assert.match(validateRule({ name: "X", value: 10, startDate: "2026-12-10", endDate: "2026-12-01" }), /End date/);
  assert.equal(validateRule({ name: "X", value: 10, ...cleanOnlineFields({ channels: { pos: true, online: true } }) }), "");
});
