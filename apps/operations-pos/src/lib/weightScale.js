/**
 * weightScale.js — live weight from a weighing scale connected to the POS PC.
 *
 * Hardware: counter scale with an RS-232 output (or a USB-to-serial cable).
 * Most scales send the weight continuously as text lines, e.g.
 *     "ST,GS,+  1.250kg"   "   0.525 kg"   "W:  1250 g"   "US,GS,+0.480kg"
 * We read the serial port with the Chromium Web Serial API (works in the
 * Electron desktop POS; electron/main.js chooses the port) and parse each line.
 *
 * If a scale sends a format we don't recognise, the Settings → Devices →
 * Weighing scale panel shows the raw data so support can add a preset.
 *
 * Config is device-level (one scale per PC), stored in localStorage
 * under "pos_scale_config".
 */

export const SCALE_CONFIG_KEY = "pos_scale_config";

// ── Presets ──────────────────────────────────────────────────────────────────
// "auto" works for most scales that stream weight continuously at 9600 8N1.
// Certified models: add an entry ONLY after testing the real scale with the POS
// (Settings → Devices → Weighing scale → Test). Keep `certified: true` for those.
export const SCALE_PRESETS = [
  {
    id: "auto", name: "Auto (most scales)", certified: false,
    baudRate: 9600, dataBits: 8, parity: "none", stopBits: 1,
    unitIfMissing: "kg", pollCommand: "",
  },
  // Example of a certified entry (fill in after testing):
  // { id: "essae-xxx", name: "Essae XXX", certified: true,
  //   baudRate: 9600, dataBits: 8, parity: "none", stopBits: 1,
  //   unitIfMissing: "kg", pollCommand: "" },
  {
    id: "custom", name: "Custom settings", certified: false,
    baudRate: 9600, dataBits: 8, parity: "none", stopBits: 1,
    unitIfMissing: "kg", pollCommand: "",
  },
];

export const BAUD_RATES = [1200, 2400, 4800, 9600, 19200, 38400];

const DEFAULT_CONFIG = {
  enabled:  false,
  presetId: "auto",
  portName: "",
  ...pickSerial(SCALE_PRESETS[0]),
};

function pickSerial(p) {
  return {
    baudRate: p.baudRate, dataBits: p.dataBits, parity: p.parity, stopBits: p.stopBits,
    unitIfMissing: p.unitIfMissing, pollCommand: p.pollCommand,
  };
}

