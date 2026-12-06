/**
 * DiscountRulesPage — owner creates named discount rules.
 *  - POS: rules appear as buttons; the cashier picks one (never auto-applied).
 *  - Website & WhatsApp ordering: rules switched on for online apply
 *    automatically when their days / times / dates / minimum order match
 *    (happy hours, last-minute deals, category offers, first-order offer).
 *
 * Supports branch-level filtering: each rule can be scoped to
 * "All Outlets" or a specific outlet. POS only loads rules matching
 * its own outlet.
 */

import { useCallback, useEffect, useState } from "react";
import { api } from "../../lib/api";

function fmtRule(rule) {
  return rule.discountType === "flat"
    ? `₹${Number(rule.value).toFixed(0)} off`
    : `${rule.value}% off`;
}

const EMPTY_FORM = {
  name: "", discountType: "percentage", value: "", notes: "", outletScope: "All Outlets",
  discountScope: "order", appliesToRole: "All Billing Roles",
  requiresApproval: false, timeWindow: "Always on",
  triggerType: "manual", visitStampEvery: "5",
  // Website / WhatsApp ordering
  pos: true, online: false, days: [], fromTime: "", toTime: "",
  startDate: "", endDate: "", minOrder: "", maxDiscount: "", categoryIds: [],
};

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const todayIst = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

/** Online fields → API payload */
function onlinePayload(form) {
  const firstOrder = form.triggerType === "first_order";
  return {
    channels:    {
      pos:    firstOrder ? false : form.pos,
      online: firstOrder ? true : form.online && !["visit_stamp", "birthday"].includes(form.triggerType),
    },
    days:        form.days,
    fromTime:    form.fromTime,
    toTime:      form.toTime,
    startDate:   form.startDate,
    endDate:     form.endDate,
    minOrder:    Number(form.minOrder) || 0,
    maxDiscount: form.discountType === "percentage" ? Number(form.maxDiscount) || 0 : 0,
    categoryIds: form.categoryIds,
  };
}

const to12 = (t) => { const [h, m] = t.split(":").map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h >= 12 ? "pm" : "am"}`; };

/** [1,2,3,4,5] → "Mon–Fri", [0,6] → "Sat, Sun", [1,3] → "Mon, Wed" */
function daysText(days) {
  const d = [...days].sort((a, b) => a - b);
  if (d.join() === "0,6") return "Weekends";
  const runs = [];
  for (const x of d) {
    const last = runs[runs.length - 1];
    if (last && x === last[1] + 1) last[1] = x; else runs.push([x, x]);
  }
  return runs.map(([a, b]) => (b - a >= 2 ? `${DAYS[a]}–${DAYS[b]}` : a === b ? DAYS[a] : `${DAYS[a]}, ${DAYS[b]}`)).join(", ");
}

/** "Mon–Fri · 3:00 pm–6:00 pm · till 31 Dec · above ₹300" */
function scheduleText(rule) {
  const bits = [];
  if (rule.days?.length && rule.days.length < 7) bits.push(daysText(rule.days));
  if (rule.fromTime && rule.toTime) bits.push(`${to12(rule.fromTime)}–${to12(rule.toTime)}`);
  const fmt = (d) => new Date(`${d}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" });
  if (rule.startDate && rule.endDate && rule.startDate === rule.endDate) bits.push(`only ${fmt(rule.startDate)}`);
  else {
    if (rule.startDate) bits.push(`from ${fmt(rule.startDate)}`);
    if (rule.endDate) bits.push(`till ${fmt(rule.endDate)}`);
  }
  if (rule.minOrder > 0) bits.push(`above ₹${rule.minOrder}`);
  if (rule.discountType !== "flat" && rule.maxDiscount > 0) bits.push(`max ₹${rule.maxDiscount}`);
  return bits.join(" · ");
}


