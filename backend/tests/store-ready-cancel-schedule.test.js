const test = require("node:test");
const assert = require("node:assert/strict");

const { scheduleSlots, releaseTimeFor } = require("../src/modules/online-store/online-store.service");
const { addOnlineOrder, getOnlineOrders } = require("../src/modules/online-orders/online-orders.store");
const { onKotReady, cancelByCustomer } = require("../src/modules/online-orders/online-order-actions");
const { releaseDueOrders } = require("../src/modules/online-store/store-schedule.service");

const T = "sched-test";
const fakeIo = () => {
  const sent = [];
  return { sent, to: () => ({ emit: (ev, payload) => sent.push({ ev, payload }) }) };
};
const branch = (over = {}) => ({
  paused: false, hours: { open: "11:00", close: "23:00" }, days: {},
  pickup: { enabled: true, prepMins: 20 }, delivery: { enabled: true, etaMins: 40 },
  schedule: { enabled: true, days: 1 }, ...over,
});
const storeOrder = (outlet, over = {}) => addOnlineOrder(T, outlet, {
  id: `ol-${Math.random().toString(16).slice(2)}`, orderId: `X-${Math.random().toString(16).slice(2, 6)}`,
  platform: "Store", source: "store", items: [{ name: "Dosa", price: 80, quantity: 1 }],
  meta: { mode: "pickup", customerPhone: "919800000000" }, ...over,
});

// ── Order for later ───────────────────────────────────────────────────────────

test("slots: every 15 min inside hours, at least prep + 30 min from now", () => {
  const now = new Date("2026-12-06T13:00:00Z");            // 6:30 pm IST
  const s = scheduleSlots(branch(), "pickup", now);
  assert.equal(s[0].time, "7:30 pm");                        // 6:30 + 20 + 30 → 7:20 → 7:30
  assert.equal(s[0].day, "Today");
  assert.equal(s.at(-1).time, "10:45 pm");
  assert.equal(s.at(-1).day, "Tomorrow");
  assert.ok(s.some(x => x.day === "Tomorrow" && x.time === "11:45 am"));   // opens 11:00 + 20 + 15
  assert.match(s[0].label, /6 Dec, 7:30 pm/);
});

test("slots: today only, closed days, paused and switched off", () => {
  const now = new Date("2026-12-06T13:00:00Z");
  assert.ok(scheduleSlots(branch({ schedule: { enabled: true, days: 0 } }), "pickup", now).every(x => x.day === "Today"));
  assert.ok(scheduleSlots(branch({ days: { mon: { closed: true } } }), "pickup", now).every(x => x.day === "Today"));   // 7 Dec is a Monday
  assert.deepEqual(scheduleSlots(branch({ paused: true }), "pickup", now), []);
  assert.deepEqual(scheduleSlots(branch({ schedule: { enabled: false, days: 1 } }), "pickup", now), []);
  assert.deepEqual(scheduleSlots(branch({ delivery: { enabled: false, etaMins: 40 } }), "delivery", now), []);
});

test("slots: late-night hours run past midnight", () => {
  const s = scheduleSlots(branch({ hours: { open: "18:00", close: "02:00" } }), "pickup", new Date("2026-12-06T13:00:00Z"));
  assert.ok(s.some(x => x.time === "1:45 am"));
  assert.ok(!s.some(x => x.time === "2:00 am"));
});

test("release time = slot − prep − 15 min", () => {
  assert.equal(releaseTimeFor(branch(), "pickup", "2026-12-06T14:00:00.000Z"), "2026-12-06T13:25:00.000Z");
  assert.equal(releaseTimeFor(branch(), "delivery", "2026-12-06T14:00:00.000Z"), "2026-12-06T13:05:00.000Z");
});

