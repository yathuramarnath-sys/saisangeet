const {
  getOperationsSummary,
  createDemoOperationsOrder,
  moveOrderToTable,
  mergeTableOrders,
  getOrders,
  getOrder,
  getOrCreateOrderForTable,
  sendOrderKot,
  requestBillForOrder,
  assignWaiterToOrder,
  addItemToOrder,
  removeItemFromOrder,
  updateOrderItemDetails,
  updateOrderSplit,
  addPaymentToOrder,
  settleOrderBill,
  approveDiscountOverride,
  approveVoidRequest,
  changeOrderStatus,
  getOperationsControlLogs,
  recordOrderReprint,
  requestOrderVoidApproval,
  clearTableAfterSettle
} = require("./operations.service");
const { getOwnerSetupData, updateOwnerSetupData } = require("../../data/owner-setup-store");
const { runWithTenant }     = require("../../data/tenant-context");
const { ApiError }          = require("../../utils/api-error");
const { ACTION, logAction } = require("../action-log/actionLog.service");
const { addPendingBill, removePendingBill, getPendingBills } = require("./pending-bills-store");

/**
 * Validate the manager PIN from a request body against the PIN stored in
 * the tenant's security settings.  Throws 403 if incorrect.
 *
 * Rules:
 *  - If NO pin is configured on the server (security.managerPin is blank),
 *    validation passes — this keeps backward compatibility for tenants that
 *    haven't set a server-side PIN yet.
 *  - If a PIN IS configured, the request must include a matching `managerPin`.
 */
function assertManagerPin(reqBody) {
  const data       = getOwnerSetupData();
  const storedPin  = (data?.security?.managerPin || "").trim();
  if (!storedPin) return; // not configured — allow through
  const provided   = String(reqBody?.managerPin || "").trim();
  if (!provided || provided !== storedPin) {
    throw new ApiError(403, "INVALID_MANAGER_PIN", "Manager PIN is incorrect.");
  }
}

async function listOperationsSummaryHandler(_req, res) {
  const result = await getOperationsSummary();
  res.json(result);
}

async function createDemoOrderHandler(req, res) {
  const result = await createDemoOperationsOrder(req.body);
  res.status(201).json(result);
}

async function listOrdersHandler(req, res) {
  let result = await getOrders();

  // Filter to only the orders that belong to the requested outlet.
  // Without this, every device gets every table from every outlet
  // (e.g. TEST1 tables appearing in a different outlet's Captain App).
  const { outletId } = req.query;
  if (outletId) {
    try {
      const { getOwnerSetupData } = require("../../data/owner-setup-store");
      const data   = getOwnerSetupData();
      const outlet = (data.outlets || []).find(o => o.id === outletId);
      if (outlet) {
        const tableIds = new Set((outlet.tables || []).map(t => t.id));
        result = result.filter(o => tableIds.has(o.tableId));
      } else {
        // Unknown outletId — return empty so Captain/POS don't show stale data
        result = [];
      }
    } catch (_) {
      // If owner-setup-store is unavailable, return unfiltered (safe fallback)
    }
  }

  res.json(result);
}

async function getOrderHandler(req, res) {
  const result = await getOrder(req.params.tableId);
  res.json(result);
}

async function sendKotHandler(req, res) {
  const result = await sendOrderKot(req.params.tableId, req.body);
  // Broadcast so KDS and captain receive this KOT (same as deviceSendKotHandler)
  const io = req.app.locals.io;
  const tenantId = req.user?.tenantId || "default";
  const outletId = result.order?.outletId || req.body.outletId;
  if (io && result.order) {
    const room = outletId ? `outlet:${tenantId}:${outletId}` : `tenant:${tenantId}`;
    io.to(room).emit("order:updated", result.order);
  }
  res.json(result);
}

async function requestBillHandler(req, res) {
  const result = await requestBillForOrder(req.params.tableId, req.body);
  // Broadcast so POS shows bill badge and KDS can print docket
  const io       = req.app.locals.io;
  const tenantId = req.user?.tenantId || "default";
  const outletId = result.outletId || req.body.outletId;
  if (io && outletId) {
    const room = `outlet:${tenantId}:${outletId}`;
    io.to(room).emit("order:updated", result);
  }
  res.json(result);
}

async function moveTableHandler(req, res) {
  const sourceTableId = req.params.tableId;
  const { targetTableId } = req.body;
  const movedOrder = await moveOrderToTable(sourceTableId, req.body);

  // Broadcast to all devices in the outlet so POS/KDS update instantly
  const io       = req.app.locals.io;
  const tenantId = req.user?.tenantId || "default";
  const outletId = movedOrder.outletId || req.body.outletId;
  if (io) {
    // Use outlet-scoped room when outletId is known; fall back to tenant room so
    // the broadcast is never silently dropped when the order lacks outletId.
    const room = outletId ? `outlet:${tenantId}:${outletId}` : `tenant:${tenantId}`;
    // Moved order now lives on target table
    io.to(room).emit("order:updated", movedOrder);
    // Fetch the now-blank source order and broadcast it too
    try {
      const blankSource = await getOrder(sourceTableId);
      io.to(room).emit("order:updated", blankSource);
    } catch (err) {
      console.warn("[move] could not broadcast blank source table:", err.message);
    }
  }

  res.json(movedOrder);
}

async function mergeTablesHandler(req, res) {
  const { sourceTableId, actorName, actorRole } = req.body;
  const result = await mergeTableOrders(req.params.tableId, sourceTableId, actorName, actorRole);

  // Broadcast both the merged order and the cleared source table
  const io       = req.app.locals.io;
  const tenantId = req.user?.tenantId || "default";
  const outletId = result.mergedOrder?.outletId || req.body.outletId;
  if (io) {
    const room = outletId ? `outlet:${tenantId}:${outletId}` : `tenant:${tenantId}`;
    io.to(room).emit("order:updated", result.mergedOrder);
    try {
      const blankSource = await getOrder(sourceTableId);
      io.to(room).emit("order:updated", blankSource);
    } catch (err) {
      console.warn("[merge] could not broadcast blank source table:", err.message);
    }
  }

  res.json(result);
}

async function assignWaiterHandler(req, res) {
  const result = await assignWaiterToOrder(req.params.tableId, req.body);
  // Broadcast so POS and Captain App see the waiter assignment immediately
  const io       = req.app.locals.io;
  const tenantId = req.user?.tenantId || "default";
  const outletId = result.outletId || req.body.outletId;
  if (io && outletId) {
    const room = `outlet:${tenantId}:${outletId}`;
    io.to(room).emit("order:updated", result);
  }
  res.json(result);
}

async function updateDiscountHandler(req, res) {
  const { updateDiscount } = require("./operations.memory-store");
  const { tableId } = req.params;
  const { discountAmount, outletId } = req.body;
  const result = updateDiscount(tableId, discountAmount);
  const io       = req.app.locals.io;
  const tenantId = req.user?.tenantId || "default";
  if (io && outletId) {
    io.to(`outlet:${tenantId}:${outletId}`).emit("order:updated", result);
  }
  res.json(result);
}

async function updateGuestsHandler(req, res) {
  const { updateGuests } = require("./operations.memory-store");
  const { tableId } = req.params;
  const { guests, outletId } = req.body;
  const result = updateGuests(tableId, guests);
  // Broadcast updated order to all devices
  const io = req.app.locals.io;
  if (io && outletId) {
    const tid = req.user?.tenantId || "default";
    io.to(`outlet:${tid}:${outletId}`).emit("order:updated", result);
  }
  res.json(result);
}

async function addOrderItemHandler(req, res) {
  const result = await addItemToOrder(req.params.tableId, req.body);
  res.status(201).json(result);
}

