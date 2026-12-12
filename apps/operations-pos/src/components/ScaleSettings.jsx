/**
 * ScaleSettings — Settings → Devices → Weighing scale.
 *
 * 1. Pick the scale model (certified preset) or "Auto".
 * 2. Pick the port (COM3 …) the scale cable is on.
 * 3. Test → shows the live weight. If the weight doesn't show, "Auto-detect"
 *    tries other speeds; if it still doesn't, the raw data box shows exactly
 *    what the scale sends — copy it and send it to support.
 */
import { useEffect, useRef, useState } from "react";
import {
  SCALE_PRESETS, BAUD_RATES,
  getScaleConfig, saveScaleConfig, applyPreset,
  isScaleSupported, listScalePorts, autoDetectBaud, ScaleReader,
} from "../lib/weightScale";

export function ScaleSettings() {
  const [cfg, setCfg]         = useState(getScaleConfig);
  const [ports, setPorts]     = useState([]);
  const [loadingPorts, setLP] = useState(false);
  const [testing, setTesting] = useState(false);
  const [reading, setReading] = useState(null);   // { kg, stable }
  const [rawLines, setRaw]    = useState([]);
  const [msg, setMsg]         = useState("");
  const [detecting, setDet]   = useState(false);
  const readerRef             = useRef(null);
  const supported             = isScaleSupported();

  function update(patch) {
    setCfg((prev) => {
      const next = { ...prev, ...patch };
      saveScaleConfig(next);
      return next;
    });
  }

  async function refreshPorts() {
    setLP(true);
    try { setPorts(await listScalePorts()); } finally { setLP(false); }
  }

  useEffect(() => { if (supported) refreshPorts(); }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { readerRef.current?.stop(); }, []);

  async function stopTest() {
    await readerRef.current?.stop();
    readerRef.current = null;
    setTesting(false);
  }

  async function startTest(override) {
    await stopTest();
    setMsg(""); setReading(null); setRaw([]);
    const r = new ScaleReader(override || cfg);
    r.onReading = (x) => setReading(x);
    r.onRaw     = (line) => setRaw((prev) => [...prev.slice(-9), line]);
    r.onError   = (m) => { setMsg(m); setTesting(false); };
    readerRef.current = r;
    try {
      await r.start();
      setTesting(true);
    } catch (e) {
      readerRef.current = null;
      setMsg(e.message);
    }
  }

  async function runAutoDetect() {
    await stopTest();
    setDet(true);
    setMsg("Trying speeds 9600, 4800, 2400… put something on the scale.");
    try {
      const baud = await autoDetectBaud(cfg);
      if (baud) {
        const next = { ...cfg, baudRate: baud };
        update({ baudRate: baud });
        setMsg(`✅ Scale found at ${baud} speed. Settings saved.`);
        await startTest(next);
      } else {
        setMsg("❌ No weight found at any speed. Check the cable, the scale's output setting (continuous / RS-232 ON), and the raw data below. Send the raw data to support.");
        await startTest();
      }
    } finally {
      setDet(false);
    }
  }

  function copyRaw() {
    const text = [
      `Scale: ${SCALE_PRESETS.find((p) => p.id === cfg.presetId)?.name || cfg.presetId}`,
      `Port: ${cfg.portName}  ${cfg.baudRate} ${cfg.dataBits}${cfg.parity[0].toUpperCase()}${cfg.stopBits}`,
      "Raw data:",
      ...rawLines.map((l) => JSON.stringify(l)),
    ].join("\n");
    navigator.clipboard?.writeText(text).then(() => setMsg("Copied — paste it to support on WhatsApp."));
  }

  if (!supported) {
    return (
      <div className="pset-section">
        <div className="pset-section-head">
          <div><h4>⚖️ Weighing scale</h4><p>Live weight from a connected scale works in the Windows/Mac desktop POS app only.</p></div>
        </div>
      </div>
    );
  }

  const isCustom = cfg.presetId === "custom";

  return (
    <div className="pset-section scale-set">
      <div className="pset-section-head">
        <div>
          <h4>⚖️ Weighing scale</h4>
          <p>Connect the scale's RS-232 / USB cable to this PC. When you add an item sold by KG, the POS reads the weight from the scale.</p>
        </div>
      </div>

      <label className="scale-row scale-toggle">
        <input type="checkbox" checked={!!cfg.enabled} onChange={(e) => update({ enabled: e.target.checked })} />
        <span>Use connected scale for KG / gram items</span>
      </label>

      <div className="scale-grid">
        <label>
          Scale model
          <select value={cfg.presetId} onChange={(e) => setCfg((c) => { const n = applyPreset(c, e.target.value); saveScaleConfig(n); return n; })}>
            {SCALE_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>{p.certified ? `✅ ${p.name}` : p.name}</option>
            ))}
          </select>
        </label>
        <label>
          Port
          <div className="scale-port">
            <select value={cfg.portName} onChange={(e) => update({ portName: e.target.value })}>
              <option value="">— Choose port —</option>
              {cfg.portName && !ports.some((p) => p.portName === cfg.portName) && (
                <option value={cfg.portName}>{cfg.portName} (not connected)</option>
              )}
              {ports.map((p) => (
                <option key={p.portName || p.portId} value={p.portName}>
                  {p.portName}{p.displayName && p.displayName !== p.portName ? ` — ${p.displayName}` : ""}
                </option>
              ))}
            </select>
            <button type="button" className="scale-btn" onClick={refreshPorts} disabled={loadingPorts}>
              {loadingPorts ? "…" : "↻"}
            </button>
          </div>
        </label>
      </div>

      <details className="scale-adv" open={isCustom}>
        <summary>Advanced (for technician)</summary>
        <div className="scale-grid">
          <label>Speed (baud)
            <select value={cfg.baudRate} onChange={(e) => update({ presetId: "custom", baudRate: Number(e.target.value) })}>
              {BAUD_RATES.map((b) => <option key={b} value={b}>{b}</option>)}
            </select>
          </label>
          <label>Data bits
            <select value={cfg.dataBits} onChange={(e) => update({ presetId: "custom", dataBits: Number(e.target.value) })}>
              <option value={8}>8</option><option value={7}>7</option>
            </select>
          </label>
          <label>Parity
            <select value={cfg.parity} onChange={(e) => update({ presetId: "custom", parity: e.target.value })}>
              <option value="none">None</option><option value="even">Even</option><option value="odd">Odd</option>
            </select>
          </label>
          <label>Stop bits
            <select value={cfg.stopBits} onChange={(e) => update({ presetId: "custom", stopBits: Number(e.target.value) })}>
              <option value={1}>1</option><option value={2}>2</option>
            </select>
          </label>
          <label>If scale sends no unit, number is in
            <select value={cfg.unitIfMissing} onChange={(e) => update({ presetId: "custom", unitIfMissing: e.target.value })}>
              <option value="kg">KG</option><option value="g">Grams</option>
            </select>
          </label>
          <label>Request command (only if scale needs it)
            <input value={cfg.pollCommand} placeholder="e.g. W\r — blank for continuous"
              onChange={(e) => update({ presetId: "custom", pollCommand: e.target.value })} />
          </label>
        </div>
      </details>

      <div className="scale-row">
        {!testing
          ? <button type="button" className="scale-btn primary" onClick={() => startTest()} disabled={!cfg.portName || detecting}>Test scale</button>
          : <button type="button" className="scale-btn" onClick={stopTest}>Stop test</button>}
        <button type="button" className="scale-btn" onClick={runAutoDetect} disabled={!cfg.portName || detecting}>
          {detecting ? "Detecting…" : "Auto-detect speed"}
        </button>
      </div>

      {msg && <p className="scale-msg">{msg}</p>}

      {(testing || reading) && (
        <div className="scale-live">
          <span className="scale-live-kg">{reading ? `${reading.kg.toFixed(3)} kg` : "— waiting —"}</span>
          {reading && (
            <span className={`scale-badge ${reading.stable ? "ok" : "wait"}`}>{reading.stable ? "Stable" : "Moving…"}</span>
          )}
        </div>
      )}

      {rawLines.length > 0 && (
        <div className="scale-raw">
          <div className="scale-raw-head">
            <span>Raw data from scale (for support)</span>
            <button type="button" className="scale-btn small" onClick={copyRaw}>Copy</button>
          </div>
          <pre>{rawLines.map((l) => JSON.stringify(l)).join("\n")}</pre>
        </div>
      )}

      <p className="pset-lsi-hint">
        Weight not showing? 1) Check the cable and port. 2) Press <strong>Auto-detect speed</strong>.
        3) On the scale, turn on RS-232 / continuous output (see scale manual or ask the dealer).
        4) Still not working: press <strong>Copy</strong> under raw data and send it to Plato support — we add your scale model.
        You can always type the weight by hand while billing.
      </p>
    </div>
  );
}
