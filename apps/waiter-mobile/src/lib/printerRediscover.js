/**
 * printerRediscover.js — Captain direct printing that survives printer IP changes.
 *
 * Android can't read MAC addresses, so the desktop POS acts as the shop's
 * printer directory. When a direct TCP print fails, we ask the POS local
 * server (GET :4001/printers/resolve?ip=OLD&find=1) where that printer is now,
 * update our saved printer IPs, and retry once.
 */

const PRINTER_KEYS = ["captain_printers", "pos_printers"];

/** Rewrite saved printer IPs oldIp → newIp. Returns count updated. */
export function updateSavedPrinterIp(oldIp, newIp, storage = window.localStorage) {
  if (!oldIp || !newIp || oldIp === newIp) return 0;
  let n = 0;
  for (const key of PRINTER_KEYS) {
    try {
      const list = JSON.parse(storage.getItem(key) || "[]");
      if (!Array.isArray(list)) continue;
      let changed = false;
      const out = list.map((p) => {
        if (p && String(p.ip || "").trim() === oldIp) { changed = true; n++; return { ...p, ip: newIp }; }
        return p;
      });
      if (changed) storage.setItem(key, JSON.stringify(out));
    } catch { /* ignore bad JSON */ }
  }
  return n;
}

/** Ask the desktop POS for the printer's current IP. Returns new IP or null. */
export async function askPosForPrinterIp(oldIp, {
  storage   = window.localStorage,
  fetchFn   = (...a) => fetch(...a),
  timeoutMs = 9000,
} = {}) {
  const posIp = storage.getItem("captain_local_server_ip")?.trim();
  if (!posIp || !oldIp) return null;
  try {
    const res = await fetchFn(
      `http://${posIp}:4001/printers/resolve?ip=${encodeURIComponent(oldIp)}&find=1`,
      { signal: AbortSignal.timeout(timeoutMs) }
    );
    if (!res.ok) return null;
    const { ip } = await res.json();
    return ip && ip !== oldIp ? ip : null;
  } catch {
    return null;   // POS not running / not reachable
  }
}

/**
 * Wrap a send function (ip, data) → { ok, error } so a failed print asks the
 * POS for the printer's new IP, saves it and retries once.
 */
export function withPrinterRediscovery(sendFn, opts = {}) {
  return async (ip, data) => {
    const first = await sendFn(ip, data);
    if (first?.ok) return first;
    const newIp = await askPosForPrinterIp(ip, opts);
    if (!newIp) return first;
    updateSavedPrinterIp(ip, newIp, opts.storage || window.localStorage);
    const retry = await sendFn(newIp, data);
    if (retry?.ok && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("dinex:printer-moved", { detail: { oldIp: ip, newIp } }));
    }
    return retry;
  };
}
