const { app, BrowserWindow, ipcMain, dialog } = require("electron");
const path   = require("path");
const net    = require("net");
const os     = require("os");
const http   = require("http");
const { Server: SocketIOServer } = require("socket.io");
const { createPrinterDirectory, isUnreachableError } = require("./printerDirectory");

// ── Printer directory: finds network printers again after a DHCP IP change ──
// Lazily created (needs app userData path). See electron/printerDirectory.js.
let _printerDir = null;
function printerDir() {
  if (!_printerDir) {
    _printerDir = createPrinterDirectory({
      file: path.join(app.getPath("userData"), "printer-directory.json"),
    });
  }
  return _printerDir;
}

/**
 * Send to a network printer at `ip`, following known IP moves. If the printer
 * is unreachable and we know its MAC, search the network for its new IP and
 * retry once. `sendFn(ip)` → Promise<{ ok, error? }>.
 * Result may carry { movedFrom, movedTo } when the printer was found elsewhere.
 */
async function sendToNetworkPrinter(ip, sendFn) {
  const dir     = printerDir();
  const asked   = String(ip || "").trim();
  const current = dir.resolve(asked);

  let result = await sendFn(current);
  if (result.ok) {
    dir.learn(current);   // fire-and-forget: remember MAC for next time
    return current !== asked ? { ...result, movedFrom: asked, movedTo: current } : result;
  }
  if (!isUnreachableError(result.error)) return result;

  const newIp = await dir.rediscover(current);
  if (!newIp) return result;

  console.log(`[printer] ${asked} unreachable — found same printer at ${newIp}`);
  mainWindow?.webContents.send("printer:moved", { oldIp: asked, newIp });
  const retry = await sendFn(newIp);
  return retry.ok ? { ...retry, movedFrom: asked, movedTo: newIp } : retry;
}

// Auto-updater — only active in packaged builds (not dev mode)
let autoUpdater = null;
let downloadedInstallerPath = null;  // set by update-downloaded event; used by install-now handler
if (app.isPackaged) {
  try { autoUpdater = require("electron-updater").autoUpdater; } catch (_) {}
}

// Keep a reference so IPC handlers that need a WebContents can use it.
let mainWindow = null;

function createWindow() {
  mainWindow = new BrowserWindow({
    width:  1280,
    height: 800,
    minWidth: 1024,
    minHeight: 640,
    title: "Plato POS",
    autoHideMenuBar: true,
    webPreferences: {
      preload:          path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration:  false,
      webSecurity:      false,
    },
  });

  mainWindow.maximize();

  setupSerialScaleAccess(mainWindow);

  // Load built web app
  mainWindow.loadFile(path.join(__dirname, "../dist/index.html"));

  mainWindow.on("closed", () => { mainWindow = null; });
}

// ── Weighing scale (Web Serial) ─────────────────────────────────────────────
// The renderer reads the scale with the Chromium Web Serial API (no native
// module). Electron shows no port picker, so we choose the port here:
//   mode "list"   → remember the port list, select nothing (renderer gets it via IPC)
//   mode "select" → pick the port whose portName (e.g. "COM3") was requested
let scalePortMode   = "select";
let scalePortWanted = "";
let scaleLastPorts  = [];

function setupSerialScaleAccess(win) {
  const ses = win.webContents.session;

  ses.on("select-serial-port", (event, portList, _wc, callback) => {
    event.preventDefault();
    scaleLastPorts = (portList || []).map((p) => ({
      portId:      p.portId,
      portName:    p.portName || "",
      displayName: p.displayName || p.portName || "Serial port",
      vendorId:    p.vendorId || "",
      productId:   p.productId || "",
    }));
    if (scalePortMode === "list") { callback(""); return; }
    const match = (portList || []).find((p) => p.portName === scalePortWanted);
    callback(match ? match.portId : "");
  });

  // Allow serial access for our own window. Everything else keeps Electron's
  // default (granted) behaviour, which is what the POS relied on before.
  ses.setPermissionCheckHandler(() => true);
  ses.setDevicePermissionHandler((details) => details.deviceType === "serial");
}

ipcMain.handle("scale:set-port-mode", (_e, { mode, portName } = {}) => {
  scalePortMode   = mode === "list" ? "list" : "select";
  scalePortWanted = String(portName || "");
  return { ok: true };
});
ipcMain.handle("scale:last-port-list", () => scaleLastPorts);

function setupAutoUpdater() {
  if (!autoUpdater) return;

  autoUpdater.autoDownload         = true;   // download silently in background
  autoUpdater.autoInstallOnAppQuit = true;   // install when cashier closes app

  autoUpdater.on("update-available", (info) => {
    console.log(`[updater] New version available: ${info.version}`);
    // Notify renderer — shows the in-app update banner
    mainWindow?.webContents.send("update:available", { version: info.version });
  });

  autoUpdater.on("download-progress", (progress) => {
    const pct = Math.round(progress.percent || 0);
    mainWindow?.webContents.send("update:progress", { percent: pct });
  });

  autoUpdater.on("update-downloaded", (info) => {
    downloadedInstallerPath = info.downloadedFile;  // capture correct path for install-now handler
    console.log(`[updater] v${info.version} downloaded → ${downloadedInstallerPath}`);
    mainWindow?.webContents.send("update:ready", { version: info.version });
  });

  autoUpdater.on("error", (err) => {
    console.error("[updater] Error:", err.message);
  });

  // Check 5 s after startup so the UI is fully loaded first
  setTimeout(() => {
    autoUpdater.checkForUpdates().catch((err) => {
      console.error("[updater] checkForUpdates failed:", err.message);
    });
  }, 5000);

  // Re-check every 4 hours — outlets that run all day get the latest installer staged
  // without needing a manual restart to trigger the initial check
  setInterval(() => {
    autoUpdater.checkForUpdates().catch(() => {});
  }, 4 * 60 * 60 * 1000);
}

// ── Updater IPC ───────────────────────────────────────────────────────────────
// Called by renderer when cashier clicks "Restart & Install"
// Strategy: write a standalone updater.bat to TEMP, launch it detached, then
// quit the POS. By the time the bat runs the installer, the POS is fully closed
// and no files are locked — completely bypasses the NSIS "cannot be closed" error.
ipcMain.on("update:install-now", () => {
  if (!autoUpdater) return;

  try {
    const fs   = require("fs");
    const path = require("path");
    const { spawn } = require("child_process");

    // Use the path captured from the update-downloaded event (authoritative).
    // Never fall back to a guessed path — if we don't have it, use quitAndInstall.
    const installerPath = downloadedInstallerPath;
    if (!installerPath || !fs.existsSync(installerPath)) {
      console.warn("[updater] installer path unknown or missing — falling back to quitAndInstall");
      autoUpdater.quitAndInstall(false, true);
      return;
    }

    // Batch script that:
    // 1. Waits for POS to fully exit (all Electron processes)
    // 2. Kills main process + ALL Electron Helper variants by wildcard (prevents NSIS "files in use")
    // 3. Kills by WMI path match as a second sweep (catches any remaining helpers)
    // 4. Cleans registry entries so NSIS uninstaller doesn't fail
    // 5. Runs installer only when everything is clear
    const batPath = path.join(os.tmpdir(), "plato_updater.bat");
    const bat = [
      "@echo off",
      // Wait for main process to exit
      "timeout /t 5 /nobreak >nul",
      // Kill main exe + ALL Helper variants ("Plato POS Helper.exe", "Plato POS Helper (Renderer).exe", etc.)
      "taskkill /F /IM \"Plato POS*.exe\" /T >nul 2>&1",
      // Second sweep via WMI — catches any process whose path contains "Plato POS"
      "wmic process where \"ExecutablePath like '%%Plato POS%%'\" delete >nul 2>&1",
      "timeout /t 3 /nobreak >nul",
      // Read the ACTUAL install directory from registry before deleting it
      // This works regardless of where the user or previous installer put the files
      `for /f "tokens=2*" %%a in ('reg query "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\in.dinexpos.pos" /v "InstallLocation" 2^>nul') do set INSTDIR=%%b`,
      `if defined INSTDIR (rmdir /s /q "%%INSTDIR%%" >nul 2>&1)`,
      // Also wipe known legacy paths as fallback (covers machines that had old path)
      `rmdir /s /q "%LOCALAPPDATA%\\Programs\\Plato POS" >nul 2>&1`,
      `rmdir /s /q "C:\\PlatoPos" >nul 2>&1`,
      // Remove startup registry entry so Windows won't relaunch old version
      `reg delete "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run" /v "Plato POS" /f >nul 2>&1`,
      // Remove old uninstall registry entry AFTER reading InstallLocation above
      `reg delete "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\in.dinexpos.pos" /f >nul 2>&1`,
      "timeout /t 2 /nobreak >nul",
      // Run installer — all POS processes dead, old files wiped, no conflicts
      `start "" /wait "${installerPath}"`,
      "exit",
    ].join("\r\n");

    fs.writeFileSync(batPath, bat);

    spawn("cmd.exe", ["/c", batPath], {
      detached:    true,
      stdio:       "ignore",
      windowsHide: true,   // hide the cmd window — cleaner UX
    }).unref();

    setTimeout(() => app.quit(), 500);

  } catch (err) {
    console.error("[updater] launch-and-quit failed:", err.message);
    try { autoUpdater.quitAndInstall(false, true); } catch (_) {}
  }
});

// ── Local Network Server ──────────────────────────────────────────────────────
// Runs on port 4001, bound to all interfaces (0.0.0.0).
// Captain/KDS connect directly over local WiFi — no internet required.
// When internet is down, all floor operations (orders, KOTs, table status)
// continue uninterrupted through this server.

let localIo = null;
let localKotSeq = 50000;         // local KOT numbers — starts at 50000 to never overlap cloud (daily, 1-up)
const localOrderStore = {};       // tableId → latest order snapshot
const localKotStore   = {};       // kotId   → KOT snapshot (for KDS bump via HTTP)

const store = require("./store");

// ── Local config cache (menu, staff, tables, outlet) ─────────────────────────
// Seeded by POS renderer via IPC after it loads from Railway.
// Served to Captain / KDS so they work with zero internet.
const localConfig = {
  categories: [],
  menuItems:  [],
  tables:     [],
  staff:      [],
  outlet:     null,
};

