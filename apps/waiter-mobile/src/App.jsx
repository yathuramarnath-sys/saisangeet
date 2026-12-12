import { useEffect, useRef, useState } from "react";
import { io } from "socket.io-client";
import toast, { Toaster } from "react-hot-toast";
import { APP_VERSION } from "./lib/version";
import { lsGet, lsSet, lsRemove, migrateLegacyKeys } from "./lib/ls";
import { getStoredDeviceId, storeDeviceId } from "./lib/deviceId";

import { api }        from "./lib/api";
import { printBill }  from "./lib/printBill";
import { getDeviceLocalIp } from "./lib/deviceIp";
import {
  ACTION as SYNC_ACTION,
  enqueue            as syncEnqueue,
  flushQueue         as syncFlushQueue,
  startRetryWorker,
  clearBillRequestsByTable,
} from "./lib/syncQueue";
import {
  startPrintWorker,
  flushQueue          as printFlushQueue,
  clearBillJobsByTable,
} from "./lib/printQueue";
import {
  mobileAreas      as seedAreas,
  mobileCategories as seedCategories,
  mobileMenuItems  as seedMenuItems,
} from "./data/mobile.seed";

import { SetupScreen }        from "./components/SetupScreen";
import { LoginScreen, avatarBg } from "./components/LoginScreen";
import { TableFloor }          from "./components/TableFloor";
import { OrderScreen }         from "./components/OrderScreen";
import { TableActionsSheet }   from "./components/TableActionsSheet";
import { SettlePaymentModal }  from "./components/SettlePaymentModal";
import { CustomerInfoSheet }   from "./components/CustomerInfoSheet";
import { MoreScreen }          from "./components/MoreScreen";
import { LogoutModal }         from "./components/LogoutModal";
import { IncomingOrdersSheet } from "./components/IncomingOrdersSheet";
import { KotProgressOverlay }  from "./components/KotProgressOverlay";
import { FailedKotsScreen }    from "./components/FailedKotsScreen";
import { ConfirmDialog }       from "./components/ConfirmDialog";

// ─── Build areas from outlet tables ──────────────────────────────────────────

function buildAreasFromOutlet(outlet) {
  if (!outlet?.tables?.length) return null;
  const areaNames = [...new Set(outlet.tables.map((t) => t.workArea || t.area_name).filter(Boolean))];
  if (!areaNames.length) areaNames.push("Main");
  return areaNames.map((areaName) => {
    const tables = outlet.tables
      .filter((t) => (t.workArea || t.area_name || "Main") === areaName)
      .map((t) => ({
        id:     t.id,
        number: t.table_number || t.tableNumber || t.name,
        seats:  t.seats || 4,
      }));
    return {
      id:     `area-${areaName.toLowerCase().replace(/\s+/g, "-")}`,
      name:   areaName,
      tables,
    };
  });
}

// ─── Cache version guard ──────────────────────────────────────────────────────
// When the app is reinstalled (Electron/APK), localStorage survives on Windows
// because %APPDATA% is not wiped by the uninstaller. Clear stale menu/outlet
// cache on every version change so new code always runs with fresh data.
// Branch config and auth token are preserved so the user stays paired/logged in.
const CAPTAIN_CACHE_KEYS_TO_CLEAR = [
  "captain_cache_outlet",
  "captain_cache_categories",
  "captain_cache_menu_items",
  "captain_cache_areas",
  "captain_cache_kitchen_stations",
  "captain_cache_pos_config",
  "captain_kitchen_stations",
  "captain_pos_config",
];
function runCacheVersionGuard() {
  const stored = localStorage.getItem("captain_cache_version");
  if (stored !== APP_VERSION) {
    CAPTAIN_CACHE_KEYS_TO_CLEAR.forEach(k => lsRemove(k));
    localStorage.setItem("captain_cache_version", APP_VERSION);
  }
}
runCacheVersionGuard();

// ─── Branch config (localStorage) ────────────────────────────────────────────

const CAPTAIN_LS_KEY = "captain_branch_config";

function loadCaptainBranchConfig() {
  try { return JSON.parse(localStorage.getItem(CAPTAIN_LS_KEY) || "null"); }
  catch { return null; }
}
function saveCaptainBranchConfig(cfg) {
  localStorage.setItem(CAPTAIN_LS_KEY, JSON.stringify(cfg));
}
function clearCaptainBranchConfig() {
  localStorage.removeItem(CAPTAIN_LS_KEY);
  localStorage.removeItem("captain_token");
  // Clear any order data from the old tenant so a re-paired device starts fresh.
  lsRemove("captain_sync_queue");
  lsRemove("captain_pending_kots");
  lsRemove("captain_sent_kots");
  lsRemove("captain_cache_orders");
}

// ─── KOT queue helpers ────────────────────────────────────────────────────────

function savePendingKots(kots) {
  lsSet("captain_pending_kots", kots);
}

