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

/** "Mon–Fri · 3:00 pm–6:00 pm · till 31 Dec · above ₹300" */
function scheduleText(rule) {
  const bits = [];
  if (rule.days?.length && rule.days.length < 7) bits.push(rule.days.map(d => DAYS[d]).join(", "));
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

const TRIGGER_LABELS = {
  manual:       "Manual (cashier picks)",
  visit_stamp:  "Visit Stamp (auto)",
  birthday:     "Birthday Month (auto)",
  first_order:  "First online order (auto)",
};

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
          <span>Active in POS</span>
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

      <div style={{ display: "grid", gridTemplateColumns: "340px 1fr", gap: 24, padding: "0 24px 40px", alignItems: "start" }}>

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
            <form className="simple-form" style={{ padding: "16px" }} onSubmit={isEditing ? handleUpdate : handleCreate}>
              <label>
                Rule name
                <input
                  type="text"
                  value={form.name}
                  onChange={e => setForm(p => ({ ...p, name: e.target.value }))}
                  placeholder="e.g. Staff Discount, Regular Customer 10%"
                  required
                />
              </label>

              {/* Trigger type */}
              <label>
                How it triggers
                <select
                  value={form.triggerType}
                  onChange={e => setForm(p => ({ ...p, triggerType: e.target.value }))}
                >
                  <option value="manual">Manual — cashier picks it at checkout</option>
                  <option value="visit_stamp">Visit Stamp — auto-apply on every Nth visit</option>
                  <option value="birthday">Birthday Month — auto-apply in customer's birth month</option>
                  <option value="first_order">First online order — once per mobile number</option>
                </select>
              </label>

              {form.triggerType === "visit_stamp" && (
                <label>
                  Apply on every N visits
                  <input
                    type="number"
                    min="1"
                    max="100"
                    value={form.visitStampEvery}
                    onChange={e => setForm(p => ({ ...p, visitStampEvery: e.target.value }))}
                    placeholder="e.g. 5"
                    required
                  />
                  <span style={{ fontSize: 11, color: "#6b7280", marginTop: 2, display: "block" }}>
                    Discount auto-applies when the customer's total visits is a multiple of this number.
                  </span>
                </label>
              )}

              {form.triggerType === "first_order" && (
                <div style={{ padding: "8px 12px", background: "#ecfdf5", border: "1px solid #a7f3d0", borderRadius: 8, fontSize: 12, color: "#065f46" }}>
                  Website & WhatsApp only. Applies automatically on a customer's first online order with you (any branch), once per mobile number.
                </div>
              )}

              {form.triggerType === "birthday" && (
                <div style={{ padding: "8px 12px", background: "#eff6ff", border: "1px solid #bfdbfe", borderRadius: 8, fontSize: 12, color: "#1e40af" }}>
                  💡 Discount auto-applies when the customer's birthday month is saved in their profile and matches the current month.
                </div>
              )}

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
                <label>
                  Discount type
                  <select
                    value={form.discountType}
                    onChange={e => setForm(p => ({ ...p, discountType: e.target.value }))}
                  >
                    <option value="percentage">Percentage (%)</option>
                    <option value="flat">Flat Amount (₹)</option>
                  </select>
                </label>
                <label>
                  Value
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={form.value}
                    onChange={e => setForm(p => ({ ...p, value: e.target.value }))}
                    placeholder={form.discountType === "percentage" ? "e.g. 10" : "e.g. 50"}
                    required
                  />
                </label>
              </div>

              {/* Branch selector */}
              <label>
                Branch
                <select
                  value={form.outletScope}
                  onChange={e => setForm(p => ({ ...p, outletScope: e.target.value }))}
                >
                  <option value="All Outlets">All Branches</option>
                  {outlets.map(o => (
                    <option key={o} value={o}>{o}</option>
                  ))}
                </select>
              </label>

              <OnlineSection form={form} setForm={setForm} categories={categories} />

              <label>
                Notes <span style={{ color: "#9ca3af", fontWeight: 400 }}>(optional)</span>
                <input
                  type="text"
                  value={form.notes}
                  onChange={e => setForm(p => ({ ...p, notes: e.target.value }))}
                  placeholder="e.g. Only for staff members"
                />
              </label>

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
            <div style={{
              marginTop: 12,
              padding: "12px 16px",
              background: "#eff6ff",
              border: "1px solid #bfdbfe",
              borderRadius: 10,
              fontSize: 13,
              color: "#1e40af",
              lineHeight: 1.6,
            }}>
              <strong>💡 How it works</strong><br />
              Active <strong>Manual</strong> rules appear as buttons in the POS cashier screen — cashier picks manually.<br />
              <strong>Visit Stamp</strong> rules auto-apply when a customer reaches their Nth visit (phone must be saved).<br />
              <strong>Birthday Month</strong> rules auto-apply when the customer's birth month matches today.<br />
              Branch-specific rules only appear in that branch's POS.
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
                        {rule.triggerType && rule.triggerType !== "manual" && (
                          <span style={{
                            padding: "2px 10px",
                            borderRadius: 20,
                            fontSize: 12,
                            fontWeight: 600,
                            background: rule.triggerType === "birthday" ? "#fce7f3" : "#dbeafe",
                            color: rule.triggerType === "birthday" ? "#9d174d" : "#1e40af",
                          }}>
                            {rule.triggerType === "birthday" ? "🎂 Birthday" : rule.triggerType === "first_order" ? "👋 First online order" : `🎯 Every ${rule.visitStampEvery || 5}th visit`}
                          </span>
                        )}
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
                        {rule.channels?.online && (
                          <span style={{ padding: "2px 10px", borderRadius: 20, fontSize: 12, fontWeight: 600, background: "#ecfdf5", color: "#065f46" }}>
                            🌐 {rule.channels.pos === false ? "Website & WhatsApp only" : "POS + Website & WhatsApp"}
                          </span>
                        )}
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

// ── Website & WhatsApp ordering options ──────────────────────────────────────

const chip = (on) => ({
  padding: "4px 10px", borderRadius: 8, fontSize: 12, fontWeight: 600, cursor: "pointer",
  border: `1.5px solid ${on ? "#059669" : "#d1d5db"}`, background: on ? "#059669" : "#fff", color: on ? "#fff" : "#374151",
});

function OnlineSection({ form, setForm, categories }) {
  const set = (patch) => setForm(p => ({ ...p, ...patch }));
  const firstOrder = form.triggerType === "first_order";
  const posOnlyTrigger = form.triggerType === "visit_stamp" || form.triggerType === "birthday";
  const online = firstOrder || form.online;
  const toggle = (key, v) => set({ [key]: form[key].includes(v) ? form[key].filter(x => x !== v) : [...form[key], v] });

  return (
    <div style={{ border: "1.5px solid #a7f3d0", background: "#f0fdf4", borderRadius: 10, padding: 12, display: "flex", flexDirection: "column", gap: 10 }}>
      <strong style={{ fontSize: 13, color: "#065f46" }}>Where it applies</strong>
      {firstOrder ? (
        <span style={{ fontSize: 12, color: "#065f46" }}>Website & WhatsApp orders</span>
      ) : (
        <div style={{ display: "flex", gap: 14, flexWrap: "wrap", fontSize: 13 }}>
          <label style={{ display: "flex", alignItems: "center", gap: 6, flexDirection: "row", whiteSpace: "nowrap" }}>
            <input type="checkbox" style={{ width: "auto", margin: 0 }} checked={form.pos} onChange={e => set({ pos: e.target.checked })} /> POS billing (cashier)
          </label>
          <label style={{ display: "flex", alignItems: "center", gap: 6, flexDirection: "row", whiteSpace: "nowrap", opacity: posOnlyTrigger ? 0.5 : 1 }}>
            <input type="checkbox" style={{ width: "auto", margin: 0 }} checked={form.online && !posOnlyTrigger} disabled={posOnlyTrigger}
              onChange={e => set({ online: e.target.checked })} /> Website & WhatsApp orders
          </label>
        </div>
      )}
      {posOnlyTrigger && <span style={{ fontSize: 11, color: "#6b7280" }}>Visit stamp and birthday rules work on the POS only.</span>}

      {online && !posOnlyTrigger && (
        <>
          <span style={{ fontSize: 12, color: "#065f46" }}>
            Applies automatically on the website and WhatsApp when the conditions below match. One offer per order — the customer gets the biggest saving.
          </span>

          <div>
            <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>Days <span style={{ fontWeight: 400, color: "#6b7280" }}>(none selected = every day)</span></div>
            <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
              {DAYS.map((d, i) => (
                <button type="button" key={d} style={chip(form.days.includes(i))} onClick={() => toggle("days", i)}>{d}</button>
              ))}
            </div>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            <label>From time <input type="time" value={form.fromTime} onChange={e => set({ fromTime: e.target.value })} /></label>
            <label>To time <input type="time" value={form.toTime} onChange={e => set({ toTime: e.target.value })} /></label>
            <label>Start date <input type="date" value={form.startDate} onChange={e => set({ startDate: e.target.value })} /></label>
            <label>End date <input type="date" value={form.endDate} min={form.startDate || undefined} onChange={e => set({ endDate: e.target.value })} /></label>
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button type="button" style={chip(false)} onClick={() => set({ days: [1, 2, 3, 4, 5], fromTime: "15:00", toTime: "18:00", startDate: "", endDate: "" })}>Happy hours: Mon–Fri 3–6 pm</button>
            <button type="button" style={chip(false)} onClick={() => {
              const now = new Date();
              const end = new Date(now.getTime() + 60 * 60000);
              const hm = (d) => d.toLocaleTimeString("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false });
              set({ days: [], startDate: todayIst(), endDate: todayIst(), fromTime: hm(now), toTime: hm(end) });
            }}>Last-minute deal: next 1 hour</button>
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
            <label>Minimum order ₹ <input type="number" min="0" value={form.minOrder} onChange={e => set({ minOrder: e.target.value })} placeholder="No minimum" /></label>
            {form.discountType === "percentage" && (
              <label>Max discount ₹ <input type="number" min="0" value={form.maxDiscount} onChange={e => set({ maxDiscount: e.target.value })} placeholder="No limit" /></label>
            )}
          </div>

          {categories.length > 0 && (
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>Applies to</div>
              <div style={{ display: "flex", gap: 4, flexWrap: "wrap" }}>
                <button type="button" style={chip(form.categoryIds.length === 0)} onClick={() => set({ categoryIds: [] })}>Whole order</button>
                {categories.map(c => (
                  <button type="button" key={c.id} style={chip(form.categoryIds.includes(c.id))} onClick={() => toggle("categoryIds", c.id)}>{c.name}</button>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