export function DiscountRulesPage() {
  const [rules,     setRules]     = useState([]);
  const [outlets,   setOutlets]   = useState([]);
  const [categories, setCategories] = useState([]);
  const [loading,   setLoading]   = useState(true);
  const [saving,    setSaving]    = useState(false);
  const [form,      setForm]      = useState(EMPTY_FORM);
  const [editingId, setEditingId] = useState(null);   // null = create mode, id = edit mode
  const [filter,    setFilter]    = useState("All Outlets");
  const [msg,       setMsg]       = useState({ text: "", ok: true });

  const flash = (text, ok = true) => {
    setMsg({ text, ok });
    setTimeout(() => setMsg({ text: "", ok: true }), 3000);
  };

  const loadRules = useCallback(async () => {
    setLoading(true);
    try {
      const [rulesRes, outletsRes, catsRes] = await Promise.all([
        api.get("/settings/discounts"),
        api.get("/outlets").catch(() => ({ outlets: [] })),
        api.get("/menu/categories").catch(() => []),
      ]);
      setCategories((Array.isArray(catsRes) ? catsRes : catsRes?.categories || []).map(c => ({ id: c.id, name: c.name })));
      setRules(rulesRes?.rules || []);
      setOutlets(
        (outletsRes?.outlets || outletsRes || [])
          .filter(o => o.isActive !== false)
          .map(o => o.name)
      );
    } catch {
      // backend unreachable — show empty
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadRules(); }, [loadRules]);

  /* ── Start editing a rule ───────────────────────────────── */
  function startEdit(rule) {
    setEditingId(rule.id);
    setForm({
      name:             rule.name,
      discountType:     rule.discountType     || "percentage",
      value:            String(rule.value),
      notes:            rule.notes            || "",
      outletScope:      rule.outletScope      || "All Outlets",
      discountScope:    rule.discountScope    || "order",
      appliesToRole:    rule.appliesToRole    || "All Billing Roles",
      requiresApproval: rule.requiresApproval ?? false,
      timeWindow:       rule.timeWindow       || "Always on",
      triggerType:      rule.triggerType      || "manual",
      visitStampEvery:  String(rule.visitStampEvery ?? 5),
      pos:         rule.channels ? rule.channels.pos !== false : true,
      online:      rule.channels?.online === true,
      days:        rule.days || [],
      fromTime:    rule.fromTime || "",
      toTime:      rule.toTime || "",
      startDate:   rule.startDate || "",
      endDate:     rule.endDate || "",
      minOrder:    rule.minOrder ? String(rule.minOrder) : "",
      maxDiscount: rule.maxDiscount ? String(rule.maxDiscount) : "",
      categoryIds: rule.categoryIds || [],
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function cancelEdit() {
    setEditingId(null);
    setForm(EMPTY_FORM);
  }

  /* ── Create ─────────────────────────────────────────────── */
  async function handleCreate(e) {
    e.preventDefault();
    if (!form.name.trim() || form.value === "") return;
    setSaving(true);
    try {
      const payload = {
        name:             form.name.trim(),
        discountType:     form.discountType,
        value:            Number(form.value),
        discountScope:    form.discountScope,
        notes:            form.notes.trim(),
        isActive:         true,
        outletScope:      form.outletScope,
        appliesToRole:    form.appliesToRole,
        requiresApproval: form.requiresApproval,
        timeWindow:       form.timeWindow,
        triggerType:      form.triggerType,
        visitStampEvery:  form.triggerType === "visit_stamp" ? Number(form.visitStampEvery) || 5 : null,
        ...onlinePayload(form),
      };
      const newRule = await api.post("/settings/discounts", payload);
      setRules(prev => [newRule, ...prev]);
      setForm(EMPTY_FORM);
      flash(`"${newRule.name}" created`);
    } catch (err) {
      flash(err?.message || "Failed to create. Please try again.", false);
    } finally {
      setSaving(false);
    }
  }

  /* ── Update ─────────────────────────────────────────────── */
  async function handleUpdate(e) {
    e.preventDefault();
    if (!form.name.trim() || form.value === "") return;
    setSaving(true);
    try {
      const payload = {
        name:             form.name.trim(),
        discountType:     form.discountType,
        value:            Number(form.value),
        notes:            form.notes.trim(),
        outletScope:      form.outletScope,
        discountScope:    form.discountScope,
        appliesToRole:    form.appliesToRole,
        requiresApproval: form.requiresApproval,
        timeWindow:       form.timeWindow,
        triggerType:      form.triggerType,
        visitStampEvery:  form.triggerType === "visit_stamp" ? Number(form.visitStampEvery) || 5 : null,
        ...onlinePayload(form),
      };
      const updated = await api.patch(`/settings/discounts/${editingId}`, payload);
      setRules(prev => prev.map(r => r.id === editingId ? { ...r, ...updated } : r));
      setEditingId(null);
      setForm(EMPTY_FORM);
      flash(`"${payload.name}" updated`);
    } catch (err) {
      flash(err?.message || "Failed to update. Please try again.", false);
    } finally {
      setSaving(false);
    }
  }

  /* ── Toggle active ──────────────────────────────────────── */
  async function toggleActive(rule) {
    const next = rule.isActive === false ? true : false;
    try {
      await api.patch(`/settings/discounts/${rule.id}`, { isActive: next });
      setRules(prev => prev.map(r => r.id === rule.id ? { ...r, isActive: next } : r));
      flash(`"${rule.name}" ${next ? "activated" : "paused"}`);
    } catch {
      flash("Update failed. Try again.", false);
    }
  }

  /* ── Delete ─────────────────────────────────────────────── */
  async function handleDelete(rule) {
    if (!window.confirm(`Delete "${rule.name}"? This cannot be undone.`)) return;
    try {
      await api.delete(`/settings/discounts/${rule.id}`);
      setRules(prev => prev.filter(r => r.id !== rule.id));
      if (editingId === rule.id) cancelEdit();
      flash(`"${rule.name}" deleted`);
    } catch {
      flash("Delete failed. Try again.", false);
    }
  }

  // Filtered rules list
  const visibleRules = filter === "All Outlets"
    ? rules
    : rules.filter(r => r.outletScope === filter || r.outletScope === "All Outlets");

  const activeCount = rules.filter(r => r.isActive !== false).length;
  const pausedCount = rules.length - activeCount;

  const isEditing = editingId !== null;

  return (
    <>
      <header className="topbar">
        <div>
          <p className="eyebrow">Pricing Controls</p>
          <h2>Discount Rules</h2>
        </div>
        <div className="topbar-actions">
          <button className="topbar-btn" onClick={loadRules}>↺ Refresh</button>
        </div>
      </header>

      {/* Stats */}
      <div className="shift-stats-row">
        <div className="shift-stat">
          <strong>{rules.length}</strong>
          <span>Total Rules</span>
        </div>
        <div className="shift-stat">
          <strong>{activeCount}</strong>
          <span>Active</span>
        </div>
        <div className={`shift-stat${pausedCount > 0 ? " bad" : ""}`}>
          <strong>{pausedCount}</strong>
          <span>Paused</span>
        </div>
        <div className="shift-stat">
          <strong>{outlets.length}</strong>
          <span>Branches</span>
        </div>
      </div>

      {/* Flash message */}
      {msg.text && (
        <div style={{
          margin: "0 24px 16px",
          padding: "10px 16px",
          background: msg.ok ? "#d1fae5" : "#fee2e2",
          border: `1px solid ${msg.ok ? "#6ee7b7" : "#fca5a5"}`,
          color: msg.ok ? "#065f46" : "#991b1b",
          borderRadius: 8,
          fontWeight: 600,
          fontSize: 13,
        }}>
          {msg.ok ? "✓" : "⚠"} {msg.text}
        </div>
      )}

      {/* Branch filter tabs */}
      {outlets.length > 1 && (
        <div style={{ display: "flex", gap: 8, padding: "0 24px 16px", flexWrap: "wrap" }}>
          {["All Outlets", ...outlets].map(o => (
            <button
              key={o}
              className="shift-filter-tab"
              onClick={() => setFilter(o)}
              style={{
                fontWeight: filter === o ? 700 : 500,
                background: filter === o ? "#059669" : undefined,
                color: filter === o ? "#fff" : undefined,
                borderColor: filter === o ? "#059669" : undefined,
              }}
            >
              {o}
            </button>
          ))}
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "minmax(360px, 440px) 1fr", gap: 24, padding: "0 24px 40px", alignItems: "start" }}>

        {/* ── Create / Edit form ── */}
        <div>
          <div className="credit-customer-card" style={{
            border: isEditing ? "2px solid #f59e0b" : undefined,
          }}>
            <div className="credit-customer-head" style={{
              background: isEditing ? "#fffbeb" : undefined,
              borderBottom: isEditing ? "1px solid #fde68a" : undefined,
            }}>
              <strong className="credit-customer-name">
                {isEditing ? "✏️ Edit Discount Rule" : "➕ Add Discount Rule"}
              </strong>
              {isEditing && (
                <button
                  onClick={cancelEdit}
                  style={{
                    marginLeft: "auto",
                    background: "none",
                    border: "none",
                    color: "#6b7280",
                    cursor: "pointer",
                    fontSize: 13,
                    fontWeight: 600,
                    padding: "2px 8px",
                  }}
                >
                  ✕ Cancel
                </button>
              )}
            </div>
            <form className="simple-form dr-form" onSubmit={isEditing ? handleUpdate : handleCreate}>
              <DiscountForm form={form} setForm={setForm} outlets={outlets} categories={categories} />
              <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
                <button type="submit" className="btn-primary" disabled={saving} style={{ flex: 1 }}>
                  {saving ? "Saving…" : isEditing ? "Save Changes" : "Add Rule"}
                </button>
                {isEditing && (
                  <button
                    type="button"
                    className="shift-filter-tab"
                    onClick={cancelEdit}
                    style={{ fontWeight: 600 }}
                  >
                    Cancel
                  </button>
                )}
              </div>
            </form>
          </div>

          {/* How it works */}
          {!isEditing && (
            <div className="dr-how">
              <strong>💡 How discounts work</strong>
              <ul>
                <li><b>Online offers</b> apply by themselves on website &amp; WhatsApp orders when the day, time and minimum order match. The customer sees the offer on the menu and the saving in the bill. One offer per order — the biggest saving wins.</li>
                <li>The discount travels with the order to the POS, so the printed bill matches what the customer paid.</li>
                <li><b>Cashier discounts</b> show as buttons on the POS bill screen — the cashier taps one. They never apply on their own.</li>
                <li><b>Visit reward</b> and <b>Birthday</b> apply on the POS by themselves when the customer's phone is saved on the bill.</li>
                <li>Pause a rule any time — it stops at once everywhere.</li>
              </ul>
            </div>
          )}
        </div>

        {/* ── Rules list ── */}
        <div>
          {loading ? (
            <div className="shift-empty" style={{ padding: "48px 16px" }}>Loading rules…</div>
          ) : visibleRules.length === 0 ? (
            <div className="shift-empty" style={{ padding: "48px 16px", textAlign: "center" }}>
              <div style={{ fontSize: 32, marginBottom: 8 }}>🏷️</div>
              No discount rules yet.<br />
              <span style={{ fontSize: 13, color: "#9ca3af" }}>Create your first rule using the form →</span>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {visibleRules.map(rule => {
                const isActive    = rule.isActive !== false;
                const isAllOutlets = !rule.outletScope || rule.outletScope === "All Outlets";
                const isBeingEdited = editingId === rule.id;
                return (
                  <div key={rule.id} style={{
                    border: isBeingEdited
                      ? "2px solid #f59e0b"
                      : `1.5px solid ${isActive ? "#e5e7eb" : "#f3f4f6"}`,
                    borderRadius: 12,
                    padding: "14px 16px",
                    background: isBeingEdited ? "#fffdf0" : isActive ? "#fff" : "#fafafa",
                    display: "flex",
                    alignItems: "center",
                    gap: 12,
                    opacity: isActive ? 1 : 0.65,
                  }}>
                    {/* Info */}
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8, marginBottom: 4 }}>
                        <strong style={{ fontSize: 15, color: "#111827" }}>{rule.name}</strong>
                        <span style={{
                          padding: "2px 10px",
                          borderRadius: 20,
                          fontSize: 12,
                          fontWeight: 700,
                          background: isActive ? "#dcfce7" : "#f3f4f6",
                          color: isActive ? "#166534" : "#6b7280",
                        }}>
                          {isActive ? "● Active" : "○ Paused"}
                        </span>
                        <span style={{
                          padding: "2px 10px",
                          borderRadius: 20,
                          fontSize: 12,
                          fontWeight: 700,
                          background: "#ede9fe",
                          color: "#6d28d9",
                        }}>
                          {fmtRule(rule)}
                        </span>
                        <span className="dr-kind-badge">{ruleKind(rule).icon} {ruleKind(rule).title}{rule.triggerType === "visit_stamp" ? ` · every ${rule.visitStampEvery || 5}th visit` : ""}</span>
                        <span style={{
                          padding: "2px 10px",
                          borderRadius: 20,
                          fontSize: 12,
                          fontWeight: 600,
                          background: isAllOutlets ? "#f0fdf4" : "#fef3c7",
                          color: isAllOutlets ? "#166534" : "#92400e",
                        }}>
                          🏪 {isAllOutlets ? "All Branches" : rule.outletScope}
                        </span>
                        {isBeingEdited && (
                          <span style={{
                            padding: "2px 10px",
                            borderRadius: 20,
                            fontSize: 12,
                            fontWeight: 700,
                            background: "#fef3c7",
                            color: "#92400e",
                          }}>
                            ✏️ Editing…
                          </span>
                        )}
                      </div>
                      {rule.channels?.online && scheduleText(rule) && (
                        <div style={{ fontSize: 12, color: "#047857", marginBottom: 2 }}>🕒 {scheduleText(rule)}</div>
                      )}
                      {rule.notes && (
                        <div style={{ fontSize: 12, color: "#6b7280" }}>{rule.notes}</div>
                      )}
                    </div>

                    {/* Actions */}
                    <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
                      <button
                        className="shift-filter-tab"
                        onClick={() => startEdit(rule)}
                        style={{ fontWeight: 600, color: "#d97706", borderColor: "#fde68a", background: "#fffbeb" }}
                      >
                        Edit
                      </button>
                      <button
                        className="shift-filter-tab"
                        onClick={() => toggleActive(rule)}
                        style={{ fontWeight: 600 }}
                      >
                        {isActive ? "Pause" : "Activate"}
                      </button>
                      <button
                        className="shift-filter-tab"
                        style={{ color: "#dc2626", borderColor: "#fecaca", background: "#fff5f5" }}
                        onClick={() => handleDelete(rule)}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

      </div>
    </>
  );
}

// ── The add / edit form ─────────────────────────────────────────────────────

/** What kind of discount — decides where it applies and how it switches on. */
const KINDS = [
  { id: "online",      icon: "🌐", title: "Online offer",     sub: "Website & WhatsApp. Applies automatically.",       triggerType: "manual",      pos: false, online: true },
  { id: "pos",         icon: "🧾", title: "Cashier discount", sub: "POS bill. Cashier taps it when needed.",           triggerType: "manual",      pos: true,  online: false },
  { id: "both",        icon: "🔁", title: "POS + online",     sub: "Cashier taps it on POS; automatic online.",        triggerType: "manual",      pos: true,  online: true },
  { id: "first_order", icon: "👋", title: "Welcome offer",    sub: "First online order, once per mobile number.",      triggerType: "first_order", pos: false, online: true },
  { id: "visit_stamp", icon: "🎯", title: "Visit reward",     sub: "POS. Automatic on every Nth visit.",               triggerType: "visit_stamp", pos: true,  online: false },
  { id: "birthday",    icon: "🎂", title: "Birthday month",   sub: "POS. Automatic in the customer's birth month.",    triggerType: "birthday",    pos: true,  online: false },
];

function kindOf(form) {
  if (["first_order", "visit_stamp", "birthday"].includes(form.triggerType)) return form.triggerType;
  if (form.pos && form.online) return "both";
  return form.online ? "online" : "pos";
}

/** Kind of an existing rule (for the list). */
function ruleKind(rule) {
  return KINDS.find(k => k.id === kindOf({
    triggerType: rule.triggerType || "manual",
    pos: rule.channels ? rule.channels.pos !== false : true,
    online: rule.channels?.online === true,
  })) || KINDS[1];
}

const NAME_HINT = {
  online: "e.g. Happy Hours 15%", pos: "e.g. Staff Discount", both: "e.g. Weekend Special",
  first_order: "e.g. Welcome ₹50 off", visit_stamp: "e.g. 5th Visit Free Coffee", birthday: "e.g. Birthday 20% off",
};

const hmNow = (mins = 0) => new Date(Date.now() + mins * 60000)
  .toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false });

/** Quick "when is it live" choices for online offers. */
const PRESETS = [
  { id: "always",  label: "Always",                 set: () => ({ days: [], fromTime: "", toTime: "", startDate: "", endDate: "" }) },
  { id: "happy",   label: "Happy hours · Mon–Fri 3–6 pm", set: () => ({ days: [1, 2, 3, 4, 5], fromTime: "15:00", toTime: "18:00", startDate: "", endDate: "" }) },
  { id: "weekend", label: "Weekends",               set: () => ({ days: [0, 6], fromTime: "", toTime: "", startDate: "", endDate: "" }) },
  { id: "today",   label: "Today only",             set: () => ({ days: [], fromTime: "", toTime: "", startDate: todayIst(), endDate: todayIst() }) },
  { id: "hour",    label: "Last-minute · next 1 hour", set: () => ({ days: [], fromTime: hmNow(), toTime: hmNow(60), startDate: todayIst(), endDate: todayIst() }) },
];

/** What the customer reads on the menu banner, e.g. "15% off Snacks · above ₹300 · up to ₹100". */
function customerText(form, categories) {
  const v = Number(form.value) || 0;
  if (!v) return "";
  const what = form.discountType === "flat" ? `₹${v} off` : `${v}% off`;
  const cats = categories.filter(c => form.categoryIds.includes(c.id)).map(c => c.name);
  const parts = [cats.length ? `${what} ${cats.slice(0, 3).join(", ")}${cats.length > 3 ? "…" : ""}` : what];
  if (Number(form.minOrder) > 0) parts.push(`above ₹${Number(form.minOrder)}`);
  if (form.discountType !== "flat" && Number(form.maxDiscount) > 0) parts.push(`up to ₹${Number(form.maxDiscount)}`);
  return parts.join(" · ");
}

function Step({ n, title, hint, children }) {
  return (
    <section className="dr-step">
      <h4><span>{n}</span>{title}</h4>
      {hint && <p className="dr-hint">{hint}</p>}
      {children}
    </section>
  );
}

function DiscountForm({ form, setForm, outlets, categories }) {
  const set    = (patch) => setForm(p => ({ ...p, ...patch }));
  const kind   = kindOf(form);
  const online = form.online || kind === "first_order";
  const toggle = (key, v) => set({ [key]: form[key].includes(v) ? form[key].filter(x => x !== v) : [...form[key], v] });
  const chooseKind = (k) => set({ triggerType: k.triggerType, pos: k.pos, online: k.online });

  const schedule = scheduleText({ ...form, minOrder: 0, maxDiscount: 0 });
  const preset = PRESETS.find(pr => {
    const want = pr.set();
    return pr.id !== "hour" && pr.id !== "today"
      ? JSON.stringify(want.days) === JSON.stringify(form.days) && want.fromTime === form.fromTime && want.toTime === form.toTime && !form.startDate && !form.endDate
      : false;
  })?.id;
  const offerText = customerText(form, categories);
  const branch = form.outletScope === "All Outlets" ? "all branches" : form.outletScope;

  return (
    <>
      <Step n={1} title="What kind of discount?">
        <div className="dr-kinds" role="radiogroup">
          {KINDS.map(k => (
            <button type="button" key={k.id} role="radio" aria-checked={kind === k.id}
              className={`dr-kind${kind === k.id ? " on" : ""}`} onClick={() => chooseKind(k)}>
              <span className="dr-kind-icon">{k.icon}</span>
              <strong>{k.title}</strong>
              <small>{k.sub}</small>
            </button>
          ))}
        </div>
      </Step>

      <Step n={2} title="How much?">
        <div className="dr-row">
          <div className="dr-seg" role="tablist">
            <button type="button" className={form.discountType === "percentage" ? "on" : ""} onClick={() => set({ discountType: "percentage" })}>% off</button>
            <button type="button" className={form.discountType === "flat" ? "on" : ""} onClick={() => set({ discountType: "flat" })}>₹ off</button>
          </div>
          <label className="dr-money">
            <span>{form.discountType === "flat" ? "₹" : "%"}</span>
            <input type="number" min="0" step="0.01" required value={form.value}
              onChange={e => set({ value: e.target.value })} placeholder={form.discountType === "flat" ? "50" : "10"} aria-label="Discount value" />
          </label>
        </div>
        {online && (
          <div className="dr-grid2">
            <label>Minimum order ₹<input type="number" min="0" value={form.minOrder} onChange={e => set({ minOrder: e.target.value })} placeholder="No minimum" /></label>
            {form.discountType === "percentage" && (
              <label>Max discount ₹<input type="number" min="0" value={form.maxDiscount} onChange={e => set({ maxDiscount: e.target.value })} placeholder="No limit" /></label>
            )}
          </div>
        )}
        {kind === "visit_stamp" && (
          <label>Every how many visits?
            <input type="number" min="1" max="100" required value={form.visitStampEvery}
              onChange={e => set({ visitStampEvery: e.target.value })} placeholder="5" />
          </label>
        )}
      </Step>

      {online && (
        <Step n={3} title="When is it live?" hint={kind === "both" ? "These times apply to online orders. On the POS the cashier decides." : "Leave everything empty to keep it live all the time."}>
          <div className="dr-chips">
            {PRESETS.map(pr => (
              <button type="button" key={pr.id} className={`dr-chip${preset === pr.id ? " on" : ""}`} onClick={() => set(pr.set())}>{pr.label}</button>
            ))}
          </div>
          <div className="dr-sub">Days <em>(none = every day)</em></div>
          <div className="dr-chips">
            {DAYS.map((d, i) => (
              <button type="button" key={d} className={`dr-chip day${form.days.includes(i) ? " on" : ""}`} onClick={() => toggle("days", i)}>{d}</button>
            ))}
          </div>
          <div className="dr-grid2">
            <label>From time<input type="time" value={form.fromTime} onChange={e => set({ fromTime: e.target.value })} /></label>
            <label>To time<input type="time" value={form.toTime} onChange={e => set({ toTime: e.target.value })} /></label>
            <label>Start date<input type="date" value={form.startDate} onChange={e => set({ startDate: e.target.value })} /></label>
            <label>End date<input type="date" value={form.endDate} min={form.startDate || undefined} onChange={e => set({ endDate: e.target.value })} /></label>
          </div>
        </Step>
      )}

      {online && categories.length > 0 && (
        <Step n={4} title="On which items?">
          <div className="dr-chips">
            <button type="button" className={`dr-chip${form.categoryIds.length === 0 ? " on" : ""}`} onClick={() => set({ categoryIds: [] })}>Whole order</button>
            {categories.map(c => (
              <button type="button" key={c.id} className={`dr-chip${form.categoryIds.includes(c.id) ? " on" : ""}`} onClick={() => toggle("categoryIds", c.id)}>{c.name}</button>
            ))}
          </div>
        </Step>
      )}

      <Step n={online ? (categories.length ? 5 : 4) : 3} title="Name & branch">
        <label>Name<span className="dr-hint-inline">{online ? "Customers see this name" : "Cashier sees this name"}</span>
          <input type="text" required value={form.name} onChange={e => set({ name: e.target.value })} placeholder={NAME_HINT[kind]} />
        </label>
        <label>Branch
          <select value={form.outletScope} onChange={e => set({ outletScope: e.target.value })}>
            <option value="All Outlets">All branches</option>
            {outlets.map(o => <option key={o} value={o}>{o}</option>)}
          </select>
        </label>
        <label>Note for staff <span className="dr-hint-inline">(optional)</span>
          <input type="text" value={form.notes} onChange={e => set({ notes: e.target.value })} placeholder="e.g. Only for staff members" />
        </label>
      </Step>

      {/* Plain-language summary before saving */}
      {Number(form.value) > 0 && (
        <div className="dr-preview">
          {online && offerText && (
            <div className="dr-banner">
              <small>Customers see on the menu</small>
              <strong>🏷️ {form.name || "Your offer"} · {offerText}</strong>
              {schedule && <span>🕒 {schedule}</span>}
            </div>
          )}
          <p>
            {kind === "online" && <>Applies <b>automatically</b> to website &amp; WhatsApp orders at {branch}{schedule ? ` (${schedule})` : ""}. Not shown on the POS.</>}
            {kind === "both" && <>Applies <b>automatically</b> online{schedule ? ` (${schedule})` : ""}, and shows as a button on the POS for the cashier at {branch}.</>}
            {kind === "pos" && <>Shows as a button on the POS bill at {branch}. The cashier taps it — it never applies by itself.</>}
            {kind === "first_order" && <>Applies <b>automatically</b> to a customer's first website / WhatsApp order with you, once per mobile number. Guests are asked to log in to get it.</>}
            {kind === "visit_stamp" && <>Applies <b>automatically</b> on the POS on every {Number(form.visitStampEvery) || 5}th visit (customer's phone must be on the bill).</>}
            {kind === "birthday" && <>Applies <b>automatically</b> on the POS during the customer's birthday month (birthday saved in their profile).</>}
          </p>
        </div>
      )}
    </>
  );
}
