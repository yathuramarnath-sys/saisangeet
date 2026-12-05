const test = require("node:test");
const assert = require("node:assert/strict");
const { summarizeTips, cleanTip } = require("../src/modules/operations/tips");

test("tips are summed per waiter, kept out of bill amounts, minus payouts", () => {
  const orders = [
    { payments: [{ method: "card", amount: 500, tip: 50, tipWaiter: "Ravi" }, { method: "cash", amount: 100 }] },
    { payments: [{ method: "upi", amount: 300, tip: 30, tipWaiter: " ravi " }] },
    { assignedWaiter: "Kumar", payments: [{ method: "card", amount: 200, tip: 20 }] },
    { isVoided: true, payments: [{ method: "card", amount: 1, tip: 999, tipWaiter: "X" }] },
  ];
  const movements = [
    { type: "out", reason: "Tip payout", waiter: "Ravi", amount: 50 },
    { type: "out", reason: "Petty expense", amount: 10 },
  ];
  const r = summarizeTips(orders, movements);
  assert.equal(r.total, 100);
  assert.equal(r.paid, 50);
  assert.equal(r.due, 50);
  const ravi = r.byWaiter.find(w => w.waiter === "Ravi");
  assert.deepEqual([ravi.tips, ravi.bills, ravi.card, ravi.upi, ravi.due], [80, 2, 50, 30, 30]);
  assert.equal(r.byWaiter.find(w => w.waiter === "Kumar").due, 20);
});

test("cleanTip drops zero/negative tips and defaults the waiter", () => {
  assert.deepEqual(cleanTip({ tip: "-5" }), {});
  assert.deepEqual(cleanTip({ tip: 0, tipWaiter: "A" }), {});
  assert.deepEqual(cleanTip({ tip: "12.345" }), { tip: 12.35, tipWaiter: "Unassigned" });
});