async function updateOrderItemHandler(req, res) {
  const result = await updateOrderItemDetails(req.params.tableId, req.params.itemId, req.body);
  res.json(result);
}

async function splitBillHandler(req, res) {
  const result = await updateOrderSplit(req.params.tableId, req.body);
  res.json(result);
}

async function addPaymentHandler(req, res) {
  const result = await addPaymentToOrder(req.params.tableId, req.body);
  res.status(201).json(result);
}

async function closeOrderHandler(req, res) {
  const tenantId = req.user?.tenantId || "default";
  const billLimit = await checkDailyBillLimit(tenantId);
  if (!billLimit.allowed) {
    return res.status(403).json({
      error: "daily_bill_limit",
      message: `Free plan limit reached: ${billLimit.limit} bills per day. Upgrade to continue billing.`,
      count: billLimit.count,
      limit: billLimit.limit,
    });
  }

  const result = await settleOrderBill(req.params.tableId, req.body);
  // Broadcast blank-table signal so all devices clear the table — same as deviceCloseOrderHandler
  const io       = req.app.locals.io;
  const outletId = result.outletId || req.body.outletId;
  if (io && outletId) {
    const room = `outlet:${tenantId}:${outletId}`;
    io.to(room).emit("order:updated", {
      tableId:        req.params.tableId,
      items:          [],
      payments:       [],
      isClosed:       false,
      billRequested:  false,
      isOnHold:       false,
      discountAmount: 0,
      isSettleBlank:  true,
      updatedAt:      Date.now(),
    });
  }
  res.json(result);
}

async function approveDiscountHandler(req, res) {
  // Manager PIN not required for discounts — cashiers can apply any discount freely.
  // PIN is only enforced for void operations (approveVoidHandler, updateOrderItemVoidHandler).
  const result = await approveDiscountOverride(req.params.tableId, req.body);
  res.json(result);
}

async function approveVoidHandler(req, res) {
  assertManagerPin(req.body);
  const result = await approveVoidRequest(req.params.tableId, req.body);
  res.json(result);
}

async function updateOrderStatusHandler(req, res) {
  const result = await changeOrderStatus(req.params.tableId, req.body);
  res.json(result);
}

async function listControlLogsHandler(_req, res) {
  const result = await getOperationsControlLogs();
  res.json(result);
}

async function recordReprintHandler(req, res) {
  const result = await recordOrderReprint(req.params.tableId, req.body);
  res.status(201).json(result);
}

async function requestVoidApprovalHandler(req, res) {
  const result = await requestOrderVoidApproval(req.params.tableId, req.body);
  res.json(result);
}

// ─── Device-friendly flat endpoints (used by POS / Captain / KDS) ─────────────

const { getKots, addKot, updateKotStatus } = require("./kot-store");
const { getNextBillNo, getNextKotNo }      = require("../counter/counter.service");

/**
 * POST /operations/kot
 * Body: { outletId, tableId, tableNumber, kotNumber, items, orderId? }
 * Creates a KOT record, emits kot:new to the outlet socket room, and marks all items
 * sentToKot: true in the in-memory order so the backend order stays in sync with the POS.
 * Response: { kot, order? } — order is present for dine-in tables; absent for counter/online.
 */