export function getScaleConfig() {
  try {
    return { ...DEFAULT_CONFIG, ...(JSON.parse(localStorage.getItem(SCALE_CONFIG_KEY) || "null") || {}) };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveScaleConfig(cfg) {
  localStorage.setItem(SCALE_CONFIG_KEY, JSON.stringify(cfg));
}

export function applyPreset(cfg, presetId) {
  const p = SCALE_PRESETS.find((x) => x.id === presetId);
  if (!p) return cfg;
  return presetId === "custom" ? { ...cfg, presetId } : { ...cfg, presetId, ...pickSerial(p) };
}

/** Live scale reading is possible here (Electron desktop POS with Web Serial). */
export function isScaleSupported() {
  return !!(typeof navigator !== "undefined" && navigator.serial && window.electronAPI?.scaleSetPortMode);
}

/** Scale is switched on and has a port chosen. */
export function isScaleEnabled() {
  const c = getScaleConfig();
  return isScaleSupported() && c.enabled && !!c.portName;
}

// ── Parser ───────────────────────────────────────────────────────────────────
/**
 * Parse one line of scale output.
 * @returns {{ kg:number, stable:boolean|null }|null}  stable=null → scale sent no flag
 */
export function parseWeightLine(line, unitIfMissing = "kg") {
  if (line == null) return null;
  // Drop control chars (STX/ETX etc.) and normalise spaces
  const text = String(line).replace(/[\x00-\x1f\x7f]/g, " ").trim();
  if (!text) return null;
  const upper = text.toUpperCase();

  // Overload / error frames
  if (/\b(OL|ERR|ERROR|OVER|----)\b/.test(upper)) return null;

  // Stability flags (common: ST = stable, US = unstable, "M"/"?" = motion)
  let stable = null;
  if (/\bST\b/.test(upper)) stable = true;
  if (/\b(US|MOTION)\b/.test(upper) || /\?/.test(upper)) stable = false;

  // Number with optional sign (sign may be separated by spaces) and optional unit
  const m = upper.match(/([+-])?\s*(\d+(?:[.,]\d+)?)\s*(KG|G|LB)?\b/g);
  if (!m) return null;
  // Use the LAST number that is followed by a unit if any, else the last number
  const parts = m.map((tok) => {
    const t = tok.match(/([+-])?\s*(\d+(?:[.,]\d+)?)\s*(KG|G|LB)?/);
    return { sign: t[1] || "+", num: t[2].replace(",", "."), unit: t[3] || "" };
  });
  const withUnit = parts.filter((p) => p.unit);
  const pick = (withUnit.length ? withUnit : parts)[ (withUnit.length ? withUnit : parts).length - 1 ];

  let value = parseFloat(pick.num);
  if (!isFinite(value)) return null;
  if (pick.sign === "-") value = -value;

  const unit = pick.unit || (unitIfMissing === "g" ? "G" : "KG");
  let kg;
  if (unit === "G")       kg = value / 1000;
  else if (unit === "LB") kg = value * 0.45359237;
  else                    kg = value;

  return { kg: Math.round(kg * 1000) / 1000, stable };
}

// ── Reader ───────────────────────────────────────────────────────────────────
/**
 * Opens the configured serial port and emits readings.
 * Usage:  const r = new ScaleReader(cfg); r.onReading = ({kg, stable}) => …; await r.start();
 */
export class ScaleReader {
  constructor(cfg) {
    this.cfg        = cfg;
    this.port       = null;
    this.reader     = null;
    this.running    = false;
    this.onReading  = null;   // ({ kg, stable, raw }) => void
    this.onRaw      = null;   // (line) => void — every line, parsed or not
    this.onError    = null;   // (message) => void
    this._buf       = "";
    this._history   = [];     // recent { kg, t } for stability when scale sends no flag
    this._pollTimer = null;
  }

  async start() {
    const { cfg } = this;
    if (!isScaleSupported()) throw new Error("Live weight works only in the desktop POS app.");
    if (!cfg.portName)        throw new Error("Choose the scale's port in Settings → Devices.");

    await window.electronAPI.scaleSetPortMode({ mode: "select", portName: cfg.portName });
    let port;
    try {
      port = await navigator.serial.requestPort();
    } catch {
      throw new Error(`Port ${cfg.portName} not found — check the cable is plugged in.`);
    }
    try {
      await port.open({
        baudRate: Number(cfg.baudRate) || 9600,
        dataBits: Number(cfg.dataBits) || 8,
        stopBits: Number(cfg.stopBits) || 1,
        parity:   cfg.parity || "none",
      });
    } catch (e) {
      throw new Error(`Could not open ${cfg.portName} — is another program using it? (${e.message})`);
    }
    this.port    = port;
    this.running = true;

    if (cfg.pollCommand) this._startPolling(cfg.pollCommand);
    this._readLoop();
  }

  _startPolling(cmd) {
    // Escapes allowed in settings: \r \n
    const bytes = new TextEncoder().encode(String(cmd).replace(/\\r/g, "\r").replace(/\\n/g, "\n"));
    this._pollTimer = setInterval(async () => {
      if (!this.port?.writable) return;
      const w = this.port.writable.getWriter();
      try { await w.write(bytes); } catch { /* ignore */ } finally { w.releaseLock(); }
    }, 300);
  }

  async _readLoop() {
    const decoder = new TextDecoder();
    while (this.running && this.port?.readable) {
      this.reader = this.port.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await this.reader.read();
          if (done) break;
          this._ingest(decoder.decode(value, { stream: true }));
        }
      } catch (e) {
        if (this.running) this.onError?.(`Scale disconnected: ${e.message}`);
        this.running = false;
      } finally {
        try { this.reader.releaseLock(); } catch { /* ignore */ }
      }
    }
  }

  _ingest(chunk) {
    this._buf += chunk;
    // Frames end with CR, LF or ETX (0x03)
    const parts = this._buf.split(/[\r\n\x03]+/);
    this._buf = parts.pop();
    if (this._buf.length > 200) this._buf = "";  // garbage guard (wrong baud rate)
    for (const line of parts) {
      if (!line.trim()) continue;
      this.onRaw?.(line);
      const r = parseWeightLine(line, this.cfg.unitIfMissing);
      if (!r) continue;
      this.onReading?.({ ...r, stable: this._stability(r), raw: line });
    }
  }

  // Scale-sent flag wins; otherwise stable = same weight (±2 g) for ≥ 600 ms
  _stability(r) {
    const now = Date.now();
    this._history.push({ kg: r.kg, t: now });
    this._history = this._history.filter((h) => now - h.t <= 1500);
    if (r.stable !== null) return r.stable;
    const recent = this._history.filter((h) => now - h.t <= 600);
    if (recent.length < 2 || now - this._history[0].t < 600) return false;
    return recent.every((h) => Math.abs(h.kg - r.kg) <= 0.002);
  }

  async stop() {
    this.running = false;
    if (this._pollTimer) { clearInterval(this._pollTimer); this._pollTimer = null; }
    try { await this.reader?.cancel(); } catch { /* ignore */ }
    try { await this.port?.close(); } catch { /* ignore */ }
    this.port = null;
  }
}

/** List serial ports on this PC: [{ portName, displayName }] */
export async function listScalePorts() {
  if (!isScaleSupported()) return [];
  await window.electronAPI.scaleSetPortMode({ mode: "list" });
  try { await navigator.serial.requestPort(); } catch { /* expected: nothing selected */ }
  await window.electronAPI.scaleSetPortMode({ mode: "select" });
  return (await window.electronAPI.scaleLastPortList()) || [];
}

/**
 * Try common speeds and return the first one that gives valid weight readings.
 * @returns {Promise<number|null>} baud rate, or null if nothing matched
 */
export async function autoDetectBaud(cfg, { perTryMs = 2500 } = {}) {
  for (const baudRate of [9600, 4800, 2400, 19200, 1200, 38400]) {
    const r = new ScaleReader({ ...cfg, baudRate });
    let hits = 0;
    r.onReading = () => { hits++; };
    try {
      await r.start();
      await new Promise((res) => setTimeout(res, perTryMs));
    } catch {
      await r.stop();
      return null;  // port problem — no point trying other speeds
    }
    await r.stop();
    if (hits >= 2) return baudRate;
  }
  return null;
}

/** Quantity to bill for a menu item: price is per KG (unit KG) or per gram (unit G). */
export function qtyForItem(item, kg) {
  return String(item?.unit || "").toUpperCase() === "G"
    ? Math.round(kg * 1000)
    : Math.round(kg * 1000) / 1000;
}