// KOT history (sent this shift) — kept until table bill is settled
const SENT_KOTS_KEY = "captain_sent_kots";
function loadSentKots() {
  return lsGet(SENT_KOTS_KEY, []);
}
function saveSentKots(kots) {
  lsSet(SENT_KOTS_KEY, kots.slice(0, 200));
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function parsePriceNumber(v) {
  if (typeof v === "number") return v;
  return Number(String(v || "").replace(/[^\d.]/g, "")) || 0;
}

function buildBlankOrder(table, area) {
  return {
    tableId:       table.id,
    tableNumber:   table.number,
    areaName:      area.name,
    guests:        0,
    items:         [],
    billRequested: false,
  };
}

const FALLBACK_STAFF = [];

// ─── App root ─────────────────────────────────────────────────────────────────

export function App() {
  const [branchConfig,    setBranchConfig]    = useState(() => loadCaptainBranchConfig());
  const [posConfig,       setPosConfig]       = useState(() => lsGet("captain_pos_config", null));
  const [loggedInStaff,   setLoggedInStaff]   = useState(null);
  const [areas,           setAreas]           = useState(() => lsGet("captain_cache_areas",      null) || seedAreas);
  const [categories,      setCategories]      = useState(() => { const c = lsGet("captain_cache_categories", []); return c.length ? c : seedCategories; });
  const [menuItems,       setMenuItems]       = useState(() => { const m = lsGet("captain_cache_menu_items",  []); return m.length ? m.map(i => ({ ...i, price: parsePriceNumber(i.basePrice || i.price) })) : seedMenuItems; });
  const [kitchenStations, setKitchenStations] = useState(() => lsGet("captain_kitchen_stations", []));
  const [orders,          setOrders]          = useState({});
  const [billAlerts,      setBillAlerts]      = useState({});
  const [selectedTableId, setSelectedTableId] = useState(null);
  const [selectedArea,    setSelectedArea]    = useState(null);
  const [outlet,          setOutlet]          = useState(() => lsGet("captain_cache_outlet", null));
  // Table action sheet state
  const [actionTableId,   setActionTableId]   = useState(null);
  const [actionArea,      setActionArea]       = useState(null);
  const [showCustomerInfo, setShowCustomerInfo] = useState(false);
  const [activeTab,       setActiveTab]        = useState("floor"); // "floor"|"kots"|"more"
  const [showLogout,      setShowLogout]       = useState(false);
  const [autoOpenAction,  setAutoOpenAction]   = useState(null); // "transfer"|"merge"|"split"
  const [updateInfo,      setUpdateInfo]       = useState(null); // update available for drawer badge
  const [deviceIp,        setDeviceIp]         = useState(null); // this tablet's own LAN IP, for drawer footer
  // KOT queue — failed sends stored here so staff can retry from the drawer
  const [pendingKots, setPendingKots] = useState(() => lsGet("captain_pending_kots", []));
  // KOT history — all KOTs sent this shift (successful + failed), cleared when table bill settles
  const [sentKots, setSentKots] = useState(() => loadSentKots());
  const [socketConnected,  setSocketConnected]  = useState(false);
  const [confirmFreeTable,  setConfirmFreeTable]  = useState(null); // null | { tableId, tableNumber, amount }
  const [settleTarget,      setSettleTarget]      = useState(null); // null | { tableId, order }
  const [confirmRemoveItem, setConfirmRemoveItem] = useState(null); // null | { itemId, itemName, isSent }
  const socketRef             = useRef(null);
  const localSocketRef        = useRef(null);
  const connectLocalSocketRef = useRef(null);  // allows handleFindPOS to reconnect socket
  const kotInFlightRef        = useRef(new Set()); // tableIds with KOT request in flight
  const addItemInFlightRef    = useRef({});        // tableId → in-flight add-item count
  const orderVersionsRef      = useRef({});        // tableId → last known orderVersion from server
  const outletRef             = useRef(outlet);    // always-current outlet for async closures
  const pendingKotsRef        = useRef(pendingKots); // always-current pendingKots for reconnect retry
  const ordersRef             = useRef({});          // always-current orders for socket closures (stale-closure guard)
  // Protects unsent items from socket overwrites while the waiter picker is visible.
  // Set to the pending table's ID in handleSendKOT, cleared in picker Done/Cancel.
  const kotPickerTableRef     = useRef(null);
  // Waiter assignment picker — shown before every KOT send
  const [showWaiterPick,    setShowWaiterPick]    = useState(false);
  const [kotPendingTableId, setKotPendingTableId] = useState(null);
  const [kotPendingItemIds, setKotPendingItemIds] = useState(null);
  const [pickedWaiter,      setPickedWaiter]      = useState(null);
  // KOT progress overlay (sending → success) and transfer success modal
  const [kotState,        setKotState]        = useState(null);
  // null | { phase: 'sending'|'success', tableLabel, itemCount, kotNumber }
  const [transferSuccess,    setTransferSuccess]    = useState(null);
  // null | { fromNum, toNum }

  // Incoming customer (QR) orders
  const [customerOrders,     setCustomerOrders]    = useState([]);
  const [showIncoming,       setShowIncoming]      = useState(false);

  // Staff lists — filtered by role
  const WAITER_ROLES  = ["waiter", "server", "steward"];
  const CAPTAIN_ROLES = ["captain"];
  const allStaff    = branchConfig?.staff?.length ? branchConfig.staff : FALLBACK_STAFF;
  const branchStaff = allStaff.filter(
    (s) => CAPTAIN_ROLES.includes((s.role || "").toLowerCase())
  );
  // Waiter picker shows only waiters/servers — not captains
  const waiterStaff = allStaff.filter(
    (s) => WAITER_ROLES.includes((s.role || "").toLowerCase())
  );

  // Keep outletRef current so async closures captured in long-lived effects always
  // see the latest outlet without re-running those effects.
  useEffect(() => { outletRef.current = outlet; }, [outlet]);
  useEffect(() => { pendingKotsRef.current = pendingKots; }, [pendingKots]);
  useEffect(() => { ordersRef.current = orders; }, [orders]);

  // Persist active orders so the floor map survives offline reloads.
  // Debounced 500 ms to avoid thrashing on rapid state changes.
  // Only keeps tables with at least one active (non-voided) item.
  useEffect(() => {
    if (!Object.keys(orders).length) return;
    const timer = setTimeout(() => {
      const toSave = Object.fromEntries(
        Object.entries(orders).filter(([, o]) =>
          (o.items || []).some(i => !i.isVoided && !i.isGhostVoid)
        )
      );
      if (Object.keys(toSave).length) lsSet("captain_cache_orders", toSave);
      else lsRemove("captain_cache_orders");
    }, 500);
    return () => clearTimeout(timer);
  }, [orders]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Detect this device's own LAN IP for the drawer's Device IP footer ─────
  useEffect(() => {
    getDeviceLocalIp().then(setDeviceIp);
  }, []);

  // ── Device heartbeat — keeps online/offline status current on owner dashboard ─
  useEffect(() => {
    if (!branchConfig) return;
    let intervalId;
    getStoredDeviceId().then((deviceId) => {
      if (!deviceId) return;
      // Restore to localStorage if it was cleared
      if (!localStorage.getItem("captain_device_id")) {
        storeDeviceId(deviceId);
      }
      const tick = () => api.patch(`/devices/${deviceId}/ping`, {
        loggedInUser: loggedInStaff?.name || null,
      }).catch(() => {});
      tick();
      intervalId = setInterval(tick, 60_000);
    });
    return () => clearInterval(intervalId);
  }, [branchConfig, loggedInStaff]);

  // ── Refresh staff from backend on every boot ──────────────────────────────
  // Also updates loggedInStaff so the printed name is always from owner console,
  // not from a stale cached entry (e.g. fallback "Priya" instead of real "Sundar")
  useEffect(() => {
    if (!branchConfig) return;
    api.get("/devices/staff")
      .then((res) => {
        if (Array.isArray(res.staff) && res.staff.length) {
          const updated = { ...branchConfig, staff: res.staff };
          setBranchConfig(updated);
          saveCaptainBranchConfig(updated);
          // Refresh already-logged-in staff record from server data
          setLoggedInStaff(prev => {
            if (!prev) return prev;
            const fresh = res.staff.find(s => s.pin === prev.pin || s.id === prev.id);
            return fresh ? { ...fresh } : prev;
          });
        }
      })
      .catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Offline config cache helpers ─────────────────────────────────────────
  function saveCaptainCache({ outlet, categories, menuItems, areas, kitchenStations, posConfig }) {
    if (outlet)                  lsSet("captain_cache_outlet",           outlet);
    if (categories?.length)      lsSet("captain_cache_categories",       categories);
    if (menuItems?.length)       lsSet("captain_cache_menu_items",       menuItems);
    if (areas?.length)           lsSet("captain_cache_areas",            areas);
    if (kitchenStations?.length) lsSet("captain_cache_kitchen_stations", kitchenStations);
    if (posConfig)               lsSet("captain_cache_pos_config",       posConfig);
  }

  function loadCaptainCache() {
    return {
      outlet:          lsGet("captain_cache_outlet",           null),
      categories:      lsGet("captain_cache_categories",       []),
      menuItems:       lsGet("captain_cache_menu_items",       []),
      areas:           lsGet("captain_cache_areas",            null),
      kitchenStations: lsGet("captain_cache_kitchen_stations", []),
      posConfig:       lsGet("captain_cache_pos_config",       null),
    };
  }

  // ── Bootstrap: load outlet, menu, orders, open socket ────────────────────
  useEffect(() => {
    if (!branchConfig) return;

    async function bootstrap() {
      migrateLegacyKeys();
      try {
        const outlets = await api.get("/outlets");
        const target  = outlets.find((o) => o.id === branchConfig.outletId) || outlets[0];
        if (!target) return;
        setOutlet(target);

        const builtAreas = buildAreasFromOutlet(target);
        if (builtAreas) setAreas(builtAreas);

        const [cats, items, kStations, posConfigRes] = await Promise.all([
          (async () => {
            const local = await tryLocalPOS("GET", `/menu/categories?outletId=${target.id}`, null, 800);
            if (Array.isArray(local) && local.length) return local;
            return api.get(`/menu/categories?outletId=${target.id}`).catch(() => []);
          })(),
          (async () => {
            const local = await tryLocalPOS("GET", `/menu/items?outletId=${target.id}`, null, 800);
            if (Array.isArray(local) && local.length) return local;
            return api.get(`/menu/items?outletId=${target.id}`).catch(() => []);
          })(),
          api.get("/kitchen-stations").catch(() => []),
          api.get("/settings/pos-config").catch(() => null),
        ]);
        if (posConfigRes && typeof posConfigRes === "object") {
          setPosConfig(posConfigRes);
          lsSet("captain_pos_config", posConfigRes);
        }
        if (cats.length)  setCategories(cats);
        if (items.length) setMenuItems(items.map((i) => ({ ...i, price: parsePriceNumber(i.basePrice || i.price) })));
        let _cacheStations = [];
        if (kStations.length) {
          // Enrich stations with category names as fallback for ID-type mismatches
          const catIdToName = {};
          cats.forEach(c => { catIdToName[String(c.id)] = c.name; });
          const enriched = kStations.map(s => ({
            ...s,
            categoryNames: (s.categories || [])
              .map(id => catIdToName[String(id)])
              .filter(Boolean)
          }));
          _cacheStations = enriched;
          lsSet("captain_kitchen_stations", enriched);
          setKitchenStations(enriched);
        }

        // Save full config to offline cache for power-cut / no-internet starts
        saveCaptainCache({
          outlet:          target,
          categories:      cats,
          menuItems:       items,
          areas:           builtAreas,
          kitchenStations: _cacheStations,
          posConfig:       posConfigRes && typeof posConfigRes === "object" ? posConfigRes : null,
        });

        // Seed menu + staff into local POS SQLite so it can serve Captain/KDS on LAN
        tryLocalPOS("POST", "/seed/menu", { categories: cats, menuItems: items });
        if (Array.isArray(branchConfig?.staff) && branchConfig.staff.length) {
          tryLocalPOS("POST", "/seed/staff", { staff: branchConfig.staff });
        }

        const liveOrders = await api.get(`/operations/orders?outletId=${target.id}`).catch(() => []);
        if (liveOrders.length) {
          setOrders(prev => {
            // Skip POS-only staging orders (items present but none KOT'd) — captain only
            // cares after first KOT is sent, so unsent POS carts don't mark tables occupied.
            // Also skip billed orders — bill printed = table free on captain's floor.
            const visibleOrders = liveOrders.filter(o => {
              if (o.billRequested && !o.isClosed) return false;
              const items = o.items || [];
              return !items.length || items.some(i => i.sentToKot) || o.isClosed;
            });
            const next = Object.fromEntries(visibleOrders.map((o) => [o.tableId, o]));
            // Preserve assignedWaiter from local state when server returns empty
            // (assign-waiter REST call can fail silently before server-side fix propagates)
            for (const [tid, cur] of Object.entries(prev)) {
              if (next[tid] && !next[tid].assignedWaiter && cur.assignedWaiter) {
                next[tid] = { ...next[tid], assignedWaiter: cur.assignedWaiter };
              }
            }
            return next;
          });
          // Rebuild billAlerts from server state so settled bills don't reappear on login.
          const alerts = {};
          for (const o of liveOrders) {
            if (o.billRequested && !o.isClosed && (o.items || []).some(i => !i.isVoided && !i.isComp)) {
              alerts[String(o.orderNumber ?? o.id)] = o;
            }
          }
          setBillAlerts(alerts);
        }

        // Open socket
        const socketUrl = (import.meta.env.VITE_API_BASE_URL || "http://localhost:4000/api/v1")
          .replace("/api/v1", "");
        const socket = io(socketUrl, {
          query: { outletId: target.id },
          reconnection:         true,
          reconnectionDelay:    1000,
          reconnectionDelayMax: 10000,
          reconnectionAttempts: Infinity,
        });
        socketRef.current = socket;

        // Re-fetch orders on reconnect so table state is fresh after power cut.
        // Also flush the sync queue immediately — server is reachable again.
        let wasOffline = false;
        socket.on("connect", () => {
          setSocketConnected(true);
          if (wasOffline) {
            api.get(`/operations/orders?outletId=${target.id}`)
              .then((serverOrders) => {
                setOrders((prev) => {
                  if (!serverOrders.length) {
                    // Server confirms no active orders (all tables settled while offline).
                    // Clear stale occupied tables but keep purely-local unsent orders
                    // (items the captain added that haven't reached the server yet).
                    const next = {};
                    for (const [tid, cur] of Object.entries(prev)) {
                      const hasUnsent = (cur.items || []).some(i => !i.sentToKot && !i.isVoided && !i.isGhostVoid);
                      if (hasUnsent) next[tid] = cur;
                    }
                    return Object.keys(next).length === Object.keys(prev).length ? prev : next;
                  }
                  const next = Object.fromEntries(
                    serverOrders.filter(o => !(o.billRequested && !o.isClosed)).map((o) => [o.tableId, o])
                  );
                  // Re-attach unsent local items the server doesn't know about yet,
                  // and preserve assignedWaiter from local state when server returns empty
                  for (const [tid, cur] of Object.entries(prev)) {
                    const serverIds = new Set((next[tid]?.items || []).map(i => i.id));
                    // Also match by menuItemId for unsent server items — prevents temp-ID
                    // items (item-${Date.now()}-xxx) from appearing as duplicates alongside
                    // the real-UUID version the server already stored for the same dish.
                    const serverUnsentMenuItemIds = new Set(
                      (next[tid]?.items || [])
                        .filter(i => !i.sentToKot)
                        .map(i => i.menuItemId)
                        .filter(Boolean)
                    );
                    const localOnly = (cur.items || []).filter(
                      i => !i.sentToKot && !i.isVoided && !i.isGhostVoid &&
                           !serverIds.has(i.id) &&
                           !serverUnsentMenuItemIds.has(i.menuItemId)
                    );
                    if (next[tid]) {
                      const patch = {};
                      // Preserve local qty for unsent items where the captain changed qty
                      // while offline (server has original qty, local has updated qty)
                      const serverItems = next[tid].items || [];
                      const localQtyPatched = serverItems.map(si => {
                        if (si.sentToKot || si.isVoided) return si;
                        const li = (cur.items || []).find(li => li.id === si.id && !li.isVoided);
                        return (li && li.quantity !== si.quantity) ? { ...si, quantity: li.quantity } : si;
                      });
                      const baseItems = localQtyPatched;
                      if (localOnly.length > 0) patch.items = [...baseItems, ...localOnly];
                      else if (baseItems.some((si, i) => si.quantity !== serverItems[i]?.quantity)) patch.items = baseItems;
                      if (!next[tid].assignedWaiter && cur.assignedWaiter) patch.assignedWaiter = cur.assignedWaiter;
                      if (Object.keys(patch).length) next[tid] = { ...next[tid], ...patch };
                    } else {
                      // Server doesn't know this table yet. Preserve local state when the
                      // table has any active (non-voided) items — including ones already marked
                      // sentToKot=true by the optimistic update — so a socket reconnect during
                      // a KOT API call doesn't wipe the captain's in-flight order.
                      const hasActiveItems = (cur.items || []).some(i => !i.isVoided && !i.isGhostVoid);
                      if (localOnly.length > 0 || hasActiveItems) {
                        next[tid] = cur;
                      }
                    }
                  }
                  return next;
                });
              })
              .catch(() => {});
            flushSyncQueue();  // replay queued ADD_ITEM / REMOVE_ITEM / BILL_REQUEST
            flushPrints();     // retry any queued print jobs
            // Auto-retry failed KOTs — server is reachable again
            const kotsToRetry = pendingKotsRef.current;
            if (kotsToRetry.length > 0) {
              for (const kot of kotsToRetry) {
                // Skip if a manual KOT send is already in flight for this table.
                // clientKotId dedup handles double-send on the server, but skipping
                // here avoids parallel POST noise and confusing UI state.
                if (kotInFlightRef.current.has(kot.tableId)) continue;
                api.post("/operations/kot", {
                  outletId:    kot.outletId,
                  tableId:     kot.tableId,
                  tableNumber: kot.tableNumber,
                  areaName:    kot.areaName,
                  items:       kot.items,
                  orderId:     kot.orderId,
                  actorName:   kot.actorName,
                  waiterName:  kot.waiterName || "",
                  source:      "captain",
                  clientKotId: kot.clientKotId,
                }).then(() => {
                  setPendingKots(prev => {
                    const next = prev.filter(k => k.id !== kot.id);
                    savePendingKots(next);
                    return next;
                  });
                  setSentKots(prev => {
                    const next = prev.map(k => k.id === kot.id ? { ...k, status: "sent" } : k);
                    saveSentKots(next);
                    return next;
                  });
                  // Mark items as sentToKot on captain's local state so order screen
                  // reflects the successful KOT immediately without waiting for order:updated
                  const kotItemIds = new Set((kot.items || []).map(i => i.id).filter(Boolean));
                  setOrders(prev => {
                    const cur = prev[kot.tableId];
                    if (!cur) return prev;
                    return {
                      ...prev,
                      [kot.tableId]: {
                        ...cur,
                        items: (cur.items || []).map(i =>
                          kotItemIds.has(i.id) ? { ...i, sentToKot: true } : i
                        ),
                      },
                    };
                  });
                }).catch(() => {});
              }
            }
          }
          wasOffline = false;
        });
        socket.on("disconnect",    () => { wasOffline = true; setSocketConnected(false); });
        socket.on("connect_error", () => { wasOffline = true; setSocketConnected(false); });

        socket.on("order:updated", (o) => {
          // Sync the per-table version so captain can send expectedVersion with mutations.
          if (o.tableId && o.orderVersion != null) {
            orderVersionsRef.current[o.tableId] = o.orderVersion;
          }
          // Track bill-requested orders for More screen (all tables, regardless of local state)
          setBillAlerts((prev) => {
            const key = String(o.orderNumber ?? o.id);
            if (o.isClosed || !o.billRequested) {
              // Remove by orderNumber key
              let next = key in prev ? (() => { const { [key]: _, ...r } = prev; return r; })() : prev;
              // If the incoming order is blank (advance signal), also sweep any stale alerts
              // for this tableId that are NOT actively pending payment. A pending alert
              // (billRequested:true && !isClosed) belongs to an unpaid customer and must
              // survive until they actually pay — only sweep resolved/non-billing entries.
              if (!o.items?.length) {
                const stale = Object.keys(next).filter(
                  k => next[k].tableId === o.tableId && (!next[k].billRequested || next[k].isClosed)
                );
                if (stale.length) {
                  next = { ...next };
                  stale.forEach(k => delete next[k]);
                }
              }
              return next === prev ? prev : next;
            }
            return { ...prev, [key]: o };
          });

          setOrders((p) => {
          // Block all socket updates while a KOT request is in flight for this table.
          // Prevents the server's markKotSent broadcast (which has a higher server-clock
          // timestamp) from overwriting the captain's optimistic state before the HTTP
          // response arrives with the properly reconciled order.
          if (kotInFlightRef.current.has(o.tableId)) return p;
          if ((addItemInFlightRef.current[o.tableId] || 0) > 0) return p;
          if (kotPickerTableRef.current === o.tableId) return p;

          // Bill printed (by POS or captain) — free the table on the floor.
          // Pending payment is tracked in billAlerts (More → Pending Bills).
          if (o.billRequested && !o.isClosed) {
            const cur = p[o.tableId];
            if (!cur) return p; // don't add billed table captain doesn't know about
            // Protect blank "next order" slot: captain already cleared and started new seating.
            if (!cur.billRequested && !(cur.items || []).some(i => !i.isVoided)) return p;
            // Protect genuinely different order: captain already started a new seating.
            if (!cur.billRequested && o.orderNumber != null && cur.orderNumber != null &&
                Number(cur.orderNumber) !== Number(o.orderNumber)) return p;
            // Remove from floor — table is free for the next seating.
            const { [o.tableId]: _removed, ...rest } = p;
            return rest;
          }

          // Ignore POS-only staging: items exist but none KOT'd yet.
          // Cashier adds items to cart → captain should only see after first KOT is sent.
          { const _it = o.items || [];
            if (_it.length > 0 && !_it.some(i => i.sentToKot) && !o.billRequested && !o.isClosed) return p; }

          if (o.isClosed) {
            // POS settled this table — always clear it from the captain's floor.
            // Mirror-close guard: preserve the captain's current order ONLY when it
            // is clearly a NEW seating, not the just-settled one.
            const cur = p[o.tableId];
            if (cur && !cur.isClosed && !cur.billRequested) {
              // Only apply new-seating guards when captain's order is NOT in billing
              // state. If billRequested is true, this IS the order being settled —
              // clear it unconditionally regardless of orderNumber.
              //
              // A blank placeholder (orderNumber null, no items) is never a live new
              // seating — always clear it so POS settlement is never silently ignored.
              if (cur.orderNumber == null && (cur.items || []).some(i => !i.isVoided && !i.isComp)) return p;
              if (cur.orderNumber != null && o.orderNumber != null && Number(cur.orderNumber) !== Number(o.orderNumber)) return p;
            }
            delete orderVersionsRef.current[o.tableId];
            const { [o.tableId]: _removed, ...rest } = p;
            return rest;
          }
          if (!o.items?.length) {
            // Server sent a blank order. Protect an active order with items from
            // being wiped by a stale server echo (e.g. after bill-print broadcast).
            const cur = p[o.tableId];
            if (cur && !cur.isClosed && (cur.items || []).some(i => !i.isVoided && !i.isComp)) return p;
            // Preserve if captain is already on this exact order (same orderNumber) and
            // the blank arrived as an echo of the auto-advance broadcast — captain's
            // local blank Order #2 should not be deleted just because the server also
            // broadcast the blank Order #2 to the outlet room.
            if (cur && !cur.isClosed && cur.orderNumber != null && cur.orderNumber === o.orderNumber) return p;
            const { [o.tableId]: _removed, ...rest } = p;
            return rest;
          }
          // Stale-write guard: ignore events older than our current local copy
          const current = p[o.tableId];
          if (current && (current.updatedAt || 0) > (o.updatedAt || 0)) {
            // Still propagate sentToKot:true upgrades — KOT confirmation is monotonic.
            const localItems = current.items || [];
            const localIdSet = new Set(localItems.map(i => i.id).filter(Boolean));
            const incoming   = o.items || [];
            const kotted     = new Set(incoming.filter(i => i.sentToKot && i.id).map(i => i.id));
            if (!kotted.size) return p;
            let changed = false;
            const upgraded = localItems.map(i => {
              if (i.id && kotted.has(i.id) && !i.sentToKot) { changed = true; return { ...i, sentToKot: true }; }
              return i;
            });
            const brandNew = incoming.filter(i => i.sentToKot && i.id && !localIdSet.has(i.id));
            if (brandNew.length) changed = true;
            if (!changed) return p;
            return { ...p, [o.tableId]: { ...current, items: [...upgraded, ...brandNew] } };
          }
          // Concurrent-edit merge: preserve local unsent items not in the incoming order
          // Also restore client-only kotRound/kotRoundSentAt from local state
          let merged = o;
          if (current) {
            const incomingIds = new Set((o.items || []).map(i => i.id));
            // Also deduplicate by menuItemId: if server already has an unsent item for
            // this menu item (real UUID), drop the captain's temp-ID copy so the same
            // dish never appears twice with doubled quantity (e.g. Corn Nuggets ×2 on
            // captain vs ×1 on POS).
            const serverUnsentMenuIds = new Set(
              (o.items || []).filter(i => !i.sentToKot && i.menuItemId).map(i => i.menuItemId)
            );
            const localOnly   = (current.items || []).filter(
              i => !i.sentToKot && !i.isVoided && !i.isGhostVoid &&
                   !incomingIds.has(i.id) && !serverUnsentMenuIds.has(i.menuItemId)
            );
            const localKotMap = Object.fromEntries(
              (current.items || [])
                .filter(i => i.id && i.kotRound != null)
                .map(i => [i.id, { kotRound: i.kotRound, kotRoundSentAt: i.kotRoundSentAt }])
            );
            const incomingWithRounds = (o.items || []).map(si =>
              (si.id && localKotMap[si.id]) ? { ...si, ...localKotMap[si.id] } : si
            );
            merged = {
              ...o,
              assignedWaiter: o.assignedWaiter || current.assignedWaiter || null,
              items: [...incomingWithRounds, ...localOnly],
            };
          }
          return { ...p, [o.tableId]: merged };
          });
        });

        socket.on("kot:sent", ({ tableId }) =>
          setOrders((p) => {
            if (!p[tableId]) return p;
            return { ...p, [tableId]: { ...p[tableId], items: p[tableId].items.map((i) => ({ ...i, sentToKot: true })) } };
          })
        );

        // When the server restarts it wipes in-memory orders and sends request:order-sync
        // to all connected devices. POS already handles this. Captain must respond too —
        // otherwise, if only Captain has the latest order state (POS was offline), the server
        // stays empty until POS reconnects. Captain pushes only tables it knows are active.
        socket.on("request:order-sync", () => {
          const snapshot = ordersRef.current;
          Object.values(snapshot).forEach((order) => {
            if (order?.items?.length > 0 && !order.isClosed) {
              socket.emit("order:update", { outletId: target.id, order });
            }
          });
        });

        socket.on("sync:config", async () => {
          try {
            const [outlets, cats, items] = await Promise.all([
              api.get("/outlets").catch(() => null),
              api.get(`/menu/categories?outletId=${target.id}`).catch(() => null),
              api.get(`/menu/items?outletId=${target.id}`).catch(() => null),
            ]);
            if (outlets) {
              const updated = outlets.find((o) => o.id === target.id) || outlets[0];
              if (updated) {
                setOutlet(updated);
                saveCaptainCache({ outlet: updated });
              }
            }
            if (cats)  setCategories(cats);
            if (items) setMenuItems(items);
          } catch (_) { /* non-critical */ }
        });

        // ── QR customer orders: listen + initial fetch ───────────────────────
        socket.on("customer:order:new", (order) => {
          if (order.outletId !== target.id) return;
          setCustomerOrders((prev) => {
            if (prev.some((o) => o.id === order.id)) return prev; // dedupe
            return [order, ...prev];
          });
          toast("📲 New table order received!", {
            duration: 5000,
            style: { background: "#059669", color: "#fff" },
          });
        });
        // Fetch any pending orders that came in before app launch
        api.get(`/operations/customer-order?outletId=${target.id}`)
          .then((data) => { if (Array.isArray(data) && data.length) setCustomerOrders(data); })
          .catch(() => {});

        // ── Waiter called from customer QR page ─────────────────────────────
        socket.on("waiter:called", ({ tableLabel, tableId, customerName }) => {
          toast(`🛎️ Table ${tableLabel || tableId} needs assistance${customerName ? ` — ${customerName}` : ""}`, {
            duration: 6000,
            style: { background: "#2563eb", color: "#fff" },
          });
        });

        // ── Local POS WiFi server — auto-reconnect + auto-scan ───────────────
        // Scans 192.168.1/0 and 10.0.0 subnets when saved IP stops responding,
        // updates the saved IP, and reconnects silently. No manual steps needed
        // after router restart even if DHCP assigns a new IP to the POS machine.

        async function findPosOnNetwork() {
          const ownIp     = await getDeviceLocalIp();
          const ownSubnet = ownIp ? ownIp.split(".").slice(0, 3).join(".") : null;
          const subnets   = [...new Set([ownSubnet, "192.168.1", "192.168.0", "10.0.0"].filter(Boolean))];
          for (const subnet of subnets) {
            // Scan all 254 hosts in parallel — first responder wins.
            // Takes ~1.5 s max regardless of where the POS sits in the subnet.
            const ips  = Array.from({ length: 254 }, (_, i) => `${subnet}.${i + 1}`);
            const found = await new Promise(resolve => {
              let done = false, remaining = ips.length;
              ips.forEach(ip => {
                fetch(`http://${ip}:4001/plato-pos`, { signal: AbortSignal.timeout(1500) })
                  .then(r => { if (r.ok && !done) { done = true; resolve(ip); } })
                  .catch(() => {})
                  .finally(() => { remaining--; if (remaining === 0 && !done) resolve(null); });
              });
            });
            if (found) return found;
          }
          return null;
        }

        function connectLocalSocket(ip) {
          connectLocalSocketRef.current = connectLocalSocket; // expose for handleFindPOS
          if (localSocketRef.current) {
            localSocketRef.current.removeAllListeners();
            localSocketRef.current.disconnect();
            localSocketRef.current = null;
          }

          const lSock = io(`http://${ip}:4001`, {
            query:                { role: "captain", outletId: target.id },
            reconnection:         true,
            reconnectionDelay:    1000,
            reconnectionDelayMax: 6000,
            reconnectionAttempts: Infinity,
            timeout:              4000,
          });
          localSocketRef.current = lSock;

          let errorCount = 0;
          let scanning   = false;

          lSock.on("connect", () => {
            errorCount = 0;
            lSock.emit("request:orders", { outletId: target.id });
          });
          lSock.on("connect_error", () => {
            errorCount++;
            if (errorCount >= 5 && !scanning) {
              scanning = true;
              findPosOnNetwork().then(newIp => {
                scanning = false;
                errorCount = 0;
                if (!newIp) return; // not found — socket.io keeps retrying saved IP
                localStorage.setItem("captain_local_server_ip", newIp);
                connectLocalSocket(newIp);
              });
            }
          });
          lSock.on("order:updated", (o) => setOrders((p) => {
            if (kotInFlightRef.current.has(o.tableId)) return p;
            if ((addItemInFlightRef.current[o.tableId] || 0) > 0) return p;
            // Mirror-table: don't re-add a table captain already freed after printing bill
            if (o.billRequested && !p[o.tableId]) return p;
            // Ignore POS-only staging: items exist but none KOT'd yet
            { const _it = o.items || [];
              if (_it.length > 0 && !_it.some(i => i.sentToKot) && !o.billRequested && !o.isClosed) return p; }
            if (o.isClosed) {
              const cur = p[o.tableId];
              if (cur && !cur.isClosed && !cur.billRequested) {
                // Blank placeholder (no items, no orderNumber) is never a live new seating — always clear.
                if (cur.orderNumber == null && (cur.items || []).some(i => !i.isVoided && !i.isComp)) return p;
                if (cur.orderNumber != null && o.orderNumber != null && Number(cur.orderNumber) !== Number(o.orderNumber)) return p;
              }
              const { [o.tableId]: _r, ...rest } = p;
              return rest;
            }
            if (!o.items?.length) {
              const cur = p[o.tableId];
              if (cur && !cur.isClosed && (cur.items || []).some(i => !i.isVoided && !i.isComp)) return p;
              const { [o.tableId]: _r, ...rest } = p;
              return rest;
            }
            const current = p[o.tableId];
            if (current && (current.updatedAt || 0) > (o.updatedAt || 0)) {
              // Still propagate sentToKot:true upgrades — KOT confirmation is monotonic.
              const localItems = current.items || [];
              const localIdSet = new Set(localItems.map(i => i.id).filter(Boolean));
              const incoming   = o.items || [];
              const kotted     = new Set(incoming.filter(i => i.sentToKot && i.id).map(i => i.id));
              if (!kotted.size) return p;
              let changed = false;
              const upgraded = localItems.map(i => {
                if (i.id && kotted.has(i.id) && !i.sentToKot) { changed = true; return { ...i, sentToKot: true }; }
                return i;
              });
              const brandNew = incoming.filter(i => i.sentToKot && i.id && !localIdSet.has(i.id));
              if (brandNew.length) changed = true;
              if (!changed) return p;
              return { ...p, [o.tableId]: { ...current, items: [...upgraded, ...brandNew] } };
            }
            // Concurrent-edit merge: preserve local unsent items not in the incoming order
            // Also restore client-only kotRound/kotRoundSentAt from local state
            let merged = o;
            if (current) {
              const incomingIds = new Set((o.items || []).map(i => i.id));
              const serverUnsentMenuIds = new Set(
                (o.items || []).filter(i => !i.sentToKot && i.menuItemId).map(i => i.menuItemId)
              );
              const localOnly   = (current.items || []).filter(
                i => !i.sentToKot && !i.isVoided && !i.isGhostVoid &&
                     !incomingIds.has(i.id) && !serverUnsentMenuIds.has(i.menuItemId)
              );
              const localKotMap = Object.fromEntries(
                (current.items || [])
                  .filter(i => i.id && i.kotRound != null)
                  .map(i => [i.id, { kotRound: i.kotRound, kotRoundSentAt: i.kotRoundSentAt }])
              );
              const incomingWithRounds = (o.items || []).map(si =>
                (si.id && localKotMap[si.id]) ? { ...si, ...localKotMap[si.id] } : si
              );
              merged = {
                ...o,
                assignedWaiter: o.assignedWaiter || current.assignedWaiter || null,
                items: [...incomingWithRounds, ...localOnly],
              };
            }
            return { ...p, [o.tableId]: merged };
          }));

          // POS Electron server re-broadcasts "order:cleared" when a table is settled
          // via the local WiFi socket. Without this handler, the captain's floor stays
          // green/occupied for a settled table whenever the cloud socket is offline.
          lSock.on("order:cleared", ({ tableId }) => {
            setOrders(p => {
              if (!p[tableId]) return p;
              const { [tableId]: _, ...rest } = p;
              return rest;
            });
            delete orderVersionsRef.current[tableId];
            lsRemove("captain_courses_" + tableId);
          });
        }

        const savedLocalIp = localStorage.getItem("captain_local_server_ip")?.trim();
        if (savedLocalIp) {
          connectLocalSocket(savedLocalIp);
        } else {
          // No POS IP saved yet (skipped during setup) — scan silently in the
          // background so the drawer's Device IP footer populates on its own
          // instead of staying blank until the captain finds "Find Server IP".
          findPosOnNetwork().then(foundIp => {
            if (!foundIp) return;
            localStorage.setItem("captain_local_server_ip", foundIp);
            connectLocalSocket(foundIp);
          });
        }
      } catch (err) {
        console.error("Captain App bootstrap failed (offline?) — loading from cache:", err.message);
        // Restore from offline cache so waiters can take orders even without internet
        const cache = loadCaptainCache();
        if (cache.outlet)            setOutlet(cache.outlet);
        if (cache.categories.length) setCategories(cache.categories);
        if (cache.menuItems.length)  setMenuItems(cache.menuItems.map(i => ({
          ...i, price: parsePriceNumber(i.basePrice || i.price)
        })));
        if (cache.areas)             setAreas(cache.areas);
        // Kitchen stations and posConfig — also loaded via useState initializers from
        // their own keys, but restoring from the unified cache snapshot here ensures
        // correctness when those keys were individually cleared (e.g. version bump).
        if (cache.kitchenStations?.length) setKitchenStations(cache.kitchenStations);
        if (cache.posConfig)               setPosConfig(cache.posConfig);
        // Restore the last-known floor map so captains can see occupied tables offline.
        const cachedOrders = lsGet("captain_cache_orders", null);
        if (cachedOrders && Object.keys(cachedOrders).length) setOrders(cachedOrders);
        setSocketConnected(false);

        // Retry when server becomes available — socket reconnects automatically
        const socketUrl = (import.meta.env.VITE_API_BASE_URL || "http://localhost:4000/api/v1")
          .replace("/api/v1", "");
        const socket = io(socketUrl, {
          query: { outletId: branchConfig.outletId },
          reconnection:         true,
          reconnectionDelay:    2000,
          reconnectionDelayMax: 15000,
          reconnectionAttempts: Infinity,
        });
        socketRef.current = socket;
        socket.once("connect", () => {
          bootstrap(); // server is back — re-run full bootstrap
          socket.disconnect();
        });
      }
    }

    // ── Sync queue flush function ────────────────────────────────────────────
    // Retries any ADD_ITEM / REMOVE_ITEM / BILL_REQUEST entries that failed
    // while the device was offline.  Called on reconnect and every 30 s.
    async function flushSyncQueue() {
      const currentOutletId = outletRef.current?.id || branchConfig?.outletId;
      await syncFlushQueue(async (entry) => {
        if (entry.action === SYNC_ACTION.ADD_ITEM) {
          // Check server first — item may have arrived via a later socket update.
          // Re-add only if it's genuinely missing from the server order.
          const serverOrder = await api.get(
            `/operations/order?tableId=${entry.payload.tableId}&outletId=${entry.payload.outletId || currentOutletId}`
          ).catch(() => null);
          // entry.payload.item.id is the MENU item ID (not an order-item UUID).
          // Server order items have `menuItemId` = menu item ID and `id` = order UUID.
          // Must compare by menuItemId, not id, to detect already-synced items.
          const payloadMenuItemId = entry.payload.item.menuItemId || entry.payload.item.id;
          const alreadyThere = (serverOrder?.items || []).some(
            i => String(i.menuItemId) === String(payloadMenuItemId)
          );
          if (!alreadyThere) {
            await api.post("/operations/order/item", entry.payload);
          }
        } else if (entry.action === SYNC_ACTION.REMOVE_ITEM) {
          await api.delete("/operations/order/item", entry.payload);
        } else if (entry.action === SYNC_ACTION.BILL_REQUEST) {
          await api.post("/operations/bill-request", entry.payload);
        }
      });
    }

    // ── Print queue flush function ───────────────────────────────────────────
    // Passes sendToThermalPrinter (Capacitor TCP) lazily so printQueue.js stays
    // free of Capacitor imports.  Retries failed prints every 10 s.
    async function flushPrints() {
      const { sendToThermalPrinter } = await import("./lib/thermalPrint.js");
      const { withPrinterRediscovery } = await import("./lib/printerRediscover.js");
      // If the printer's IP changed (DHCP after power cut), ask the desktop POS
      // where it moved, save the new IP and retry once.
      await printFlushQueue(withPrinterRediscovery(sendToThermalPrinter));
    }
    function onPrinterMoved(e) {
      toast(`🖨️ Printer moved to ${e.detail?.newIp} — fixed automatically`, { duration: 4000 });
    }
    window.addEventListener("dinex:printer-moved", onPrinterMoved);

    bootstrap();

    // Start background retry workers
    const stopWorker      = startRetryWorker(flushSyncQueue);   // sync mutations every 30 s
    const stopPrintWorker = startPrintWorker(flushPrints);      // print queue retries every 10 s

    // Immediate flush on print: kotPrint / printBill dispatch this event right after
    // enqueue() so the first attempt fires NOW (same timing as before), while the
    // 10 s worker only handles retries after failure.
    window.addEventListener("dinex:flush-prints", flushPrints);

    // Sync queue detected a 401 — device token expired, retries stopped.
    function onAuthExpired() {
      toast.error("Device session expired. Please re-pair your device.", { duration: 7000 });
    }
    window.addEventListener("dinex:auth-expired", onAuthExpired);

    // When user manually saves POS IP in Settings, reconnect the local socket immediately
    // so live order sync works without an app restart.
    function onPosIpChanged(e) {
      const ip = e.detail?.ip;
      if (ip) connectLocalSocketRef.current?.(ip);
    }
    window.addEventListener("dinex:pos-ip-changed", onPosIpChanged);

    return () => {
      socketRef.current?.disconnect();
      localSocketRef.current?.disconnect();
      stopWorker();
      stopPrintWorker();
      window.removeEventListener("dinex:flush-prints", flushPrints);
      window.removeEventListener("dinex:printer-moved", onPrinterMoved);
      window.removeEventListener("dinex:auth-expired", onAuthExpired);
      window.removeEventListener("dinex:pos-ip-changed", onPosIpChanged);
    };
  }, [branchConfig]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Check for Captain app updates (shown in drawer, not top banner) ──────
  useEffect(() => {
    const API_BASE = (import.meta.env.VITE_API_BASE_URL || "https://api.dinexpos.in/api/v1");
    function checkUpdate() {
      fetch(`${API_BASE}/app-versions`, { cache: "no-store" })
        .then(r => r.json())
        .then(data => {
          const latest = data?.captain;
          if (!latest?.version) return;
          const pa = APP_VERSION.split(".").map(Number);
          const pb = latest.version.split(".").map(Number);
          let newer = false;
          for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
            if ((pb[i] || 0) > (pa[i] || 0)) { newer = true; break; }
            if ((pb[i] || 0) < (pa[i] || 0)) break;
          }
          if (newer) setUpdateInfo(latest);
        })
        .catch(() => {});
    }
    checkUpdate();
    const t = setInterval(checkUpdate, 30 * 60 * 1000);
    return () => clearInterval(t);
  }, []);

  // ── Select table ──────────────────────────────────────────────────────────
  // TAP → free tables open menu directly; occupied tables open order screen
  async function handleSelectTable(tableId, area) {
    const existingOrder = orders[tableId];
    const isOccupied = (existingOrder?.items || []).filter(i => !i.isVoided && !i.isComp).length > 0;
    await openOrderScreen(tableId, area, isOccupied ? null : "menu");
  }

  // LONG PRESS on occupied table → show action sheet (Merge/Transfer/Split/Print Bill)
  function handleLongPressTable(tableId, area) {
    const existingOrder = orders[tableId];
    const isOccupied = (existingOrder?.items || []).filter(i => !i.isVoided && !i.isComp).length > 0;
    if (isOccupied) {
      setActionTableId(tableId);
      setActionArea(area);
    }
  }

  // Extracted so both direct-tap and "Edit Order" from action sheet call the same logic
  // autoOpen: null | "menu" | "transfer" | "merge" | "split" — immediately opens the relevant screen/modal
  async function openOrderScreen(tableId, area, autoOpen = null) {
    setOrders((prev) => {
      if (prev[tableId]) return prev;
      const t = area.tables.find((x) => x.id === tableId);
      if (!t) return prev;
      return { ...prev, [tableId]: buildBlankOrder(t, area) };
    });
    setActionTableId(null);   // close action sheet if open
    setAutoOpenAction(autoOpen);
    setSelectedTableId(tableId);
    setSelectedArea(area);

    // Block synthesized browser click (fired ~300ms after touchend on Android WebView)
    // from hitting the newly-rendered OrderScreen at the same coordinates.
    const main = document.querySelector(".app-main");
    if (main) {
      main.style.pointerEvents = "none";
      setTimeout(() => { main.style.pointerEvents = ""; }, 380);
    }

    try {
      const serverOrder = await api.get(`/operations/order?tableId=${tableId}${outlet?.id ? `&outletId=${outlet.id}` : ""}&captain=true`);
      setOrders((prev) => {
        const localState = prev[tableId];
        const serverItems = serverOrder.items || [];
        const localItems = localState?.items || [];

        // Use server as base when: no local items, OR the local order is from a
        // different seating (different orderNumber). Never mix items across seatings.
        const differentSeating =
          localState?.orderNumber != null &&
          serverOrder.orderNumber != null &&
          Number(localState.orderNumber) !== Number(serverOrder.orderNumber);

        if (localItems.length === 0 || differentSeating) {
          return {
            ...prev,
            [tableId]: {
              ...serverOrder,
              assignedWaiter: serverOrder.assignedWaiter || localState?.assignedWaiter || null,
              items: serverItems,
            },
          };
        }

        // Local items exist — captain's qty/notes/GST are authoritative (local-first).
        // Server is only used to resolve temp IDs and pick up sentToKot status.
        const serverByMenuItemId = new Map();
        const serverById = new Map();
        serverItems.forEach(si => {
          serverById.set(si.id, si);
          if (si.menuItemId) serverByMenuItemId.set(si.menuItemId, si);
        });
        const localMenuItemIds = new Set(localItems.filter(li => li.menuItemId).map(li => li.menuItemId));
        const localIds = new Set(localItems.map(li => li.id));

        // Resolve temp IDs; pick up sentToKot from server; keep local qty/notes/GST
        const resolvedLocal = localItems.map(li => {
          const si = serverById.get(li.id) || (li.menuItemId ? serverByMenuItemId.get(li.menuItemId) : null);
          if (!si) return li;
          return { ...li, id: si.id, sentToKot: si.sentToKot ?? li.sentToKot };
        });

        // Add items that appeared on server but aren't in local at all
        // (e.g. another device added and KOT'd them while captain was away).
        // Only include sentToKot items — unsent ones arrive via socket anyway.
        const serverNewSent = serverItems.filter(si =>
          si.sentToKot && !localMenuItemIds.has(si.menuItemId) && !localIds.has(si.id)
        );

        return {
          ...prev,
          [tableId]: {
            ...serverOrder,
            assignedWaiter: serverOrder.assignedWaiter || localState?.assignedWaiter || null,
            items: [...resolvedLocal, ...serverNewSent],
          },
        };
      });
    } catch (err) {
      console.warn(`[captain] open table failed for ${tableId}:`, err.message);
    }
  }

  // ── Force-clear a stuck table (no items, but floor shows occupied) ─────────
  function handleForceClearTable(tableId) {
    setOrders((prev) => {
      const { [tableId]: _removed, ...rest } = prev;
      return rest;
    });
    socketRef.current?.emit("order:update", {
      outletId: outlet?.id,
      order: { tableId, items: [], isClosed: false },
    });
    localSocketRef.current?.emit("order:update", { order: { tableId, items: [], isClosed: false } });
    lsRemove(`captain_courses_${tableId}`);
    setSelectedTableId(null);
  }

  // ── Mark table as free (optimistic clear from confirm dialog) ────────────
  function handleMarkFree(tableId) {
    delete orderVersionsRef.current[tableId];
    setOrders(prev => { const { [tableId]: _, ...rest } = prev; return rest; });
    socketRef.current?.emit("order:update", {
      outletId: outlet?.id,
      order: { tableId, items: [], isClosed: false },
    });
    localSocketRef.current?.emit("order:update", { order: { tableId, items: [], isClosed: false } });
    lsRemove(`captain_courses_${tableId}`);
    setActionTableId(null);
    setConfirmFreeTable(null);
  }

  // ── Update order (local + cloud socket + local socket) ───────────────────
  function handleUpdateOrder(nextOrderOrFn) {
    // Accepts either a plain order object or a functional updater (tableId, prevOrder) => nextOrder.
    // The functional form lets callers avoid closing over a stale `order` prop — they receive
    // the latest committed state and return only the changed order.
    if (typeof nextOrderOrFn === "function") {
      setOrders((p) => {
        const { tableId, order: nextOrder } = nextOrderOrFn(p);
        if (!nextOrder) return p;
        socketRef.current?.emit("order:update",      { outletId: outlet?.id, order: nextOrder });
        localSocketRef.current?.emit("order:update", { order: nextOrder });
        return { ...p, [tableId]: nextOrder };
      });
      return;
    }
    const nextOrder = nextOrderOrFn;
    // Do NOT override nextOrder.updatedAt with Date.now() (captain's device clock).
    // Captain's clock can be ahead of the Railway server clock. If we stamp Date.now() here,
    // POS accepts the optimistic broadcast at T_captain and then rejects all later server
    // broadcasts at T_server < T_captain (stale-write guard blocks them as "stale").
    // Callers that genuinely need a fresh timestamp (table transfer, merge, split bill)
    // already set updatedAt: Date.now() on the order before calling this function.
    setOrders((p) => ({ ...p, [nextOrder.tableId]: nextOrder }));
    socketRef.current?.emit("order:update",      { outletId: outlet?.id, order: nextOrder });
    localSocketRef.current?.emit("order:update", { order: nextOrder });
  }

  // ── Settle bill from captain (UPI / Card only, permission-gated) ────────
  // Flow mirrors cashier settlement: assign bill no → record payment → close order.
  async function handleSettleBill(tableId, method, orderOverride) {
    // Use the order captured when the captain tapped "Collect" (orderOverride), not
    // orders[tableId] which may already be blank Order 2 by the time UPI/Card is tapped.
    const order = orderOverride || orders[tableId];
    if (!order?.items?.length) { toast.error("No items to settle"); return; }
    setSettleTarget(null);

    const billable   = (order.items || []).filter(i => !i.isVoided && !i.isComp);
    const subtotal   = billable.reduce((s, i) => s + (i.price || 0) * (i.quantity || 0), 0);
    const discount   = Math.min(order.discountAmount || 0, subtotal);
    const afterDisc  = subtotal - discount;
    const inclusive  = outlet?.gstTreatment === "inclusive";
    const defTaxRate = outlet?.defaultTaxRate ?? 0;
    const taxTotal   = billable.reduce((s, i) => {
      const lineAmt   = (i.price || 0) * (i.quantity || 0);
      const lineAfter = subtotal > 0 ? lineAmt * (afterDisc / subtotal) : lineAmt;
      const rate      = (i.taxRate != null && i.taxRate !== "") ? Number(i.taxRate) : defTaxRate;
      return s + lineAfter * rate / (inclusive ? (100 + rate) : 100);
    }, 0);
    const baseTotal  = inclusive ? afterDisc : afterDisc + taxTotal;
    const roundOff   = outlet?.roundOff !== false ? Math.round(baseTotal) - baseTotal : 0;
    const total      = Math.round((baseTotal + roundOff) * 100) / 100;

    try {
      let settledOrder = { ...order };
      try {
        const _outletId = outlet?.id || branchConfig?.outletId;
        const result = (await tryLocalPOS("POST", "/operations/assign-bill-no", { outletId: _outletId, tableId }))
          ?? await api.post("/operations/assign-bill-no", { outletId: _outletId, tableId });
        if (result?.billNo != null) {
          settledOrder = { ...settledOrder, billNo: result.billNo, billNoMode: result.billNoMode, billNoFY: result.billNoFY };
        }
      } catch (err) {
        console.warn("[captain] settle: assign-bill-no failed:", err.message);
      }

      try {
        await api.post("/operations/payment", {
          outletId:  outlet?.id || branchConfig?.outletId,
          tableId,
          method,
          amount:    total,
          actorName: loggedInStaff?.name || null,
        });
      } catch (payErr) {
        toast.error("Payment could not be recorded — check connection and try again");
        console.error("[captain] settle: payment failed:", payErr);
        return;
      }

      const closedOrder = {
        ...settledOrder,
        isClosed:    true,
        closedAt:    new Date().toISOString(),
        payments:    [...(settledOrder.payments || []), { method, amount: total }],
        captainName: loggedInStaff?.name || null,
      };
      try {
        const _outletId = outlet?.id || branchConfig?.outletId;
        const localClosed = await tryLocalPOS("POST", "/operations/closed-order", { outletId: _outletId, order: closedOrder });
        if (!localClosed) {
          await api.post("/operations/closed-order", { outletId: _outletId, order: closedOrder });
        }
      } catch (closeErr) {
        // Payment was recorded but the bill close failed. Retrying settle will
        // re-attempt only closed-order (payment step already returned above).
        toast.error("Payment recorded but bill not closed — tap Collect again to finish");
        console.error("[captain] settle: closed-order failed after payment:", closeErr);
        return;
      }

      setOrders(prev => {
        const { [tableId]: _, ...rest } = prev;
        return rest;
      });
      // Notify POS on local WiFi immediately without waiting for cloud socket re-broadcast
      localSocketRef.current?.emit("order:update", { order: closedOrder });
      lsRemove(`captain_courses_${tableId}`);
      // Remove this specific order's bill alert immediately — don't wait for socket echo.
      // Sweep by tableId+orderNumber to catch both the expected key and any orphaned
      // UUID-keyed entry created when orderNumber was null during initial set.
      setBillAlerts(prev => {
        const num = order.orderNumber;
        const tid = order.tableId;
        const cleaned = Object.fromEntries(
          Object.entries(prev).filter(([, v]) =>
            !(v.tableId === tid &&
              (num == null || v.orderNumber == null || String(v.orderNumber) === String(num)))
          )
        );
        return Object.keys(cleaned).length === Object.keys(prev).length ? prev : cleaned;
      });
      if (tableId === selectedTableId) setSelectedTableId(null);
      toast.success(`₹${total.toLocaleString("en-IN")} collected via ${method.toUpperCase()}`);

      // Prune stale queued bill print jobs so they don't auto-fire on printer reconnect
      const tLabel = order.isCounter
        ? (order.onlinePlatform ? `${order.onlinePlatform} #${order.ticketNumber}` : `Token #${order.ticketNumber}`)
        : `${order.tableNumber}${order.areaName ? " · " + order.areaName : ""}`;
      clearBillJobsByTable(tLabel);
      // Prune stale BILL_REQUEST sync queue entries so they can't turn a new order blue
      clearBillRequestsByTable(tableId);
    } catch (err) {
      toast.error("Settlement failed — check connection and try again");
      console.error("[captain] settle bill failed:", err);
    }
  }

  // ── Persist guest count to backend so it survives syncs ──────────────────
  async function handleUpdateGuests(tableId, guests) {
    if (!tableId) return;
    // Build the updated order inside the functional updater so concurrent socket
    // updates (e.g. KOT status) received between the last render and this call
    // are not silently overwritten by a stale `orders[tableId]` snapshot.
    setOrders((prev) => {
      const order = prev[tableId];
      if (!order) return prev;
      return { ...prev, [tableId]: { ...order, guests } };
    });
    try {
      await api.post(`/operations/orders/${tableId}/guests`, {
        outletId: outlet?.id || branchConfig?.outletId,
        guests,
      });
    } catch (err) {
      console.warn("[captain] updateGuests failed:", err.message);
    }
  }

  // ── Local-first helper — try POS HTTP server (LAN) before going to cloud ───
  async function tryLocalPOS(method, path, body, timeoutMs = 1000) {
    const ip = localStorage.getItem("captain_local_server_ip")?.trim();
    if (!ip) return null;
    try {
      const opts = {
        method,
        headers: { "Content-Type": "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      };
      if (body) opts.body = JSON.stringify(body);
      const resp = await fetch(`http://${ip}:4001${path}`, opts);
      if (!resp.ok) return null;
      return await resp.json();
    } catch {
      return null;
    }
  }

  // ── Remove unsent item from order (DELETE to backend so it doesn't ghost) ──
  // Root cause of the "stuck item" bug: socket order:update only relays to other
  // devices but never updates the backend memory store. So a removed item stays
  // on the server and comes back on next sync.
  // For unsent items: DELETE /order/item removes from the server store entirely.
  // For sent (KOT'd) items: DELETE is a no-op on the server — use PATCH /order/item
  // (void) instead, which marks isVoided:true so the item never reappears on restart.
  async function handleRemoveItem(itemId) {
    const tableId = selectedTableId;
    if (!tableId || !itemId) return;

    // Capture sentToKot state BEFORE the optimistic update removes the item
    const existingItem = orders[tableId]?.items?.find(i => i.id === itemId);
    const isSentToKot  = !!existingItem?.sentToKot;

    // Optimistic local remove immediately
    setOrders((prev) => {
      const order = prev[tableId];
      if (!order) return prev;
      const deletedIds = [...(order._deletedItemIds || []), itemId].slice(-50);
      const next = {
        ...order,
        items: order.items.filter((i) => i.id !== itemId),
        _deletedItemIds: deletedIds,
        updatedAt: Date.now(),
      };
      socketRef.current?.emit("order:update",      { outletId: outlet?.id, order: next });
      localSocketRef.current?.emit("order:update", { order: next });
      return { ...prev, [tableId]: next };
    });

    const outletId  = outlet?.id || branchConfig?.outletId;
    const actorName = loggedInStaff?.name || "Captain";

    if (isSentToKot) {
      // Item was already KOT'd — DELETE is a server no-op. Use void (PATCH) instead
      // so the server marks isVoided:true and the item doesn't reappear on reconnect.
      const voidPayload = { tableId, outletId, itemId, voidReason: "Voided by captain", actorName, isGhostVoid: false };
      try {
        const localOk = await tryLocalPOS("PATCH", "/operations/order/item", voidPayload);
        // Always sync to cloud so the server record is permanent
        api.patch(`/operations/order/item`, voidPayload).catch(err =>
          console.warn("[captain] voidItem cloud sync failed:", err.message)
        );
        if (!localOk) console.warn("[captain] voidItem local not available — cloud only");
      } catch (err) {
        console.warn("[captain] voidItem (sent) failed:", err.message);
      }
      return;
    }

    // Persist removal to backend — prevents item ghosting on POS after sync
    const removeMutationId = `mut-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const removePayload = {
      tableId,
      outletId,
      itemId,
      actorName,
      mutationId:       removeMutationId,
      expectedVersion:  orderVersionsRef.current[tableId],
    };
    // Try local POS first — single write path. On LAN: local wins, cloud syncs in background.
    const localDeleteResult = await tryLocalPOS("DELETE", "/operations/order/item", removePayload);
    if (localDeleteResult) {
      api.delete(`/operations/order/item`, removePayload)
        .then(result => {
          if (result?.orderVersion != null) orderVersionsRef.current[tableId] = result.orderVersion;
        })
        .catch(err => {
          console.warn("[captain] removeItem cloud sync failed — queuing:", err.message);
          const { expectedVersion: _ev, ...queuePayload } = removePayload;
          syncEnqueue(SYNC_ACTION.REMOVE_ITEM, queuePayload);
        });
      return;
    }
    try {
      const result = await api.delete(`/operations/order/item`, removePayload);
      if (result?.orderVersion != null) orderVersionsRef.current[tableId] = result.orderVersion;
    } catch (err) {
      if (err.status === 409 && err.body?.error === "VERSION_CONFLICT") {
        const newVersion = err.body.currentOrder?.orderVersion;
        if (newVersion != null) orderVersionsRef.current[tableId] = newVersion;
        // Retry once with the server's current version — same mutationId
        try {
          const retryResult = await api.delete(`/operations/order/item`, { ...removePayload, expectedVersion: newVersion });
          if (retryResult?.orderVersion != null) orderVersionsRef.current[tableId] = retryResult.orderVersion;
          return;
        } catch (_) { /* fall through to sync queue */ }
      }
      console.warn("[captain] removeItem sync failed — queuing for retry:", err.message);
      // Strip expectedVersion so the sync-queue replay bypasses the version check
      const { expectedVersion: _ev, ...queuePayload } = removePayload;
      syncEnqueue(SYNC_ACTION.REMOVE_ITEM, queuePayload);
    }
  }

  // ── Add item (POST to backend, reconcile) ─────────────────────────────────
  async function handleAddItem(item) {
    const tableId = selectedTableId;
    if (!tableId) return;
    // Resolve station: match by category ID first, then fall back to category name
    // (handles ID type mismatches between Owner Console and menu API).
    const itemCatName = (item.category || item.categoryName || "").trim().toLowerCase();
    const rawStation = item.station || item.stationName ||
      kitchenStations.find(s =>
        (Array.isArray(s.categories) && s.categories.some(cid => String(cid) === String(item.categoryId))) ||
        (Array.isArray(s.categoryNames) && s.categoryNames.some(n => n.trim().toLowerCase() === itemCatName))
      )?.name || "";
    // Don't persist fallback station names — they break KDS routing
    const resolvedStation = (rawStation === "Main Kitchen" || rawStation === "Main kitchen" || rawStation === "Unassigned") ? "" : rawStation;

    // Immediate local state update via functional updater — always reads the latest
    // committed state, not a captured prop. Two rapid taps queue two updaters; React
    // runs them sequentially, so the second updater sees the item the first one added
    // and correctly increments qty instead of creating a ghost duplicate row.
    const catObj = categories.find(
      c => String(c.id) === String(item.categoryId) || c.name === (item.categoryName || item.category)
    );
    const resolvedCategoryName = catObj?.name || item.categoryName || item.category || "";

    setOrders(prev => {
      const local = prev[tableId];
      if (!local) return prev;
      const items = [...(local.items || [])];
      const idx = items.findIndex(i => String(i.menuItemId) === String(item.id) && !i.sentToKot && !i.isVoided);
      if (idx >= 0) {
        items[idx] = { ...items[idx], quantity: (items[idx].quantity || 1) + 1 };
      } else {
        const newEntry = {
          id:           `item-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          menuItemId:   item.id,
          name:         item.name,
          price:        parsePriceNumber(item.price || item.basePrice),
          quantity:     1,
          sentToKot:    false,
          note:         "",
          station:      resolvedStation,
          categoryId:   item.categoryId || "",
          categoryName: resolvedCategoryName,
          taxRate:      item.taxRate != null ? Number(item.taxRate) : null,
        };
        if (posConfig?.newItemPosition === "top") {
          items.unshift(newEntry);
        } else {
          items.push(newEntry);
        }
      }
      return { ...prev, [tableId]: { ...local, items } };
    });

    // Block order:updated socket events for this table while REST call is in flight.
    // Server echoes back order:updated after processing the add — without this guard,
    // the echo (with server qty) overwrites the captain's local qty adjustments.
    // Generate mutationId once — reused in syncEnqueue on failure so retries carry the same id.
    const addMutationId = `mut-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    addItemInFlightRef.current[tableId] = (addItemInFlightRef.current[tableId] || 0) + 1;
    const addItemPayload = {
      tableId,
      outletId: outlet?.id || branchConfig?.outletId,
      item: {
        id:           item.id,
        menuItemId:   item.menuItemId || item.id,
        name:         item.name,
        price:        item.price,
        quantity:     1,
        note:         item.note || "",
        stationName:  resolvedStation,
        categoryId:   item.categoryId || "",
        categoryName: item.categoryName || item.category || "",  // for backend name-based routing
        taxRate:      item.taxRate != null ? Number(item.taxRate) : null,
      },
      actorName:       loggedInStaff?.name || "Captain",
      mutationId:      addMutationId,
      expectedVersion: orderVersionsRef.current[tableId],
    };
    // Try local POS first — single write path. On LAN: local wins, cloud syncs in background.
    // Off LAN (local returns null): fall through to cloud as primary (original behaviour).
    const localAddResult = await tryLocalPOS("POST", "/operations/order/item", addItemPayload);
    if (localAddResult) {
      // Local success — cloud is background-only for permanent record + temp-ID resolution
      api.post("/operations/order/item", addItemPayload)
        .then(serverOrder => {
          if (!serverOrder) return;
          if (serverOrder?.orderVersion != null) orderVersionsRef.current[tableId] = serverOrder.orderVersion;
          // Resolve temp IDs → real server UUIDs (cloud response is authoritative for IDs)
          setOrders((prev) => {
            const local = prev[tableId];
            if (!local) return prev;
            const serverByMenuItemId = new Map();
            (serverOrder.items || []).forEach(si => { if (si.menuItemId) serverByMenuItemId.set(si.menuItemId, si); });
            const resolvedLocal = (local.items || []).map(li => {
              if (li.sentToKot || !li.menuItemId) return li;
              const si = serverByMenuItemId.get(li.menuItemId);
              if (si && li.id !== si.id) return { ...li, id: si.id };
              return li;
            });
            const seenIds = new Map();
            const deduplicatedLocal = [];
            for (const li of resolvedLocal) {
              if (seenIds.has(li.id)) {
                seenIds.get(li.id).quantity = (seenIds.get(li.id).quantity || 1) + (li.quantity || 1);
              } else {
                const copy = { ...li };
                seenIds.set(li.id, copy);
                deduplicatedLocal.push(copy);
              }
            }
            return { ...prev, [tableId]: { ...local, items: deduplicatedLocal } };
          });
        })
        .catch(err => {
          console.warn("[captain] addItem cloud sync failed — queuing:", err.message);
          syncEnqueue(SYNC_ACTION.ADD_ITEM, {
            tableId,
            outletId: outlet?.id || branchConfig?.outletId,
            item: addItemPayload.item,
            actorName: addItemPayload.actorName,
            mutationId: addMutationId,
          });
        });
      setTimeout(() => {
        addItemInFlightRef.current[tableId] = Math.max(0, (addItemInFlightRef.current[tableId] || 1) - 1);
        if ((addItemInFlightRef.current[tableId] || 0) === 0) {
          api.get(`/operations/order/${tableId}`).then(sv => {
            if (!sv?.isClosed) return;
            setOrders(prev => {
              const cur = prev[tableId];
              if (!cur || cur.isClosed) return prev;
              if (cur.orderNumber == null) return prev;
              if (sv.orderNumber != null && Number(cur.orderNumber) !== Number(sv.orderNumber)) return prev;
              const { [tableId]: _, ...rest } = prev;
              return rest;
            });
          }).catch(() => {});
        }
      }, 300);
      return;
    }
    try {
      let serverOrder = await api.post("/operations/order/item", addItemPayload).catch(async (err) => {
        if (err.status === 409 && err.body?.error === "VERSION_CONFLICT") {
          const newVersion = err.body.currentOrder?.orderVersion;
          if (newVersion != null) orderVersionsRef.current[tableId] = newVersion;
          // Retry once with the server's current version — same mutationId
          return await api.post("/operations/order/item", { ...addItemPayload, expectedVersion: newVersion });
        }
        throw err;
      });
      // Local state is the source of truth for qty, note, taxRate (GST).
      // Server response is used ONLY to resolve temp IDs → real server UUIDs,
      // and to pick up items added by another device (e.g. POS) while in flight.
      setOrders((prev) => {
        const local = prev[tableId];
        if (!local) return prev;

        // Build server lookup for temp-ID resolution
        const serverByMenuItemId = new Map();
        (serverOrder.items || []).forEach(si => {
          if (si.menuItemId) serverByMenuItemId.set(si.menuItemId, si);
        });

        // Start from local items — preserve qty, note, taxRate, sentToKot unchanged.
        // Only swap temp IDs for real server UUIDs on unsent items.
        const resolvedLocal = (local.items || []).map(li => {
          if (li.sentToKot || !li.menuItemId) return li;
          const si = serverByMenuItemId.get(li.menuItemId);
          if (si && li.id !== si.id) {
            return { ...li, id: si.id }; // resolve temp ID → real UUID only
          }
          return li;
        });

        // Deduplicate by ID: a rapid double-tap can create two local items that both
        // resolve to the same server UUID (via serverByMenuItemId). Merge their quantities
        // so captain shows 1 row with correct qty instead of 2 ghost rows.
        const seenIds = new Map();
        const deduplicatedLocal = [];
        for (const li of resolvedLocal) {
          if (seenIds.has(li.id)) {
            seenIds.get(li.id).quantity = (seenIds.get(li.id).quantity || 1) + (li.quantity || 1);
          } else {
            const copy = { ...li };
            seenIds.set(li.id, copy);
            deduplicatedLocal.push(copy);
          }
        }

        const newTableState = {
          ...serverOrder,
          assignedWaiter: serverOrder.assignedWaiter || local.assignedWaiter || null,
          items: deduplicatedLocal,
          // Use server timestamp so POS.updatedAt stays in sync with server clock.
          // Using Date.now() (captain's device clock) can be ahead of the Railway server
          // clock, which causes POS to reject the post-KOT order:updated broadcast.
          updatedAt: serverOrder.updatedAt || Date.now(),
        };
        return { ...prev, [tableId]: newTableState };
      });
      // Track server version for conflict detection on next mutation.
      if (serverOrder?.orderVersion != null) orderVersionsRef.current[tableId] = serverOrder.orderVersion;
      // Do NOT broadcast to POS here — unsent items must not appear on POS
      // before KOT is sent. doSendKOT emits the reconciled order to POS after
      // KOT is confirmed, which is the correct trigger.
      // Unblock after a short delay to absorb any late-arriving server echo.
      // The reconciled state is already set above; the delay just ensures the echo
      // (which may be in transit) is discarded rather than overwriting our merged state.
      // After unblocking, re-check server state in case a settlement arrived during this window.
      setTimeout(() => {
        addItemInFlightRef.current[tableId] = Math.max(0, (addItemInFlightRef.current[tableId] || 1) - 1);
        if ((addItemInFlightRef.current[tableId] || 0) === 0) {
          api.get(`/operations/order/${tableId}`).then(sv => {
            if (!sv?.isClosed) return;
            setOrders(prev => {
              const cur = prev[tableId];
              if (!cur || cur.isClosed) return prev;
              if (cur.orderNumber == null) return prev;
              if (sv.orderNumber != null && Number(cur.orderNumber) !== Number(sv.orderNumber)) return prev;
              const { [tableId]: _, ...rest } = prev;
              return rest;
            });
          }).catch(() => {});
        }
      }, 300);
    } catch (err) {
      console.warn("[captain] addItem sync failed — queuing for retry:", err.message);
      // Decrement immediately on error — no server echo will arrive
      addItemInFlightRef.current[tableId] = Math.max(0, (addItemInFlightRef.current[tableId] || 1) - 1);
      // Notify waiter so they don't send KOT before the item is saved
      toast("Item queued — wait a moment before sending KOT", { icon: "⏳", duration: 4000 });
      syncEnqueue(SYNC_ACTION.ADD_ITEM, {
        tableId,
        outletId:  outlet?.id || branchConfig?.outletId,
        item: {
          id:           item.id,
          menuItemId:   item.menuItemId || item.id,
          name:         item.name,
          price:        item.price,
          quantity:     1,
          note:         item.note || "",
          stationName:  (() => {
            const raw = item.station || item.stationName ||
              kitchenStations.find(s =>
                (Array.isArray(s.categories) && s.categories.some(cid => String(cid) === String(item.categoryId))) ||
                (Array.isArray(s.categoryNames) && s.categoryNames.some(n => n.trim().toLowerCase() === (item.category || item.categoryName || "").trim().toLowerCase()))
              )?.name || "";
            return (raw === "Main Kitchen" || raw === "Main kitchen" || raw === "Unassigned") ? "" : raw;
          })(),
          categoryId:   item.categoryId || "",
          categoryName: item.categoryName || item.category || "",
          taxRate:      item.taxRate != null ? Number(item.taxRate) : null,
        },
        actorName:  loggedInStaff?.name || "Captain",
        mutationId: addMutationId,
      });
    }
  }

  // ── Send KOT — step 1: show waiter picker ─────────────────────────────────
  // tableId is optional — falls back to selectedTableId (existing call sites unaffected)
  // itemIds (Set) is optional — when provided, only those items are sent (coursing)
  function handleSendKOT(tableId, itemIds = null) {
    const tid   = tableId || selectedTableId;
    const order = orders[tid];
    if (!order) return;
    const allUnsent = (order.items || []).filter((i) => !i.sentToKot);
    const unsent = itemIds ? allUnsent.filter((i) => itemIds.has(i.id)) : allUnsent;
    if (!unsent.length) return;
    const currentWaiter = order.assignedWaiter || null;
    const stillValid = waiterStaff.some((s) => s.name === currentWaiter);
    setPickedWaiter(stillValid ? currentWaiter : null);
    setKotPendingTableId(tid);
    // Snapshot the exact item IDs captain intends to send — prevents items
    // added by POS (arrived via socket before this tap) from being silently
    // included if doSendKOT re-reads a wider unsent list.
    setKotPendingItemIds(itemIds ?? new Set(unsent.map(i => i.id)));
    // Protect unsent items from socket overwrites while picker is visible
    kotPickerTableRef.current = tid;
    setShowWaiterPick(true);
  }

  // ── Send KOT — step 2: actually send after waiter is confirmed ─────────────
  // waiterName = the staff member assigned to serve this table's order
  // itemIds (Set) is optional — when provided (coursing), only those items are sent
  async function doSendKOT(tableId, waiterName, itemIds = null) {
    const tid    = tableId || selectedTableId;
    // Synchronous in-flight guard — prevents double-tap from firing two KOT requests.
    // kotInFlightRef is set below (line ~1117) before the first await, so the second
    // invocation always sees it and exits before any network call is made.
    if (kotInFlightRef.current.has(tid)) return;
    const order  = orders[tid];
    if (!order) return;
    // Ensure selectedTableId is set so post-KOT state updates work correctly
    if (tid !== selectedTableId) setSelectedTableId(tid);
    const allUnsent = (order.items || []).filter((i) => !i.sentToKot);
    const unsent = itemIds ? allUnsent.filter((i) => itemIds.has(i.id)) : allUnsent;
    if (!unsent.length) return;

    // Guard: outletId must be present — KOT API rejects without it (no KDS delivery)
    const effectiveOutletId = outlet?.id || branchConfig?.outletId;
    if (!effectiveOutletId) {
      console.error("[captain] KOT blocked — outletId missing from both outlet state and branchConfig");
      toast.error("Setup error: outlet not configured. Please re-open the app.");
      return;
    }

    const actorName    = loggedInStaff?.name || "Captain";
    // waiterName comes from the picker. If picker returned null (e.g. "None" selected or
    // no waiter-role staff configured), fall back to the order's already-assigned waiter
    // so the name persists across multiple KOTs on the same table.
    const waiterToShow = waiterName || order.assignedWaiter || null;

    // Block ALL socket order:updated events for this table for the entire KOT flow.
    // Must be set BEFORE handleUpdateOrder (which emits order:update and can trigger a
    // server-side order:updated echo) and BEFORE the assign-waiter await (whose REST
    // handler can also emit order:updated with a server-clock timestamp that would pass
    // the stale-write guard and overwrite captain's locally-adjusted quantities).
    kotInFlightRef.current.add(tid);
    try {

    // Update captain's local state only — mark only THIS KOT's items sentToKot optimistically.
    // Use the IDs captured in `unsent` (snapshot before awaits) so items added AFTER the
    // snapshot (but before this setOrders runs) are NOT falsely marked as sent-to-kitchen.
    // Do NOT broadcast to POS here: broadcasting with Date.now() (captain's device clock)
    // poisons POS's stale-write guard, causing it to reject the post-KOT server broadcast
    // (server clock may be behind captain's clock). POS gets the correct state via the
    // post-KOT reconciliation broadcast which uses lastServerOrder.updatedAt + 1.
    const unsentIds = new Set(unsent.map(i => i.id));
    const captainKotRoundSentAt = new Date().toISOString();
    setOrders((prev) => {
      if (!prev[tid]) return prev;
      const currentOrder = prev[tid];
      const captainKotSeq = (currentOrder.kotCount || 0) + 1;
      return {
        ...prev,
        [tid]: {
          ...currentOrder,
          assignedWaiter: waiterToShow || "",
          kotCount: captainKotSeq,
          items: (currentOrder.items || []).map((i) => ({
            ...i,
            sentToKot: i.sentToKot || unsentIds.has(i.id),
            ...(unsentIds.has(i.id) ? { kotRound: captainKotSeq, kotRoundSentAt: captainKotRoundSentAt } : {}),
          })),
        },
      };
    });

    // Persist to backend so it survives POS reconnects (socket-only update is lost on reconnect)
    try {
      await api.post(`/operations/orders/${tid}/assign-waiter`, {
        waiterName: waiterToShow || "",
        actorName,
      });
    } catch (_) { /* non-critical — socket update already broadcast */ }

    // Send ALL items in ONE request — backend splits by station and assigns ONE KOT number
    // to all station-splits. This guarantees the printed slip and every KDS ticket share
    // the same KOT number. (Previous approach sent one request per station → each got a
    // different sequential number → print said #36 but North Indian KDS showed #35.)
    //
    // Safety-net dedup: if REST add-item calls for rapid double-taps haven't returned yet,
    // captain's local state can still have 2 items with the same ID at this point.
    // Merge them here so the server receives accurate quantities.
    const kotItemMap = new Map();
    const kotItems = [];
    for (const item of unsent) {
      if (kotItemMap.has(item.id)) {
        kotItemMap.get(item.id).quantity = (kotItemMap.get(item.id).quantity || 1) + (item.quantity || 1);
      } else {
        const copy = { ...item };
        kotItemMap.set(item.id, copy);
        kotItems.push(copy);
      }
    }
    const kotTableLabel = `Table ${order.tableNumber}`;
    setKotState({ phase: "sending", tableLabel: kotTableLabel, itemCount: kotItems.length });
    // Stable ID for this KOT attempt — passed to server so it can deduplicate retries
    // (e.g. response dropped on weak WiFi: captain queues it as failed and retries, but
    // server may have already processed it and assigned a KOT number).
    const clientKotId = `ckt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    let serverKots = [];
    let lastServerOrder;
    let kotApiFailed = false;
    try {
      const result = await api.post("/operations/kot", {
        outletId:    effectiveOutletId,
        tableId:     order.tableId,
        tableNumber: order.tableNumber,
        areaName:    order.areaName,
        // No stationName — backend splits by menu-item station / category / Owner config
        items:       kotItems,
        orderId:     order.id,
        actorName:   actorName,
        waiterName:  waiterToShow || "",
        source:      "captain",
        clientKotId,
      });
      if (result?.kots?.length)  serverKots = result.kots;
      else if (result?.kot)      serverKots = [result.kot];
      if (result?.order) lastServerOrder = result.order;
      if (result?.routingFallback) {
        toast("⚠ KOT sent to Unassigned — check kitchen station config", { duration: 4000 });
      }
    } catch (e) {
      console.error("[captain] KOT send failed:", e.message);
      // Queue the KOT for manual retry from the drawer
      const failedKot = {
        id:          `kot-${Date.now()}`,
        clientKotId,  // preserved so retry can be deduplicated server-side
        tableId:     order.tableId,
        tableNumber: order.tableNumber,
        areaName:    order.areaName,
        outletId:    effectiveOutletId,
        orderId:     order.id,
        items:       kotItems,
        actorName:   actorName,
        waiterName:  waiterToShow || "",
        failedAt:    new Date().toISOString(),
      };
      setPendingKots((prev) => {
        const next = [...prev, failedKot];
        savePendingKots(next);
        return next;
      });
      // Also log in shift history as "failed" so the KOTs tab shows it under Unsuccessful
      const failedKotRecord = {
        id:          failedKot.id,
        kotNumber:   null,
        tableId:     order.tableId,
        tableNumber: order.tableNumber,
        areaName:    order.areaName,
        items:       kotItems,
        sentAt:      failedKot.failedAt,
        status:      "failed",
      };
      setSentKots(prev => [failedKotRecord, ...prev]);
      saveSentKots([failedKotRecord, ...loadSentKots()]);
      toast.error("KOT queued — retry from menu when back online");
      kotApiFailed = true;
      // Rollback optimistic sentToKot=true so the captain can see and re-send these items
      setOrders((prev) => {
        if (!prev[tid]) return prev;
        return {
          ...prev,
          [tid]: {
            ...prev[tid],
            items: (prev[tid].items || []).map((i) => ({
              ...i,
              sentToKot: unsentIds.has(i.id) ? false : i.sentToKot,
            })),
          },
        };
      });
    }

    const serverKotNumber = serverKots.length ? serverKots[0].kotNumber : null;

    // ── Print KOT slips ────────────────────────────────────────────────────
    // POS-as-Server mode: when Captain knows the local POS IP, delegate ALL
    // KOT printing to POS. POS uses its own pos_printers config (single source
    // of truth) to print waiter copy + per-station copies. Falls back to local
    // printing if POS is unreachable.
    let posDelegated = false;
    let captainPrinted = false;
    try {
      const { printKOT, getWaiterKotPrinter, getKotPrinterForStation, kotAutoSendEnabled } =
        await import("./lib/kotPrint.js");
      if (kotAutoSendEnabled()) {
        const localPosIp = localStorage.getItem("captain_local_server_ip");

        if (localPosIp) {
          try {
            const res = await fetch(`http://${localPosIp}:4001/print-kot`, {
              method:  "POST",
              headers: { "Content-Type": "application/json" },
              body:    JSON.stringify({
                order,
                kots:     serverKots,
                allItems: kotItems,
                kotSeq:   serverKotNumber,
                sentBy:   actorName,
                waiter:   waiterToShow,
              }),
            });
            if (res.ok) posDelegated = true;
          } catch (err) {
            console.warn("[captain] POS /print-kot failed, falling back to local print:", err.message);
          }
        }

        if (!posDelegated) {
          // Fallback: print locally (Electron desktop or Android direct TCP)
          const waiterPrinter = getWaiterKotPrinter();
          const kotNumber     = serverKotNumber;
          printKOT(order, kotItems, waiterPrinter, kotNumber, { sentBy: actorName, waiter: waiterToShow });
          serverKots.forEach(kot => {
            const st = (kot.station || "").trim();
            if (!st || st.toLowerCase() === "main kitchen") return;
            const stPrinter = getKotPrinterForStation(st);
            if (stPrinter && stPrinter.name !== waiterPrinter?.name) {
              const kotItemIds = new Set((kot.items || []).map(i => i.id));
              const stItems    = kotItems.filter(i => kotItemIds.has(i.id));
              printKOT(order, stItems.length ? stItems : kot.items, stPrinter, kotNumber, { sentBy: actorName, waiter: waiterToShow });
            }
          });
          captainPrinted = true;
        }
      }
    } catch (_) { /* printer not configured — KDS still receives it */ }

    // ── Local WiFi path: emit kot:send to POS/KDS ─────────────────────────
    // Only emit when cloud succeeded. If cloud failed, items were rolled back to
    // sentToKot:false — sending to KDS here would diverge state (KDS has KOT,
    // Captain thinks items are unsent). Keep it consistent: fail both or succeed both.
    if (kotApiFailed) {
      setKotState(null);
      return;
    }
    localSocketRef.current?.emit("kot:send", {
      outletId:     effectiveOutletId,
      tableId:      order.tableId,
      tableNumber:  order.tableNumber,
      areaName:     order.areaName,
      items:        kotItems,
      stationGroups: serverKots
        .filter(k => {
          const st = (k.station || "").trim();
          return st && st.toLowerCase() !== "main kitchen" && st.toLowerCase() !== "unassigned";
        })
        .map(k => {
          const kotItemIds = new Set((k.items || []).map(i => i.id));
          const stItems = kotItems.filter(i => kotItemIds.has(i.id));
          return { station: k.station, items: stItems.length ? stItems : (k.items || []) };
        }),
      actorName:         actorName,
      waiterName:        waiterToShow || "",
      skipPrint:         posDelegated || captainPrinted,
      backendKotNumber:  serverKotNumber,
    });

    // Show KOT success/failure screen — only show success when API actually succeeded
    if (kotApiFailed) {
      setKotState(null);
    } else {
      setKotState({
        phase:      "success",
        kotNumber:  serverKotNumber,
        tableLabel: kotTableLabel,
        itemCount:  unsent.length,
      });
    }

    // Record in shift history so the KOTs tab can show All / Sent / Unsuccessful
    if (!kotApiFailed) {
      const sentKotRecord = {
        id:          `sent-${Date.now()}`,
        kotNumber:   serverKotNumber,
        tableId:     order.tableId,
        tableNumber: order.tableNumber,
        areaName:    order.areaName,
        items:       kotItems,
        sentAt:      new Date().toISOString(),
        status:      "sent",
      };
      setSentKots(prev => [sentKotRecord, ...prev]);
      saveSentKots([sentKotRecord, ...loadSentKots()]);
    }

    if (lastServerOrder) {
      // Compute reconciled order inside the setOrders updater so we read the freshest
      // local state. Key insight: captain's minus-taps reduce qty for ALL items locally
      // (both unsent and already-sent ones) with no REST call — server keeps the original
      // accumulated qty. We must preserve the captain's qty for EVERY item, not just
      // the unsent batch that was just KOT'd.
      let reconciledOrder = null;
      setOrders((prev) => {
        if (!prev[tid]) return prev;
        const localItems = prev[tid].items || [];
        // Map every local item's qty by id AND menuItemId from fresh prev[tid].items.
        // Using the stale `unsent` snapshot for menuItemId lookups was wrong — if any
        // handleAddItem REST calls resolved between doSendKOT start and this updater,
        // `unsent` would have stale quantities. localItems (prev[tid]) is always fresh.
        // Server lookups for ID resolution and sentToKot status
        const serverById = new Map();
        const serverByMenuItemId = new Map();
        (lastServerOrder.items || []).forEach(si => {
          serverById.set(si.id, si);
          if (si.menuItemId) serverByMenuItemId.set(si.menuItemId, si);
        });
        // Start from local items (source of truth for qty, note, taxRate).
        // Only update: real ID (resolve temp → UUID) and sentToKot status from server.
        const resolvedItems = localItems.map(li => {
          const si = serverById.get(li.id) || (li.menuItemId ? serverByMenuItemId.get(li.menuItemId) : null);
          if (!si) return li;
          return {
            ...li,
            id: si.id,
            sentToKot: si.sentToKot ?? li.sentToKot,
          };
        });
        // Deduplicate by ID (same rapid double-tap protection as handleAddItem).
        const kotSeenIds = new Map();
        const deduplicatedItems = [];
        for (const li of resolvedItems) {
          if (kotSeenIds.has(li.id)) {
            kotSeenIds.get(li.id).quantity = (kotSeenIds.get(li.id).quantity || 1) + (li.quantity || 1);
          } else {
            const copy = { ...li };
            kotSeenIds.set(li.id, copy);
            deduplicatedItems.push(copy);
          }
        }
        // updatedAt + 1 ensures the reconciled order is always exactly 1ms newer than
        // the backend's own timestamp so both captain and POS reject the stale echo.
        // billRequested: preserve captain's LOCAL knowledge — do NOT inherit from the server
        // response. If the server's order had billRequested:true from any prior state (stale
        // sync-queue replay, previous order, etc.), spreading lastServerOrder would broadcast
        // billRequested:true to POS (with updatedAt+1 winning the stale-write guard), causing
        // both apps to show "Bill ready" even when nobody requested a bill.
        const rec = {
          ...lastServerOrder,
          assignedWaiter: waiterToShow,
          items: deduplicatedItems,
          updatedAt: (lastServerOrder.updatedAt || 0) + 1,
          billRequested: prev[tid]?.billRequested ?? false,
        };
        reconciledOrder = rec;
        return { ...prev, [tid]: rec };
      });
      // Broadcast corrected quantities to POS so its guard rejects the stale server echo.
      if (reconciledOrder) {
        socketRef.current?.emit("order:update",      { outletId: effectiveOutletId, order: reconciledOrder });
        localSocketRef.current?.emit("order:update", { order: reconciledOrder });
      }
    }
    } finally {
      kotInFlightRef.current.delete(tid);
      // Re-check server state for this table — a settlement socket event may have
      // arrived and been dropped while the KOT in-flight guard was active.
      api.get(`/operations/order/${tid}`).then(serverOrder => {
        if (!serverOrder?.isClosed) return;
        setOrders(prev => {
          const cur = prev[tid];
          if (!cur || cur.isClosed) return prev;
          if (cur.orderNumber == null) return prev; // blank new order — preserve
          if (serverOrder.orderNumber != null &&
              Number(cur.orderNumber) !== Number(serverOrder.orderNumber)) return prev; // different order — preserve
          const { [tid]: _, ...rest } = prev;
          return rest;
        });
      }).catch(() => {});
    }

    setActionTableId(null);    // close action sheet if it was open
    // Note: setSelectedTableId(null) is deferred to KotProgressOverlay onClose / onAddMore
  }

  // ── Request bill ──────────────────────────────────────────────────────────
  // tableId is optional — falls back to selectedTableId
  // ── Print bill (works from OrderScreen inline or from long-press action sheet)
  async function handlePrintBill(tableId) {
    const tid   = tableId || selectedTableId;
    const order = orders[tid];
    if (!order?.items?.length || order.isClosed) { toast.error("No items to print"); return; }

    // Assign bill number from server (FY or daily, per owner-console setting).
    // Idempotent: if POS already printed and assigned a number, returns the same one.
    let printOrder = { ...order };
    try {
      const _outletId = outlet?.id || branchConfig?.outletId;
      const result = (await tryLocalPOS("POST", "/operations/assign-bill-no", { outletId: _outletId, tableId: tid }))
        ?? await api.post("/operations/assign-bill-no", { outletId: _outletId, tableId: tid });
      if (result?.billNo != null) {
        printOrder = { ...printOrder, billNo: result.billNo, billNoMode: result.billNoMode, billNoFY: result.billNoFY };
      }
    } catch (err) {
      console.warn("[captain] assign-bill-no failed:", err.message);
    }

    // Delegate bill printing to POS (POS has the printer config).
    // Falls back to local printBill() if POS is unreachable.
    const localPosIp = localStorage.getItem("captain_local_server_ip")?.trim();
    let posBillDelegated = false;
    if (localPosIp) {
      try {
        const res = await fetch(`http://${localPosIp}:4001/print-bill`, {
          method:  "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            order:       printOrder,
            items:       printOrder.items,
            outletData:  outlet || { name: branchConfig?.outletName || "Restaurant" },
            cashierName: printOrder.cashierName    || null,
            captainName: printOrder.captainName    || null,
            waiterName:  printOrder.assignedWaiter || null,
          }),
          signal: AbortSignal.timeout(15000),
        });
        if (res.ok) posBillDelegated = true;
      } catch (err) {
        console.warn("[captain] POS /print-bill failed, falling back to local print:", err.message);
      }
    }

    // Socket delegation — works when Captain is connected to POS via local WiFi
    // but /print-bill HTTP endpoint is not reachable (old POS exe or no POS IP saved).
    // POS handles printing with its own printer config — Captain needs zero printer setup.
    if (!posBillDelegated && localSocketRef.current?.connected) {
      localSocketRef.current.emit("bill:print", {
        order:       printOrder,
        items:       printOrder.items,
        outletData:  outlet || { name: branchConfig?.outletName || "Restaurant" },
        cashierName: printOrder.cashierName    || null,
        captainName: printOrder.captainName    || null,
        waiterName:  printOrder.assignedWaiter || null,
      });
      posBillDelegated = true;
    }

    if (!posBillDelegated) {
      // Last resort: local printBill() — needs captain_printers[0].ip set in Settings
      printBill(
        printOrder,
        printOrder.items,
        outlet || { name: branchConfig?.outletName || "Restaurant" },
        {
          cashierName: printOrder.cashierName    || null,
          captainName: printOrder.captainName    || null,
          waiterName:  printOrder.assignedWaiter || null,
        }
      );
    }

    // Log every bill print from Captain App for Owner Console audit trail
    api.post("/operations/reprint-log", {
      source:      "captain",
      cashier:     printOrder.captainName || printOrder.cashierName || null,
      outletName:  outlet?.name || branchConfig?.outletName,
      tableLabel:  printOrder.tableNumber || tid,
      orderNumber: printOrder.orderNumber,
      billNo:      printOrder.billNo || null,
    }).catch(() => {});

    // Mark billRequested: true — table turns blue on POS floor plan.
    // hasNextOrder: true signals POS to show "+NEW" badge while bill awaits payment.
    handleUpdateOrder({ ...printOrder, billRequested: true, hasNextOrder: true });
    toast("Printing bill…", { icon: "🖨️" });

    // Persist hasNextOrder to the backend BEFORE clearing the floor plan.
    // If we cleared first (old approach), the captain could tap the now-free table before
    // the API call landed — the backend would still have hasNextOrder=false and return the
    // old billed order instead of auto-advancing to Order 2. The captain would unknowingly
    // work on the old order and POS would show "Bill" after KOT. Awaiting first prevents
    // this race at the cost of ~200ms delay before the floor plan updates.
    const billReqMutationId = `mut-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const billReqPayload = {
      outletId:        outlet?.id,
      tableId:         tid,
      hasNextOrder:    true,
      orderNumber:     printOrder.orderNumber ?? null,
      mutationId:      billReqMutationId,
      expectedVersion: orderVersionsRef.current[tid],
    };
    try {
      await api.post("/operations/bill-request", billReqPayload);
    } catch (err) {
      if (err.status === 409 && err.body?.error === "VERSION_CONFLICT") {
        const newVersion = err.body.currentOrder?.orderVersion;
        if (newVersion != null) orderVersionsRef.current[tid] = newVersion;
        try {
          await api.post("/operations/bill-request", { ...billReqPayload, expectedVersion: newVersion });
          // retry succeeded — skip sync queue
        } catch (_) {
          // Retry also failed — queue without expectedVersion
          const { expectedVersion: _ev, ...queueBillPayload } = billReqPayload;
          syncEnqueue(SYNC_ACTION.BILL_REQUEST, queueBillPayload);
        }
      } else {
        console.warn("[captain] bill-request failed:", err.message);
        const { expectedVersion: _ev, ...queueBillPayload } = billReqPayload;
        syncEnqueue(SYNC_ACTION.BILL_REQUEST, queueBillPayload);
      }
    }

    // Remove table from captain's local state — floor plan shows it as free.
    // Backend now has hasNextOrder=true so the next openOrderScreen auto-advances.
    setOrders(prev => {
      const { [tid]: _, ...rest } = prev;
      return rest;
    });
    lsRemove(`captain_courses_${tid}`);
    if (tid === selectedTableId) setSelectedTableId(null);
    setActionTableId(null);
  }

  // ── Split bill print ──────────────────────────────────────────────────────
  // Called from SplitBill component when user taps "Print Person N" or "Print Full Bill".
  // Awaits bill-number assignment BEFORE printing so every slip has a number.
  // Each person tap gets its own unique bill number (correct behaviour).
  async function handlePrintSplitBill(tableId, items, seatLabel) {
    const tid   = tableId || selectedTableId;
    const order = orders[tid];
    if (!order || !items?.length) return;

    // 1. Assign a new bill number first — MUST complete before printing
    let printOrder = { ...order };
    try {
      const _outletId = outlet?.id || branchConfig?.outletId;
      const result = (await tryLocalPOS("POST", "/operations/assign-bill-no", { outletId: _outletId, tableId: tid }))
        ?? await api.post("/operations/assign-bill-no", { outletId: _outletId, tableId: tid });
      if (result?.billNo != null) {
        printOrder = {
          ...printOrder,
          billNo:     result.billNo,
          billNoMode: result.billNoMode,
          billNoFY:   result.billNoFY,
        };
      }
    } catch (err) {
      console.warn("[captain] assign-bill-no (split) failed:", err.message);
    }

    // 2. Print with bill number
    printBill(
      printOrder,
      items,
      outlet || { name: branchConfig?.outletName || "Restaurant" },
      {
        cashierName: printOrder.cashierName    || null,   // POS shift cashier, not the captain
        seatLabel,
        captainName: printOrder.captainName    || null,
        waiterName:  printOrder.assignedWaiter || null,
      }
    );
    toast("Printing split bill…", { icon: "🖨️" });

    // 3. Mark billRequested + notify POS
    const now = Date.now();
    const updatedOrder = { ...printOrder, billRequested: true, isSplitBill: true, updatedAt: now };
    handleUpdateOrder(updatedOrder);

    // 4. Send split bill record to backend → POS shows settlement panel
    const billableItems = (items || []).filter(i => !i.isVoided && !i.isComp);
    const inclusive     = outlet?.gstTreatment === "inclusive";
    const rawSub        = billableItems.reduce((s, i) => s + i.price * i.quantity, 0);
    const disc          = Math.min(printOrder.discountAmount || 0, rawSub);
    const afterDisc     = rawSub - disc;
    const tax = Math.round(billableItems.reduce((s, i) => {
      const rate     = (i.taxRate != null && i.taxRate !== "") ? Number(i.taxRate) : (outlet?.defaultTaxRate ?? 0);
      const lineAfter = rawSub > 0 ? i.price * i.quantity * (afterDisc / rawSub) : 0;
      return s + lineAfter * rate / (inclusive ? (100 + rate) : 100);
    }, 0));
    const subtotal = afterDisc;
    const total    = inclusive ? afterDisc : afterDisc + tax;
    api.post("/operations/split-bill-record", {
      outletId:  outlet?.id || branchConfig?.outletId,
      tableId:   tid,
      seatLabel: seatLabel || "Person",
      billNo:    printOrder.billNo,
      items:     billableItems,
      subtotal,
      tax,
      total,
    }).catch(() => {});

    api.post("/operations/bill-request", { outletId: outlet?.id, tableId: tid, isSplit: true }).catch((err) => {
      console.warn("[captain] split bill-request failed:", err?.message);
      toast("Split bill sync failed — cashier may see full amount", { duration: 4000 });
    });
  }


  // ── Save guest info ───────────────────────────────────────────────────────
  function handleCustomerInfoSave(tableId, info) {
    const tid   = tableId || selectedTableId;
    const order = orders[tid];
    if (!order) return;
    handleUpdateOrder({ ...order, guestInfo: info });
    toast.success("Guest info saved");
  }

  // ── Sign out — clear staff login only, keep branch config (device stays linked)
  // Returns to the staff PIN selection screen, not the setup/sync code screen.
  function handleSignOut() {
    setLoggedInStaff(null);   // goes back to PIN login (branchConfig stays intact)
    // Refresh staff list so any permission changes made in owner web are visible
    // immediately on the next login (avoids stale canSettleBill / canApplyDiscount).
    api.get("/devices/staff")
      .then((res) => {
        if (Array.isArray(res.staff) && res.staff.length) {
          const updated = { ...branchConfig, staff: res.staff };
          setBranchConfig(updated);
          saveCaptainBranchConfig(updated);
        }
      })
      .catch(() => {});
  }

  // ── Sync data (called from MoreScreen) ──────────────────────────────────
  async function handleSync() {
    if (!outlet?.id) return;
    try {
      const [liveOrders, cats, items] = await Promise.all([
        api.get(`/operations/orders?outletId=${outlet.id}`).catch(() => null),
        api.get(`/menu/categories?outletId=${outlet.id}`).catch(() => null),
        api.get(`/menu/items?outletId=${outlet.id}`).catch(() => null),
      ]);
      if (liveOrders) {
        // Merge server orders with local state — preserve any unsent items that
        // haven't been KOT'd yet (items not in the server response).
        setOrders((prev) => {
          // Skip POS-only staging orders (same logic as login) so sync doesn't
          // restore pre-KOT POS carts that the captain correctly hid.
          // Also skip billed orders — bill printed = table free on captain's floor.
          const visibleOrders = liveOrders.filter(o => {
            if (o.billRequested && !o.isClosed) return false;
            const items = o.items || [];
            return !items.length || items.some(i => i.sentToKot) || o.isClosed;
          });
          const serverMap = Object.fromEntries(visibleOrders.map((o) => [o.tableId, o]));
          const merged = { ...serverMap };
          for (const [tableId, localOrder] of Object.entries(prev)) {
            // Exclude local unsent items whose menuItemId is already on the server as unsent —
            // these are temp-ID items (item-${Date.now()}-xxx) that got real UUIDs on the server.
            const serverUnsentMids = new Set(
              (merged[tableId]?.items || []).filter(i => !i.sentToKot).map(i => i.menuItemId).filter(Boolean)
            );
            const serverItemIds = new Set((merged[tableId]?.items || []).map(i => i.id));
            const unsentItems = (localOrder.items || []).filter(
              i => !i.sentToKot && !serverItemIds.has(i.id) && !serverUnsentMids.has(i.menuItemId)
            );
            if (merged[tableId]) {
              const patch = {};
              // Preserve local qty for unsent items where the captain changed qty
              // while offline (server has original qty, local has updated qty).
              const serverItems = merged[tableId].items || [];
              const localQtyPatched = serverItems.map(si => {
                if (si.sentToKot || si.isVoided) return si;
                const li = (localOrder.items || []).find(li => li.id === si.id && !li.isVoided);
                return (li && li.quantity !== si.quantity) ? { ...si, quantity: li.quantity } : si;
              });
              const qtyChanged = localQtyPatched.some((si, i) => si.quantity !== serverItems[i]?.quantity);
              if (unsentItems.length > 0) patch.items = [...localQtyPatched, ...unsentItems];
              else if (qtyChanged) patch.items = localQtyPatched;
              if (!merged[tableId].assignedWaiter && localOrder.assignedWaiter) patch.assignedWaiter = localOrder.assignedWaiter;
              if (Object.keys(patch).length) merged[tableId] = { ...merged[tableId], ...patch };
            } else if (unsentItems.length > 0) {
              merged[tableId] = localOrder;
            }
          }
          return merged;
        });
        // Merge billAlerts: only remove alerts the server confirms as settled (isClosed).
        // DO NOT wipe alerts that the server has simply advanced past (clearTableAfterSettle
        // replaces the server's in-memory slot, but the old pending bill still needs payment).
        setBillAlerts(prev => {
          const next = { ...prev };
          for (const o of liveOrders) {
            const key = String(o.orderNumber ?? o.id);
            if (o.isClosed) {
              delete next[key]; // server confirmed settled — safe to remove
            } else if (o.billRequested && !o.isClosed && (o.items || []).some(i => !i.isVoided && !i.isComp)) {
              next[key] = o; // add/refresh any active bill the server knows about
            }
          }
          return next;
        });
      }
      if (cats)  setCategories(cats);
      if (items) setMenuItems(items.map((i) => ({ ...i, price: parsePriceNumber(i.basePrice || i.price) })));
    } catch (_) {
      toast.error("Sync failed — check connection");
    }
  }

  // ── Drawer: Retry a pending KOT ──────────────────────────────────────────
  async function handleRetryKot(kot, { silent = false } = {}) {
    try {
      await api.post("/operations/kot", {
        outletId:    kot.outletId,
        tableId:     kot.tableId,
        tableNumber: kot.tableNumber,
        areaName:    kot.areaName,
        items:       kot.items,
        orderId:     kot.orderId,
        actorName:   kot.actorName,
        source:      "captain",
        clientKotId: kot.clientKotId,  // server deduplicates if it already processed this
      });
      setPendingKots((prev) => {
        const next = prev.filter((k) => k.id !== kot.id);
        savePendingKots(next);
        return next;
      });
      setSentKots(prev => {
        const next = prev.map(k => k.id === kot.id ? { ...k, status: "sent" } : k);
        saveSentKots(next);
        return next;
      });
      // Mark items as sentToKot on captain's local state so order screen reflects
      // the successful retry immediately (server order:updated may lag or be deduped)
      const retryItemIds = new Set((kot.items || []).map(i => i.id).filter(Boolean));
      setOrders((prev) => {
        const cur = prev[kot.tableId];
        if (!cur) return prev;
        return {
          ...prev,
          [kot.tableId]: {
            ...cur,
            items: (cur.items || []).map(i =>
              retryItemIds.has(i.id) ? { ...i, sentToKot: true } : i
            ),
          },
        };
      });
      if (!silent) toast.success(`KOT for Table ${kot.tableNumber} sent`);
    } catch (_) {
      if (!silent) toast.error("Retry failed — still offline");
    }
  }

  async function handleRetryAllKots() {
    // handleRetryKot is called with silent=true to suppress per-KOT toasts;
    // the summary toast below is the only user-visible feedback.
    const countBefore = pendingKots.length;
    await Promise.allSettled(pendingKots.map(k => handleRetryKot(k, { silent: true })));
    // pendingKots state is updated asynchronously — read the latest value via ref pattern
    setPendingKots((current) => {
      const sent   = countBefore - current.length;
      const failed = current.length;
      if (failed === 0) toast.success("All pending KOTs sent");
      else if (sent > 0) toast(`${sent} sent, ${failed} still failed`, { icon: "⚠️" });
      else toast.error("All retries failed — still offline");
      return current;
    });
  }

  function handleClearKot(kotId) {
    setPendingKots((prev) => {
      const next = prev.filter((k) => k.id !== kotId);
      savePendingKots(next);
      return next;
    });
  }

  async function handleReprintKot(kot) {
    const { printKOT } = await import("./lib/kotPrint.js");
    const fakeOrder = {
      tableNumber:  kot.tableNumber,
      areaName:     kot.areaName,
      outletName:   outlet?.name || branchConfig?.outletName,
      kotNumber:    kot.kotNumber ? `KOT-${String(kot.kotNumber).padStart(4, "0")}` : null,
    };
    printKOT(fakeOrder, kot.items || [], null, null, {});
    toast.success("Reprinting KOT…");
  }

  // ── Table transfer ────────────────────────────────────────────────────────
  async function handleTableTransfer(fromId, toId) {
    const fromOrder = orders[fromId];
    if (!fromOrder) return;

    let toTable = null, toArea = null;
    for (const area of areas) {
      const t = area.tables.find((x) => x.id === toId);
      if (t) { toTable = t; toArea = area; break; }
    }
    if (!toTable || !toArea) return;

    const fromArea  = areas.find((a) => a.tables.some((t) => t.id === fromId));
    const fromTable = fromArea?.tables.find((t) => t.id === fromId);

    // ── Call backend FIRST so we know it succeeded before touching local state ──
    // This avoids the race condition where openOrderScreen fetches server state
    // before the move is processed, overwriting the optimistic update with stale data.
    const tid = toast.loading(`Moving to Table ${toTable.number}…`);
    try {
      await api.post(`/operations/orders/${fromId}/move-table`, {
        targetTableId: toId,
        actorName:     loggedInStaff?.name,
        actorRole:     loggedInStaff?.role,
      });
    } catch (err) {
      const msg = err.message || "Move failed";
      toast.error(`Could not move: ${msg}`, { id: tid });
      console.warn("move-table API failed:", err.message);
      return; // don't touch local state if backend rejected
    }

    // Backend confirmed — update local state and navigate
    const now            = Date.now();
    const movedOrder     = { ...fromOrder, tableId: toId, tableNumber: toTable.number, areaName: toArea.name, updatedAt: now };
    const blankFromOrder = fromTable && fromArea ? { ...buildBlankOrder(fromTable, fromArea), updatedAt: now + 1 } : null;
    handleUpdateOrder(movedOrder);
    if (blankFromOrder) handleUpdateOrder(blankFromOrder);

    setSelectedTableId(toId);
    setSelectedArea(toArea);
    toast.dismiss(tid);

    const activeItems = (fromOrder.items || []).filter(i => !i.isVoided && !i.isComp);
    const sub   = activeItems.reduce((s, i) => s + (i.price || 0) * (i.quantity || 0), 0);
    const tax   = activeItems.reduce((s, i) => {
      const rate = (i.taxRate != null && i.taxRate !== "") ? Number(i.taxRate) : (outlet?.defaultTaxRate ?? 0);
      return s + Math.round((i.price || 0) * (i.quantity || 0) * rate / 100);
    }, 0);
    const tsmLabel = (num) => { const m = String(num || "").trim().match(/(\d+)\s*$/); return m ? `Table ${m[1]}` : String(num || ""); };
    setTransferSuccess({
      fromLabel: tsmLabel(fromTable?.number),
      toLabel:   tsmLabel(toTable.number),
      itemCount: activeItems.length,
      total:     sub + tax,
      areaName:  toArea.name,
    });
  }

  // ── Table merge ───────────────────────────────────────────────────────────
  async function handleTableMerge(currentId, mergeFromId) {
    const current   = orders[currentId];
    const mergeFrom = orders[mergeFromId];
    if (!current || !mergeFrom) return;

    let mfTable = null, mfArea = null;
    for (const area of areas) {
      const t = area.tables.find((x) => x.id === mergeFromId);
      if (t) { mfTable = t; mfArea = area; break; }
    }

    const fromNum = mergeFrom.tableNumber || mergeFromId;

    // ── Call backend FIRST so we know it succeeded before touching local state ──
    const tid = toast.loading(`Merging Table ${fromNum}…`);
    try {
      await api.post(`/operations/orders/${currentId}/merge-from`, {
        sourceTableId: mergeFromId,
        actorName:     loggedInStaff?.name,
        actorRole:     loggedInStaff?.role,
      });
    } catch (err) {
      const msg = err.message || "Merge failed";
      toast.error(`Could not merge: ${msg}`, { id: tid });
      console.warn("merge-from API failed:", err.message);
      return; // don't touch local state if backend rejected
    }

    // Backend confirmed — update local state
    const mergedOrder = {
      ...current,
      items:  [...(current.items || []), ...(mergeFrom.items || [])],
      guests: (current.guests || 0) + (mergeFrom.guests || 0),
    };
    const now            = Date.now();
    const blankMergeFrom = mfTable && mfArea ? { ...buildBlankOrder(mfTable, mfArea), updatedAt: now + 1 } : null;

    handleUpdateOrder({ ...mergedOrder, updatedAt: now });
    if (blankMergeFrom) handleUpdateOrder(blankMergeFrom);

    // Also remove any _next virtual slot for mergeFrom so the floor plan
    // doesn't show a ghost "next order" badge after the source table is blanked.
    setOrders((p) => {
      const nextKey = `${mergeFromId}_next`;
      if (!(nextKey in p)) return p;
      const { [nextKey]: _, ...rest } = p;
      return rest;
    });

    toast.success(`Table ${fromNum} merged into this order`, { id: tid });
  }

  // ── Handle customer order accepted/rejected ───────────────────────────────
  function handleCustomerOrderHandled(orderId) {
    setCustomerOrders((prev) => {
      const next = prev.filter((o) => o.id !== orderId);
      if (next.length === 0) setShowIncoming(false);
      return next;
    });
  }

  // ── Derived state ──────────────────────────────────────────────────────────
  const selectedOrder = selectedTableId ? orders[selectedTableId] : null;
  const selectedTable = selectedTableId && selectedArea
    ? selectedArea.tables.find((t) => t.id === selectedTableId) : null;
  const tableLabel = selectedTable ? `Table ${selectedTable.number}` : "";

  // ── Render ─────────────────────────────────────────────────────────────────

  // 1. Device not linked yet
  if (!branchConfig) {
    return (
      <>
        <SetupScreen onComplete={(cfg) => setBranchConfig(cfg)} />
        <Toaster position="top-center" toastOptions={{ duration: 2500 }} />
      </>
    );
  }

  // 2. No staff logged in
  if (!loggedInStaff) {
    return (
      <>
        <LoginScreen
          outletName={outlet?.name || branchConfig.outletName}
          outletCode={outlet?.code || ""}
          staff={branchStaff}
          onLogin={setLoggedInStaff}
          onForgetDevice={() => {
            clearCaptainBranchConfig();
            setBranchConfig(null);
          }}
        />
        <Toaster position="top-center" toastOptions={{ duration: 2500 }} />
      </>
    );
  }

  // 3. Main app
  return (
    <div className="captain-app">
      {/* Update banner — visible from any screen when a new version is available */}
      {updateInfo && (
        <div className="captain-update-banner" onClick={() => setActiveTab("more")}>
          <span className="captain-update-banner-text">
            Update available — v{updateInfo.version} ready
          </span>
          <span className="captain-update-banner-cta">Tap to update →</span>
        </div>
      )}
      {/* App header — visible on floor + order screen */}
      {activeTab === "floor" && (
        <header className="app-header">
          <div className="app-header-inner">
            <div className="header-brand">
              <span className="header-avatar" style={{ background: avatarBg(loggedInStaff.name) }}>
                {loggedInStaff.avatar || loggedInStaff.name?.[0]?.toUpperCase()}
              </span>
              <div>
                <p className="header-name">{loggedInStaff.name}</p>
                <p className="header-sub">{loggedInStaff.role} · {outlet?.name || branchConfig.outletName || "Restaurant"}</p>
              </div>
            </div>
            <div className="header-right">
              {customerOrders.length > 0 && (
                <button
                  className="captain-incoming-btn"
                  onClick={() => setShowIncoming(true)}
                  aria-label="Incoming orders"
                >
                  📲
                  <span className="captain-incoming-count">{customerOrders.length}</span>
                </button>
              )}
            </div>
          </div>
        </header>
      )}

      {/* Main content */}
      <main className="app-main">
        {selectedTableId ? (
          <OrderScreen
            order={selectedOrder || buildBlankOrder(
              { id: selectedTableId, number: selectedTableId },
              selectedArea || { name: "" }
            )}
            tableLabel={tableLabel}
            areas={areas}
            categories={categories}
            menuItems={menuItems}
            outletName={outlet?.name}
            orders={orders}
            outletId={outlet?.id}
            socket={socketRef.current}
            staff={branchStaff}
            autoOpen={autoOpenAction}
            onBack={() => {
              setSelectedTableId(null);
              setAutoOpenAction(null);
              const main = document.querySelector(".app-main");
              if (main) { main.style.pointerEvents = "none"; setTimeout(() => { main.style.pointerEvents = ""; }, 380); }
            }}
            onSendKOT={handleSendKOT}
            onPrintSplitBill={handlePrintSplitBill}
            onUpdateOrder={handleUpdateOrder}
            onUpdateGuests={handleUpdateGuests}
            onRemoveItem={handleRemoveItem}
            onRequestRemoveItem={(item) => setConfirmRemoveItem(item)}
            onAddItem={handleAddItem}
            onTransfer={handleTableTransfer}
            onMerge={handleTableMerge}
            onForceClear={() => handleForceClearTable(selectedTableId)}
            onCustomerInfo={() => setShowCustomerInfo(true)}
            defaultTaxRate={outlet?.defaultTaxRate ?? 0}
            gstTreatment={outlet?.gstTreatment || "exclusive"}
            roundOffEnabled={outlet?.roundOff !== false}
          />
        ) : activeTab === "floor" ? (
          <TableFloor
            areas={areas}
            orders={orders}
            onSelectTable={handleSelectTable}
            onLongPressTable={handleLongPressTable}
            loggedInStaff={loggedInStaff}
            isOffline={!socketConnected}
            defaultTaxRate={outlet?.defaultTaxRate ?? 0}
            gstTreatment={outlet?.gstTreatment || "exclusive"}
          />
        ) : activeTab === "kots" ? (
          <FailedKotsScreen
            pendingKots={pendingKots}
            sentKots={sentKots}
            outletName={outlet?.name || branchConfig?.outletName}
            defaultTaxRate={outlet?.defaultTaxRate ?? 0}
            onRetry={handleRetryKot}
            onRetryAll={handleRetryAllKots}
            onClear={handleClearKot}
            onClose={() => setActiveTab("floor")}
            onReprint={handleReprintKot}
          />
        ) : (
          <MoreScreen
            loggedInStaff={loggedInStaff}
            outletName={outlet?.name || branchConfig?.outletName}
            serverId={branchConfig?.outletCode || null}
            localPosIp={localStorage.getItem("captain_local_server_ip") || null}
            deviceIp={deviceIp}
            serverUrl={(import.meta.env.VITE_API_BASE_URL || "").replace("/api/v1", "")}
            updateInfo={updateInfo}
            orders={orders}
            billAlerts={billAlerts}
            tableAreas={areas}
            onSync={handleSync}
            onSignOut={() => setShowLogout(true)}
            canSettleBill={loggedInStaff?.canSettleBill === true}
            onSettleBill={(bill) => {
              setSettleTarget({ tableId: bill.tableId, order: bill });
            }}
            outlet={outlet}
            defaultTaxRate={outlet?.defaultTaxRate ?? 0}
          />
        )}
      </main>

      {/* Bottom tab bar — hidden when order screen is open or overlay active */}
      {!selectedTableId && !kotState && (
        <nav className="btab-bar">
          <button
            className={`btab-item${activeTab === "floor" ? " btab-active" : ""}`}
            onClick={() => setActiveTab("floor")}
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none"
              stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="7" height="7" rx="1"/>
              <rect x="14" y="3" width="7" height="7" rx="1"/>
              <rect x="3" y="14" width="7" height="7" rx="1"/>
              <rect x="14" y="14" width="7" height="7" rx="1"/>
            </svg>
            <span className="btab-label">Floor</span>
          </button>
          <button
            className={`btab-item btab-kots-item${activeTab === "kots" ? " btab-active" : ""}`}
            onClick={() => setActiveTab("kots")}
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none"
              stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
              <polyline points="14 2 14 8 20 8"/>
              <line x1="8" y1="13" x2="16" y2="13"/>
              <line x1="8" y1="17" x2="16" y2="17"/>
            </svg>
            {pendingKots.length > 0 && (
              <span className="btab-badge">{pendingKots.length}</span>
            )}
            <span className="btab-label">KOTs</span>
          </button>
          <button
            className={`btab-item${activeTab === "more" ? " btab-active" : ""}`}
            onClick={() => setActiveTab("more")}
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none"
              stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="5"  r="1" fill="currentColor"/>
              <circle cx="12" cy="12" r="1" fill="currentColor"/>
              <circle cx="12" cy="19" r="1" fill="currentColor"/>
            </svg>
            {updateInfo && <span className="btab-update-dot" />}
            <span className="btab-label">More</span>
          </button>
        </nav>
      )}

      {/* Table Action Sheet — slides up when captain taps an OCCUPIED table */}
      {actionTableId && !selectedTableId && (() => {
        const actionOrder = orders[actionTableId];
        const actionTable = actionArea?.tables?.find((t) => t.id === actionTableId);
        return (
          <TableActionsSheet
            tableNumber={actionTable?.number || actionTableId}
            areaName={actionArea?.name || ""}
            order={actionOrder}
            defaultTaxRate={outlet?.defaultTaxRate ?? 0}
            onClose={() => { setActionTableId(null); setActionArea(null); }}
            onEditOrder={() => openOrderScreen(actionTableId, actionArea)}
            onSendKOT={() => handleSendKOT(actionTableId)}
            onMoveTable={() => openOrderScreen(actionTableId, actionArea, "transfer")}
            onMerge={() => openOrderScreen(actionTableId, actionArea, "merge")}
            onSplitBill={() => openOrderScreen(actionTableId, actionArea, "split")}
            onPrintBill={() => handlePrintBill(actionTableId)}
            onCustomerInfo={() => { setShowCustomerInfo(true); }}
            onMarkFree={() => {
              const tbl = actionArea?.tables?.find(t => t.id === actionTableId);
              const ord = orders[actionTableId];
              const items = (ord?.items || []).filter(i => !i.isVoided && !i.isComp);
              const sub = items.reduce((s, i) => s + (i.price || 0) * (i.quantity || 0), 0);
              const tax = Math.round(items.reduce((s, i) => {
                const r = (i.taxRate != null && i.taxRate !== "") ? Number(i.taxRate) : (outlet?.defaultTaxRate ?? 0);
                return s + (i.price || 0) * (i.quantity || 0) * r / 100;
              }, 0));
              setConfirmFreeTable({ tableId: actionTableId, tableNumber: tbl?.number || actionTableId, amount: sub + tax });
              setActionTableId(null);
            }}
          />
        );
      })()}

      {/* Settle Payment Modal — UPI / Card collection by captain (permission-gated) */}
      {settleTarget && (
        <SettlePaymentModal
          order={settleTarget.order}
          defaultTaxRate={outlet?.defaultTaxRate ?? 0}
          outlet={outlet}
          onCollect={(method) => handleSettleBill(settleTarget.tableId, method, settleTarget.order)}
          onCancel={() => setSettleTarget(null)}
        />
      )}

      {/* Customer Info Sheet — optional; reachable from the action sheet (occupied
          tables, long-press) or directly from the order screen (before KOT too) */}
      {showCustomerInfo && (actionTableId || selectedTableId) && (() => {
        const infoTableId = actionTableId || selectedTableId;
        const infoOrder   = orders[infoTableId];
        return (
          <CustomerInfoSheet
            tableNumber={infoOrder?.tableNumber || infoTableId}
            guestInfo={infoOrder?.guestInfo || {}}
            onSave={(info) => handleCustomerInfoSave(infoTableId, info)}
            onClose={() => setShowCustomerInfo(false)}
          />
        );
      })()}

      {/* ── Waiter assignment picker — shown before every KOT send ────────────── */}
      {showWaiterPick && (
        <div className="wp2-backdrop" onClick={() => { kotPickerTableRef.current = null; setShowWaiterPick(false); }}>
          <div className="wp2-modal" onClick={(e) => e.stopPropagation()}>
            {/* KOT preview — shows exactly which items will go to kitchen so
                captain can catch unexpected items loaded from a previous session */}
            {(() => {
              const pendingOrder = kotPendingTableId ? orders[kotPendingTableId] : null;
              const kotPreviewItems = pendingOrder
                ? (pendingOrder.items || []).filter(i =>
                    kotPendingItemIds ? kotPendingItemIds.has(i.id) : (!i.sentToKot && !i.isVoided)
                  )
                : [];
              if (!kotPreviewItems.length) return null;
              return (
                <div className="wp2-kot-preview">
                  <div className="wp2-kot-preview-label">Sending to kitchen:</div>
                  {kotPreviewItems.map(i => (
                    <div key={i.id} className="wp2-kot-preview-row">
                      <span className="wp2-kot-preview-name">{i.name}</span>
                      <span className="wp2-kot-preview-qty">×{i.quantity || 1}</span>
                    </div>
                  ))}
                </div>
              );
            })()}
            <div className="wp2-title">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/>
                <circle cx="12" cy="7" r="4"/>
              </svg>
              <span>Assign Waiter</span>
            </div>
            <div className="wp2-list">
              <label className="wp2-row" onClick={() => setPickedWaiter(null)}>
                <div className="wp2-row-left">
                  <span className="wp2-avatar wp2-avatar-none">—</span>
                  <span className="wp2-sname wp2-none-label">None</span>
                </div>
                <input
                  type="radio"
                  name="waiter-pick"
                  readOnly
                  checked={pickedWaiter === null}
                  onChange={() => setPickedWaiter(null)}
                />
              </label>
              {waiterStaff.map((s) => (
                <label key={s.id} className="wp2-row" onClick={() => setPickedWaiter(s.name)}>
                  <div className="wp2-row-left">
                    <span className="wp2-avatar" style={{ background: avatarBg(s.name) }}>
                      {s.name?.[0]?.toUpperCase() || "?"}
                    </span>
                    <div>
                      <span className="wp2-sname">{s.name}</span>
                      <span className="wp2-role">{s.role}</span>
                    </div>
                  </div>
                  <input
                    type="radio"
                    name="waiter-pick"
                    readOnly
                    checked={pickedWaiter === s.name}
                    onChange={() => setPickedWaiter(s.name)}
                  />
                </label>
              ))}
            </div>
            <div className="wp2-actions">
              <button
                className="wp2-cancel"
                onClick={() => { kotPickerTableRef.current = null; setShowWaiterPick(false); setKotPendingTableId(null); setKotPendingItemIds(null); }}
              >
                Cancel
              </button>
              <button
                className="wp2-done"
                disabled={kotState?.phase === "sending"}
                onClick={() => {
                  kotPickerTableRef.current = null;
                  setShowWaiterPick(false);
                  doSendKOT(kotPendingTableId, pickedWaiter, kotPendingItemIds);
                  setKotPendingTableId(null);
                  setKotPendingItemIds(null);
                }}
              >
                Send to Kitchen
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Logout confirmation modal */}
      {showLogout && (
        <LogoutModal
          onConfirm={() => { setShowLogout(false); handleSignOut(); }}
          onCancel={() => setShowLogout(false)}
        />
      )}

      {/* KOT progress overlay — sending spinner + success screen */}
      {kotState && (
        <KotProgressOverlay
          kotState={kotState}
          onClose={() => { setKotState(null); setSelectedTableId(null); }}
          onAddMore={() => setKotState(null)}
        />
      )}

      {/* Transfer success modal */}
      {transferSuccess && (
        <div className="tsm-overlay">
          <div className="tsm-card">
            <div className="tsm-icon-wrap">
              <svg width="30" height="30" viewBox="0 0 24 24" fill="none"
                stroke="#0C831F" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M17 4l4 4-4 4"/>
                <path d="M3 12V8a4 4 0 0 1 4-4h14"/>
                <path d="M7 20l-4-4 4-4"/>
                <path d="M21 12v4a4 4 0 0 1-4 4H3"/>
              </svg>
            </div>
            <h2 className="tsm-title">Table moved</h2>
            <p className="tsm-subtitle">
              {transferSuccess.fromLabel}'s running order has been moved to {transferSuccess.toLabel}.
            </p>
            <div className="tsm-info-box">
              <div className="tsm-transfer-row">
                <span>{transferSuccess.fromLabel}</span>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none"
                  stroke="#6B6B6B" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="5" y1="12" x2="19" y2="12"/>
                  <polyline points="12 5 19 12 12 19"/>
                </svg>
                <span>{transferSuccess.toLabel}</span>
              </div>
              <div className="tsm-transfer-meta">
                {[
                  transferSuccess.itemCount > 0 ? `${transferSuccess.itemCount} item${transferSuccess.itemCount !== 1 ? "s" : ""}` : null,
                  transferSuccess.total > 0 ? `₹${transferSuccess.total.toLocaleString("en-IN")}` : null,
                  transferSuccess.areaName,
                ].filter(Boolean).join(" · ")}
              </div>
            </div>
            <button className="tsm-done-btn" onClick={() => setTransferSuccess(null)}>
              Done
            </button>
          </div>
        </div>
      )}

      {/* Confirm: Remove Item */}
      {confirmRemoveItem && (
        <ConfirmDialog
          variant="light"
          icon="trash"
          iconBg="#FEE2E2"
          iconColor="#DC2626"
          title="Remove item?"
          body={`${confirmRemoveItem.itemName} will be removed from this order. ${confirmRemoveItem.isSent ? "It has already been sent to the kitchen." : "It hasn't been sent to the kitchen yet."}`}
          confirmLabel="Remove"
          confirmDanger
          onCancel={() => setConfirmRemoveItem(null)}
          onConfirm={() => { handleRemoveItem(confirmRemoveItem.itemId); setConfirmRemoveItem(null); }}
        />
      )}

      {/* Confirm: Free Table */}
      {confirmFreeTable && (
        <ConfirmDialog
          variant="dark"
          icon="calendar-x"
          iconBg="#FEE2E2"
          iconColor="#DC2626"
          title={`Free up Table T${confirmFreeTable.tableNumber}?`}
          body={`This clears the running order of ₹${confirmFreeTable.amount.toLocaleString("en-IN")}. Only do this if the guests have left or the table was opened by mistake.`}
          confirmLabel="Mark as free"
          confirmDanger
          onCancel={() => setConfirmFreeTable(null)}
          onConfirm={() => handleMarkFree(confirmFreeTable.tableId)}
        />
      )}

      {/* Incoming Customer Orders Sheet */}
      {showIncoming && (
        <IncomingOrdersSheet
          orders={customerOrders}
          outletId={outlet?.id || branchConfig?.outletId}
          onClose={() => setShowIncoming(false)}
          onOrderHandled={handleCustomerOrderHandled}
        />
      )}

      <Toaster
        position="top-center"
        toastOptions={{
          duration: 2500,
          style: {
            background: "#1C1C1E",
            color: "#F9FAFB",
            borderRadius: "12px",
            fontSize: "14px",
            fontWeight: "500",
            padding: "12px 16px",
          },
        }}
      />
    </div>
  );
}
