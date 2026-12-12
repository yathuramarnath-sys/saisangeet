/**
 * printerMoves.js — keep saved printer IPs current after the desktop POS finds
 * a network printer at a new IP (DHCP change after power cut / router restart).
 *
 * Electron main sends "printer:moved" { oldIp, newIp }; we rewrite every saved
 * printer config that pointed at oldIp so Settings shows the right IP and the
 * next print goes straight to it.
 */

// Device-level keys that hold printer IPs (see PosSettingsModal + printLabel)
const LIST_KEYS   = ["pos_printers"];
const OBJECT_KEYS = ["pos_label_printer"];

/** Replace oldIp → newIp in a printer list. Returns { list, changed }. */
export function replacePrinterIp(list, oldIp, newIp) {
  let changed = 0;
  const out = (Array.isArray(list) ? list : []).map((p) => {
    if (p && String(p.ip || "").trim() === oldIp) { changed++; return { ...p, ip: newIp }; }
    return p;
  });
  return { list: out, changed };
}

/** Apply a move to localStorage. Returns number of printer entries updated. */
export function applyPrinterMove(oldIp, newIp, storage = window.localStorage) {
  if (!oldIp || !newIp || oldIp === newIp) return 0;
  let total = 0;
  for (const key of LIST_KEYS) {
    try {
      const { list, changed } = replacePrinterIp(JSON.parse(storage.getItem(key) || "[]"), oldIp, newIp);
      if (changed) { storage.setItem(key, JSON.stringify(list)); total += changed; }
    } catch { /* ignore bad JSON */ }
  }
  for (const key of OBJECT_KEYS) {
    try {
      const obj = JSON.parse(storage.getItem(key) || "null");
      if (obj && String(obj.ip || "").trim() === oldIp) {
        storage.setItem(key, JSON.stringify({ ...obj, ip: newIp }));
        total++;
      }
    } catch { /* ignore */ }
  }
  return total;
}

/** Replace oldIp → newIp inside the outlet's pos_devices_assignments object. */
export function replaceIpInAssignments(obj, oldIp, newIp) {
  if (!obj || typeof obj !== "object") return obj;
  const devices = replacePrinterIp(obj.devices, oldIp, newIp).list;
  const stationMap = {};
  for (const [k, v] of Object.entries(obj.stationMap || {})) {
    stationMap[k] = v && String(v.ip || "").trim() === oldIp ? { ...v, ip: newIp } : v;
  }
  return { ...obj, devices, stationMap };
}

/** Printer name for the toast, if we have one saved for this IP. */
export function printerNameForIp(ip, storage = window.localStorage) {
  try {
    const p = JSON.parse(storage.getItem("pos_printers") || "[]").find((x) => String(x?.ip || "").trim() === ip);
    return p?.name || "";
  } catch { return ""; }
}