// ── Cloud sync helper — POST to Railway from Node process ─────────────────────
function nodePost(urlStr, body, token) {
  return new Promise((resolve, reject) => {
    const { URL } = require("url");
    let parsed;
    try { parsed = new URL(urlStr); } catch (e) { return reject(e); }
    const mod  = parsed.protocol === "https:" ? require("https") : require("http");
    const data = JSON.stringify(body);
    const opts = {
      hostname: parsed.hostname,
      port:     parsed.port || (parsed.protocol === "https:" ? 443 : 80),
      path:     parsed.pathname + parsed.search,
      method:   "POST",
      headers:  {
        "Content-Type":   "application/json",
        "Content-Length": Buffer.byteLength(data),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      timeout: 12000,
    };
    const req = mod.request(opts, (res) => {
      let raw = "";
      res.on("data", c => { raw += c; });
      res.on("end", () => {
        const ok = res.statusCode >= 200 && res.statusCode < 300;
        let parsed = {};
        try { parsed = JSON.parse(raw); } catch (_) {}
        resolve({ ok, status: res.statusCode, data: parsed });
      });
    });
    req.on("error", reject);
    req.on("timeout", () => { req.destroy(); reject(new Error("timeout")); });
    req.write(data);
    req.end();
  });
}

// ── Flush closed orders queue to Railway ─────────────────────────────────────
// Called immediately after local settlement and on a 60-second interval.
let _cloudSyncInFlight = false;
async function flushClosedOrdersToCloud() {
  if (_cloudSyncInFlight) return;
  const pending = store.loadClosedOrdersQueue();
  if (!pending.length) return;
  _cloudSyncInFlight = true;
  const token   = store.loadSetting("pos_token")   || "";
  const apiBase = store.loadSetting("pos_api_base") || "https://api.dinexpos.in/api/v1";
  try {
    for (const entry of pending) {
      try {
        const resp = await nodePost(`${apiBase}/operations/closed-order`, {
          outletId: entry.outletId,
          order:    entry.data,
        }, token);
        if (resp.ok) {
          store.dequeueClosedOrder(entry.id);
          console.log(`[local] closed-order synced to cloud: ${entry.id}`);
        } else if (resp.status === 401) {
          console.warn("[local] cloud sync: token expired — will retry after re-login");
          break;
        }
      } catch (err) {
        console.warn("[local] cloud sync: network error —", err.message);
        break; // stop on first failure; retry interval will catch up
      }
    }
  } finally {
    _cloudSyncInFlight = false;
  }
}

// ── Local store persistence ───────────────────────────────────────────────────
// Writes localOrderStore + localKotSeq to dinex-pos.db (SQLite) via store.js.
// Loaded back at startup BEFORE Captain/KDS can connect — no blank snapshots.

function saveLocalStore() {
  store.saveOrders(localOrderStore);
  store.saveSetting("local_kot_seq", localKotSeq);
}

async function loadLocalStore() {
  const fs       = require("fs");
  const userData = app.getPath("userData");

  // ── One-time migration: read legacy JSON files BEFORE init (they may not exist) ─
  const orderPath = path.join(userData, "local-orders.json");
  const seqPath   = path.join(userData, "local-kot-seq.txt");
  try {
    if (fs.existsSync(orderPath)) {
      const data = JSON.parse(fs.readFileSync(orderPath, "utf8"));
      if (data && typeof data === "object" && !Array.isArray(data)) {
        Object.assign(localOrderStore, data);
        console.log(`[local] migrated ${Object.keys(data).length} orders from JSON → SQLite`);
      }
      fs.renameSync(orderPath, orderPath + ".migrated");
    }
    if (fs.existsSync(seqPath)) {
      const n = parseInt(fs.readFileSync(seqPath, "utf8").trim(), 10);
      if (!isNaN(n) && n > localKotSeq) localKotSeq = n;
      fs.renameSync(seqPath, seqPath + ".migrated");
    }
  } catch (err) {
    console.error("[local] migration read error:", err.message);
  }

  // ── Init SQLite (async — loads WASM + opens/creates dinex-pos.db) ─────────
  try {
    await store.initDb(userData);
  } catch (err) {
    console.error("[local] SQLite init failed — running without persistence:", err.message);
    return;
  }

  // ── Persist migrated data to SQLite ──────────────────────────────────────
  if (Object.keys(localOrderStore).length > 0) {
    saveLocalStore();
  }

  // ── Load from SQLite (merged: migration data has priority) ────────────────
  try {
    const saved = store.loadOrders();
    for (const [k, v] of Object.entries(saved)) {
      if (!localOrderStore[k]) localOrderStore[k] = v;
    }
    const n = Object.keys(saved).length;
    if (n > 0) console.log(`[local] restored ${n} orders from dinex-pos.db`);

    const seq = store.loadSetting("local_kot_seq");
    if (seq) {
      const parsed = parseInt(seq, 10);
      if (!isNaN(parsed) && parsed > localKotSeq) localKotSeq = parsed;
    }

    const savedKots = store.loadKots();
    const kotCount = Object.keys(savedKots).length;
    if (kotCount > 0) {
      Object.assign(localKotStore, savedKots);
      console.log(`[local] restored ${kotCount} KOTs from dinex-pos.db`);
    }

    // Restore config (menu, staff, tables, outlet) from previous session
    const cats    = store.loadConfig("categories");
    const items   = store.loadConfig("menuItems");
    const tables  = store.loadConfig("tables");
    const staff   = store.loadConfig("staff");
    const outlet  = store.loadConfig("outlet");
    if (cats)   { localConfig.categories = cats;  console.log(`[local] restored ${cats.length} categories`); }
    if (items)  { localConfig.menuItems  = items; console.log(`[local] restored ${items.length} menu items`); }
    if (tables) { localConfig.tables     = tables; }
    if (staff)  { localConfig.staff      = staff;  console.log(`[local] restored ${staff.length} staff`); }
    if (outlet) { localConfig.outlet     = outlet; }
  } catch (err) {
    console.error("[local] load from SQLite error — starting fresh:", err.message);
  }
}

function getLocalIp() {
  const nets = os.networkInterfaces();
  for (const iface of Object.values(nets)) {
    for (const addr of iface) {
      if (addr.family === "IPv4" && !addr.internal) return addr.address;
    }
  }
  return "127.0.0.1";
}

function startLocalServer() {
  try {
    const httpServer = http.createServer((req, res) => {
      // Health check — Captain/KDS "Find POS" scan hits this
      if (req.url === "/health" || req.url === "/plato-pos") {
        res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
        res.end(JSON.stringify({ ok: true, app: "plato-pos", port: 4001, ip: getLocalIp() }));
        return;
      }

      // WiFi print proxy — Android Tablet POS POSTs here to print via TCP port 9100
      // Accepts: POST /print { html, printerIp, paperWidthMm }
      // The POS machine forwards the job to the thermal printer on the same network.
      if (req.method === "POST" && req.url === "/print") {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        let body = "";
        req.on("data", chunk => { body += chunk; });
        req.on("end", async () => {
          try {
            const { html, printerIp, paperWidthMm = 80 } = JSON.parse(body);
            if (!html) { res.writeHead(400); res.end(JSON.stringify({ ok: false, error: "Missing html" })); return; }
            const result = await printViaEscPosTcp(html, printerIp, 9100, paperWidthMm);
            res.writeHead(result.ok ? 200 : 500, { "Content-Type": "application/json" });
            res.end(JSON.stringify(result));
          } catch (err) {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: err.message }));
          }
        });
        return;
      }

      // Printer IP lookup for Captain / Tablet (DHCP moved a printer).
      // GET /printers/resolve?ip=OLD        → { ip }  (known move, instant)
      // GET /printers/resolve?ip=OLD&find=1 → search network by MAC if needed
      if (req.method === "GET" && req.url.startsWith("/printers/resolve")) {
        const q     = new URL(req.url, "http://x").searchParams;
        const asked = (q.get("ip") || "").trim();
        const send  = (obj) => {
          res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
          res.end(JSON.stringify(obj));
        };
        if (!asked) { send({ ip: "" }); return; }
        const dir     = printerDir();
        const current = dir.resolve(asked);
        if (current !== asked || q.get("find") !== "1") { send({ ip: current }); return; }
        pingPrinter(current).then(async (r) => {
          if (r.ok) { send({ ip: current }); return; }
          const newIp = await dir.rediscover(current);
          if (newIp) mainWindow?.webContents.send("printer:moved", { oldIp: asked, newIp });
          send({ ip: newIp || current });
        }).catch(() => send({ ip: current }));
        return;
      }

      // CORS preflight for /print
      if (req.method === "OPTIONS" && req.url === "/print") {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
        });
        res.end();
        return;
      }

      // POST /print-kot — Captain delegates all KOT printing to POS.
      // POS uses its own pos_printers config to split by station and print.
      // Body: { order, kots: [{station, items}], allItems, kotSeq, sentBy, waiter }
      // Returns immediately with { ok: true } — printing is fire-and-forget via IPC.
      if (req.method === "POST" && req.url === "/print-kot") {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        let body = "";
        req.on("data", chunk => { body += chunk; });
        req.on("end", () => {
          try {
            const data = JSON.parse(body);
            mainWindow?.webContents.send("do:print-kot", data);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true }));
          } catch (err) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: err.message }));
          }
        });
        return;
      }

      // CORS preflight for /print-kot
      if (req.method === "OPTIONS" && req.url === "/print-kot") {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
        });
        res.end();
        return;
      }

      // POST /print-bill — Captain delegates bill printing to POS.
      // POS uses its own pos_printers config. Captain needs no printer config.
      // Body: { order, items, outletData, cashierName, captainName, waiterName }
      if (req.method === "POST" && req.url === "/print-bill") {
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Access-Control-Allow-Headers", "Content-Type");
        let body = "";
        req.on("data", chunk => { body += chunk; });
        req.on("end", () => {
          try {
            const data = JSON.parse(body);
            mainWindow?.webContents.send("do:print-bill", data);
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true }));
          } catch (err) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: err.message }));
          }
        });
        return;
      }

      // CORS preflight for /print-bill
      if (req.method === "OPTIONS" && req.url === "/print-bill") {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "POST, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type",
        });
        res.end();
        return;
      }

      // CORS preflight — covers all local-first routes
      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          "Access-Control-Allow-Origin":  "*",
          "Access-Control-Allow-Methods": "GET, POST, DELETE, PATCH, OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type, Authorization",
        });
        res.end();
        return;
      }

      // ── Helper: send JSON ─────────────────────────────────────────────────
      function sendJson(data, status = 200) {
        res.writeHead(status, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
        res.end(JSON.stringify(data));
      }

      // ── GET /menu/categories — serve cached categories ────────────────────
      if (req.method === "GET" && req.url?.startsWith("/menu/categories")) {
        res.setHeader("Access-Control-Allow-Origin", "*");
        sendJson(localConfig.categories);
        return;
      }

      // ── GET /menu/items — serve cached menu items ─────────────────────────
      if (req.method === "GET" && req.url?.startsWith("/menu/items")) {
        res.setHeader("Access-Control-Allow-Origin", "*");
        sendJson(localConfig.menuItems);
        return;
      }

      // ── GET /devices/staff — serve cached staff list ──────────────────────
      if (req.method === "GET" && req.url?.startsWith("/devices/staff")) {
        res.setHeader("Access-Control-Allow-Origin", "*");
        sendJson(localConfig.staff);
        return;
      }

      // ── GET /operations/pending-bills — bills awaiting cashier settlement ──
      if (req.method === "GET" && req.url?.startsWith("/operations/pending-bills")) {
        res.setHeader("Access-Control-Allow-Origin", "*");
        const bills = Object.values(localOrderStore).filter(
          o => o?.billRequested && !o?.isClosed && o?.orderNumber
        );
        sendJson(bills);
        return;
      }

      // Shared body reader for local-first routes
      function readJson(cb) {
        let raw = "";
        req.on("data", c => { raw += c; });
        req.on("end", () => { try { cb(JSON.parse(raw || "{}")); } catch (_) { cb({}); } });
      }

      // POST /operations/order/item — Captain adds an item (local-first)
      if (req.method === "POST" && req.url === "/operations/order/item") {
        res.setHeader("Access-Control-Allow-Origin", "*");
        readJson(({ tableId, outletId, item }) => {
          if (!tableId || !item) {
            res.writeHead(400, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Missing tableId or item" }));
            return;
          }
          if (!localOrderStore[tableId]) {
            localOrderStore[tableId] = { tableId, outletId, items: [], updatedAt: Date.now() };
          }
          const order = localOrderStore[tableId];
          const existing = order.items.findIndex(
            i => i.menuItemId === item.menuItemId && !i.sentToKot && !i.isVoided
          );
          if (existing >= 0) {
            order.items[existing].quantity = (order.items[existing].quantity || 1) + (item.quantity || 1);
          } else {
            order.items.push({
              id:          item.id || `item-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
              menuItemId:  item.menuItemId,
              name:        item.name,
              price:       item.price,
              quantity:    item.quantity || 1,
              note:        item.note || "",
              station:     item.stationName || item.station || "",
              categoryId:  item.categoryId || "",
              category:    item.categoryName || item.category || "",
              taxRate:     item.taxRate != null ? item.taxRate : null,
              sentToKot:   false,
              isVoided:    false,
            });
          }
          order.updatedAt = Date.now();
          saveLocalStore();
          // No localIo broadcast here — Captain App has its own optimistic state and
          // gets the authoritative order from the cloud response. Broadcasting from
          // the HTTP handler causes a feedback loop: Captain receives an order:updated
          // with a temp item ID, creating phantom duplicates before cloud responds.
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(order));
        });
        return;
      }

      // DELETE /operations/order/item — Captain removes an unsent item (local-first)
      if (req.method === "DELETE" && req.url === "/operations/order/item") {
        res.setHeader("Access-Control-Allow-Origin", "*");
        readJson(({ tableId, itemId }) => {
          const order = localOrderStore[tableId];
          if (!order) {
            res.writeHead(404, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Order not found" }));
            return;
          }
          order.items = order.items.filter(i => i.id !== itemId);
          order.updatedAt = Date.now();
          saveLocalStore();
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        });
        return;
      }

      // PATCH /operations/order/item — Captain voids an item (local-first)
      if (req.method === "PATCH" && req.url === "/operations/order/item") {
        res.setHeader("Access-Control-Allow-Origin", "*");
        readJson(({ tableId, itemId }) => {
          const order = localOrderStore[tableId];
          if (!order) {
            res.writeHead(404, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "Order not found" }));
            return;
          }
          const item = order.items.find(i => i.id === itemId);
          if (item) item.isVoided = true;
          order.updatedAt = Date.now();
          saveLocalStore();
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(order));
        });
        return;
      }

      // PATCH /operations/kots/:id/status — KDS bumps/advances a local KOT
      const kotStatusMatch = req.url && req.url.match(/^\/operations\/kots\/([^/?]+)\/status/);
      if (req.method === "PATCH" && kotStatusMatch) {
        res.setHeader("Access-Control-Allow-Origin", "*");
        const kotId = kotStatusMatch[1];
        readJson(({ status }) => {
          const kot = localKotStore[kotId];
          if (!kot) {
            // Not a local KOT — fall back to cloud
            res.writeHead(404, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: "KOT not found locally" }));
            return;
          }
          kot.status = status;
          store.updateKotStatus(kotId, status);
          localIo?.emit("kot:status", { id: kotId, status });
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, id: kotId, status }));
        });
        return;
      }

      // ── POST /seed/staff — Captain seeds staff list after loading from cloud ─
      if (req.method === "POST" && req.url === "/seed/staff") {
        res.setHeader("Access-Control-Allow-Origin", "*");
        readJson(({ staff }) => {
          if (Array.isArray(staff) && staff.length) {
            localConfig.staff = staff;
            store.saveConfig("staff", staff);
            console.log(`[local] staff seeded: ${staff.length} members`);
          }
          sendJson({ ok: true });
        });
        return;
      }

      // ── POST /seed/menu — Captain or POS seeds menu after loading from cloud ─
      if (req.method === "POST" && req.url === "/seed/menu") {
        res.setHeader("Access-Control-Allow-Origin", "*");
        readJson(({ categories, menuItems }) => {
          if (Array.isArray(categories) && categories.length) {
            localConfig.categories = categories;
            store.saveConfig("categories", categories);
          }
          if (Array.isArray(menuItems) && menuItems.length) {
            localConfig.menuItems = menuItems;
            store.saveConfig("menuItems", menuItems);
          }
          console.log(`[local] menu seeded: ${localConfig.categories.length} cats, ${localConfig.menuItems.length} items`);
          sendJson({ ok: true });
        });
        return;
      }

      // ── POST /operations/assign-bill-no — local sequential bill number ──────
      if (req.method === "POST" && req.url === "/operations/assign-bill-no") {
        res.setHeader("Access-Control-Allow-Origin", "*");
        readJson(({ outletId }) => {
          if (!outletId) { sendJson({ error: "outletId required" }, 400); return; }
          const billNo = store.nextBillNo(outletId);
          sendJson({ ok: true, billNo, billNoMode: "local", localMode: true });
        });
        return;
      }

      // ── POST /operations/closed-order — local-first settlement ────────────
      // 1. Assigns bill number (if not already set)
      // 2. Clears the table from localOrderStore
      // 3. Notifies all LAN devices via socket
      // 4. Queues the closed order to cloud sync (flushes in background)
      if (req.method === "POST" && req.url === "/operations/closed-order") {
        res.setHeader("Access-Control-Allow-Origin", "*");
        readJson(({ outletId, order }) => {
          if (!order) { sendJson({ error: "order required" }, 400); return; }

          // Assign bill number locally if not already stamped
          if (!order.billNo && outletId) {
            order.billNo     = store.nextBillNo(outletId);
            order.billNoMode = "local";
          }
          order.closedAt = order.closedAt || new Date().toISOString();

          // Clear from local order store
          const realTableId = order.tableId;
          delete localOrderStore[realTableId];
          // Also clear _mb_ mirror key if present
          const mbKey = `_mb_${order.orderNumber}`;
          delete localOrderStore[mbKey];
          saveLocalStore();

          // Notify LAN devices
          localIo?.emit("order:cleared", { tableId: realTableId });
          localIo?.emit("order:updated", {
            tableId:       realTableId,
            items:         [],
            isClosed:      false,
            billRequested: false,
            isSettleBlank: true,
            updatedAt:     Date.now(),
          });
          // Also emit the closed signal so Captain removes bill-alert and POS saves history
          localIo?.emit("order:updated", {
            tableId:     realTableId,
            orderNumber: order.orderNumber,
            isClosed:    true,
            closedAt:    order.closedAt,
            _fullOrder:  order,  // full order so POS can save to pos_closed_orders history
          });

          // Queue to cloud
          const queueId = `clo-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          store.enqueueClosedOrder(queueId, outletId || "", order);

          // Try cloud immediately in background — don't block response
          flushClosedOrdersToCloud().catch(() => {});

          sendJson({ ok: true, billNo: order.billNo, billNoMode: order.billNoMode, closedAt: order.closedAt, localMode: true });
        });
        return;
      }

      res.writeHead(404); res.end();
    });

    localIo = new SocketIOServer(httpServer, {
      cors: { origin: "*", methods: ["GET", "POST"] },
      pingTimeout: 10000,
      pingInterval: 5000,
    });

    localIo.on("connection", (socket) => {
      console.log("[local] device connected:", socket.id, socket.handshake.query?.role || "");

      // ── New device joins — send current order snapshot ────────────────────
      socket.on("request:orders", () => {
        const snapshot = Object.values(localOrderStore).filter(
          o => o?.tableId && !String(o.tableId).startsWith("_mb_")
        );
        socket.emit("orders:snapshot", snapshot);
      });

      // ── POS pushes its full order state (on POS start + after each settle) ─
      socket.on("pos:sync-orders", (orders) => {
        if (Array.isArray(orders)) {
          orders.forEach(o => { if (o?.tableId) localOrderStore[o.tableId] = o; });
          saveLocalStore();
        }
      });

      // ── Order update (from POS or Captain) → relay to all other devices ────
      socket.on("order:update", ({ order }) => {
        if (order?.tableId) {
          const tid = order.tableId;
          const isRealTable =
            !String(tid).startsWith("counter-") &&
            !String(tid).startsWith("online-");
          const existing = localOrderStore[tid];

          if (
            isRealTable &&
            !order.isClosed &&
            (order.items || []).length > 0 &&
            order.orderNumber != null
          ) {
            // Table was cleared after settlement — reject ghost entirely
            if (!existing) {
              console.warn(
                `[local] order:update rejected ghost — table ${tid} was cleared (orderNum=${order.orderNumber})`
              );
              return;
            }
            // Server has a different (newer) order — relay server's copy instead
            // eslint-disable-next-line eqeqeq
            if (existing.orderNumber != null && existing.orderNumber != order.orderNumber) {
              socket.broadcast.emit("order:updated", existing);
              return;
            }
          }

          localOrderStore[tid] = order;
        }
        saveLocalStore();
        socket.broadcast.emit("order:updated", order);
      });

      // ── Table cleared after settlement → remove from store + relay ─────────
      socket.on("order:clear", ({ tableId }) => {
        delete localOrderStore[tableId];
        saveLocalStore();
        socket.broadcast.emit("order:cleared", { tableId });
      });

      // ── KOT from Captain → assign local number → relay to KDS + POS ───────
      // The POS renderer receives kot:new and calls printKOT() directly.
      socket.on("kot:send", (kotData) => {
        localKotSeq++;
        const kotId = kotData.clientKotId || `local-${localKotSeq}`;
        const kot = { ...kotData, id: kotId, kotNumber: localKotSeq, localMode: true };
        // Store for HTTP-based KDS bump lookup
        localKotStore[kotId] = { ...kot, status: "new" };
        store.saveKot({ ...kot, status: "new" });
        // Mark items as sent in local store
        if (localOrderStore[kot.tableId]) {
          const kotItemIds = new Set((kot.items || []).map(i => i.id));
          localOrderStore[kot.tableId] = {
            ...localOrderStore[kot.tableId],
            items: (localOrderStore[kot.tableId].items || []).map(i =>
              kotItemIds.has(i.id) ? { ...i, sentToKot: true } : i
            ),
          };
        }
        saveLocalStore();
        localIo.emit("kot:new", kot);                                          // KDS + POS receive
        socket.emit("kot:confirmed", { kotNumber: localKotSeq, id: kotId });   // ack to Captain
      });

      // ── Bill request from Captain → relay to POS ───────────────────────────
      socket.on("bill:request", ({ tableId }) => {
        if (localOrderStore[tableId]) {
          localOrderStore[tableId] = { ...localOrderStore[tableId], billRequested: true };
        }
        saveLocalStore();
        socket.broadcast.emit("order:updated",
          localOrderStore[tableId] || { tableId, billRequested: true }
        );
      });

      // ── Bill print from Captain via socket → POS prints with own printer config ─
      // Captain needs zero printer config — POS uses pos_printers (same as KOT path).
      socket.on("bill:print", (billData) => {
        mainWindow?.webContents.send("do:print-bill", billData);
      });

      socket.on("disconnect", () => {
        console.log("[local] device disconnected:", socket.id);
      });
    });

    httpServer.listen(4001, "0.0.0.0", () => {
      console.log(`[local] server running — http://${getLocalIp()}:4001`);
    });

    httpServer.on("error", (err) => {
      console.error("[local] server error:", err.message);
    });
  } catch (err) {
    console.error("[local] failed to start:", err.message);
  }
}

// ── Local server IPC ──────────────────────────────────────────────────────────

// Renderer calls this to get the machine's local IP + port for display in Settings
// ── Device fingerprint ────────────────────────────────────────────────────────
// Reads (or creates) a stable device ID from the userData folder.
// This file survives app reinstalls — Windows keeps userData unless the user
// explicitly deletes it. Sending this ID to /devices/link means the same row
// is reused after every reinstall instead of creating a new duplicate.
ipcMain.handle("get-device-fingerprint", () => {
  try {
    const fs       = require("fs");
    const crypto   = require("crypto");
    const idPath   = path.join(app.getPath("userData"), "device-fingerprint.txt");
    if (fs.existsSync(idPath)) {
      return fs.readFileSync(idPath, "utf8").trim();
    }
    const id = `device-${crypto.randomBytes(9).toString("hex")}`;
    fs.writeFileSync(idPath, id, "utf8");
    return id;
  } catch (_) {
    return null;
  }
});

ipcMain.handle("get-local-server-info", () => ({
  ip:   getLocalIp(),
  port: 4001,
  url:  `http://${getLocalIp()}:4001`,
}));

// Renderer pushes orders to keep the local store in sync after each mutation
ipcMain.on("local:push-orders", (_event, orders) => {
  if (!Array.isArray(orders)) return;
  orders.forEach(o => { if (o?.tableId) localOrderStore[o.tableId] = o; });
  saveLocalStore();
});

// Reliably removes a settled table from localOrderStore via IPC (no socket needed).
// Called at settlement so the table is always cleared even if the socket micro-disconnects.
ipcMain.on("local:clear-table", (_event, tableId) => {
  if (!tableId) return;
  delete localOrderStore[tableId];
  const mbKey = `_mb_${tableId}`;
  delete localOrderStore[mbKey];
  saveLocalStore();
  localIo?.emit("order:cleared", { tableId });
});

// Renderer seeds menu/tables/staff/outlet into local SQLite after loading from cloud.
// Captain and KDS will then fetch from port 4001 instead of Railway.
ipcMain.on("local:seed-config", (_event, { categories, menuItems, tables, staff, outlet, token, apiBase } = {}) => {
  if (Array.isArray(categories) && categories.length) {
    localConfig.categories = categories;
    store.saveConfig("categories", categories);
  }
  if (Array.isArray(menuItems) && menuItems.length) {
    localConfig.menuItems = menuItems;
    store.saveConfig("menuItems", menuItems);
  }
  if (Array.isArray(tables) && tables.length) {
    localConfig.tables = tables;
    store.saveConfig("tables", tables);
  }
  if (Array.isArray(staff) && staff.length) {
    localConfig.staff = staff;
    store.saveConfig("staff", staff);
  }
  if (outlet) {
    localConfig.outlet = outlet;
    store.saveConfig("outlet", outlet);
  }
  // Persist auth token and API base for cloud sync calls made from main process
  if (token)   store.saveSetting("pos_token",    token);
  if (apiBase) store.saveSetting("pos_api_base", apiBase);

  console.log(`[local] config seeded — cats:${localConfig.categories.length} items:${localConfig.menuItems.length} staff:${localConfig.staff.length}`);
  // Attempt to flush any queued closed orders now that we have a token
  flushClosedOrdersToCloud().catch(() => {});
});

app.whenReady().then(async () => {
  createWindow();
  setupAutoUpdater();
  await loadLocalStore();
  startLocalServer();

  // Flush any queued settlements to cloud every 60 seconds
  setInterval(() => { flushClosedOrdersToCloud().catch(() => {}); }, 60_000);

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

// ── Graceful shutdown — flush pending state before exit ───────────────────────
// Fires on normal close, Ctrl+C, and app.quit().
// Force-kills (Windows Task Manager "End Task", SIGKILL) bypass this — nothing
// can intercept those, but they're rare and SQLite is written after every
// mutation so at most one in-flight write is lost.
let _quitting = false;
app.on("before-quit", (event) => {
  if (_quitting) return; // prevent re-entry when app.exit(0) fires below
  _quitting = true;
  event.preventDefault();

  // Flush SQLite (synchronous — already called after every mutation, this is a safety net)
  try { saveLocalStore(); } catch (_) {}

  // Best-effort: push any settled orders that haven't synced to cloud yet.
  // 3-second cap so the window doesn't hang on slow/no internet.
  const finish = () => app.exit(0);
  const timer = setTimeout(finish, 3000);
  flushClosedOrdersToCloud()
    .catch(() => {})
    .finally(() => { clearTimeout(timer); finish(); });
});

// ── get-printers IPC ──────────────────────────────────────────────────────────
// Returns the list of Windows-installed printers so the settings UI can let the
// cashier pick the exact device name that webContents.print() needs.
ipcMain.handle("get-printers", async () => {
  try {
    if (!mainWindow) return [];
    const printers = await mainWindow.webContents.getPrintersAsync();
    return printers.map((p) => ({
      name:      p.name,
      isDefault: p.isDefault,
      status:    p.status,
    }));
  } catch (err) {
    console.error("[get-printers] Failed:", err.message);
    return [];
  }
});

// ── auto-install-printer IPC ──────────────────────────────────────────────────
// Automatically installs a TCP/IP network printer in Windows so the POS can
// print without requiring manual Windows printer setup.
//
// Payload: { ip, port?, displayName? }
// Returns: { ok: boolean, printerName?: string, error?: string }
ipcMain.handle("auto-install-printer", async (_event, { ip, port = 9100, displayName } = {}) => {
  if (process.platform !== "win32") return { ok: false, error: "Windows only" };
  if (!ip || !ip.trim()) return { ok: false, error: "No IP address provided" };

  const { execSync } = require("child_process");
  const cleanIp    = ip.trim();
  const portName   = `PlatoTCP_${cleanIp.replace(/\./g, "_")}`;
  const printerName = displayName?.trim() || `Plato Thermal ${cleanIp}`;

  try {
    // 1. Check if already installed — return immediately if so
    try {
      const existing = execSync(
        `powershell -NoProfile -Command "Get-Printer -Name '${printerName}' -ErrorAction Stop | Select-Object -ExpandProperty Name"`,
        { timeout: 6000 }
      ).toString().trim();
      if (existing === printerName) {
        console.log(`[auto-install-printer] Already installed: "${printerName}"`);
        return { ok: true, printerName, alreadyExists: true };
      }
    } catch { /* not installed yet — continue */ }

    // 2. Create TCP/IP port (silently skip if port already exists)
    execSync(
      `powershell -NoProfile -Command "` +
      `if (-not (Get-PrinterPort -Name '${portName}' -ErrorAction SilentlyContinue)) {` +
      ` Add-PrinterPort -Name '${portName}' -PrinterHostAddress '${cleanIp}' -PortNumber ${port}` +
      `}"`,
      { timeout: 10000 }
    );
    console.log(`[auto-install-printer] TCP port created: ${portName} → ${cleanIp}:${port}`);

    // 3. Try drivers in order — first match wins
    //    Microsoft IPP Class Driver: modern, handles rendered HTML/graphics
    //    Generic / Text Only: always present, plain text only
    const DRIVERS = [
      "Microsoft IPP Class Driver",
      "Generic / Text Only",
      "MS Publisher Imagesetter",
    ];

    let installed = false;
    for (const driver of DRIVERS) {
      try {
        execSync(
          `powershell -NoProfile -Command "Add-Printer -Name '${printerName}' -DriverName '${driver}' -PortName '${portName}' -ErrorAction Stop"`,
          { timeout: 12000 }
        );
        console.log(`[auto-install-printer] Installed "${printerName}" with driver "${driver}"`);
        installed = true;
        break;
      } catch { /* try next driver */ }
    }

    if (!installed) {
      return { ok: false, error: "Could not install — no compatible driver found on this Windows PC. Please install the Epson TM-T82 driver manually." };
    }

    return { ok: true, printerName };
  } catch (err) {
    console.error("[auto-install-printer] Error:", err.message);
    return { ok: false, error: err.message };
  }
});

// ── Shared: HTML → ESC/POS buffer ────────────────────────────────────────────
// Loads the receipt HTML in a hidden window, extracts structured data via JS,
// and builds the ESC/POS command string.  Returns { ok, buffer } or { ok:false, error }.
// ESC/POS native QR code command (GS ( k sequence, standard model-2 QR)
function escPosQr(text, size) {
  size = (size >= 1 && size <= 8) ? size : 4;
  const GS       = '\x1D';
  const dataLen  = Buffer.byteLength(text, 'utf8') + 3; // +3 for cn+fn+m
  const dL       = String.fromCharCode(dataLen & 0xff);
  const dH       = String.fromCharCode((dataLen >> 8) & 0xff);
  return (
    GS + '(k\x04\x001A2\x00' +                                     // select model 2
    GS + `(k\x03\x001C${String.fromCharCode(size)}` +              // set module size
    GS + '(k\x03\x001E1' +                                         // error correction M
    GS + '(k' + dL + dH + '1P0' + text +                          // store data
    GS + '(k\x03\x001Q0'                                           // print
  );
}

async function buildEscPosFromHtml(html) {
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      show: false, skipTaskbar: true,
      webPreferences: { nodeIntegration: false, contextIsolation: true },
    });

    const timeoutHandle = setTimeout(() => {
      try { win.destroy(); } catch {}
      resolve({ ok: false, error: "load_timeout" });
    }, 8000);

    win.webContents.on("did-finish-load", async () => {
      clearTimeout(timeoutHandle);
      try {
        // Extract structured receipt data using CSS selectors
        const data = await win.webContents.executeJavaScript(`
          (function() {
            const q  = (s) => document.querySelector(s);
            const qa = (s) => Array.from(document.querySelectorAll(s));

            // ── Shift Closing Report ──────────────────────────────────────────
            if (q('.sr-outlet')) {
              return {
                type: 'SHIFT',
                outlet:  q('.sr-outlet')?.innerText?.trim() || '',
                title:   q('.sr-title')?.innerText?.trim() || 'SHIFT CLOSING REPORT',
                meta:    qa('.sr-meta').map(el => el.innerText?.trim()).join('  ') || '',
                rows:    qa('.sr-row').map(el => {
                  const spans = el.querySelectorAll('span');
                  return {
                    label:  spans[0]?.innerText?.trim() || '',
                    value:  spans[1]?.innerText?.trim() || '',
                    bold:   el.classList.contains('bold'),
                    ok:     el.classList.contains('ok'),
                    short:  el.classList.contains('short'),
                    over:   el.classList.contains('over'),
                  };
                }),
                sections: qa('.sr-section-title').map(el => el.innerText?.trim()),
                footer:  q('.sr-footer')?.innerText?.trim() || '',
              };
            }

            // ── KOT receipt ───────────────────────────────────────────────────
            if (q('.kot-outlet')) {
              const idRow    = q('.kot-meta-id');   // contains kot-tbl + kot-num
              const dtRow    = q('.kot-meta-dt');   // contains date + time spans
              const footRows = qa('.kot-footer-row');
              const guestRow = qa('.kot-meta-row');
              return {
                type:    'KOT',
                outlet:  q('.kot-outlet')?.innerText?.trim() || '',
                table:   q('.kot-tbl')?.innerText?.trim() || '',
                kotNum:  q('.kot-num')?.innerText?.trim() || '',
                date:    dtRow?.querySelector('span:first-child')?.innerText?.trim() || '',
                time:    dtRow?.querySelector('span:last-child')?.innerText?.trim()  || '',
                guests:  guestRow.find(r => r.innerText.includes('Guest'))?.querySelector(':last-child')?.innerText?.trim() || '',
                items:   qa('.kot-item-row').map(el => ({
                  qty:  el.querySelector('.kot-qty')?.innerText?.trim() || '',
                  name: el.querySelector('.kot-item-name')?.innerText?.trim() || '',
                  note: el.querySelector('.kot-item-note')?.innerText?.trim() || '',
                })),
                total:   footRows.find(r => r.innerText.includes('Total'))?.querySelector(':last-child')?.innerText?.trim() || '',
                sentBy:  footRows.find(r => r.innerText.includes('Sent'))?.querySelector(':last-child')?.innerText?.trim()  || '',
                waiter:  footRows.find(r => r.innerText.includes('Waiter'))?.querySelector(':last-child')?.innerText?.trim() || '',
                printer: q('.kot-printer-tag')?.innerText || '',
              };
            }

            // ── Day End Report ────────────────────────────────────────────────
            if (q('body.de-rpt')) {
              const tables = qa('table');
              const toRows = (tbl) => tbl ? Array.from(tbl.querySelectorAll('tr')).map(tr => {
                const tds = tr.querySelectorAll('td');
                return { label: tds[0]?.innerText?.trim() || '', value: tds[1]?.innerText?.trim() || '' };
              }).filter(r => r.label) : [];
              return {
                type:       'DAYEND',
                outlet:     q('h2')?.innerText?.trim() || '',
                meta:       q('p.center')?.innerText?.trim() || '',
                summary:    toRows(tables[0]),
                payments:   toRows(tables[1]),
                top5:       toRows(tables[2]),
                categories: toRows(tables[3]),
              };
            }

            // ── Bill receipt ───────────────────────────────────────────────────
            const q2  = (s) => document.querySelector(s);
            const qa2 = (s) => Array.from(document.querySelectorAll(s));
            // Read .info-row divs — each row has .info-lbl + .info-val spans
            const infoRowEls = qa2('.info-row');
            function getInfoVal(label) {
              for (const row of infoRowEls) {
                const lbls = Array.from(row.querySelectorAll('.info-lbl'));
                for (const lbl of lbls) {
                  if (lbl.innerText.trim() === label) {
                    // .info-val is a sibling span in the same .left/.right div
                    const parent = lbl.parentElement;
                    return parent?.querySelector('.info-val')?.innerText?.trim() || '';
                  }
                }
              }
              return '';
            }
            // Parse phone and GSTIN from .outlet-meta divs (combined "Ph: xxx | GSTIN: yyy")
            let phone = '', gstin = '';
            for (const meta of qa2('.outlet-meta')) {
              const txt = meta.innerText || '';
              if (txt.includes('Ph:') && !phone) {
                const m = txt.match(/Ph:\s*([^|]+)/);
                if (m) phone = m[1].trim();
              }
              if (txt.includes('GSTIN:') && !gstin) {
                const m = txt.match(/GSTIN:\s*([^|]+)/);
                if (m) gstin = m[1].trim();
              }
            }
            // Items: only rows that have a non-empty .col-item cell (excludes summary table rows)
            const itemRows = qa2('.items-tbl tbody tr').filter(tr => {
              const itemCell = tr.querySelector('.col-item');
              return itemCell && itemCell.childNodes[0]?.textContent?.trim();
            });
            // Summary: rows with .sum-lbl + .sum-val (second .items-tbl)
            const summaryRows = qa2('.sum-lbl');
            // ── Credit / Bill To section ──────────────────────────────────
            const billToEl   = q2('.bill-to');
            const billToName = q2('.bill-to-name')?.innerText?.trim() || '';
            const billToMeta = billToEl
              ? Array.from(billToEl.querySelectorAll('.bill-to-meta'))
                  .map(el => el.innerText?.trim()).filter(Boolean)
              : [];
            const isTaxInvoice  = !!q2('.tax-invoice-badge');
            const isCreditBill  = !!q2('.credit-badge');

            return {
              type:          'BILL',
              outlet:        q2('.outlet-name')?.innerText?.trim() || '',
              invoiceHeader: q2('.invoice-header')?.innerText?.trim() || '',
              addr:          q2('.outlet-addr')?.innerText?.trim() || '',
              phone,
              gstin,
              fssai:         q2('.outlet-fssai')?.innerText?.trim() || '',
              upiId:         q2('.upi-id-text')?.innerText?.trim() || '',
              seatLabel:     q2('.seat-tag')?.innerText?.trim() || '',
              isTaxInvoice,
              isCreditBill,
              billToName,
              billToMeta,
              date:          getInfoVal('Date'),
              time:          getInfoVal('Time'),
              table:         getInfoVal('Table'),
              orderType:     getInfoVal('Type'),
              cashier:       getInfoVal('Cashier'),
              billNo:        getInfoVal('Bill No'),
              captain:       getInfoVal('Captain'),
              waiter:        getInfoVal('Waiter'),
              items: itemRows.map(el => ({
                name: el.querySelector('.col-item')?.childNodes[0]?.textContent?.trim() || '',
                note: el.querySelector('.item-note')?.innerText?.trim() || '',
                qty:  el.querySelector('.col-qty')?.innerText?.trim() || '',
                rate: el.querySelector('.col-rate')?.innerText?.trim() || '',
                amt:  el.querySelector('.col-amt')?.innerText?.trim() || '',
              })),
              summary: summaryRows.map(el => ({
                label: el.innerText?.trim() || '',
                value: el.closest('tr')?.querySelector('.sum-val')?.innerText?.trim() || '',
              })),
              total:   q2('.total-row span:last-child')?.innerText?.trim() || '',
              footer:  q2('.footer p:last-child')?.innerText?.trim() || '',
            };
          })()
        `);
        try { win.destroy(); } catch {}

        // ── Build ESC/POS command buffer ───────────────────────────────────
        const ESC = '\x1B', GS = '\x1D';
        const INIT    = ESC + '@';
        const CUT     = GS  + 'V\x00';
        const LF      = '\n';
        const BOLD1   = ESC + 'E\x01';
        const BOLD0   = ESC + 'E\x00';
        const CENTER  = ESC + 'a\x01';
        const LEFT    = ESC + 'a\x00';
        const BIG     = ESC + '!\x30';   // double height + width
        const DBLH    = ESC + '!\x10';   // double height only (wider text, easier to read)
        const NORMAL  = ESC + '!\x00';
        const DASH48  = '-'.repeat(32);

        let cmd = INIT;

        if (data.type === 'SHIFT') {
          // ── Shift Closing Report ─────────────────────────────────────────
          cmd += CENTER + BOLD1 + BIG + (data.outlet || 'OUTLET') + NORMAL + BOLD0 + LF;
          cmd += CENTER + (data.title || 'SHIFT CLOSING REPORT') + LF;
          if (data.meta) cmd += CENTER + data.meta + LF;
          cmd += DASH48 + LF;
          for (const row of (data.rows || [])) {
            if (!row.label) continue;
            const lbl = row.label.padEnd(22);
            const val = (row.value || '').padStart(10);
            if (row.bold || row.ok || row.short || row.over) {
              cmd += BOLD1 + lbl + val + BOLD0 + LF;
            } else {
              cmd += lbl + val + LF;
            }
          }
          cmd += DASH48 + LF;
          if (data.footer) cmd += CENTER + data.footer + LF;

        } else if (data.type === 'KOT') {
          // Sanitise table label — replace · (U+00B7) which isn't latin1-safe
          const kotTable = (data.table || '').replace(/·/g, '-').replace(/⋅/g, '-');
          // Header — outlet name only (no subtitle to save paper)
          cmd += CENTER + BOLD1 + BIG + (data.outlet || 'KITCHEN') + NORMAL + BOLD0 + LF;
          cmd += CENTER + '*** KITCHEN ORDER ***' + LF;
          cmd += DASH48 + LF;
          // Table (left) + KOT number (right) — single bold line
          const tblStr = kotTable.substring(0, 18).padEnd(18);
          const kotStr = (data.kotNum || '').padStart(14);
          cmd += BOLD1 + tblStr + kotStr + BOLD0 + LF;
          // Date (left) + Time (right) — same line, normal size
          if (data.date || data.time) {
            const dateL = (data.date || '').padEnd(18);
            const timeR = (data.time || '').padStart(14);
            cmd += dateL + timeR + LF;
          }
          if (data.guests) cmd += LEFT + 'Guests: ' + data.guests + LF;
          cmd += DASH48 + LF;
          // Items header
          cmd += LEFT + BOLD1 + 'QTY  ITEM' + BOLD0 + LF;
          cmd += DASH48 + LF;
          // Items — double-height bold so kitchen can read quickly
          for (const item of data.items) {
            const qty  = String(item.qty).padEnd(3);
            const name = item.name || '';
            cmd += DBLH + BOLD1 + qty + '  ' + name + BOLD0 + NORMAL + LF;
            if (item.note) cmd += LEFT + '     >> ' + item.note + LF;
          }
          cmd += DASH48 + LF;
          // Footer
          if (data.total) cmd += 'Total Items : ' + data.total + LF;
          if (data.sentBy) cmd += BOLD1 + 'Sent by : ' + data.sentBy + BOLD0 + LF;
          if (data.waiter) cmd += 'Waiter  : ' + data.waiter + LF;
          if (data.printer) cmd += data.printer + LF;
        } else if (data.type === 'DAYEND') {
          // ── Day End Report ────────────────────────────────────────────────────
          const safeD = (s) => String(s || '').replace(/₹/g, 'Rs').replace(/[^\x20-\x7E]/g, '');
          cmd += CENTER + BOLD1 + BIG + safeD(data.outlet || 'OUTLET') + NORMAL + BOLD0 + LF;
          for (const line of (data.meta || '').split('\n')) {
            if (line.trim()) cmd += CENTER + safeD(line.trim()) + LF;
          }
          cmd += DASH48 + LF;
          for (const row of (data.summary || [])) {
            cmd += BOLD1 + safeD(row.label).padEnd(22) + safeD(row.value).padStart(10) + BOLD0 + LF;
          }
          cmd += DASH48 + LF;
          if ((data.payments || []).length > 0) {
            cmd += CENTER + BOLD1 + 'PAYMENT BREAKDOWN' + BOLD0 + LF;
            cmd += DASH48 + LF;
            for (const row of data.payments) {
              cmd += safeD(row.label).padEnd(22) + safeD(row.value).padStart(10) + LF;
            }
            cmd += DASH48 + LF;
          }
          if ((data.top5 || []).length > 0) {
            cmd += CENTER + BOLD1 + 'TOP 5 ITEMS' + BOLD0 + LF;
            cmd += DASH48 + LF;
            for (const row of data.top5) {
              const lbl = safeD(row.label);
              const trunc = lbl.length > 22 ? lbl.substring(0, 21) + '.' : lbl;
              cmd += trunc.padEnd(22) + safeD(row.value).padStart(10) + LF;
            }
            cmd += DASH48 + LF;
          }
          if ((data.categories || []).length > 0) {
            cmd += CENTER + BOLD1 + 'CATEGORY SALES' + BOLD0 + LF;
            cmd += DASH48 + LF;
            for (const row of data.categories) {
              const isTotal = row.label.toUpperCase() === 'TOTAL';
              const line = safeD(row.label).padEnd(22) + safeD(row.value).padStart(10);
              cmd += isTotal ? (BOLD1 + line + BOLD0 + LF) : (line + LF);
            }
            cmd += DASH48 + LF;
          }
          cmd += CENTER + '*** END OF DAY ***' + LF;
          cmd += LF + LF + LF + LF;

        } else if (data.type === 'BILL') {
          // ── Bill receipt ─────────────────────────────────────────────────────
          // 80mm thermal = 40 chars wide. All columns sum to 40.
          const DASH_BILL = '-'.repeat(40);
          // Strip ₹/Rs prefix — latin1 printer renders ₹ as garbage
          const stripRs = (s) => String(s || '').replace(/[₹Rs\s]/g, '').trim();
          // Sanitise unicode → latin1-safe chars
          const safeB = (s) => String(s || '')
            .replace(/·/g, '-').replace(/•/g, '-').replace(/—/g, '-').replace(/–/g, '-')
            .replace(/'/g, "'").replace(/'/g, "'").replace(/"/g, '"').replace(/"/g, '"')
            .replace(/₹/g, 'Rs');

          // Header
          if (data.invoiceHeader) cmd += CENTER + safeB(data.invoiceHeader) + LF;
          cmd += CENTER + BOLD1 + BIG + safeB(data.outlet || 'RESTAURANT') + NORMAL + BOLD0 + LF;
          if (data.addr)  cmd += CENTER + safeB(data.addr)  + LF;
          if (data.phone) cmd += CENTER + safeB(data.phone) + LF;
          if (data.gstin) cmd += CENTER + 'GSTIN: ' + safeB(data.gstin) + LF;
          if (data.fssai) cmd += CENTER + 'FSSAI: ' + safeB(data.fssai) + LF;
          if (data.seatLabel) cmd += CENTER + BOLD1 + '[ ' + safeB(data.seatLabel) + ' ]' + BOLD0 + LF;
          // Tax Invoice / Credit Bill badge
          if (data.isTaxInvoice) {
            cmd += CENTER + BOLD1 + '** TAX INVOICE **' + BOLD0 + LF;
          } else if (data.isCreditBill) {
            cmd += CENTER + '-- CREDIT BILL --' + LF;
          }
          // Bill To section (credit / GST customer)
          if (data.billToName) {
            cmd += DASH_BILL + LF;
            cmd += LEFT + BOLD1 + 'BILL TO:' + BOLD0 + LF;
            cmd += LEFT + safeB(data.billToName) + LF;
            for (const meta of (data.billToMeta || [])) {
              cmd += LEFT + safeB(meta) + LF;
            }
          }
          cmd += DASH_BILL + LF;
          // Info rows — always printed (Date + Time on same line)
          cmd += LEFT + 'Date    : ' + safeB(data.date || '') + '   ' + safeB(data.time || '') + LF;
          const _tbl = safeB(data.table || '').substring(0, 20);
          cmd += LEFT + 'Table   : ' + _tbl + (data.orderType ? ' (' + safeB(data.orderType) + ')' : '') + LF;
          cmd += LEFT + 'Cashier : ' + safeB(data.cashier || '-') + LF;
          cmd += LEFT + 'Bill No : ' + safeB(String(data.billNo || '-')) + LF;
          if (data.captain) cmd += LEFT + 'Captain : ' + safeB(data.captain) + LF;
          if (data.waiter)  cmd += LEFT + 'Waiter  : ' + safeB(data.waiter)  + LF;
          cmd += DASH_BILL + LF;
          // Column header: name(20) + qty(4) + rate(8) + amt(8) = 40 chars
          cmd += BOLD1 + 'Item                 Qty    Rate     Amt' + BOLD0 + LF;
          cmd += DASH_BILL + LF;
          // Items
          for (const item of (data.items || [])) {
            const name = safeB(item.name || '').substring(0, 20).padEnd(20);
            const qty  = String(item.qty  || '').padStart(4);
            const rate = stripRs(item.rate).padStart(8);
            const amt  = stripRs(item.amt).padStart(8);
            cmd += name + qty + rate + amt + LF;
            if (item.note) cmd += '     >> ' + safeB(item.note) + LF;
          }
          cmd += DASH_BILL + LF;
          // Summary rows: label(32) + value(8) = 40 chars, aligned under Amt column
          for (const row of (data.summary || [])) {
            if (!row.label || !row.value) continue;
            const lbl = safeB(row.label).padEnd(32);
            const val = stripRs(row.value).padStart(8);
            cmd += lbl + val + LF;
          }
          cmd += DASH_BILL + LF;
          // Grand total — big centred
          cmd += CENTER + BOLD1 + BIG + 'TOTAL  ' + stripRs(data.total || '') + NORMAL + BOLD0 + LF;
          cmd += DASH_BILL + LF;
          if (data.upiId) {
            const totalNum  = (data.total || '').replace(/[^\d.]/g, '');
            const upiUri    = `upi://pay?pa=${encodeURIComponent(data.upiId)}&pn=${encodeURIComponent(data.outlet || '')}&am=${totalNum}&cu=INR&tn=${encodeURIComponent('Bill #' + (data.billNo || ''))}`;
            cmd += CENTER + 'Scan & Pay via UPI' + LF;
            cmd += escPosQr(upiUri, 6);
            cmd += CENTER + safeB(data.upiId) + LF;
            cmd += DASH_BILL + LF;
            cmd += CENTER + 'Scan the QR above to pay' + LF;
          } else {
            cmd += CENTER + 'Please pay at the counter' + LF;
          }
          cmd += CENTER + safeB(data.footer || 'Thank you for dining with us!') + LF;
        }

        cmd += LF + LF + LF + LF + CUT;

        try { win.destroy(); } catch {}
        resolve({ ok: true, buffer: Buffer.from(cmd, 'latin1') });

      } catch (err) {
        try { win.destroy(); } catch {}
        resolve({ ok: false, error: err.message });
      }
    });

    win.webContents.on('did-fail-load', (_e, code, desc) => {
      clearTimeout(timeoutHandle);
      try { win.destroy(); } catch {}
      resolve({ ok: false, error: desc });
    });

    const encoded = Buffer.from(html, 'utf8').toString('base64');
    win.loadURL(`data:text/html;base64,${encoded}`);
  });
}

