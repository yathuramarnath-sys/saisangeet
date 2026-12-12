const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("electronAPI", {
  // Detect Electron in renderer
  isElectron: true,

  // ── Printer scan ─────────────────────────────────────────────────────────
  // Probes port 9100 across local subnets + reads USB printers from OS.
  // Returns: Array<{ name, ip, conn, usb?, source }>
  scanPrinters: () => ipcRenderer.invoke("scan-printers"),
  checkPrinter: (payload) => ipcRenderer.invoke("check-printer", payload),

  // ── System printer list ───────────────────────────────────────────────────
  // Returns the printers installed in Windows (Devices and Printers).
  // Each entry: { name: string, isDefault: boolean, status: number }
  // Used by Settings → Printers to let staff pick the exact Windows printer name.
  getPrinters: () => ipcRenderer.invoke("get-printers"),

  // ── Silent HTML printing ──────────────────────────────────────────────────
  // Main production print path for the Windows Electron POS.
  // Renders the given HTML in a hidden BrowserWindow and sends it to the
  // specified Windows printer without showing a print dialog.
  //
  // payload: {
  //   html:         string   — full HTML document
  //   printerName:  string   — exact Windows printer name; null → system default
  //   paperWidthMm: number   — 80 or 58 (informational; @page size is in the HTML)
  // }
  // Returns: Promise<{ ok: boolean, error?: string }>
  printHTML: (payload) => ipcRenderer.invoke("print-html", payload),

  // ── Label / sticker printing via Windows driver ───────────────────────────
  // Uses webContents.print({ deviceName }) so the Windows printer driver
  // (e.g. ZDesigner for Zebra ZD230) renders the HTML — NOT the ESC/POS path.
  // This is correct for ZPL label printers and any non-thermal receipt printer.
  //
  // payload: {
  //   html:           string  — full HTML document
  //   printerName:    string  — exact Windows printer name; null → OS print dialog
  //   paperWidthMm:   number  — page width  (e.g. 105 for 35×30 × 3/row)
  //   paperHeightMm:  number  — page height (e.g. 30)
  // }
  // Returns: Promise<{ ok: boolean, error?: string }>
  printLabel: (payload) => ipcRenderer.invoke("print-label", payload),

  // ── Auto-install network printer in Windows ───────────────────────────────
  // Creates a TCP/IP port + installs a Windows printer automatically so staff
  // don't need to manually set up network printers.
  //
  // payload: { ip: string, port?: number, displayName?: string }
  // Returns: Promise<{ ok: boolean, printerName?: string, error?: string }>
  autoInstallPrinter: (payload) => ipcRenderer.invoke("auto-install-printer", payload),

  // ── Cash drawer trigger ───────────────────────────────────────────────────
  // Sends ESC/POS cash drawer open pulse to the configured printer.
  // Works via network IP (TCP port 9100) or Windows USB printer queue.
  //
  // payload: {
  //   printerIp:   string|null  — IP address of network printer
  //   printerPort: number       — default 9100
  //   printerName: string|null  — Windows printer device name (USB path)
  // }
  // Returns: Promise<{ ok: boolean, error?: string }>
  triggerCashDrawer: (payload) => ipcRenderer.invoke("trigger-cash-drawer", payload),

  // ── Auto-updater ─────────────────────────────────────────────────────────────
  // Each on* returns a cleanup function — call it from useEffect cleanup to
  // prevent listener accumulation on hot-reload / Strict Mode double-invoke.
  onUpdateAvailable: (cb) => {
    const handler = (_e, info) => cb(info);
    ipcRenderer.on("update:available", handler);
    return () => ipcRenderer.removeListener("update:available", handler);
  },
  onUpdateProgress: (cb) => {
    const handler = (_e, info) => cb(info);
    ipcRenderer.on("update:progress", handler);
    return () => ipcRenderer.removeListener("update:progress", handler);
  },
  onUpdateReady: (cb) => {
    const handler = (_e, info) => cb(info);
    ipcRenderer.on("update:ready", handler);
    return () => ipcRenderer.removeListener("update:ready", handler);
  },
  // Quit and install the downloaded update immediately
  installUpdate: () => ipcRenderer.send("update:install-now"),

  // ── Device fingerprint ────────────────────────────────────────────────────
  // Returns a stable device ID stored in userData — survives app reinstalls.
  getDeviceFingerprint: () => ipcRenderer.invoke("get-device-fingerprint"),

  // ── Local network server ──────────────────────────────────────────────────
  // Returns { ip, port, url } of the local socket server running in main process.
  // Displayed in POS Settings so the owner can configure Captain/KDS tablets.
  getLocalServerInfo: () => ipcRenderer.invoke("get-local-server-info"),

  // Push current order state to main process local store (keeps tablets in sync)
  pushOrdersToLocal: (orders) => ipcRenderer.send("local:push-orders", orders),

  // Reliably clear a settled table from localOrderStore via IPC (no socket needed).
  clearTableFromLocal: (tableId) => ipcRenderer.send("local:clear-table", tableId),

  // Seed menu/staff/tables/outlet + auth token into local SQLite so Captain/KDS
  // can fetch from port 4001 instead of Railway (works with zero internet).
  seedLocalConfig: (config) => ipcRenderer.send("local:seed-config", config),

  // ── Printer moved (DHCP gave a network printer a new IP; POS found it) ──
  // cb({ oldIp, newIp }). Returns a cleanup function.
  onPrinterMoved: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on("printer:moved", handler);
    return () => ipcRenderer.removeListener("printer:moved", handler);
  },

  // ── Weighing scale (serial) ───────────────────────────────────────────────
  // Tells main which serial port navigator.serial.requestPort() should return.
  // mode "list" → no port chosen; read the ports with scaleLastPortList().
  scaleSetPortMode:  (payload) => ipcRenderer.invoke("scale:set-port-mode", payload),
  scaleLastPortList: ()        => ipcRenderer.invoke("scale:last-port-list"),

  // Captain → POS print delegation: POS calls this when Captain sends /print-kot.
  // Returns a cleanup function — call from useEffect cleanup to prevent listener leaks.
  onPrintKot: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on("do:print-kot", handler);
    return () => ipcRenderer.removeListener("do:print-kot", handler);
  },

  // Captain → POS bill print delegation: POS calls this when Captain sends /print-bill.
  onPrintBill: (cb) => {
    const handler = (_e, data) => cb(data);
    ipcRenderer.on("do:print-bill", handler);
    return () => ipcRenderer.removeListener("do:print-bill", handler);
  },
});