async function deviceSendKotHandler(req, res) {
  const { outletId, tableId, tableNumber, kotNumber, items, orderId } = req.body;

  // ── Diagnostic logging (helps trace Captain→KDS delivery issues) ────────────
  console.log(`[KOT] POST /operations/kot | source=${req.body.source || "pos"} | outletId=${outletId} | tableNumber=${tableNumber} | items=${items?.length ?? 0} | stationName=${req.body.stationName || "(none)"}`);

  if (!outletId || !items?.length) {
    console.warn(`[KOT] Rejected — missing outletId or items. body:`, JSON.stringify({ outletId, items: items?.length }));
    return res.status(400).json({ error: "outletId and items are required" });
  }

  const tenantId = req.user?.tenantId || "default";

  // ── Validate that outletId belongs to the authenticated tenant ───────────────
  // Prevents one tenant from sending KOTs to another tenant's outlet room.
  try {
    const { getOwnerSetupData } = require("../../data/owner-setup-store");
    const setupData = getOwnerSetupData();
    const tenantOutletIds = new Set((setupData.outlets || []).map(o => o.id));
    if (!tenantOutletIds.has(outletId)) {
      console.warn(`[KOT] SECURITY: outletId="${outletId}" not found in tenant="${tenantId}" — rejecting`);
      return res.status(403).json({ error: "outletId does not belong to your account" });
    }
  } catch (err) {
    // If owner-setup-store is unavailable, allow through (best-effort on file-based mode)
    console.warn(`[KOT] outletId validation skipped: ${err.message}`);
  }

  const { stationName: clientStation, areaName } = req.body;

  // ── Build station groups ────────────────────────────────────────────────────
  // Items are routed to kitchen stations by the backend — client hints are
  // accepted as a fast-path but the server re-validates every station name
  // against the Owner Console config.  Four routing steps (see below).
  let stationGroups; // { [stationName]: item[] }

  if (clientStation) {
    // Client already grouped these items for a specific station — trust it
    // (POS/Captain may pre-resolve station when the menu item has a stationName)
    stationGroups = { [clientStation]: items };
  } else {
    stationGroups = {};
    try {
      const { getOwnerSetupData } = require("../../data/owner-setup-store");
      const setupData = getOwnerSetupData();   // always fresh from in-memory cache

      // ── Scope to the requesting outlet ──────────────────────────────────────
      const allStations   = setupData.menu?.stations   || [];
      const allCategories = setupData.menu?.categories || [];
      const menuItems     = setupData.menu?.items      || [];

      // Use ALL configured kitchen stations — station routing is restaurant-wide.
      // Outlet-scoped filtering was causing stations saved with an old outletId
      // (e.g. "outlet-indiranagar" from seed data) to be silently excluded when
      // the real outlet has a timestamp-based ID like "outlet-17769...".
      const kitchenStations = allStations;

      // ── Pre-build lookup maps ────────────────────────────────────────────────
      const knownStationNames = new Set(
        kitchenStations.map(s => (s.name || "").trim().toLowerCase())
      );
      // categoryId → lowercase category name
      const catIdToName = {};
      allCategories.forEach(c => {
        catIdToName[String(c.id)] = (c.name || "").trim().toLowerCase();
      });
      // lowercase category name → station name
      // Primary source: station.categories array → resolve to name → station
      const catNameToStation = {};
      kitchenStations.forEach(s => {
        // Also map the station NAME itself so items whose categoryName matches
        // a station name are routed directly (e.g., "North Indian" category → "North Indian" station)
        const stLower = (s.name || "").trim().toLowerCase();
        if (stLower) catNameToStation[stLower] = s.name;

        (s.categories || []).forEach(cid => {
          const name = catIdToName[String(cid)];
          if (name) catNameToStation[name] = s.name; // category name wins over station name
        });
      });
      // categoryId → station name (direct, no name resolution needed)
      const catIdToStation = {};
      kitchenStations.forEach(s => {
        (s.categories || []).forEach(cid => {
          catIdToStation[String(cid)] = s.name;
        });
      });
      // menuItemId → menu item record (authoritative server-side lookup)
      const menuItemMap = {};
      menuItems.forEach(mi => { menuItemMap[String(mi.id)] = mi; });

      // ── Route each item to a kitchen station ─────────────────────────────────
      //
      // Resolution steps (first match wins):
      //
      //  1. Client stationName — fast path; only accepted when it matches a real
      //     configured station. Avoids accepting stale/old station names.
      //
      //  2. Server menu-item record → categoryId → catIdToStation map.
      //     The authoritative path: the backend owns the menu, not the client.
      //
      //  3. Category name lookup via catNameToStation map.
      //     Handles categoryId mismatches (seed "cat-starters" vs real UUID).
      //     Also routes items whose categoryName matches a station NAME directly.
      //
      //  4. Direct station scan — last resort.
      //     Iterates every station and matches the item's category name against
      //     the station's category names. Catches stale IDs in station config
      //     (category deleted & re-created → station still has old ID →
      //     catIdToName returns undefined → catNameToStation entry missing).
      //
      //  Fallback: "Unassigned" (visible on an unfiltered KDS — never creates a ghost station)

      for (const item of items) {
        let station  = "";
        let routeStep = "unresolved";

        // ── 1. Client stationName (fast path, validated) ─────────────────
        const clientSt = (item.station || item.stationName || "").trim();
        if (clientSt && knownStationNames.has(clientSt.toLowerCase())) {
          station   = clientSt;
          routeStep = "step1-clientStation";
        }

        if (!station) {
          // ── 2. Server menu record → categoryId ──────────────────────────
          const record    = menuItemMap[String(item.id)] || menuItemMap[String(item.menuItemId)];
          const realCatId = String(record?.categoryId || item.categoryId || "");

          if (realCatId && catIdToStation[realCatId]) {
            station   = catIdToStation[realCatId];
            routeStep = "step2-categoryId";
          }

          // ── 3. Category name via catNameToStation map ────────────────────
          if (!station) {
            const catName = (
              catIdToName[realCatId] ||   // ID → name from allCategories
              record?.categoryName   ||   // name stored on menu item record
              item.categoryName      ||   // sent by Captain / POS MenuBrowser
              item.category          || ""
            ).trim().toLowerCase();

            if (catName && catNameToStation[catName]) {
              station   = catNameToStation[catName];
              routeStep = "step3-catName";
            }

            // ── 4. Direct station scan (handles stale station category IDs) ──
            // Loops every station, resolves its category IDs to names, compares.
            // Also matches when the item's category name equals a station name.
            if (!station && catName) {
              for (const s of kitchenStations) {
                // 4a: category name matches any category assigned to this station
                const matchesCat = (s.categories || []).some(cid => {
                  const n = catIdToName[String(cid)] || "";
                  return n && n === catName;
                });
                if (matchesCat) { station = s.name; routeStep = "step4a-directScan"; break; }

                // 4b: category name equals the station name itself
                if ((s.name || "").trim().toLowerCase() === catName) {
                  station = s.name; routeStep = "step4b-stationNameMatch"; break;
                }
              }
            }
          }
        }

        console.log(`[KOT] item="${item.name}" id="${item.id}" menuItemId="${item.menuItemId||""}" catId="${item.categoryId||""}" catName="${item.categoryName||item.category||""}" clientSt="${clientSt}" → ${routeStep} → station="${station||"Unassigned"}"`);
        const key = station || "Unassigned";
        if (!stationGroups[key]) stationGroups[key] = [];
        stationGroups[key].push(item);
      }
    } catch (err) {
      console.error("[KOT] routing error — falling back to Unassigned:", err.message, err.stack);
      stationGroups = { "Unassigned": items };
      // Flag on response so captain/POS can show a warning toast.
      req._kotRoutingFallback = true;
    }
  }

  // ── Idempotency check — deduplicate retries from the same client request ─────
  // Captain includes clientKotId in every KOT POST. On weak WiFi the server may
  // process the request but the response never reaches the device; the captain
  // queues it as "failed" and retries later. Without this guard the retry creates
  // a second KOT with a new number → kitchen prints the same items twice.
  const clientKotId = req.body.clientKotId;
  if (clientKotId) {
    const existingKots = getKots(tenantId, outletId).filter(k => k.clientKotId === clientKotId);
    if (existingKots.length > 0) {
      console.log(`[KOT] duplicate clientKotId="${clientKotId}" — returning existing KOTs (idempotent)`);
      const { getOrder: _getOrd } = require("./operations.memory-store");
      return res.json({ kots: existingKots, order: tableId ? _getOrd(tableId) : null });
    }
  }

  // ── Create one KOT per station group, all sharing the same KOT number ─────
  // One "send" = one KOT number regardless of how many stations are involved.
  // Each station gets its own KOT record (unique id) so they can be bumped
  // independently on each KDS, but the printed slip number is identical on all.
  const { kotNo, time: kotTime, date: kotDate } = getNextKotNo(tenantId);
  const io = req.app.locals.io;
  const kots = [];

  const stationEntries = Object.entries(stationGroups);
  for (let stIdx = 0; stIdx < stationEntries.length; stIdx++) {
    const [station, stationItems] = stationEntries[stIdx];
    const kot = {
      id:            `kot-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
      clientKotId:   clientKotId || null,   // for idempotency deduplication on retry
      kotNumber:     kotNo,   // same number for all station splits from this send
      kotTime,
      kotDate,
      tableNumber:   tableNumber || "—",
      station,
      areaName:      areaName || tableNumber || "—",
      source:        req.body.source || "pos",
      operatorName:  req.body.actorName  || "",  // captain/cashier who tapped Send
      waiterName:    (() => {
        if (req.body.waiterName) return req.body.waiterName;
        try {
          const { getOrder: _getOrder } = require("./operations.memory-store");
          return _getOrder(tableId)?.assignedWaiter || "";
        } catch { return ""; }
      })(),  // old APKs don't send waiterName — fall back to order's stored assignedWaiter
      isFirstStation: stIdx === 0,               // only first station event prints waiter copy on POS
      allItems:      items.map((i, idx) => ({    // full item list for waiter copy (all stations combined)
        id: i.id || `item-${idx}`, name: i.name, quantity: i.quantity, note: i.note || "",
      })),
      status:       "new",
      createdAt:   new Date().toISOString(),
      items:       stationItems.map((i, idx) => ({
        id:       i.id || `item-${idx}`,
        name:     i.name,
        quantity: i.quantity,
        note:     i.note || ""
      })),
      tableId,
      orderId,
      onlineOrderId: req.body.onlineOrderId || null,   // Plato store order → auto "Ready" when the kitchen is done
    };

    addKot(tenantId, outletId, kot);

    // Broadcast kot:new to ALL devices in the outlet.
    // Every KDS screen receives every KOT; each screen's own client-side filter
    // (fresh-closure handler + render filter) shows only its assigned station's KOTs.
    // This is the same pattern FreshKDS uses (broadcast to all, each device filters).
    // Station-specific socket rooms are still joined for future use but not used here.
    if (io) {
      const room = `outlet:${tenantId}:${outletId}`;
      const socketsInRoom = await io.in(room).fetchSockets();
      console.log(`[KOT] emit kot:new → room="${room}" | station="${station}" | sockets_in_room=${socketsInRoom.length}`);
      io.to(room).emit("kot:new", kot);
    } else {
      console.warn(`[KOT] io is null — socket emit skipped for kot ${kot.id}`);
    }

    kots.push(kot);
  }

  // Notify POS / Captain that KOT send is complete for this table
  if (io && tableId) {
    io.to(`outlet:${tenantId}:${outletId}`).emit("kot:sent", { tableId, kotId: kots[0]?.id });
  }

  // Mark items sentToKot: true in the in-memory order so backend state matches POS.
  // Pass captain's items so markKotSent can reconcile quantities — the captain may
  // have reduced quantities on the KOT review screen via socket-only updates, so the
  // server's accumulated qty (from REST addOrderItem calls) can be higher than intended.
  // Skipped for counter/online orders — those have no backend table entry.
  let updatedOrder;
  if (tableId && !tableId.startsWith("counter-") && !tableId.startsWith("online-")) {
    try {
      updatedOrder = await sendOrderKot(tableId, {
        actorName: req.body.actorName || req.user?.name || "Captain",
        items: items,
        kotNo,
      });
      // Persist waiterName atomically with the KOT so every subsequent sync from any
      // device returns the correct assignedWaiter (the separate assign-waiter REST call
      // is fire-and-forget on the client and can silently fail before this point).
      const kotWaiterName = req.body.waiterName?.trim() || "";
      if (kotWaiterName && updatedOrder) {
        try {
          updatedOrder = await assignWaiterToOrder(tableId, {
            waiterName: kotWaiterName,
            actorName: req.body.actorName || req.user?.name || "Captain",
          }) || updatedOrder;
        } catch (_) { /* non-critical — waiter stored on KOT record even if order update fails */ }
      }
      // Broadcast corrected order so POS immediately picks up the reconciled quantities.
      if (io && outletId && updatedOrder) {
        io.to(`outlet:${tenantId}:${outletId}`).emit("order:updated", updatedOrder);
      }
    } catch (err) {
      // ORDER_NOT_FOUND or TABLE_NOT_FOUND — log but do not fail the KOT send.
      // The KOT is already recorded and broadcast; the order state will reconcile on next open.
      console.warn(`[KOT] markKotSent skipped for ${tableId}:`, err.message);
    }
  }

  logAction({
    tenantId:  tenantId,
    outletId:  outletId,
    tableId:   tableId || null,
    action:    ACTION.KOT_SENT,
    actorName: req.body.actorName || null,
    device:    req.body.source    || "pos",
    details:   {
      kotNo:       kots[0]?.kotNumber,
      tableNumber: tableNumber,
      stations:    kots.map(k => k.station),
      itemCount:   items?.length || 0,
    },
  });

  // Return `kots` array (new) and `kot` (first entry, backward-compat for older clients)
  res.status(201).json({
    kots,
    kot: kots[0],
    order: updatedOrder,
    ...(req._kotRoutingFallback ? { routingFallback: true } : {}),
  });
}

/**
 * GET /operations/kots?outletId=...&station=...
 * Returns active (non-bumped) KOTs for the outlet.
 * Optional ?station= filters to a single kitchen station (case-insensitive).
 * KDS screens pass their assignedStation so they only receive their own KOTs —
 * this is the authoritative server-side filter; the client filter is belt-and-suspenders.
 */
async function deviceListKotsHandler(req, res) {
  const { outletId, station } = req.query;
  if (!outletId) return res.status(400).json({ error: "outletId is required" });
  const tenantId = req.user?.tenantId || "default";
  let kots = getKots(tenantId, outletId);
  if (station) {
    const s = station.trim().toLowerCase();
    kots = kots.filter(k => (k.station || "").trim().toLowerCase() === s);
  }
  res.json(kots);
}

/**
 * PATCH /operations/kots/:id/status
 * Body: { status } — "preparing" | "ready" | "bumped"
 */
async function deviceUpdateKotStatusHandler(req, res) {
  const { outletId } = req.query;
  const { status } = req.body;
  const tenantId = req.user?.tenantId || "default";
  const before  = getKots(tenantId, outletId).find(k => k.id === req.params.id) || null;
  const updated = updateKotStatus(tenantId, outletId, req.params.id, status);
  if (!updated && status !== "bumped") {
    return res.status(404).json({ error: "KOT not found" });
  }
  const io = req.app.locals.io;
  if (io && outletId) {
    io.to(`outlet:${tenantId}:${outletId}`).emit("kot:status", { id: req.params.id, status });
  }
  // Plato store order: kitchen ready → online order ready + WhatsApp to the customer
  if (before && (status === "ready" || status === "bumped") && before.status !== "ready") {
    const { onKotReady } = require("../online-orders/online-order-actions");
    onKotReady(tenantId, outletId, before, getKots(tenantId, outletId), { io })
      .catch(err => console.warn("[KOT] online auto-ready failed:", err.message));
  }
  res.json(updated || { id: req.params.id, status });
}

/**
 * POST /operations/bill-request
 * Body: { outletId, tableId }
 * Broadcasts bill:requested via socket AND marks billRequested: true in the in-memory order.
 * Response: { ok: true, order? } — order present for dine-in tables.
 */
async function deviceBillRequestHandler(req, res) {
  const { outletId, tableId, isSplit, hasNextOrder, orderNumber, mutationId } = req.body;
  const tenantId = req.user?.tenantId || "default";
  const io = req.app.locals.io;

  // Idempotency: a sync-queue retry for the same bill-request carries the same mutationId.
  // Return success immediately — the first call already set billRequested on the order and
  // broadcast via socket, so all devices are already updated.
  if (isProcessed(mutationId)) {
    return res.json({ ok: true, _idempotent: true });
  }

  const { expectedVersion: billExpectedVersion } = req.body;
  if (billExpectedVersion != null && tableId && !tableId.startsWith("counter-") && !tableId.startsWith("online-")) {
    const { getOrder: _getOrdV } = require("./operations.memory-store");
    try {
      const cur = _getOrdV(tableId);
      if (cur.orderVersion != null && Number(cur.orderVersion) !== Number(billExpectedVersion)) {
        return res.status(409).json({ ok: false, error: "VERSION_CONFLICT", currentOrder: cur });
      }
    } catch (_) {}
  }

  if (io && outletId) {
    // Include orderNumber so POS can drop stale retries from the sync queue that target
    // a different seating (the backend's requestBill already guards this, but the socket
    // event fires before that check and would otherwise corrupt a newer order's billRequested).
    io.to(`outlet:${tenantId}:${outletId}`).emit("bill:requested", { tableId, requestedAt: new Date().toISOString(), isSplit: !!isSplit, orderNumber: orderNumber ?? null });
  }

  let updatedOrder;
  if (tableId && !tableId.startsWith("counter-") && !tableId.startsWith("online-")) {
    try {
      updatedOrder = await requestBillForOrder(tableId, { actorName: req.user?.name || "POS", isSplit: !!isSplit, hasNextOrder: !!hasNextOrder, orderNumber: orderNumber ?? null });
    } catch (err) {
      console.warn(`[bill-request] requestBill skipped for ${tableId}:`, err.message);
    }
  }

  // Broadcast full updated order to all devices so POS sees isSplitBill flag immediately
  if (io && outletId && updatedOrder) {
    io.to(`outlet:${tenantId}:${outletId}`).emit("order:updated", updatedOrder);
  }

  // Track this bill in the server-side pending-bills store so ALL POS terminals
  // see it via pending-bills:updated — not just those online when bill:requested fires.
  // Previously only auto-advance (hasNextOrder) bills were tracked here; now ALL
  // Captain-requested bills are tracked so getPendingBills() returns the complete list.
  if (updatedOrder && outletId && !isSplit) {
    addPendingBill(tenantId, outletId, updatedOrder);
    if (io) {
      io.to(`outlet:${tenantId}:${outletId}`).emit("pending-bills:updated", {
        outletId,
        bills: getPendingBills(tenantId, outletId),
      });
    }
  }

  markProcessed(mutationId);

  logAction({
    tenantId:  req.user?.tenantId || "default",
    outletId,
    tableId,
    action:    ACTION.BILL_REQUESTED,
    actorName: req.user?.name || null,
    device:    "captain",
    details:   { isSplit: !!isSplit },
  });

  res.json({ ok: true, order: updatedOrder });
}

/**
 * POST /operations/split-bill-record
 * Body: { outletId, tableId, seatLabel, billNo, items, subtotal, tax, total }
 *
 * Records one person's split bill on the in-memory order so POS can show
 * settlement status per person. Broadcasts order:updated to all devices.
 */
async function recordSplitBillHandler(req, res) {
  const { outletId, tableId, seatLabel, billNo, items, subtotal, tax, total } = req.body;
  const tenantId = req.user?.tenantId || "default";
  const io       = req.app.locals.io;

  let updatedOrder;
  try {
    const { getOrder } = require("./operations.memory-store");
    const order = getOrder(tableId); // clone

    // Append this person's split entry (avoid duplicates by billNo)
    const existing = (order.splitBills || []).filter(s => s.billNo !== billNo);
    order.splitBills = [
      ...existing,
      {
        id:            `split-${billNo}-${Date.now()}`,
        seatLabel:     seatLabel || "Person",
        billNo,
        items:         items || [],
        subtotal:      subtotal || 0,
        tax:           tax     || 0,
        total:         total   || 0,
        paid:          false,
        paymentMethod: null,
        paidAt:        null,
      },
    ].sort((a, b) => (a.billNo || 0) - (b.billNo || 0));
    order.isSplitBill  = true;
    order.billRequested = true;
    order.updatedAt    = Date.now();

    // Write back to memory store
    const { stampSplitBills } = require("./operations.memory-store");
    updatedOrder = stampSplitBills(tableId, order.splitBills);
  } catch (err) {
    console.warn("[split-bill-record] failed:", err.message);
  }

  // Broadcast to all devices.
  // "split:updated" bypasses the POS stale-write guard so the settlement panel
  // appears immediately even if the POS order timestamp is newer than the server's.
  if (io && outletId && updatedOrder) {
    const room = `outlet:${tenantId}:${outletId}`;
    io.to(room).emit("order:updated", updatedOrder);
    io.to(room).emit("split:updated", {
      tableId:    updatedOrder.tableId,
      isSplitBill: true,
      billRequested: true,
      splitBills: updatedOrder.splitBills || [],
    });
  }

  res.json({ ok: true, order: updatedOrder });
}

/**
 * POST /operations/payment
 * Body: { outletId, orderId, tableId, method, amount, label?, reference? }
 * Broadcasts order:paid via socket AND persists the payment to the in-memory order.
 * Response: { ok: true, order? } — order present for dine-in tables.
 * addPaymentToOrder caps amount at remainingAmount and throws INVALID_PAYMENT_AMOUNT if the
 * order is already fully paid — that error is caught and swallowed (idempotent for over-pay).
 */
async function devicePaymentHandler(req, res) {
  const { outletId, tableId, method, amount, label, reference, tip, tipWaiter } = req.body;
  const tenantId = req.user?.tenantId || "default";
  const io = req.app.locals.io;
  if (io && outletId) {
    io.to(`outlet:${tenantId}:${outletId}`).emit("order:paid", { tableId, method, amount, paidAt: new Date().toISOString() });
  }

  let updatedOrder;
  if (tableId && !tableId.startsWith("counter-") && !tableId.startsWith("online-")) {
    try {
      updatedOrder = await addPaymentToOrder(tableId, {
        method:    method || "cash",
        label:     label  || String(method || "cash").toUpperCase(),
        amount:    Number(amount) || 0,
        reference,
        tip,
        tipWaiter,
        actorName: req.user?.name || "POS"
      });
    } catch (err) {
      // INVALID_PAYMENT_AMOUNT — order already fully paid or amount ≤ 0. Not a server error.
      if (err.code !== "INVALID_PAYMENT_AMOUNT") {
        console.warn(`[payment] addPayment skipped for ${tableId}:`, err.message);
      }
    }
  }

  logAction({
    tenantId:  req.user?.tenantId || "default",
    outletId,
    tableId:   tableId || null,
    action:    ACTION.PAYMENT_RECORDED,
    actorName: req.user?.name || null,
    device:    "pos",
    details:   { method: method || "cash", amount: Number(amount) || 0 },
  });

  res.json({ ok: true, order: updatedOrder });
}

/**
 * GET /operations/order?tableId=...
 * Device-bypass: no requirePermission.
 * Returns the order for the given table, creating an empty one if the table has not yet
 * started an order. This is the POS "open table" call — never returns ORDER_NOT_FOUND
 * for a valid table; throws TABLE_NOT_FOUND (404) only if the tableId is unknown.
 */
async function deviceGetOrCreateOrderHandler(req, res) {
  const { tableId, captain, outletId: qOutletId } = req.query;
  if (!tableId) {
    return res.status(400).json({ error: "tableId query parameter is required" });
  }
  let result = await getOrCreateOrderForTable(tableId);

  // Mirror-table auto-advance: only when captain explicitly opens a table (?captain=true).
  // POS also calls this endpoint (handleSelectTable) — must NOT advance there or the bill
  // is wiped before the cashier settles it.
  if (captain === 'true') {
    const hasActiveItems = (result.items || []).some(i => !i.isVoided && !i.isGhostVoid);
    // Only auto-advance when captain explicitly printed the bill (hasNextOrder set by captain app).
    // Ignore billRequested set by POS or customer QR — those must not clear the active order.
    if (result.billRequested && result.hasNextOrder && !result.isClosed && hasActiveItems) {
      const tenantId = req.user?.tenantId || "default";
      const outletId = qOutletId || null;

      // Save displaced bill to server store so ALL POS terminals see it.
      addPendingBill(tenantId, outletId, result);

      await clearTableAfterSettle(tableId);
      result = await getOrder(tableId);

      // Notify all outlet devices that a new seating has started on this table.
      // Without this, POS keeps showing the old billed order (Order #1) until the
      // captain sends KOT for the new order — causing the table to appear stuck as
      // "Billed" and blocking proper settlement on POS at day-end.
      const io = req.app.locals.io;
      if (io && outletId) {
        io.to(`outlet:${tenantId}:${outletId}`).emit("order:updated", result);
      }

      // Notify POS terminals that the pending-bills list changed.
      if (io && outletId) {
        io.to(`outlet:${tenantId}:${outletId}`).emit("pending-bills:updated", {
          outletId,
          bills: getPendingBills(tenantId, outletId),
        });
      }
    }
  }

  res.json(result);
}

/**
 * POST /operations/order/item
 * Body: { tableId, outletId, item: { menuItemId, name, price, quantity, note?, seatLabel? } }
 * Device-bypass: no requirePermission — POS device tokens have no permissions array.
 * Adds one item to an existing in-memory order and persists state.
 * Counter/takeaway orders (tableId starts with "counter-") are skipped gracefully.
 */
async function deviceAddOrderItemHandler(req, res) {
  const { tableId, item, mutationId } = req.body;
  if (!tableId || !item?.menuItemId) {
    return res.status(400).json({ error: "tableId and item.menuItemId are required" });
  }
  // Counter/takeaway orders are managed locally on the POS and have no backend table entry
  if (tableId.startsWith("counter-")) {
    return res.json({ ok: true, skipped: true });
  }
  // Idempotency: sync-queue retries carry the same mutationId as the original request.
  // If this id was already processed, return success without re-applying the mutation.
  if (isProcessed(mutationId)) {
    return res.status(201).json({ ok: true, _idempotent: true });
  }
  // Version conflict guard: captain sends expectedVersion from its local tracking.
  // If the server order is at a different version, the captain's write is stale — return
  // the current order so the captain can update and retry with the correct version.
  // Skip if expectedVersion not sent (older clients, sync-queue replays).
  const { expectedVersion } = req.body;
  if (expectedVersion != null) {
    const { getOrder: _getOrdV } = require("./operations.memory-store");
    try {
      const cur = _getOrdV(tableId);
      if (cur.orderVersion != null && Number(cur.orderVersion) !== Number(expectedVersion)) {
        return res.status(409).json({ ok: false, error: "VERSION_CONFLICT", currentOrder: cur });
      }
    } catch (_) { /* TABLE_NOT_FOUND — let addItemToOrder handle it */ }
  }
  // Prefer actorName from request body (Captain App sends logged-in staff name).
  // req.user?.type is "device" for Captain App tokens — never use it as a display name.
  const actor = req.body.actorName || req.user?.name || "Captain";
  const result = await addItemToOrder(tableId, { ...item, actorName: actor });
  markProcessed(mutationId);

  logAction({
    tenantId:  req.user?.tenantId || "default",
    outletId:  req.body.outletId  || null,
    tableId,
    action:    ACTION.ADD_ITEM,
    actorName: req.body.actorName || actor,
    device:    req.body.source    || "pos",
    details:   { itemName: item.name, price: item.price, qty: item.quantity || 1 },
  });

  res.status(201).json(result);
}

/**
 * DELETE /operations/order/item
 * Body: { tableId, itemId }
 * Removes an unsent item from the in-memory order (no-op if already KOT'd).
 */
async function deviceRemoveOrderItemHandler(req, res) {
  const { tableId, itemId, mutationId } = req.body;
  if (!tableId || !itemId) {
    return res.status(400).json({ error: "tableId and itemId are required" });
  }
  if (tableId.startsWith("counter-") || tableId.startsWith("online-")) {
    return res.json({ ok: true, skipped: true });
  }
  if (isProcessed(mutationId)) {
    return res.json({ ok: true, _idempotent: true });
  }
  const { expectedVersion: removeExpectedVersion } = req.body;
  if (removeExpectedVersion != null) {
    const { getOrder: _getOrdV } = require("./operations.memory-store");
    try {
      const cur = _getOrdV(tableId);
      if (cur.orderVersion != null && Number(cur.orderVersion) !== Number(removeExpectedVersion)) {
        return res.status(409).json({ ok: false, error: "VERSION_CONFLICT", currentOrder: cur });
      }
    } catch (err) {
      // Order not found in memory (e.g. server restart) — log and allow the remove to proceed.
      // removeItemFromOrder below will handle the not-found case gracefully.
      console.warn(`[remove-item] version check skipped for ${tableId}: ${err.message}`);
    }
  }
  const actor = req.user?.name || req.user?.type || "POS";
  const result = await removeItemFromOrder(tableId, itemId, actor);
  markProcessed(mutationId);

  logAction({
    tenantId:  req.user?.tenantId || "default",
    outletId:  req.body.outletId  || null,
    tableId,
    action:    ACTION.REMOVE_ITEM,
    actorName: req.body.actorName || actor,
    device:    req.body.source    || "pos",
    details:   { itemId },
  });

  res.json(result);
}

// PATCH /operations/order/item  — void a sent item (marks isVoided=true on the backend)
// Body: { tableId, itemId, voidReason, outletId }
async function deviceVoidOrderItemHandler(req, res) {
  const { tableId, itemId, voidReason, outletId, quantity, note } = req.body;
  if (!tableId || !itemId) {
    return res.status(400).json({ error: "tableId and itemId are required" });
  }
  if (tableId.startsWith("counter-") || tableId.startsWith("online-")) {
    return res.json({ ok: true, skipped: true });
  }
  // Server-side PIN check — only enforced when a PIN is configured
  assertManagerPin(req.body);
  const actor    = req.user?.name || req.user?.type || "POS";
  const tenantId = req.user?.tenantId || "default";

  // Build update payload: void only when isVoided/voidReason are present.
  // quantity/note updates use the same endpoint without triggering a void.
  const updatePayload = { actorName: actor };
  if (req.body.isVoided !== undefined || voidReason) {
    updatePayload.isVoided    = true;
    updatePayload.voidReason  = voidReason || "Voided by POS";
    updatePayload.isGhostVoid = req.body.isGhostVoid === true;
  }
  if (quantity !== undefined) updatePayload.quantity = quantity;
  if (note     !== undefined) updatePayload.note     = note;

  const result = await updateOrderItemDetails(tableId, itemId, updatePayload);

  logAction({
    tenantId,
    outletId:  outletId || null,
    tableId,
    action:    ACTION.ITEM_VOIDED,
    actorName: actor,
    device:    req.body.source || "pos",
    details:   { itemId, voidReason: voidReason || "Voided by POS" },
  });

  // Broadcast the updated order so POS and other captain tabs receive the void
  // without waiting for their next full sync.
  if (outletId) {
    const io = req.app.locals.io;
    if (io) io.to(`outlet:${tenantId}:${outletId}`).emit("order:updated", result);
  }

  res.json(result);
}

const { addClosedOrder } = require("./closed-orders-store");
const { stampBillNo }   = require("./operations.memory-store");
const { isProcessed, markProcessed } = require("./mutation-log");
const { checkDailyBillLimit } = require("../billing/plan-limits");

/**
 * POST /operations/assign-bill-no
 * Body: { outletId, tableId }
 *
 * Assigns the next sequential bill number (per owner-console settings: FY or daily)
 * to the live in-memory order and returns it.  Idempotent — if the order already has
 * a billNo (bill was printed before), returns the existing number unchanged.
 *
 * Called by Captain app and POS "Print Bill" button so the number is stamped at
 * print-time, not at settlement.  Settlement re-uses the existing number.
 */
async function assignBillNoHandler(req, res) {
  const { outletId, tableId } = req.body;
  if (!tableId) return res.status(400).json({ error: "tableId required" });

  const tenantId = req.user?.tenantId || "default";

  // Get current order from memory store
  let order;
  try {
    const { getOrder } = require("./operations.memory-store");
    order = getOrder(tableId);
  } catch (_) {}

  // Idempotent: already has a bill number — return it
  if (order?.billNo) {
    return res.json({
      ok:         true,
      billNo:     order.billNo,
      billNoMode: order.billNoMode || null,
      billNoFY:   order.billNoFY   || null,
      billNoDate: order.billNoDate || null,
    });
  }

  // Assign next bill number from counter service
  const { billNo, mode, fy, date } = getNextBillNo(tenantId);

  // Stamp onto in-memory order
  try {
    stampBillNo(tableId, billNo, mode, fy, date);
  } catch (_) {
    // Counter/online order IDs have no memory slot — still return the number
  }

  logAction({
    tenantId,
    outletId:  outletId || null,
    tableId:   tableId  || null,
    action:    ACTION.BILL_NO_ASSIGNED,
    actorName: req.user?.name || null,
    device:    req.body.source || "captain",
    details:   { billNo, billNoMode: mode, billNoFY: fy || null },
  });

  return res.json({ ok: true, billNo, billNoMode: mode, billNoFY: fy || null, billNoDate: date });
}

/**
 * POST /operations/closed-order
 * Body: { outletId, order }
 * Stores the fully settled order in closed-orders-store for Owner Web sales figures,
 * then resets the in-memory slot for that table to a fresh empty order so the next
 * GET /operations/order?tableId=... returns a clean slate.
 */
async function deviceCloseOrderHandler(req, res) {
  const { outletId, order } = req.body;
  if (!outletId || !order) {
    return res.status(400).json({ error: "outletId and order are required" });
  }
  const tenantId = req.user?.tenantId || "default";

  // Free tier: max 250 bills per day
  const billLimit = await checkDailyBillLimit(tenantId);
  if (!billLimit.allowed) {
    return res.status(403).json({
      error: "daily_bill_limit",
      message: `Free plan limit reached: ${billLimit.limit} bills per day. Upgrade to continue billing.`,
      count: billLimit.count,
      limit: billLimit.limit,
    });
  }

  // Use bill number already assigned at print-time (idempotent).
  // Only assign now if the bill was settled without a prior print (e.g. quick counter settle).
  if (!order.billNo) {
    const { billNo, mode, fy, date } = getNextBillNo(tenantId);
    order.billNo     = billNo;
    order.billNoMode = mode;
    order.billNoFY   = fy   || null;
    order.billNoDate = date || null;
  }
  order.closedAt = new Date().toISOString();

  // Always overwrite the client-supplied outletName with the server-authoritative value.
  // A POS device retains its outlet name in local state; if that device was ever
  // reconfigured or shared across tenants, the stale name would contaminate reports.
  const _setupOutlets = getOwnerSetupData()?.outlets || [];
  const _authOutlet   = _setupOutlets.find(o => o.id === outletId);
  if (_authOutlet) order.outletName = _authOutlet.name;

  const recorded = addClosedOrder(tenantId, outletId, order);

  // Idempotent duplicate — bill with this billNo was already settled.
  // Return the existing bill number without re-running logAction or clearing the table.
  if (!recorded) {
    console.warn(`[close-order] duplicate settlement skipped — billNo=${order.billNo} outletId=${outletId}`);
    return res.json({
      ok:         true,
      billNo:     order.billNo,
      billNoMode: order.billNoMode || null,
      billNoFY:   order.billNoFY   || null,
      billNoDate: order.billNoDate || null,
      closedAt:   order.closedAt,
    });
  }

  logAction({
    tenantId,
    outletId,
    tableId:   order.tableId  || null,
    action:    ACTION.ORDER_SETTLED,
    actorName: req.user?.name || null,
    device:    "pos",
    details:   {
      billNo:      order.billNo,
      tableNumber: order.tableNumber,
      total:       order.total || null,
      itemCount:   order.items?.length || 0,
      payments:    (order.payments || []).map(p => ({ method: p.method, amount: p.amount })),
    },
  });

  // Broadcast to owner dashboard listeners so the console can live-update
  const io = req.app.locals.io;
  if (io) {
    io.to(`tenant:${tenantId}`).emit("sales:updated", { outletId });
  }

  // Remove this order from the server-side pending-bills store (set when captain
  // auto-advanced the table) and notify all POS terminals so they drop the entry.
  // Remove by orderNumber first; then fall back to tableId in case of type mismatch.
  removePendingBill(tenantId, outletId, order.orderNumber);
  if (order.tableId) {
    const remaining = getPendingBills(tenantId, outletId);
    const byTableId = remaining.find(b => b.tableId === order.tableId);
    if (byTableId) removePendingBill(tenantId, outletId, byTableId.orderNumber);
  }
  if (io && outletId) {
    io.to(`outlet:${tenantId}:${outletId}`).emit("pending-bills:updated", {
      outletId,
      bills: getPendingBills(tenantId, outletId),
    });
  }

  // Reset the in-memory table slot so the next table-open gets a fresh empty order.
  // clearTableAfterSettle is silent for counter/online IDs (no catalog entry).
  if (order.tableId) {
    try {
      const isCounterOrOnline =
        String(order.tableId).startsWith("counter-") ||
        String(order.tableId).startsWith("online-");

      if (!isCounterOrOnline) {
        // Mirror-table guard: before clearing, check if the backend already has a
        // NEWER order on this table (captain started next seating before cashier
        // settled).  If orderNumbers differ, a live Order 2 exists — emit it instead
        // of wiping, and skip the clear so Order 2 stays intact.
        let liveOrder = null;
        try { liveOrder = await getOrder(order.tableId); } catch (_) {}

        // Use loose inequality to handle string/number mismatch (POS JSON may send string).
        const hasNewerOrder =
          liveOrder &&
          liveOrder.orderNumber != null &&
          order.orderNumber   != null &&
          // eslint-disable-next-line eqeqeq
          liveOrder.orderNumber != order.orderNumber;

        if (hasNewerOrder) {
          // First: signal devices that the settled order is closed so POS releases
          // its advance-blank guard and captain removes the billAlert immediately.
          if (io) {
            io.to(`outlet:${tenantId}:${outletId}`).emit("order:updated", {
              tableId:     order.tableId,
              orderNumber: order.orderNumber,
              items:       order.items || [],
              payments:    order.payments || [],
              isClosed:    true,
              closedAt:    order.closedAt,
            });
          }
          // Then: broadcast the live newer order so all devices switch to it.
          if (io) {
            io.to(`outlet:${tenantId}:${outletId}`).emit("order:updated", liveOrder);
          }
        } else {
          await clearTableAfterSettle(order.tableId);
          if (io) {
            // First: signal that the settled order is now closed.
            io.to(`outlet:${tenantId}:${outletId}`).emit("order:updated", {
              tableId:     order.tableId,
              orderNumber: order.orderNumber,
              items:       order.items || [],
              payments:    order.payments || [],
              isClosed:    true,
              closedAt:    order.closedAt,
            });
            // Then: broadcast the fresh blank slot so POS and captain show Free.
            io.to(`outlet:${tenantId}:${outletId}`).emit("order:updated", {
              tableId:        order.tableId,
              items:          [],
              payments:       [],
              isClosed:       false,
              billRequested:  false,
              isOnHold:       false,
              discountAmount: 0,
              isSettleBlank:  true,
              updatedAt:      Date.now(),
            });
            // Tell KDS to clear all KOT tickets for this table.
            io.to(`outlet:${tenantId}:${outletId}`).emit("kot:clear-table", {
              tableId: order.tableId,
            });
          }
        }
      } else {
        // Counter / online — clear silently; clearOrderAfterSettle is a no-op for these anyway.
        await clearTableAfterSettle(order.tableId);
      }
    } catch (err) {
      // Non-fatal — log and continue. Sales record already written.
      console.warn(`[close-order] table reset skipped for ${order.tableId}:`, err.message);
    }
  }

  // ── Fire-and-forget: push sale to Zoho Books if connected ────────────────
  // Never awaited — never blocks the POS response. Errors are logged only.
  setImmediate(async () => {
    try {
      const { getOwnerSetupData, updateOwnerSetupData } = require("../../data/owner-setup-store");
      const { pushSaleReceipt, getValidToken } = require("../zoho/zoho.service");
      const data = await runWithTenant(tenantId, () => getOwnerSetupData());
      const cfg  = data?.zoho;
      if (!cfg?.enabled || !cfg?.refreshToken || !cfg?.organizationId) return;

      // Skip orders closed before the configured sync start date
      if (cfg.syncStartDate) {
        const closedDate = (order.closedAt || new Date().toISOString()).slice(0, 10);
        if (closedDate < cfg.syncStartDate) return;
      }

      // Refresh token if needed and persist updated expiry
      const { refreshed } = await getValidToken(cfg);
      if (refreshed) {
        await runWithTenant(tenantId, () =>
          updateOwnerSetupData(d => ({ ...d, zoho: { ...d.zoho, accessToken: cfg.accessToken, expiresAt: cfg.expiresAt } }))
        );
      }

      await pushSaleReceipt(order, cfg, cfg.taxMap || {});

      // Update lastSyncAt + totalPushed counters
      await runWithTenant(tenantId, () =>
        updateOwnerSetupData(d => ({
          ...d,
          zoho: {
            ...d.zoho,
            lastSyncAt:  new Date().toISOString(),
            totalPushed: (d.zoho?.totalPushed || 0) + 1,
          },
        }))
      );
    } catch (err) {
      console.warn(`[zoho] auto-push failed | tenant=${tenantId} | order=${order.billNo || order.orderNumber}:`, err.message);
    }
  });

  // Return the server-assigned bill number so the POS can stamp it on the
  // printed receipt and localStorage record without a second round-trip.
  res.json({
    ok:         true,
    billNo:     order.billNo,
    billNoMode: order.billNoMode,
    billNoFY:   order.billNoFY   || null,
    billNoDate: order.billNoDate || null,
    closedAt:   order.closedAt,
  });
}

/**
 * POST /operations/closed-order/payments
 * Body: { outletId, closedAt, payments }
 * Corrects the payment method/split on an already-closed order — used by
 * Past Orders (POS) and Order History (Owner Console) "Edit Payment" actions.
 * Matched by (outletId, closedAt) since the order's table/orderNumber may
 * already have been recycled by the time the correction is made.
 */
async function correctClosedOrderPaymentsHandler(req, res) {
  const { outletId, closedAt, payments } = req.body;
  if (!outletId || !closedAt || !Array.isArray(payments) || !payments.length) {
    return res.status(400).json({ error: "outletId, closedAt and a non-empty payments array are required" });
  }
  const tenantId = req.user?.tenantId || "default";

  const { updateOrderPayments } = require("./closed-orders-store");
  const { cleanTip } = require("./tips");
  const cleanPayments = payments.map(p => ({
    method: p.method,
    amount: Number(p.amount) || 0,
    ...(p.reference ? { reference: String(p.reference).slice(0, 60) } : {}),
    ...cleanTip(p),
  }));
  const updated = await updateOrderPayments(tenantId, outletId, closedAt, cleanPayments, req.user?.name || null);
  if (!updated) return res.status(404).json({ error: "Closed order not found" });

  logAction({
    tenantId,
    outletId,
    tableId:   updated.tableId || null,
    action:    ACTION.PAYMENT_CORRECTED,
    actorName: req.user?.name || null,
    device:    req.body.source || "pos",
    details:   { billNo: updated.billNo, payments: cleanPayments },
  });

  const io = req.app.locals.io;
  if (io) io.to(`tenant:${tenantId}`).emit("sales:updated", { outletId });

  res.json({ ok: true, order: updated });
}

async function clearTableOrderHandler(req, res) {
  await clearTableAfterSettle(req.params.tableId);
  res.json({ ok: true, tableId: req.params.tableId, message: "Table cleared." });
}

/**
 * DELETE /operations/orders?outletId=...
 * Clears ALL active orders for the given outlet — used to wipe test/stale data.
 * Owner-only (requireAuth is enough since this is a dev/ops action).
 */
async function clearAllOrdersHandler(req, res) {
  const { outletId } = req.query;
  if (!outletId) return res.status(400).json({ error: "outletId is required" });

  try {
    const { getOwnerSetupData } = require("../../data/owner-setup-store");
    const data   = getOwnerSetupData();
    const outlet = (data.outlets || []).find(o => o.id === outletId);
    if (!outlet) return res.status(404).json({ error: "Outlet not found" });

    const tableIds = (outlet.tables || []).map(t => t.id);
    await Promise.all(tableIds.map(tid => clearTableAfterSettle(tid).catch(() => {})));
    res.json({ ok: true, cleared: tableIds.length, message: `Cleared ${tableIds.length} tables for outlet.` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

// POS calls this after the 5-second undo window when a cashier cancels a billed order.
// Clears the backend in-memory slot so the order cannot come back on reconnect/refresh,
// and broadcasts a blank order:updated to all devices (captain, KDS) to clear pending bill.
async function deviceCancelOrderHandler(req, res) {
  const { tableId, outletId } = req.body;
  if (!tableId) return res.status(400).json({ error: "tableId is required" });
  // Counter/online orders don't have a persistent backend slot to clear.
  if (tableId.startsWith("counter-") || tableId.startsWith("online-")) {
    return res.json({ ok: true, skipped: true });
  }
  try {
    await clearTableAfterSettle(tableId);
    const newOrder  = await getOrder(tableId);
    const io        = req.app.locals.io;
    const tenantId  = req.user?.tenantId || "default";
    if (io && outletId) {
      io.to(`outlet:${tenantId}:${outletId}`).emit("order:updated", newOrder);
    }
    res.json({ ok: true, tableId, newOrder });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message || "cancel-order failed" });
  }
}

// Captain calls this immediately after printing a bill so the backend advances the
// in-memory slot to a fresh Order 2, allowing captain to seat the next customer on
// the same physical table before cashier settles the old bill.
// The previous order is NOT cleared from POS's local state (POS keeps billRequested:true
// for settlement).  Only the backend memory is advanced so subsequent item-add REST calls
// land on the new order rather than the already-printed one.
async function deviceAdvanceTableHandler(req, res) {
  const { outletId, tableId } = req.body;
  if (!outletId || !tableId) {
    return res.status(400).json({ error: "outletId and tableId are required" });
  }
  try {
    await clearTableAfterSettle(tableId);
    const newOrder = await getOrder(tableId);
    // Broadcast the blank new order so all devices (captain/POS) clear stale
    // bill alerts for this table immediately after advance.
    const io       = req.app.locals.io;
    const tenantId = req.user?.tenantId || "default";
    if (io && outletId) {
      io.to(`outlet:${tenantId}:${outletId}`).emit("order:updated", newOrder);
    }
    res.json(newOrder);
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message || "advance-table failed" });
  }
}

/**
 * GET /operations/pending-bills?outletId=...
 * Returns the server-side list of displaced pending bills for this outlet.
 * POS calls this on startup to seed its Pending Bills panel from the server
 * instead of relying solely on local mirror-bill state.
 */
async function getPendingBillsHandler(req, res) {
  const tenantId = req.user?.tenantId || "default";
  const { outletId } = req.query;
  if (!outletId) return res.status(400).json({ error: "outletId query parameter is required" });
  res.json(getPendingBills(tenantId, outletId));
}

// Owner-Web safety valve: force-remove a stuck pending bill by orderNumber.
// Used when a Captain-billed table is permanently stuck due to a sync failure.
async function deletePendingBillHandler(req, res) {
  const tenantId = req.user?.tenantId || "default";
  const { outletId } = req.query;
  const orderNumber = Number(req.params.orderNumber);
  if (!outletId || !orderNumber) return res.status(400).json({ error: "outletId and orderNumber are required" });
  const { removePendingBill } = require("./pending-bills-store");
  removePendingBill(tenantId, outletId, orderNumber);
  res.json({ ok: true, orderNumber });
}

module.exports = {
  clearTableOrderHandler,
  clearAllOrdersHandler,
  listOperationsSummaryHandler,
  createDemoOrderHandler,
  listOrdersHandler,
  getOrderHandler,
  sendKotHandler,
  requestBillHandler,
  moveTableHandler,
  mergeTablesHandler,
  assignWaiterHandler,
  updateGuestsHandler,
  updateDiscountHandler,
  addOrderItemHandler,
  updateOrderItemHandler,
  splitBillHandler,
  addPaymentHandler,
  closeOrderHandler,
  approveDiscountHandler,
  approveVoidHandler,
  updateOrderStatusHandler,
  listControlLogsHandler,
  recordReprintHandler,
  requestVoidApprovalHandler,
  // Device-friendly flat endpoints
  deviceSendKotHandler,
  deviceListKotsHandler,
  deviceUpdateKotStatusHandler,
  deviceBillRequestHandler,
  recordSplitBillHandler,
  assignBillNoHandler,
  devicePaymentHandler,
  deviceGetOrCreateOrderHandler,
  deviceAddOrderItemHandler,
  deviceRemoveOrderItemHandler,
  deviceVoidOrderItemHandler,
  deviceCloseOrderHandler,
  deviceAdvanceTableHandler,
  deviceCancelOrderHandler,
  correctClosedOrderPaymentsHandler,
  getPendingBillsHandler,
  deletePendingBillHandler,
};