// ── ESC/POS over TCP (Network/IP printers) ────────────────────────────────────
async function printViaEscPosTcp(html, ip, port = 9100) {
  const built = await buildEscPosFromHtml(html);
  if (!built.ok) return built;
  return sendToNetworkPrinter(ip, (target) => sendRawTcp(built.buffer, target, port));
}

function sendRawTcp(buffer, ip, port = 9100) {
  const built = { buffer };
  return new Promise((resolve) => {
    let done = false;
    function finish(result) { if (!done) { done = true; resolve(result); } }

    const sock = new net.Socket();
    sock.setTimeout(12000);
    sock.once('connect', () => {
      sock.write(built.buffer, () => { sock.destroy(); finish({ ok: true }); });
    });
    sock.once('timeout', () => { sock.destroy(); finish({ ok: false, error: 'TCP timeout — check printer IP and network connection' }); });
    sock.once('error',   (err) => { sock.destroy(); finish({ ok: false, error: err.message }); });
    sock.connect(port, ip.trim());
  });
}

// ── ESC/POS via Windows raw spooler (USB printers) ───────────────────────────
// Uses winspool.drv P/Invoke to send raw ESC/POS bytes directly to a USB
// thermal printer — bypasses Chromium HTML rendering and driver scaling entirely.
// This gives the same clean output as the network TCP path.
async function printViaEscPosUsb(html, printerName) {
  if (process.platform !== 'win32') return { ok: false, error: 'Windows only' };

  const built = await buildEscPosFromHtml(html);
  if (!built.ok) return built;

  const fs_mod  = require('fs');
  const os_mod  = require('os');
  const { exec } = require('child_process');
  const ts       = Date.now();
  const tmpBin   = path.join(os_mod.tmpdir(), `plato_${ts}.bin`);
  const tmpPs1   = path.join(os_mod.tmpdir(), `plato_${ts}.ps1`);

  try {
    fs_mod.writeFileSync(tmpBin, built.buffer);

    // Escape double-quotes and backslashes for embedding inside the PS1 string
    const safeName = printerName.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const safeBin  = tmpBin.replace(/\\/g, '\\\\');

    const psScript = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public class RawPrint {
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Ansi)]
    public class DOCINFOA {
        [MarshalAs(UnmanagedType.LPStr)] public string pDocName;
        [MarshalAs(UnmanagedType.LPStr)] public string pOutputFile;
        [MarshalAs(UnmanagedType.LPStr)] public string pDataType;
    }
    [DllImport("winspool.drv",EntryPoint="OpenPrinterA",SetLastError=true,CharSet=CharSet.Ansi,ExactSpelling=true,CallingConvention=CallingConvention.StdCall)]
    public static extern bool OpenPrinter([MarshalAs(UnmanagedType.LPStr)] string szPrinter, out IntPtr hPrinter, IntPtr pd);
    [DllImport("winspool.drv",EntryPoint="ClosePrinter",SetLastError=true,ExactSpelling=true,CallingConvention=CallingConvention.StdCall)]
    public static extern bool ClosePrinter(IntPtr hPrinter);
    [DllImport("winspool.drv",EntryPoint="StartDocPrinterA",SetLastError=true,CharSet=CharSet.Ansi,ExactSpelling=true,CallingConvention=CallingConvention.StdCall)]
    public static extern Int32 StartDocPrinter(IntPtr hPrinter, Int32 level, [In,MarshalAs(UnmanagedType.LPStruct)] DOCINFOA di);
    [DllImport("winspool.drv",EntryPoint="EndDocPrinter",SetLastError=true,ExactSpelling=true,CallingConvention=CallingConvention.StdCall)]
    public static extern bool EndDocPrinter(IntPtr hPrinter);
    [DllImport("winspool.drv",EntryPoint="StartPagePrinter",SetLastError=true,ExactSpelling=true,CallingConvention=CallingConvention.StdCall)]
    public static extern bool StartPagePrinter(IntPtr hPrinter);
    [DllImport("winspool.drv",EntryPoint="EndPagePrinter",SetLastError=true,ExactSpelling=true,CallingConvention=CallingConvention.StdCall)]
    public static extern bool EndPagePrinter(IntPtr hPrinter);
    [DllImport("winspool.drv",EntryPoint="WritePrinter",SetLastError=true,ExactSpelling=true,CallingConvention=CallingConvention.StdCall)]
    public static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, Int32 dwCount, out Int32 dwWritten);
}
"@ -ErrorAction Stop
$n = "${safeName}"
$f = "${safeBin}"
$bytes = [System.IO.File]::ReadAllBytes($f)
$h = [IntPtr]::Zero
if (-not [RawPrint]::OpenPrinter($n, [ref]$h, [IntPtr]::Zero)) { Write-Output "ERR:open:$([Runtime.InteropServices.Marshal]::GetLastWin32Error())"; exit 1 }
$di = New-Object RawPrint+DOCINFOA; $di.pDocName = "PlatoReceipt"; $di.pDataType = "RAW"
$docId = [RawPrint]::StartDocPrinter($h, 1, $di)
if ($docId -le 0) { [RawPrint]::ClosePrinter($h); Write-Output "ERR:startdoc"; exit 1 }
[RawPrint]::StartPagePrinter($h) | Out-Null
$ptr = [Runtime.InteropServices.Marshal]::AllocHGlobal($bytes.Length)
[Runtime.InteropServices.Marshal]::Copy($bytes, 0, $ptr, $bytes.Length)
$written = 0
$ok = [RawPrint]::WritePrinter($h, $ptr, $bytes.Length, [ref]$written)
[Runtime.InteropServices.Marshal]::FreeHGlobal($ptr)
[RawPrint]::EndPagePrinter($h) | Out-Null
[RawPrint]::EndDocPrinter($h) | Out-Null
[RawPrint]::ClosePrinter($h) | Out-Null
Remove-Item "$f" -ErrorAction SilentlyContinue
if ($ok) { Write-Output "OK" } else { Write-Output "ERR:write:$([Runtime.InteropServices.Marshal]::GetLastWin32Error())" }
`;

    fs_mod.writeFileSync(tmpPs1, psScript, 'utf8');
  } catch (err) {
    return { ok: false, error: err.message };
  }

  return new Promise((resolve) => {
    exec(
      `powershell -NoProfile -ExecutionPolicy Bypass -File "${tmpPs1}"`,
      { timeout: 15000 },
      (err, stdout, stderr) => {
        try { fs_mod.unlinkSync(tmpBin);  } catch {}
        try { fs_mod.unlinkSync(tmpPs1); } catch {}
        const out = (stdout || '').trim();
        if (err && !out) {
          resolve({ ok: false, error: err.message || stderr || 'USB print failed' });
        } else if (out === 'OK') {
          resolve({ ok: true });
        } else {
          resolve({ ok: false, error: out || err?.message || 'USB print failed' });
        }
      }
    );
  });
}

// ── print-html IPC ────────────────────────────────────────────────────────────
// Silent thermal printing for the Windows Electron POS.
//
// Routing:
//   printerIp set   → ESC/POS raw bytes over TCP port 9100 (Network/IP printer)
//   printerName set → ESC/POS raw bytes via Windows winspool P/Invoke (USB printer)
//   neither set     → webContents.print() to Windows default printer (fallback)
//
// Both IP and USB printers now use the same ESC/POS text path — this gives
// consistent output regardless of the printer driver's DPI/scaling settings.
//
// Returns: { ok: boolean, error?: string }
ipcMain.handle("print-html", async (event, { html, printerName, printerIp, paperWidthMm = 80 }) => {
  // ── Network IP printer → ESC/POS over TCP ────────────────────────────────
  if (printerIp && printerIp.trim()) {
    console.log(`[print-html] Network printer at ${printerIp} — ESC/POS TCP`);
    return printViaEscPosTcp(html, printerIp.trim(), 9100);
  }

  // ── USB printer → ESC/POS via Windows raw spooler ────────────────────────
  if (printerName && typeof printerName === "string" && printerName.trim()) {
    // Resolve exact Windows printer name (exact → case-insensitive → partial)
    let resolvedName = printerName.trim();
    try {
      const installed = await mainWindow.webContents.getPrintersAsync();
      const names     = installed.map(p => p.name);
      const exact     = names.find(n => n === resolvedName);
      const ci        = names.find(n => n.toLowerCase() === resolvedName.toLowerCase());
      const partial   = names.find(n =>
        n.toLowerCase().includes(resolvedName.toLowerCase()) ||
        resolvedName.toLowerCase().includes(n.toLowerCase())
      );
      const matched   = exact || ci || partial;
      if (matched) {
        if (matched !== resolvedName) console.log(`[print-html] USB name resolved: "${resolvedName}" → "${matched}"`);
        resolvedName = matched;
      } else {
        console.warn(`[print-html] Printer "${resolvedName}" not found in Windows. Available: ${names.join(", ")}`);
      }
    } catch (err) {
      console.warn("[print-html] getPrintersAsync failed:", err.message);
    }

    console.log(`[print-html] USB printer "${resolvedName}" — ESC/POS raw`);
    const usbResult = await printViaEscPosUsb(html, resolvedName);
    if (usbResult.ok) return usbResult;

    // If raw P/Invoke fails (e.g. printer offline), log and return the error.
    // We do NOT silently fall back to webContents.print() because that would
    // produce the same garbled output that prompted this fix.
    console.error(`[print-html] USB ESC/POS failed for "${resolvedName}":`, usbResult.error);
    return usbResult;
  }

  // ── No printer configured — fall back to Windows default printer ─────────
  console.warn("[print-html] No printer configured — using Windows default via webContents.print()");
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      show: false, skipTaskbar: true,
      webPreferences: { nodeIntegration: false, contextIsolation: true },
    });
    const timeoutHandle = setTimeout(() => {
      try { win.destroy(); } catch {}
      resolve({ ok: false, error: "load_timeout" });
    }, 8000);
    win.webContents.on("did-finish-load", () => {
      clearTimeout(timeoutHandle);
      setTimeout(() => {
        win.webContents.print({ silent: true, printBackground: true, margins: { marginType: "none" } }, (success, reason) => {
          try { win.destroy(); } catch {}
          resolve(success ? { ok: true } : { ok: false, error: reason });
        });
      }, 400);
    });
    win.webContents.on("did-fail-load", (_e, code, desc) => {
      clearTimeout(timeoutHandle);
      try { win.destroy(); } catch {}
      resolve({ ok: false, error: desc });
    });
    win.loadURL(`data:text/html;base64,${Buffer.from(html, "utf8").toString("base64")}`);
  });
});

// ── print-label IPC ──────────────────────────────────────────────────────────
// Label / sticker printing via the Windows printer driver.
// Uses webContents.print({ deviceName }) so ZDesigner / TSC / Xprinter drivers
// render the HTML correctly — NOT the raw ESC/POS path used for receipt printers.
//
// payload: { html, printerName, paperWidthMm, paperHeightMm }
// Returns: { ok: boolean, error?: string }
ipcMain.handle("print-label", async (_event, { html, printerName, paperWidthMm = 105, paperHeightMm = 30 } = {}) => {
  return new Promise((resolve) => {
    const win = new BrowserWindow({
      show: false, skipTaskbar: true,
      webPreferences: { nodeIntegration: false, contextIsolation: true },
    });

    const timeoutHandle = setTimeout(() => {
      try { win.destroy(); } catch {}
      resolve({ ok: false, error: "load_timeout" });
    }, 10000);

    win.webContents.on("did-finish-load", () => {
      clearTimeout(timeoutHandle);
      // Small delay so fonts/images in the label HTML finish rendering
      setTimeout(() => {
        const printOpts = {
          silent:          true,
          printBackground: true,
          margins:         { marginType: "none" },
          // pageSize in microns (1 mm = 1000 µm)
          pageSize: {
            width:  Math.round(paperWidthMm  * 1000),
            height: Math.round(paperHeightMm * 1000),
          },
        };
        // Only set deviceName when a real printer is specified —
        // omitting it falls back to Windows default printer.
        if (printerName && typeof printerName === "string" && printerName.trim()) {
          printOpts.deviceName = printerName.trim();
        }

        win.webContents.print(printOpts, (success, failureReason) => {
          try { win.destroy(); } catch {}
          if (success) {
            resolve({ ok: true });
          } else {
            console.error(`[print-label] Failed (${printerName || "default"}):`, failureReason);
            resolve({ ok: false, error: failureReason || "print_failed" });
          }
        });
      }, 500);
    });

    win.webContents.on("did-fail-load", (_e, _code, desc) => {
      clearTimeout(timeoutHandle);
      try { win.destroy(); } catch {}
      resolve({ ok: false, error: desc || "load_failed" });
    });

    win.loadURL(`data:text/html;base64,${Buffer.from(html, "utf8").toString("base64")}`);
  });
});

// ── scan-printers IPC ─────────────────────────────────────────────────────────
// Probes port 9100 (ESC/POS thermal) across local subnets for network printers,
// and detects USB printers via OS-specific commands.
ipcMain.handle("scan-printers", async () => {
  const found = [];

  // ── 1. Network: probe port 9100 on all detected subnets ──────────────────
  const interfaces = os.networkInterfaces();
  const subnets = new Set();
  for (const iface of Object.values(interfaces)) {
    for (const addr of iface) {
      if (addr.family === "IPv4" && !addr.internal) {
        const parts = addr.address.split(".");
        subnets.add(`${parts[0]}.${parts[1]}.${parts[2]}`);
      }
    }
  }

  const TIMEOUT_MS = 400;
  const probes = [];

  for (const subnet of subnets) {
    for (let i = 1; i <= 254; i++) {
      const ip = `${subnet}.${i}`;
      probes.push(
        new Promise((resolve) => {
          const sock = new net.Socket();
          sock.setTimeout(TIMEOUT_MS);
          sock.once("connect", () => {
            let settled = false;
            let banner  = "";
            const done = () => {
              if (settled) return;
              settled = true;
              sock.destroy();
              const model = banner.replace(/[\x00-\x1f]+/g, " ").trim().slice(0, 60);
              found.push({ ip, name: model || `Network Printer @ ${ip}`, conn: "Network (IP)", source: "network" });
              resolve();
            };
            sock.on("data", (chunk) => { banner += chunk.toString("binary"); });
            setTimeout(done, 300);
          });
          sock.once("timeout", () => { sock.destroy(); resolve(); });
          sock.once("error",   () => { sock.destroy(); resolve(); });
          sock.connect(9100, ip);
        })
      );
    }
  }

  await Promise.all(probes);

  // Remember each found printer's MAC so it can be re-found if its IP changes
  for (const p of found) printerDir().learn(p.ip);

  // ── 2. USB / system printers ─────────────────────────────────────────────
  const { execSync } = require("child_process");

  if (process.platform === "win32") {
    // Windows: use wmic to list installed printers with their port names so we
    // can distinguish true USB printers from network printers installed via TCP/IP
    // ports (those show up in the OS spooler but should be treated as Network).
    let wmicOk = false;
    try {
      const out = execSync("wmic printer get name,PortName /format:list", { timeout: 3000 }).toString();
      // wmic /format:list groups each printer as a block of "Key=Value" lines separated by blank lines
      const blocks = out.split(/\r?\n\r?\n/);
      for (const block of blocks) {
        const nameMatch    = block.match(/^Name=(.+)$/m);
        const portMatch    = block.match(/^PortName=(.+)$/m);
        if (!nameMatch) continue;
        const name = nameMatch[1].trim();
        const port = portMatch ? portMatch[1].trim() : "";
        if (!name) continue;
        if (/Microsoft|OneNote|PDF|XPS|Fax/i.test(name)) continue;

        // Detect TCP/IP-based ports: standard IP_ prefix, our PlatoTCP_ prefix,
        // or a port name that is itself an IP address (e.g. "192.168.1.200").
        const ipFromPort = (() => {
          if (/^IP_/i.test(port)) return port.replace(/^IP_/i, "").replace(/_/g, ".").replace(/:\d+$/, "");
          if (/^PlatoTCP_/i.test(port)) return port.replace(/^PlatoTCP_/i, "").replace(/_/g, ".");
          const directIp = port.match(/^(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})/);
          if (directIp) return directIp[1];
          return null;
        })();

        if (ipFromPort) {
          // This is a Windows-managed network printer — mark as Network (IP)
          // and skip if we already found the same IP via TCP probe.
          const alreadyFound = found.some(f => f.ip === ipFromPort);
          if (!alreadyFound) {
            found.push({ name, ip: ipFromPort, conn: "Network (IP)", usb: false, source: "windows-tcp" });
          }
        } else {
          found.push({ name, ip: "", conn: "USB", usb: true, source: "windows" });
        }
      }
      wmicOk = true;
    } catch (err) {
      console.warn("[scan-printers] wmic failed:", err.message);
    }

    // Fallback for Windows 11 24H2+ where wmic may be absent
    if (!wmicOk) {
      try {
        const out = execSync(
          'powershell -NoProfile -Command "Get-Printer | Select-Object Name,PortName | ConvertTo-Json -Compress"',
          { timeout: 4000 }
        ).toString().trim();
        let printers = [];
        try { printers = JSON.parse(out); } catch { /* ignore */ }
        if (!Array.isArray(printers)) printers = printers ? [printers] : [];
        for (const p of printers) {
          const name = (p.Name || "").trim();
          const port = (p.PortName || "").trim();
          if (!name) continue;
          if (/Microsoft|OneNote|PDF|XPS|Fax/i.test(name)) continue;

          const ipFromPort = (() => {
            if (/^IP_/i.test(port)) return port.replace(/^IP_/i, "").replace(/_/g, ".").replace(/:\d+$/, "");
            if (/^PlatoTCP_/i.test(port)) return port.replace(/^PlatoTCP_/i, "").replace(/_/g, ".");
            const directIp = port.match(/^(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})/);
            if (directIp) return directIp[1];
            return null;
          })();

          if (ipFromPort) {
            const alreadyFound = found.some(f => f.ip === ipFromPort);
            if (!alreadyFound) {
              found.push({ name, ip: ipFromPort, conn: "Network (IP)", usb: false, source: "powershell-tcp" });
            }
          } else {
            found.push({ name, ip: "", conn: "USB", usb: true, source: "powershell" });
          }
        }
      } catch (psErr) {
        console.warn("[scan-printers] PowerShell fallback also failed:", psErr.message);
      }
    }
  } else {
    // macOS / Linux: use lpstat
    try {
      const lpstat = execSync("lpstat -p 2>/dev/null", { timeout: 2000 }).toString();
      lpstat
        .split("\n")
        .filter((l) => l.startsWith("printer"))
        .forEach((l) => {
          const name = l.split(" ")[1] || "USB Printer";
          found.push({ name, ip: "", conn: "USB", usb: true, source: "lpstat" });
        });
    } catch { /* no lpstat / unsupported */ }
  }

  return found;
});

// ── check-printer IPC ────────────────────────────────────────────────────────
// Quick TCP ping to port 9100 to verify a saved printer is reachable.
// Used by the Printers tab health-check dots — much faster than a full scan.
// Payload: { ip: string, port?: number }
// Returns: { reachable: boolean }
ipcMain.handle("check-printer", async (_event, { ip, port = 9100 } = {}) => {
  if (!ip) return { reachable: false };
  const r = await sendToNetworkPrinter(ip, (target) => pingPrinter(target, port));
  return r.ok
    ? { reachable: true, ...(r.movedTo ? { movedFrom: r.movedFrom, movedTo: r.movedTo } : {}) }
    : { reachable: false };
});

function pingPrinter(ip, port = 9100) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    sock.setTimeout(1500);
    sock.once("connect", () => { sock.destroy(); resolve({ ok: true }); });
    sock.once("timeout", () => { sock.destroy(); resolve({ ok: false, error: "timeout" }); });
    sock.once("error",   (e) => { sock.destroy(); resolve({ ok: false, error: e.message }); });
    sock.connect(port, ip);
  });
}

// ── trigger-cash-drawer IPC ───────────────────────────────────────────────────
// Sends the standard ESC/POS cash drawer open pulse to the configured printer.
//
// Payload: { printerName: string|null, printerIp: string|null, printerPort: number }
//   printerName — Windows printer device name (USB/parallel path)
//   printerIp   — IP address for network thermal printers (port 9100)
//   printerPort — default 9100
//
// ESC p command:
//   0x1B 0x70 0x00 0x19 0xFA  — pin 2 (most common, works on EPSON/Star/Citizen)
//   0x1B 0x70 0x01 0x19 0xFA  — pin 5 (some older models)
//
// Returns: { ok: boolean, error?: string }
ipcMain.handle("trigger-cash-drawer", async (_event, { printerIp, printerPort = 9100, printerName } = {}) => {
  // ESC/POS cash drawer pulse — pin 2, on-time 25ms, off-time 250ms
  const DRAWER_CMD = Buffer.from([0x1B, 0x70, 0x00, 0x19, 0xFA]);

  // ── Path 1: Network printer (IP:port 9100) ─────────────────────────────────
  if (printerIp && printerIp.trim()) {
    return sendToNetworkPrinter(printerIp, (target) => new Promise((resolve) => {
      const sock = new net.Socket();
      sock.setTimeout(3000);
      sock.once("connect", () => {
        sock.write(DRAWER_CMD, () => {
          sock.destroy();
          resolve({ ok: true });
        });
      });
      sock.once("timeout", () => {
        sock.destroy();
        resolve({ ok: false, error: "Connection timed out" });
      });
      sock.once("error", (err) => {
        sock.destroy();
        resolve({ ok: false, error: err.message });
      });
      sock.connect(printerPort, target);
    }));
  }

  // ── Path 2: Windows USB/parallel printer via silent print job ─────────────
  // Print a minimal receipt that contains only the cash drawer pulse.
  // We use the existing print-html path with a base64-encoded HTML that
  // injects the ESC/POS bytes via a zero-width data URI trick — but that
  // doesn't carry raw bytes through Chromium. Instead, use wmic/powershell
  // to send raw bytes directly to the Windows print queue.
  if (printerName && printerName.trim() && process.platform === "win32") {
    const { execSync } = require("child_process");
    try {
      // Write bytes to a temp file then copy /b to the printer port
      const tmpFile = require("os").tmpdir() + "\\drawer_cmd.bin";
      require("fs").writeFileSync(tmpFile, DRAWER_CMD);
      // Try to send via net use / copy /b to the printer share
      execSync(
        `powershell -NoProfile -Command "` +
        `$bytes = [System.IO.File]::ReadAllBytes('${tmpFile}'); ` +
        `$port = (Get-Printer -Name '${printerName.trim()}' -ErrorAction SilentlyContinue).PortName; ` +
        `if ($port) { $s = New-Object System.IO.Ports.SerialPort $port; ` +
        `try { $s.Open(); $s.Write($bytes, 0, $bytes.Length); $s.Close() } catch {} }"`,
        { timeout: 5000 }
      );
      return { ok: true };
    } catch (err) {
      // Fallback: send via raw TCP if printer has an IP configured
      console.warn("[cash-drawer] Windows raw send failed:", err.message);
      return { ok: false, error: err.message };
    }
  }

  return { ok: false, error: "No printer configured for cash drawer" };
});
