/**
 * Plato hardware catalog — the single list of hardware we recommend/certify.
 * Used by dinexpos.in/hardware and the homepage hardware block.
 * (POS Settings can import the same list later so customers pick from it.)
 *
 * status:
 *   "certified"   → tested end-to-end with Plato on real hardware. Only set
 *                   this after the test checklist passes (see handover doc).
 *   "recommended" → uses the standard connection Plato supports; certification
 *                   test pending.
 *
 * No prices here on purpose — prices change; customers ask us for a quote.
 */

export const CATEGORIES = [
  {
    id: "receipt",
    name: "Receipt & KOT printers",
    short: "Printers",
    blurb: "80 mm thermal printers for bills and kitchen tickets. Plato finds them on your network and prints without any driver.",
    spec: [
      "Thermal, ESC/POS commands (almost all receipt printers)",
      "Buy the LAN (Ethernet) version for billing counters and kitchens",
      "Auto-cutter, 80 mm paper (58 mm for small counters)",
      "Cash drawer port (RJ11) if you need a cash drawer",
    ],
  },
  {
    id: "label",
    name: "Barcode label printers",
    short: "Label printers",
    blurb: "Print barcode / QR stickers with price, packed and expiry dates — for bakery, sweets and packaged items.",
    spec: [
      "Thermal label printer, 2–4 inch width",
      "Labels 35×30 mm or 50×30 mm",
      "USB connection with Windows driver",
    ],
  },
  {
    id: "scanner",
    name: "Barcode scanners",
    short: "Scanners",
    blurb: "Scan item barcodes and weighing-scale stickers straight into the bill. No software to install.",
    spec: [
      "USB or Bluetooth, keyboard (HID) mode",
      "Sends Enter after each scan (factory default on most)",
      "Reads EAN-13 and Code 128 (all scanners do)",
    ],
  },
  {
    id: "scale-label",
    name: "Weighing scales — sticker printing",
    short: "Sticker scales",
    blurb: "For supermarkets and sweet counters: staff weigh the item, the scale prints a barcode sticker, the cashier scans it.",
    spec: [
      "Label-printing scale (prints a barcode sticker)",
      "EAN-13 barcode: flag 02 + 5-digit PLU + 5-digit weight in grams",
      "Stores at least 500 PLUs with price per KG",
      "Legal Metrology stamped",
    ],
  },
  {
    id: "scale-live",
    name: "Weighing scales — connected to POS",
    short: "Counter scales",
    blurb: "For small shops: put the item on the scale, tap it on the POS — the weight comes in live and the amount is calculated.",
    spec: [
      "RS-232 output (or USB-to-serial cable)",
      "Sends weight continuously or on request",
      "Works with the Plato desktop POS (Windows)",
      "Legal Metrology stamped",
    ],
  },
  {
    id: "terminal",
    name: "Touch POS terminals",
    short: "Touch POS",
    blurb: "The counter computer that runs Plato POS. Any Windows touch all-in-one that meets this spec works.",
    spec: [
      "Windows 10/11, 15\" or larger touch screen",
      "4 GB RAM or more, SSD storage",
      "LAN port + 4 USB ports",
      "1 serial (RS-232) port if you will connect a weighing scale",
    ],
  },
  {
    id: "drawer",
    name: "Cash drawers",
    short: "Cash drawers",
    blurb: "Opens automatically when a cash bill is printed. Plugs into the receipt printer.",
    spec: [
      "RJ11 cable to the receipt printer's drawer port",
      "24 V printer-driven drawer (standard)",
    ],
  },
];

