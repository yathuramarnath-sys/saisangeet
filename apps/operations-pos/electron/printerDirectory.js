/**
 * printerDirectory.js — find network printers again after their IP changes.
 *
 * Problem: printers are saved by IP. With DHCP, a power cut or router restart
 * can give the printer a new IP and printing stops.
 *
 * Fix: remember each printer's MAC address (hardware ID, never changes).
 *   - learn():      after a successful print, read the MAC for that IP from
 *                   the OS ARP table and remember it.
 *   - resolve():    old IP → current IP (aliases learnt from earlier moves).
 *   - rediscover(): when a print fails, probe port 9100 on the local subnets
 *                   (which fills the ARP table), find the IP that now has the
 *                   same MAC, remember the move and return the new IP.
 *
 * Works for any brand of network printer on the same subnet as this PC.
 * The directory is a JSON file in the app's userData folder.
 */
const fs   = require("fs");
const path = require("path");
const net  = require("net");
const os   = require("os");
const { exec } = require("child_process");

// ── Pure helpers (unit-tested) ───────────────────────────────────────────────

/** "00-11-62-AA-bb-0c" / "0:11:62:aa:bb:c" → "00:11:62:aa:bb:0c"; invalid → "" */
function normalizeMac(mac) {
  const parts = String(mac || "").trim().toLowerCase().split(/[-:]/);
  if (parts.length !== 6 || !parts.every((p) => /^[0-9a-f]{1,2}$/.test(p))) return "";
  const out = parts.map((p) => p.padStart(2, "0")).join(":");
  if (out === "00:00:00:00:00:00" || out === "ff:ff:ff:ff:ff:ff") return "";
  return out;
}

/**
 * Parse `arp -a` output (Windows, macOS, Linux) → [{ ip, mac }]
 *   Windows: "  192.168.1.105         00-11-62-aa-bb-cc     dynamic"
 *   macOS:   "? (192.168.1.105) at 0:11:62:aa:bb:cc on en0 ifscope [ethernet]"
 *   Linux:   "? (192.168.1.105) at 00:11:62:aa:bb:cc [ether] on eth0"
 */
function parseArpTable(text) {
  const rows = [];
  for (const line of String(text || "").split(/\r?\n/)) {
    const ip  = line.match(/\(?\b(\d{1,3}(?:\.\d{1,3}){3})\b\)?/);
    const mac = line.match(/\b([0-9a-fA-F]{1,2}(?:[-:][0-9a-fA-F]{1,2}){5})\b/);
    if (!ip || !mac) continue;
    const m = normalizeMac(mac[1]);
    if (m) rows.push({ ip: ip[1], mac: m });
  }
  return rows;
}

/** Follow alias chain old → newer → newest (guards against loops). */
function followAliases(aliases, ip) {
  let cur = ip;
  const seen = new Set();
  while (aliases[cur] && !seen.has(cur)) { seen.add(cur); cur = aliases[cur]; }
  return cur;
}

/** "192.168.1.7" → "192.168.1" */
function subnetOf(ip) {
  return String(ip).split(".").slice(0, 3).join(".");
}

/** Connection errors that mean "printer not at this IP" (not paper-out etc.) */
function isUnreachableError(msg) {
  return /timeout|ECONNREFUSED|EHOSTUNREACH|ENETUNREACH|EHOSTDOWN|ETIMEDOUT|ECONNRESET/i.test(String(msg || ""));
}

// ── Directory ────────────────────────────────────────────────────────────────

const REDISCOVER_COOLDOWN_MS = 30_000;   // after a failed search, don't rescan for 30 s

