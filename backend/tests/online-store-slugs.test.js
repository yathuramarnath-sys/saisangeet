const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeOutletSettings, dedupeDefaultSlugs } = require("../src/modules/online-store/online-store.service");

const build = (list, saved = {}) => {
  const outlets = Object.fromEntries(list.map(o => [o.id, normalizeOutletSettings(saved[o.id], o)]));
  dedupeDefaultSlugs(outlets, list, saved);
  return Object.fromEntries(Object.entries(outlets).map(([id, s]) => [id, s.slug]));
};

test("two branches in the same city get different default links", () => {
  const slugs = build([
    { id: "a", name: "Cafe Saisangeet", city: "Dharmapuri" },
    { id: "b", name: "Saisangeet Cafe and Snacks", city: "Dharmapuri" },
  ]);
  assert.equal(slugs.a, "dharmapuri");
  assert.equal(slugs.b, "saisangeet-cafe-and-snacks");
});

test("same city and same name falls back to a number", () => {
  const slugs = build([
    { id: "a", name: "Dharmapuri", city: "Dharmapuri" },
    { id: "b", name: "Dharmapuri", city: "Dharmapuri" },
  ]);
  assert.notEqual(slugs.a, slugs.b);
  assert.equal(slugs.b, "dharmapuri-2");
});

test("a saved link always wins over a default", () => {
  const slugs = build(
    [{ id: "a", name: "Cafe One", city: "Dharmapuri" }, { id: "b", name: "Cafe Two", city: "Dharmapuri" }],
    { b: { slug: "dharmapuri" } }
  );
  assert.equal(slugs.b, "dharmapuri");
  assert.equal(slugs.a, "cafe-one");
});