export const HARDWARE = [
  // ── Receipt & KOT printers ────────────────────────────────────────────────
  {
    id: "epson-tm-t82", category: "receipt", brand: "Epson", model: "TM-T82",
    status: "recommended", connection: ["LAN", "USB"], paper: "80 mm",
    worksWith: ["Desktop POS", "Tablet POS", "Captain"],
    features: ["Found automatically on your network", "Re-found automatically if its IP changes", "Cash drawer port"],
  },
  {
    id: "epson-tm-t88", category: "receipt", brand: "Epson", model: "TM-T88",
    status: "recommended", connection: ["LAN", "USB"], paper: "80 mm",
    worksWith: ["Desktop POS", "Tablet POS", "Captain"],
    features: ["Found automatically on your network", "Re-found automatically if its IP changes", "Cash drawer port"],
  },
  {
    id: "tvs-rp3160-gold", category: "receipt", brand: "TVS", model: "RP 3160 Gold",
    status: "recommended", connection: ["LAN", "USB"], paper: "80 mm",
    worksWith: ["Desktop POS", "Tablet POS", "Captain"],
    features: ["Made in India, wide service network", "Re-found automatically if its IP changes", "Cash drawer port"],
  },
  {
    id: "bixolon-srp-350", category: "receipt", brand: "Bixolon", model: "SRP-350",
    status: "recommended", connection: ["LAN", "USB"], paper: "80 mm",
    worksWith: ["Desktop POS", "Tablet POS", "Captain"],
    features: ["Found automatically on your network", "Re-found automatically if its IP changes"],
  },
  {
    id: "tvs-rp45-shoppe", category: "receipt", brand: "TVS", model: "RP 45 Shoppe",
    status: "recommended", connection: ["USB"], paper: "58 mm",
    worksWith: ["Desktop POS"],
    features: ["Compact 58 mm — small counters", "Prints through the Windows driver"],
  },

  // ── Barcode label printers ────────────────────────────────────────────────
  {
    id: "zebra-zd230", category: "label", brand: "Zebra", model: "ZD230",
    status: "recommended", connection: ["USB"], paper: "Up to 4 inch labels",
    worksWith: ["Desktop POS"],
    features: ["Code 128 or QR stickers", "35×30 / 50×30 mm labels", "Batch print many items at once"],
  },
  {
    id: "tsc-te244", category: "label", brand: "TSC", model: "TE244",
    status: "recommended", connection: ["USB"], paper: "Up to 4 inch labels",
    worksWith: ["Desktop POS"],
    features: ["Code 128 or QR stickers", "35×30 / 50×30 mm labels", "Batch print many items at once"],
  },

  // ── Barcode scanners ──────────────────────────────────────────────────────
  {
    id: "honeywell-1250g", category: "scanner", brand: "Honeywell", model: "Voyager 1250g",
    status: "recommended", connection: ["USB"],
    worksWith: ["Desktop POS", "Tablet POS"],
    features: ["Plug in and scan — no setup", "Reads item barcodes and scale stickers"],
  },
  {
    id: "any-hid-scanner", category: "scanner", brand: "Any brand", model: "USB / Bluetooth scanner",
    status: "recommended", connection: ["USB", "Bluetooth"],
    worksWith: ["Desktop POS", "Tablet POS"],
    features: ["Keyboard (HID) mode with Enter suffix", "TVS, Zebra, Honeywell, Retsol and others"],
  },

  // ── Weighing scales — sticker ─────────────────────────────────────────────
  {
    id: "essae-si-810pr", category: "scale-label", brand: "Essae Teraoka", model: "SI-810PR",
    status: "recommended", connection: ["Sticker barcode"], capacity: "15 / 30 kg",
    worksWith: ["Desktop POS", "Tablet POS"],
    features: ["Indian brand, service across India", "Program items from Plato's Scale Sheet", "Each sticker becomes its own bill line"],
  },
  {
    id: "essae-sm-100ev", category: "scale-label", brand: "Essae Teraoka", model: "SM-100EV+",
    status: "recommended", connection: ["Sticker barcode"],
    worksWith: ["Desktop POS", "Tablet POS"],
    features: ["High-volume supermarkets and sweet shops", "Large PLU memory, fast printing"],
  },

  // ── Weighing scales — connected ───────────────────────────────────────────
  {
    id: "rs232-counter-scale", category: "scale-live", brand: "Essae / others", model: "RS-232 counter scale",
    status: "recommended", connection: ["RS-232", "USB-serial"],
    worksWith: ["Desktop POS"],
    features: ["Live weight in the billing screen", "Auto-detects the scale's speed", "Certified models listed here after testing"],
  },

  // ── Touch POS terminals ───────────────────────────────────────────────────
  {
    id: "windows-touch-aio", category: "terminal", brand: "Any brand", model: "Windows touch all-in-one",
    status: "recommended", connection: ["LAN", "USB", "RS-232"],
    worksWith: ["Desktop POS"],
    features: ["Runs Plato POS + local server for Captain & KDS", "Keeps billing running when internet is down"],
  },

  // ── Cash drawers ──────────────────────────────────────────────────────────
  {
    id: "rj11-cash-drawer", category: "drawer", brand: "Any brand", model: "24 V RJ11 cash drawer",
    status: "recommended", connection: ["RJ11 to printer"],
    worksWith: ["Desktop POS"],
    features: ["Opens on cash bills automatically", "No separate setup"],
  },
];

export function itemsIn(categoryId) {
  return HARDWARE.filter((h) => h.category === categoryId);
}

export const SETUP_STEPS = {
  receipt: [
    "Connect the printer to your router with a LAN cable and switch it on.",
    "Plato POS → Settings → Printers → Scan. Pick the printer and choose Bills or KOT.",
    "Optional: give the printer a fixed IP. If you don't, Plato finds it again after a power cut.",
  ],
  label: [
    "Install the printer's Windows driver and connect it by USB.",
    "Plato POS → Label print → choose the printer once. Plato remembers it.",
  ],
  scanner: [
    "Plug the scanner into a USB port (or pair Bluetooth).",
    "Open a bill and scan. That's it.",
  ],
  "scale-label": [
    "Owner console → Menu → set items to Sold by KG. Scale PLUs are assigned automatically.",
    "Print the Scale Sheet and ask your dealer to program the scale with it.",
    "Set the scale's barcode to: flag 02 + 5-digit PLU + 5-digit weight (grams).",
  ],
  "scale-live": [
    "Connect the scale's RS-232 / USB-serial cable to the POS PC.",
    "Plato POS → Settings → Devices → Weighing scale → choose the port → Test.",
    "Not showing weight? Press Auto-detect speed, or Copy the raw data and send it to Plato support.",
  ],
  terminal: [
    "Install the Plato POS app (our team helps you) and log in with your outlet code.",
    "Connect printers, scanner and scale — they work from the same screen.",
  ],
  drawer: [
    "Plug the drawer's RJ11 cable into the receipt printer's drawer port.",
    "Settle a bill in cash — the drawer opens.",
  ],
};