function createPrinterDirectory({
  file,
  readArp   = defaultReadArp,
  probe9100 = defaultProbe9100,
  subnets   = defaultSubnets,
  now       = () => Date.now(),
  log       = (...a) => console.log("[printer-dir]", ...a),
} = {}) {
  let data = { ipToMac: {}, aliases: {} };
  try {
    if (file && fs.existsSync(file)) data = { ipToMac: {}, aliases: {}, ...JSON.parse(fs.readFileSync(file, "utf8")) };
  } catch { /* corrupt file → start fresh */ }

  const inFlight     = new Map();   // mac → Promise<newIp|null>
  const lastFailedAt = new Map();   // mac → time of last unsuccessful search
  const learning     = new Set();   // ips with a pending learn()

  function persist() {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(data, null, 2));
    } catch (e) { log("save failed:", e.message); }
  }

  function resolve(ip) {
    return ip ? followAliases(data.aliases, String(ip).trim()) : ip;
  }

  function macFor(ip) {
    return data.ipToMac[resolve(ip)] || data.ipToMac[ip] || "";
  }

  /** Record that `mac` is now at `newIp`. Old IPs of this MAC alias to it. */
  function recordMove(mac, newIp) {
    for (const [ip, m] of Object.entries(data.ipToMac)) {
      if (m === mac && ip !== newIp) {
        data.aliases[ip] = newIp;
        delete data.ipToMac[ip];
      }
    }
    // Another device's stale entry at newIp is no longer valid
    data.ipToMac[newIp] = mac;
    delete data.aliases[newIp];
    // Re-point any alias that ended at an old IP of this MAC
    for (const k of Object.keys(data.aliases)) data.aliases[k] = followAliases(data.aliases, k);
    persist();
  }

  /** After a successful print: remember the MAC at this IP (once). */
  async function learn(ip) {
    ip = String(ip || "").trim();
    if (!ip || learning.has(ip)) return;
    learning.add(ip);
    try {
      const rows = parseArpTable(await readArp());
      const row  = rows.find((r) => r.ip === ip);
      if (!row) return;
      const known = data.ipToMac[ip];
      if (known === row.mac) return;
      recordMove(row.mac, ip);
      log(`learnt ${ip} = ${row.mac}`);
    } catch (e) {
      log("learn failed:", e.message);
    } finally {
      learning.delete(ip);
    }
  }

  /**
   * Printer at `ip` is unreachable — look for its MAC at another IP.
   * @returns {Promise<string|null>} new IP, or null (unknown MAC / not found)
   */
  async function rediscover(ip) {
    const oldIp = resolve(ip);
    const mac   = macFor(ip);
    if (!mac) return null;
    if (now() - (lastFailedAt.get(mac) || 0) < REDISCOVER_COOLDOWN_MS) return null;
    if (inFlight.has(mac)) return inFlight.get(mac);

    const task = (async () => {
      try {
        const nets = new Set([subnetOf(oldIp), ...(await subnets())]);
        const open = await probe9100([...nets]);          // also fills the ARP cache
        const rows = parseArpTable(await readArp());
        const hit  = rows.find((r) => r.mac === mac && open.includes(r.ip))
                  || rows.find((r) => r.mac === mac);
        if (!hit || hit.ip === oldIp) { lastFailedAt.set(mac, now()); return null; }
        recordMove(mac, hit.ip);
        lastFailedAt.delete(mac);
        log(`printer ${mac} moved ${oldIp} → ${hit.ip}`);
        return hit.ip;
      } catch (e) {
        lastFailedAt.set(mac, now());
        log("rediscover failed:", e.message);
        return null;
      } finally {
        inFlight.delete(mac);
      }
    })();
    inFlight.set(mac, task);
    return task;
  }

  return { resolve, learn, rediscover, macFor, _data: () => data };
}

// ── OS defaults ──────────────────────────────────────────────────────────────

function defaultReadArp() {
  return new Promise((res) => {
    exec("arp -a", { timeout: 5000, windowsHide: true }, (_err, stdout) => res(stdout || ""));
  });
}

async function defaultSubnets() {
  const nets = new Set();
  for (const iface of Object.values(os.networkInterfaces())) {
    for (const a of iface || []) {
      if (a.family === "IPv4" && !a.internal) nets.add(subnetOf(a.address));
    }
  }
  return [...nets];
}

/** Probe x.x.x.1–254 port 9100 on each subnet; resolves to the IPs that answered. */
function defaultProbe9100(subnetList, timeoutMs = 500) {
  const open = [];
  const probes = [];
  for (const subnet of subnetList) {
    for (let i = 1; i <= 254; i++) {
      const ip = `${subnet}.${i}`;
      probes.push(new Promise((res) => {
        const s = new net.Socket();
        s.setTimeout(timeoutMs);
        s.once("connect", () => { open.push(ip); s.destroy(); res(); });
        s.once("timeout", () => { s.destroy(); res(); });
        s.once("error",   () => { s.destroy(); res(); });
        s.connect(9100, ip);
      }));
    }
  }
  return Promise.all(probes).then(() => open);
}

module.exports = {
  createPrinterDirectory,
  normalizeMac, parseArpTable, followAliases, isUnreachableError,
};
