/**
 * WeightCaptureModal — shown when the cashier adds an item sold by KG / G
 * and a weighing scale is connected (Settings → Devices → Weighing scale).
 *
 * Shows the live weight. Enter (or the button) adds the item with that weight
 * once the scale is stable. The cashier can also type the weight by hand.
 * Esc cancels.
 */
import { useEffect, useRef, useState } from "react";
import { getScaleConfig, ScaleReader, qtyForItem } from "../lib/weightScale";

export function WeightCaptureModal({ item, onConfirm, onClose }) {
  const [reading, setReading] = useState(null);   // { kg, stable }
  const [error, setError]     = useState("");
  const [manual, setManual]   = useState("");     // typed weight in kg
  const readingRef            = useRef(null);
  const manualRef             = useRef("");
  const isGram                = String(item?.unit || "").toUpperCase() === "G";
  const price                 = Number(String(item?.price ?? item?.basePrice ?? 0).replace(/[^\d.]/g, "")) || 0;

  readingRef.current = reading;
  manualRef.current  = manual;

  useEffect(() => {
    const r = new ScaleReader(getScaleConfig());
    r.onReading = (x) => setReading(x);
    r.onError   = (m) => setError(m);
    r.start().catch((e) => setError(e.message));
    return () => { r.stop(); };
  }, []);

  function currentKg() {
    const typed = parseFloat(manualRef.current);
    if (manualRef.current !== "" && isFinite(typed)) return typed;
    const rd = readingRef.current;
    return rd && rd.stable ? rd.kg : null;
  }

  function confirm() {
    const kg = currentKg();
    if (kg == null || kg <= 0) return;
    onConfirm(qtyForItem(item, kg));
  }

  useEffect(() => {
    function onKey(e) {
      if (e.key === "Escape") { e.preventDefault(); onClose(); }
      if (e.key === "Enter")  { e.preventDefault(); confirm(); }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps

  const kg       = currentKg();
  const canAdd   = kg != null && kg > 0;
  const shownKg  = manual !== "" ? parseFloat(manual) || 0 : (reading?.kg ?? 0);
  const amount   = isGram ? shownKg * 1000 * price : shownKg * price;

  return (
    <div className="sm-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sm-modal wcap-modal">
        <div className="sm-head">
          <div>
            <h3>⚖️ {item.name}</h3>
            <p className="sm-sub">₹{price.toFixed(2)} per {isGram ? "gram" : "KG"} — put the item on the scale</p>
          </div>
          <button type="button" className="sm-close-btn" onClick={onClose}>✕</button>
        </div>

        <div className="wcap-body">
          <div className="wcap-weight">
            {manual !== "" ? `${(parseFloat(manual) || 0).toFixed(3)} kg` : reading ? `${reading.kg.toFixed(3)} kg` : "— kg"}
          </div>
          {manual === "" && (
            <div className={`scale-badge ${reading?.stable ? "ok" : "wait"}`}>
              {error ? "Scale not connected" : !reading ? "Waiting for scale…" : reading.stable ? "Stable — press Enter" : "Moving… wait"}
            </div>
          )}
          <div className="wcap-amount">₹{amount.toFixed(2)}</div>

          {error && <p className="scale-msg">{error}</p>}

          <label className="wcap-manual">
            Or type weight (kg)
            <input type="number" min="0" step="0.001" value={manual} placeholder="e.g. 0.750"
              onChange={(e) => setManual(e.target.value)} />
          </label>
        </div>

        <div className="sm-footer">
          <button type="button" className="sm-btn-cancel" onClick={onClose}>Cancel</button>
          <button type="button" className="scale-btn primary" disabled={!canAdd} onClick={confirm}>
            Add {canAdd ? `${kg.toFixed(3)} kg` : ""}
          </button>
        </div>
      </div>
    </div>
  );
}