test("scheduled order waits, then reaches the POS as a new order when due", () => {
  const o = storeOrder("out-rel", { status: "scheduled", meta: { mode: "pickup", releaseAt: "2026-12-06T13:25:00.000Z", scheduledLabel: "Sun, 6 Dec, 7:30 pm" } });
  assert.equal(o.status, "scheduled");
  const io = fakeIo();
  assert.equal(releaseDueOrders(io, new Date("2026-12-06T13:20:00Z")), 0);
  assert.equal(releaseDueOrders(io, new Date("2026-12-06T13:26:00Z")), 1);
  assert.equal(getOnlineOrders(T, "out-rel").find(x => x.id === o.id).status, "pending");
  assert.equal(io.sent[0].ev, "online:order:new");
  assert.equal(releaseDueOrders(io, new Date("2026-12-06T13:30:00Z")), 0);   // only once
});

// ── Customer cancel ───────────────────────────────────────────────────────────

test("customer can cancel before accept (and a scheduled order), not after", async () => {
  const io = fakeIo();
  const a = storeOrder("out-c");
  const r = await cancelByCustomer(T, "out-c", a.id, { io });
  assert.equal(r.order.status, "cancelled");
  assert.equal(r.order.cancelledBy, "customer");
  assert.equal(io.sent[0].ev, "online:order:update");

  assert.equal((await cancelByCustomer(T, "out-c", a.id, { io })).error, 409);   // twice

  const later = storeOrder("out-c", { status: "scheduled" });
  assert.equal((await cancelByCustomer(T, "out-c", later.id, { io })).order.status, "cancelled");

  const b = storeOrder("out-c");
  require("../src/modules/online-orders/online-orders.store").updateOnlineOrderStatus(T, "out-c", b.id, "accepted");
  const late = await cancelByCustomer(T, "out-c", b.id, { io });
  assert.equal(late.error, 409);
  assert.match(late.message, /call/);
});

// ── Kitchen ready → online order ready ────────────────────────────────────────

test("kitchen ready marks the Store order ready once every station is done", async () => {
  const { updateOnlineOrderStatus } = require("../src/modules/online-orders/online-orders.store");
  const o = storeOrder("out-k");
  updateOnlineOrderStatus(T, "out-k", o.id, "accepted");
  const k1 = { id: "k1", status: "new", tableId: "online-1", tableNumber: o.orderId, onlineOrderId: o.id };
  const k2 = { id: "k2", status: "new", tableId: "online-1", tableNumber: o.orderId, onlineOrderId: o.id };

  // First station ready, second still cooking → wait
  assert.equal(await onKotReady(T, "out-k", k1, [{ ...k1, status: "ready" }, k2]), null);
  assert.equal(getOnlineOrders(T, "out-k").find(x => x.id === o.id).status, "accepted");

  // Second station ready → order ready, POS told
  const io = fakeIo();
  const r = await onKotReady(T, "out-k", k2, [{ ...k1, status: "ready" }, { ...k2, status: "ready" }], { io });
  assert.equal(r.order.status, "food_ready");
  assert.equal(r.order.foodReadyBy, "kitchen");
  assert.equal(io.sent[0].ev, "online:order:update");
});

test("older POS builds: KOT linked by the order number on an online ticket", async () => {
  const { updateOnlineOrderStatus } = require("../src/modules/online-orders/online-orders.store");
  const o = storeOrder("out-old");
  updateOnlineOrderStatus(T, "out-old", o.id, "accepted");
  const kot = { id: "k9", status: "new", tableId: "online-99", tableNumber: o.orderId };
  const r = await onKotReady(T, "out-old", kot, []);
  assert.equal(r.order.status, "food_ready");
});

test("kitchen ready ignores Swiggy/Zomato, not-yet-accepted and dine-in KOTs", async () => {
  const { updateOnlineOrderStatus } = require("../src/modules/online-orders/online-orders.store");
  const swiggy = addOnlineOrder(T, "out-x", { id: "sw1", orderId: "SW1", platform: "Swiggy", items: [] });
  updateOnlineOrderStatus(T, "out-x", swiggy.id, "accepted");
  assert.equal(await onKotReady(T, "out-x", { id: "a", tableId: "online-5", tableNumber: "SW1" }, []), null);

  const pending = storeOrder("out-x");
  assert.equal(await onKotReady(T, "out-x", { id: "b", onlineOrderId: pending.id }, []), null);

  assert.equal(await onKotReady(T, "out-x", { id: "c", tableId: "table-4", tableNumber: "4" }, []), null);
});
