const { ApiError } = require("../../utils/api-error");
const { getOwnerSetupData } = require("../../data/owner-setup-store");
const { getCurrentTenantId } = require("../../data/tenant-context");

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function buildAuditEntry(label, actor, time) {
  return {
    id: `${label.toLowerCase().replace(/\s+/g, "-")}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    label,
    actor,
    time
  };
}

function appendAudit(order, entry) {
  // Stamp every mutation — this is the single place called before every clone/return
  order.updatedAt = Date.now();
  order.auditTrail = [entry, ...(order.auditTrail || [])].slice(0, 10);
}

// Append a structured event to the order's event log. Events are never capped
// (unlike auditTrail which stops at 10) and survive to closed_orders.order_data JSONB.
// `payload` fields are spread directly onto the event object — keep them flat.
function appendEvent(order, type, actor, payload = {}) {
  if (!order.events) order.events = [];
  order.events.push({
    id:      `ev-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
    type,
    actor,
    at:      new Date().toISOString(),
    version: order.orderVersion || 1,
    ...payload,
  });
}

function appendDeletedBill(order, actor) {
  order.deletedBillLog = [
    {
      id: `deleted-${Date.now()}`,
      orderNumber: order.orderNumber,
      tableNumber: order.tableNumber,
      reason: order.voidReason,
      approvedBy: actor
    },
    ...(order.deletedBillLog || [])
  ].slice(0, 5);
}

function appendReprintLog(order, actor, reason) {
  order.reprintLog = [
    {
      id: `reprint-${Date.now()}`,
      orderNumber: order.orderNumber,
      tableNumber: order.tableNumber,
      reason,
      approvedBy: actor
    },
    ...(order.reprintLog || [])
  ].slice(0, 5);
}

const defaultTableCatalog = [
  { tableId: "t1", tableNumber: "T1", areaName: "AC Hall 1", outletName: "Indiranagar", captain: "Captain Karthik" },
  { tableId: "t2", tableNumber: "T2", areaName: "AC Hall 1", outletName: "Koramangala", captain: "Captain Karthik" },
  { tableId: "t3", tableNumber: "T3", areaName: "Non-AC Hall", outletName: "HSR Layout", captain: "Captain Karthik" },
  { tableId: "f1", tableNumber: "F1", areaName: "Family Hall", outletName: "Whitefield", captain: "Captain Karthik" },
  { tableId: "f2", tableNumber: "F2", areaName: "Family Hall", outletName: "Whitefield", captain: "Captain Karthik" },
  { tableId: "s3", tableNumber: "S3", areaName: "Self Service", outletName: "Indiranagar", captain: "Open" },
  { tableId: "s4", tableNumber: "S4", areaName: "Self Service", outletName: "Indiranagar", captain: "Captain Karthik" }
];

function buildOwnerTableCatalog() {
  const data = getOwnerSetupData();
  const outlets = data.outlets || [];
  const ownerTables = outlets.flatMap((outlet) =>
    (outlet.tables || []).map((table) => ({
      tableId: table.id,
      tableNumber: table.name,
      areaName: table.workArea,
      outletName: outlet.name,
      captain: "Open",
      seatLabels:
        table.seatLabels ||
        Array.from({ length: Number(table.seats || 0) }, (_, index) => `${table.name}S${index + 1}`)
    }))
  );

  return ownerTables;
}

function getTableCatalog() {
  return buildOwnerTableCatalog();
}

function getTableMeta(tableId) {
  return getTableCatalog().find((table) => table.tableId === tableId);
}

function buildEmptyOrder(tableIdOrMeta, fallbackOrderNumber = 10030) {
  // Accept either a string tableId (looks up catalog) or a pre-resolved meta object.
  const tableMeta = (typeof tableIdOrMeta === "object" && tableIdOrMeta !== null)
    ? tableIdOrMeta
    : getTableMeta(tableIdOrMeta);

  if (!tableMeta) {
    throw new ApiError(404, "TABLE_NOT_FOUND", `Table not found: ${tableIdOrMeta}`);
  }

  return {
    tableId: tableMeta.tableId,
    tableNumber: tableMeta.tableNumber,
    orderNumber: fallbackOrderNumber,
    kotNumber: `KOT-${fallbackOrderNumber}`,
    outletName: tableMeta.outletName,
    areaName: tableMeta.areaName,
    captain: tableMeta.captain,
    seatLabels: tableMeta.seatLabels || [],
    assignedWaiter: "",
    guests: 0,
    pickupStatus: "new",
    payments: [],
    billSplitCount: 1,
    printCount: 0,
    lastPrintLabel: "Not printed yet",
    isClosed: false,
    closedAt: null,
    serviceChargeEnabled: false,
    serviceChargeRate: 0.1,
    billRequested: false,
    billRequestedAt: null,
    notes: "Ready for new guests",
    discountAmount: 0,
    discountOverrideRequested: false,
    discountApprovalStatus: "Within cashier 5% limit",
    discountApprovedBy: "Not needed",
    voidRequested: false,
    voidReason: "Not requested",
    voidApprovedBy: "Pending",
    reprintReason: "Not requested",
    reprintApprovedBy: "Not needed",
    reprintLog: [],
    deletedBillLog: [],
    controlAlerts: [],
    auditTrail: [],
    items: [],
    kots: [],                  // [{kotNumber, sentAt, actorName, itemIds}] — one entry per Send KOT
    events: [],                // [{id, type, actor, at, version, ...payload}] — full event log; never capped
    orderVersion: 1,          // monotonic counter — incremented on every mutation for conflict detection
    updatedAt: Date.now(),  // millisecond timestamp — used for stale-write detection
    _deletedItemIds: [],    // tombstone: item IDs deleted before KOT — addOrderItem rejects these
  };
}

// Stamps the current timestamp on an order after any mutation.
// Callers should invoke this at the end of every function that modifies order state.
function touchOrder(order) {
  order.updatedAt = Date.now();
  return order;
}

function buildInitialState() {
  return {
    closingState: {
      approved: false,
      approvedAt: null,
      approvedBy: null,
      approvedRole: null,
      status: "Pending review"
    },
    cashShifts: {
      shifts: [],
      movements: [],
      alerts: []
    },
    permissionPolicies: {
      "cashier-discount-limit-percent": 5,
      "cashier-void-limit-amount": 200
    },
    // Real table orders are populated by _current() via getTableCatalog().
    // Seed/demo orders were removed to prevent stale "t1"-style phantom orders
    // from persisting across restarts and appearing in captain Pending Bills.
    orders: {}
  };
}

// ── Per-tenant state isolation ────────────────────────────────────────────────
// Each tenant gets its own in-memory state object.  All request-scoped code runs
// inside runWithTenant(), so getCurrentTenantId() always returns the right tenant.
// Startup calls (no request context) fall back to "default".
const _tenantStates = new Map();

function _current() {
  const tid = getCurrentTenantId();
  if (!_tenantStates.has(tid)) {
    const s = buildInitialState();
    try {
      getTableCatalog().forEach((table, index) => {
        if (!s.orders[table.tableId]) {
          s.orders[table.tableId] = buildEmptyOrder(table.tableId, 10040 + index);
        }
      });
    } catch (_) { /* catalog may not be ready yet on first boot */ }
    _tenantStates.set(tid, s);
  }
  return _tenantStates.get(tid);
}

function getState() {
  return clone(_current());
}

function resetState() {
  const tid = getCurrentTenantId();
  const s = buildInitialState();
  try {
    getTableCatalog().forEach((table, index) => {
      if (!s.orders[table.tableId]) {
        s.orders[table.tableId] = buildEmptyOrder(table.tableId, 10040 + index);
      }
    });
  } catch (_) {}
  _tenantStates.set(tid, s);
  return clone(s);
}

/**
 * Test-only variant of resetState() that forces the built-in defaultTableCatalog
 * instead of reading from the live owner-setup.json on disk.
 * This guarantees stable fixture table IDs (t1, t2, t3, f1, f2, s3, s4) in tests.
 *
 * Note: builds empty orders directly from the catalog entry so we never call
 * getTableCatalog() (which reads the real owner-setup.json).
 */
function resetStateForTest() {
  const tid = getCurrentTenantId();
  const s = buildInitialState();

  // Seed-specific overrides per table so test assertions have stable expectations.
  // Order numbers: t1=10031, t2=10032, t3=10033, f1=10034, f2=10035, s3=10036, s4=10037
  // t1/t2/t3 have items so createDemoOrder() skips them and picks f1 (first empty table).
  // t1 total is 200 (taxRate:0) so payment tests work with simple round numbers.
  const overrides = {
    t1: {
      // Use "sweet-lime" so paneer-tikka tests (stationName: "Hot") always get a fresh line
      items: [{ id: "t1-line-1", menuItemId: "sweet-lime", name: "Sweet Lime", price: 200, quantity: 1, taxRate: 0, sentToKot: true, stationId: "drinks", stationName: "Beverages", categoryId: "drinks", categoryName: "Drinks", category: "Drinks", note: "", seatLabel: "", isVoided: false, isComp: false }],
      notes: "Order in progress", occupiedAt: Date.now(),
    },
    t2: {
      items: [{ id: "t2-line-1", menuItemId: "butter-naan", name: "Butter Naan", price: 45, quantity: 2, taxRate: 5, sentToKot: true, stationId: "main", stationName: "Main Kitchen", categoryId: "mains", categoryName: "Mains", category: "Mains", note: "", seatLabel: "", isVoided: false, isComp: false }],
      notes: "Order in progress", occupiedAt: Date.now(),
      discountOverrideRequested: true, discountApprovalStatus: "Manager approval required", discountApprovedBy: "Pending OTP",
    },
    t3: {
      items: [{ id: "t3-line-1", menuItemId: "crispy-corn", name: "Crispy Corn", price: 180, quantity: 1, taxRate: 5, sentToKot: true, stationId: "grill", stationName: "Grill", categoryId: "starters", categoryName: "Starters", category: "Starters", note: "", seatLabel: "", isVoided: false, isComp: false }],
      notes: "Order in progress", occupiedAt: Date.now(),
      voidRequested: true, voidReason: "Wrong table", voidApprovedBy: "Pending OTP",
    },
    f1: { billRequested: true, billRequestedAt: new Date().toISOString(), notes: "Bill requested" },
  };

  defaultTableCatalog.forEach((table, index) => {
    if (!s.orders[table.tableId]) {
      const orderNumber = 10031 + index;
      s.orders[table.tableId] = {
        tableId:   table.tableId,
        tableNumber: table.tableNumber,
        orderNumber,
        kotNumber: `KOT-${orderNumber}`,
        outletName: table.outletName,
        areaName:   table.areaName,
        captain:    table.captain,
        seatLabels: table.seatLabels || [],
        assignedWaiter: "",
        guests: 0,
        pickupStatus: "new",
        payments: [],
        billSplitCount: 1,
        printCount: 0,
        lastPrintLabel: "Not printed yet",
        isClosed: false,
        closedAt: null,
        serviceChargeEnabled: false,
        serviceChargeRate: 0.1,
        billRequested: false,
        billRequestedAt: null,
        hasNextOrder: false,
        notes: "Ready for new guests",
        discountAmount: 0,
        discountOverrideRequested: false,
        discountApprovalStatus: "Within cashier 5% limit",
        discountApprovedBy: "Not needed",
        voidRequested: false,
        voidReason: "Not requested",
        voidApprovedBy: "Pending",
        reprintReason: "Not requested",
        reprintApprovedBy: "Not needed",
        reprintLog: [],
        deletedBillLog: [],
        controlAlerts: [],
        auditTrail: [],
        items: [],
        kots: [],
        events: [],
        _deletedItemIds: [],
        orderVersion: 1,
        updatedAt: Date.now(),
        ...(overrides[table.tableId] || {}),
      };
    }
  });
  _tenantStates.set(tid, s);
  return clone(s);
}

function hydrateState(nextState) {
  const tid = getCurrentTenantId();
  const s = clone(nextState);
  try {
    const catalog = getTableCatalog();
    catalog.forEach((table, index) => {
      if (!s.orders[table.tableId]) {
        s.orders[table.tableId] = buildEmptyOrder(table.tableId, 10040 + index);
      }
    });
    // Remove stale/seed orders for table IDs that no longer exist in the catalog.
    // This cleans up old demo entries ("t1", "t2", "t3", etc.) that were persisted
    // to the DB on first startup and would otherwise survive every restart.
    // Counter/online order IDs are created dynamically and must be preserved.
    if (catalog.length > 0) {
      const validIds = new Set(catalog.map(t => t.tableId));
      Object.keys(s.orders).forEach(key => {
        if (!validIds.has(key) && !key.startsWith("counter-") && !key.startsWith("online-")) {
          delete s.orders[key];
        }
      });
    }
  } catch (_) {}
  _tenantStates.set(tid, s);
  return clone(s);
}

function findOrder(tableId) {
  const state = _current();
  const order = state.orders[tableId];

  if (!order) {
    throw new ApiError(404, "ORDER_NOT_FOUND", `Order not found for table: ${tableId}`);
  }

  return order;
}

/**
 * Throws a 409 if the order is already closed.
 * Call this at the top of every function that mutates order state.
 *
 * @param {object} order  — live order object (not a clone)
 * @param {string} action — human label shown in the error (e.g. "add item")
 */
function assertOrderOpen(order, action = "modify order") {
  if (order.isClosed) {
    throw new ApiError(
      409,
      "ORDER_ALREADY_CLOSED",
      `Cannot ${action}: order for table ${order.tableNumber || order.tableId} is already closed.`
    );
  }
}

function listOrders() {
  return Object.values(getState().orders);
}

function getOrder(tableId) {
  return clone(findOrder(tableId));
}

function getSummary() {
  const state = _current();
  const orders = Object.values(state.orders);
  const billRequested = orders.filter((order) => order.billRequested).length;
  const discountApprovalsPending = orders.filter((order) => order.discountOverrideRequested).length;
  const voidApprovalsPending = orders.filter((order) => order.voidRequested).length;
  const kitchenActive = orders.filter((order) => ["new", "preparing", "ready"].includes(order.pickupStatus)).length;

  return {
    closingState: clone(state.closingState),
    permissionPolicies: clone(state.permissionPolicies),
    totals: {
      openOrders: orders.length,
      billRequested,
      discountApprovalsPending,
      voidApprovalsPending,
      kitchenActive
    },
    queues: {
      cashier: orders.filter((order) => order.billRequested).map((order) => ({
        tableId: order.tableId,
        tableNumber: order.tableNumber,
        orderNumber: order.orderNumber
      })),
      approvals: orders
        .filter((order) => order.discountOverrideRequested || order.voidRequested)
        .map((order) => ({
          tableId: order.tableId,
          tableNumber: order.tableNumber,
          orderNumber: order.orderNumber,
          discountApprovalPending: order.discountOverrideRequested,
          voidApprovalPending: order.voidRequested
        }))
    }
  };
}

function getCashShifts() {
  return clone(_current().cashShifts);
}

function markCashMismatchUnderReview() {
  const state = _current();
  state.cashShifts.shifts = state.cashShifts.shifts.map((shift) =>
    shift.id === "ramesh-hsr"
      ? {
          ...shift,
          status: "Manager check"
        }
      : shift
  );

  state.cashShifts.alerts = state.cashShifts.alerts.map((alert) =>
    alert.id === "hsr-short"
      ? {
          ...alert,
          title: "HSR Layout mismatch under manager review",
          description: "Owner report should stay open until closing approval is complete"
        }
      : alert
  );

  return clone(state.cashShifts);
}

function approveClosingState(actorName = "Owner", actorRole = "Owner") {
  const state = _current();
  state.closingState = {
    approved: true,
    approvedAt: "11:32 PM",
    approvedBy: actorName,
    approvedRole: actorRole,
    reopenedAt: null,
    reopenedBy: null,
    reopenedRole: null,
    status: "Approved and queued"
  };

  return clone(state.closingState);
}

function reopenClosingState(actorName = "Owner", actorRole = "Owner") {
  const state = _current();
  state.closingState = {
    approved: false,
    approvedAt: null,
    approvedBy: null,
    approvedRole: null,
    reopenedAt: "6:00 AM",
    reopenedBy: actorName,
    reopenedRole: actorRole,
    status: "Open for operations"
  };

  return clone(state.closingState);
}

function nextOrderNumber() {
  return Math.max(...Object.values(_current().orders).map((order) => order.orderNumber), 10030) + 1;
}

function createDemoOrder(actor = "System") {
  const state = _current();
  // Pick first table with an empty order from the in-memory state (works correctly
  // in both production and tests without calling getTableCatalog() which reads disk).
  const tableIds = Object.keys(state.orders);
  const targetTableId =
    tableIds.find((id) => (state.orders[id]?.items || []).length === 0) || tableIds[0];
  const existingOrder = state.orders[targetTableId] || {};
  const targetTable = {
    tableId:     existingOrder.tableId     || targetTableId,
    tableNumber: existingOrder.tableNumber || targetTableId.toUpperCase(),
    outletName:  existingOrder.outletName  || "",
    areaName:    existingOrder.areaName    || "",
    captain:     existingOrder.captain     || "Open",
    seatLabels:  existingOrder.seatLabels  || []
  };

  const orderNumber = nextOrderNumber();
  state.orders[targetTable.tableId] = {
    ...buildEmptyOrder(targetTable, orderNumber),
    orderNumber,
    kotNumber: `KOT-${orderNumber}`,
    guests: 2,
    assignedWaiter: "",
    pickupStatus: "new",
    notes: "Demo order created",
    items: [
      {
        id: `line-${orderNumber}-1`,
        menuItemId: "paneer-tikka",
        name: "Paneer Tikka",
        quantity: 1,
        price: 220,
        note: "Demo order",
        sentToKot: false,
        stationId: "grill",
        stationName: "Grill"
      }
    ],
    auditTrail: [buildAuditEntry("Demo order created", actor, "Now")]
  };

  return clone(state.orders[targetTable.tableId]);
}

function moveTable(sourceTableId, targetTableId, actor = "System") {
  if (sourceTableId === targetTableId) {
    throw new ApiError(409, "TABLE_MOVE_INVALID", "Source and target table cannot be the same");
  }

  const state = _current();
  const sourceOrder = findOrder(sourceTableId);
  assertOrderOpen(sourceOrder, "move table");
  // Prefer catalog meta; fall back to the existing order entry in state (covers test fixtures).
  const catalogMeta  = getTableMeta(targetTableId);
  const stateEntry   = state.orders[targetTableId];
  const targetMeta   = catalogMeta || (stateEntry ? {
    tableId:     stateEntry.tableId,
    tableNumber: stateEntry.tableNumber,
    areaName:    stateEntry.areaName,
    outletName:  stateEntry.outletName
  } : null);

  if (!targetMeta) {
    throw new ApiError(404, "TABLE_NOT_FOUND", `Target table not found: ${targetTableId}`);
  }

  const targetOrder = state.orders[targetTableId];
  if (targetOrder && (targetOrder.items || []).length > 0) {
    throw new ApiError(409, "TABLE_OCCUPIED", `Target table already has an active order: ${targetTableId}`);
  }

  const movedOrder = {
    ...clone(sourceOrder),
    tableId: targetMeta.tableId,
    tableNumber: targetMeta.tableNumber,
    areaName: targetMeta.areaName,
    outletName: targetMeta.outletName,
    notes: `Moved from ${sourceOrder.tableNumber} to ${targetMeta.tableNumber}`
  };
  appendAudit(movedOrder, buildAuditEntry("Table moved", actor, "Now"));
  appendEvent(movedOrder, "TABLE_MOVED", actor, { from: sourceOrder.tableNumber, to: targetMeta.tableNumber });

  state.orders[targetTableId] = movedOrder;
  // Reset source table — pass the source order's metadata directly so we don't
  // need a catalog lookup (catalog may not contain fixture IDs used in tests).
  const sourceMeta = {
    tableId:     sourceOrder.tableId,
    tableNumber: sourceOrder.tableNumber,
    areaName:    sourceOrder.areaName,
    outletName:  sourceOrder.outletName,
    captain:     sourceOrder.captain || "Open",
    seatLabels:  sourceOrder.seatLabels || []
  };
  const blankSource = buildEmptyOrder(sourceMeta, nextOrderNumber());
  // Stamp updatedAt so devices' stale-write guards accept this blank and
  // don't reject it in favour of the old occupied order they still hold locally.
  appendAudit(blankSource, buildAuditEntry("Table cleared after move", actor, "Now"));
  state.orders[sourceTableId] = blankSource;
  return clone(movedOrder);
}

function mergeTables(currentTableId, sourceTableId, actor = "System") {
  if (currentTableId === sourceTableId) {
    throw new ApiError(409, "TABLE_MERGE_INVALID", "Cannot merge a table with itself");
  }

  const state       = _current();
  const currentOrder = findOrder(currentTableId);
  const sourceOrder  = findOrder(sourceTableId);
  assertOrderOpen(currentOrder, "merge tables");
  assertOrderOpen(sourceOrder,  "merge tables");

  const mergedItems = [
    ...(currentOrder.items || []),
    ...(sourceOrder.items  || []),
  ];

  const mergedOrder = {
    ...clone(currentOrder),
    items:  mergedItems,
    guests: (currentOrder.guests || 0) + (sourceOrder.guests || 0),
  };
  appendAudit(mergedOrder, buildAuditEntry(`Merged table ${sourceOrder.tableNumber} into ${currentOrder.tableNumber}`, actor, "Now"));
  state.orders[currentTableId] = mergedOrder;

  // Clear the source table
  const sourceMeta = {
    tableId:     sourceOrder.tableId,
    tableNumber: sourceOrder.tableNumber,
    areaName:    sourceOrder.areaName,
    outletName:  sourceOrder.outletName,
    captain:     sourceOrder.captain || "Open",
    seatLabels:  sourceOrder.seatLabels || [],
  };
  const blankMergeSource = buildEmptyOrder(sourceMeta, nextOrderNumber());
  // Stamp updatedAt so devices' stale-write guards accept this blank
  appendAudit(blankMergeSource, buildAuditEntry("Table cleared after merge", actor, "Now"));
  state.orders[sourceTableId] = blankMergeSource;
  return { mergedOrder: clone(mergedOrder), clearedTableId: sourceTableId };
}

function markKotSent(tableId, actor = "Captain", captainItems = null, kotNo = null) {
  const order = findOrder(tableId);
  assertOrderOpen(order, "send KOT");
  // Apply captain's reduced quantities before marking sentToKot.
  // The captain can adjust quantities on the KOT review screen via socket-only
  // updates; the server's accumulated qty from REST addOrderItem calls may be
  // higher. This reconciliation ensures the server reflects what actually went
  // to the kitchen.
  if (captainItems?.length) {
    const captainQtyById = new Map(captainItems.map(ci => [String(ci.id), ci.quantity]));
    order.items = order.items.map(item => {
      const captainQty = captainQtyById.get(String(item.id));
      return captainQty != null ? { ...item, quantity: captainQty } : item;
    });
  }
  // Track which item IDs are being sent in this KOT round for the kots[] log.
  const sentIds = (order.items || []).filter(i => !i.sentToKot).map(i => i.id);
  order.items = order.items.map((item) => ({
    ...item,
    sentToKot: true,
    // Stamp kotNumber only when first sent — never overwrite a prior KOT round's number.
    ...(item.sentToKot ? {} : { kotNumber: kotNo }),
  }));
  // New items going to kitchen invalidate any pending bill request.
  // Without this, the server returns billRequested:true after KOT which gets
  // broadcast to POS and captain, flipping both apps to "Bill ready" even
  // when nobody touched bill print.
  if (sentIds.length > 0) order.billRequested = false;
  // Record this KOT round on the order so closed-orders-store captures the history.
  if (!order.kots) order.kots = [];
  if (kotNo != null) {
    order.kots.push({
      kotNumber: kotNo,
      sentAt:    new Date().toISOString(),
      actorName: actor,
      itemIds:   sentIds,
    });
  }
  order.pickupStatus = "new";
  order.notes = "KOT sent to kitchen";
  // Fallback: capture captainName here too in case addOrderItem wasn't called
  // (e.g. items pre-loaded, or order taken via POS then sent by captain)
  if (actor && actor !== "System" && actor !== "POS" && actor !== "Captain") {
    if (!order.captainName) order.captainName = actor;
  }
  appendAudit(order, buildAuditEntry("KOT sent", actor, "Now"));
  appendEvent(order, "KOT_SENT", actor, { kotNumber: kotNo, itemCount: sentIds.length });
  order.orderVersion = (order.orderVersion || 1) + 1;
  return clone(order);
}

/**
 * Stamp a server-assigned bill number onto the live in-memory order.
 * Idempotent: if billNo is already set, returns the existing order unchanged.
 */
function stampBillNo(tableId, billNo, billNoMode, billNoFY, billNoDate) {
  const order = findOrder(tableId);
  assertOrderOpen(order, "assign bill number");
  if (order.billNo) return clone(order); // already stamped — don't reassign
  order.billNo     = billNo;
  order.billNoMode = billNoMode || null;
  order.billNoFY   = billNoFY   || null;
  order.billNoDate = billNoDate || null;
  appendAudit(order, buildAuditEntry(`Bill no ${billNo} assigned`, "Server", "Now"));
  return clone(order);
}

function requestBill(tableId, actor = "Waiter", isSplit = false, hasNextOrder = false, orderNumber = null) {
  const order = findOrder(tableId);
  assertOrderOpen(order, "request bill");
  // Guard: if the caller included the orderNumber they're targeting and it doesn't match
  // the current order, this is a stale retry from the captain's sync queue after the
  // original order was settled and a new customer was seated. Drop it silently.
  if (orderNumber != null && order.orderNumber != null &&
      String(order.orderNumber) !== String(orderNumber)) {
    return clone(order);
  }
  order.billRequested = true;
  order.billRequestedAt = new Date().toISOString();
  order.notes = "Bill requested from service floor";
  if (isSplit) order.isSplitBill = true;
  if (hasNextOrder) order.hasNextOrder = true;
  appendAudit(order, buildAuditEntry("Bill requested", actor, "Now"));
  appendEvent(order, "BILL_REQUESTED", actor);
  order.orderVersion = (order.orderVersion || 1) + 1;
  return clone(order);
}

function stampSplitBills(tableId, splitBills) {
  try {
    const order = findOrder(tableId);
    order.splitBills   = splitBills;
    order.isSplitBill  = true;
    order.billRequested = true;
    order.updatedAt    = Date.now();
    appendAudit(order, buildAuditEntry("Split bill recorded", "Captain", "Now"));
    return clone(order);
  } catch (_) {
    return null;
  }
}

function updateGuests(tableId, guests, actor = "Captain") {
  const order = findOrder(tableId);
  assertOrderOpen(order, "update guests");
  order.guests = Math.max(0, Number(guests) || 0);
  order.updatedAt = Date.now();
  return clone(order);
}

function updateDiscount(tableId, discountAmount) {
  const order = findOrder(tableId);
  assertOrderOpen(order, "update discount");
  order.discountAmount = Math.max(0, Number(discountAmount) || 0);
  order.updatedAt = Date.now();
  return clone(order);
}

function assignWaiter(tableId, waiterName, actor = "Captain") {
  const order = findOrder(tableId);
  assertOrderOpen(order, "assign waiter");
  order.assignedWaiter = waiterName;
  order.notes = `${waiterName} assigned`;
  appendAudit(order, buildAuditEntry("Waiter assigned", actor, "Now"));
  appendEvent(order, "WAITER_ASSIGNED", actor, { waiterName });
  order.orderVersion = (order.orderVersion || 1) + 1;
  return clone(order);
}

function addOrderItem(tableId, payload, actor = "System") {
  const order = findOrder(tableId);
  assertOrderOpen(order, "add item");
  const incomingMenuItemId = payload.menuItemId || payload.id || `item-${Date.now()}`;

  // Tombstone guard: if this exact item ID was already deleted (e.g. race where api.delete
  // arrived before api.post), reject silently. This permanently prevents ghost resurrection
  // even when network packets arrive out of order.
  const incomingItemId = payload.id;
  if (incomingItemId && (order._deletedItemIds || []).includes(incomingItemId)) {
    return clone(order); // no-op — item was already removed
  }

  // Stamp occupiedAt on the very first active item — persisted in JSONB so the
  // frontend timer survives reconnects, server merges, and multi-device sync.
  if (!order.occupiedAt && !(order.items || []).some(i => !i.isVoided && !i.isComp)) {
    order.occupiedAt = Date.now();
  }

  // Consolidate: if the same menu item already has an unsent, non-voided line, increment its
  // quantity rather than pushing a second line. This keeps backend state consistent with the
  // POS UI, which also consolidates by menuItemId for unsent items.
  const existingIdx = order.items.findIndex(
    (i) => i.menuItemId === incomingMenuItemId && !i.sentToKot && !i.isVoided
  );

  if (existingIdx >= 0) {
    order.items[existingIdx].quantity += (payload.quantity || 1);
    if (payload.note) order.items[existingIdx].note = payload.note;
  } else {
    const nextItem = {
      id:          payload.id || `line-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      menuItemId:  incomingMenuItemId,
      name:        payload.name,
      quantity:    payload.quantity || 1,
      price:       payload.price || 0,
      seatLabel:   payload.seatLabel || "",
      note:        payload.note || "",
      sentToKot:   payload.sentToKot || false,
      stationId:   payload.stationId || "main",
      stationName:  payload.stationName  || "",  // empty = resolved by backend KOT split via category lookup
      categoryId:   payload.categoryId   || "",   // kept for KDS station-routing on KOT send
      categoryName: payload.categoryName || "",   // category name — fallback for ID-mismatch routing
      category:     payload.category     || "",
      taxRate:      payload.taxRate ?? null,      // persisted so server responses always carry GST rate
    };
    order.items.push(nextItem);
  }

  order.notes = "Items added";
  // Capture the first real captain who adds to this order.
  // "System", "POS", and the generic fallback "Captain" are not real names.
  if (actor && actor !== "System" && actor !== "POS" && actor !== "Captain") {
    if (!order.captainName) order.captainName = actor;
  }
  appendAudit(order, buildAuditEntry("Item added", actor, "Now"));
  appendEvent(order, "ITEM_ADDED", actor, {
    itemName: payload.name,
    qty:      payload.quantity || 1,
    price:    payload.price || 0,
  });
  order.orderVersion = (order.orderVersion || 1) + 1;
  return clone(order);
}

// Removes an item from the order by its item ID.
// Handles two cases:
//   1. Unsent items (!sentToKot) — normal removal before KOT
//   2. Voided items (isVoided) — ghost cleanup: item was voided before KOT reached kitchen;
//      the frontend only calls DELETE for items it has already identified as ghost voids,
//      so this will never accidentally remove a legitimately KOT'd item.
function removeOrderItem(tableId, itemId, actor = "System") {
  const order = findOrder(tableId);
  assertOrderOpen(order, "remove item");
  const idx = order.items.findIndex(i => i.id === itemId && (!i.sentToKot || i.isVoided));

  // Tombstone this ID regardless of whether the item exists yet.
  // If api.delete arrives before api.post (race condition), the tombstone ensures
  // the subsequent add is rejected and the item never persists on the backend.
  if (!order._deletedItemIds) order._deletedItemIds = [];
  if (!order._deletedItemIds.includes(itemId)) {
    order._deletedItemIds = [...order._deletedItemIds, itemId].slice(-100); // keep last 100
  }

  if (idx === -1) return clone(order); // item not found yet — tombstone recorded, no-op on items
  const removedItem = order.items[idx];
  order.items.splice(idx, 1);
  appendAudit(order, buildAuditEntry("Item removed", actor, "Now"));
  appendEvent(order, "ITEM_REMOVED", actor, { itemName: removedItem?.name });
  order.orderVersion = (order.orderVersion || 1) + 1;
  return clone(order);
}

// Returns the existing order for tableId, or creates and stores an empty order if the table
// is in the catalog but has not started an order yet. Throws TABLE_NOT_FOUND if the tableId
// is unknown (not in the catalog). Used by the device-bypass GET /operations/order endpoint
// so the POS never gets ORDER_NOT_FOUND on first open.
function getOrCreateOrder(tableId) {
  const state = _current();
  if (state.orders[tableId]) {
    return clone(state.orders[tableId]);
  }
  const meta = getTableMeta(tableId);
  if (!meta) {
    throw new ApiError(404, "TABLE_NOT_FOUND", `Table not found: ${tableId}`);
  }
  // Table exists in catalog but has no active order — initialise an empty one and store it
  // so subsequent reads are consistent. runWrite in the repository will persist it.
  const newOrder = buildEmptyOrder(tableId, 10000 + Object.keys(state.orders).length);
  state.orders[tableId] = newOrder;
  return clone(newOrder);
}

function updateOrderItem(tableId, itemId, payload, actor = "System") {
  const order = findOrder(tableId);
  assertOrderOpen(order, "update item");
  const item = order.items.find((entry) => entry.id === itemId);

  if (!item) {
    throw new ApiError(404, "ORDER_ITEM_NOT_FOUND", `Order item not found: ${itemId}`);
  }

  if (payload.note !== undefined) {
    item.note = payload.note;
  }

  if (payload.quantity !== undefined) {
    item.quantity = payload.quantity;
  }

  if (payload.sentToKot !== undefined) {
    item.sentToKot = payload.sentToKot;
  }

  if (payload.seatLabel !== undefined) {
    item.seatLabel = payload.seatLabel;
  }

  if (payload.isVoided !== undefined) {
    item.isVoided   = payload.isVoided;
    item.sentToKot  = true; // voided items can't be re-sent to KOT
    if (payload.voidReason !== undefined) {
      item.voidReason = payload.voidReason;
    }
  }

  // isGhostVoid: true when item was voided BEFORE any KOT was sent (never reached kitchen).
  // Used by POS to permanently delete these items rather than just filtering them locally.
  if (payload.isGhostVoid !== undefined) {
    item.isGhostVoid = payload.isGhostVoid;
  }

  const auditLabel = payload.isVoided ? "Item voided" : payload.note ? "Kitchen note added" : "Order item updated";
  order.notes = payload.isVoided ? `Item voided: ${item.name || itemId}` : payload.note ? `Instruction added: ${payload.note}` : "Order updated";
  appendAudit(order, buildAuditEntry(auditLabel, actor, "Now"));
  if (payload.isVoided) {
    appendEvent(order, "ITEM_VOIDED", actor, { itemName: item.name, reason: payload.voidReason });
  } else {
    appendEvent(order, "ITEM_UPDATED", actor, { itemName: item.name });
  }
  order.orderVersion = (order.orderVersion || 1) + 1;
  return clone(order);
}

function calculateOrderTotals(order) {
  const subtotal = (order.items || [])
    .filter(item => !item.isVoided && !item.isComp)
    .reduce(
      (sum, item) => sum + Number(item.price || 0) * Number(item.quantity || 0),
      0
    );
  const discountAmount = Math.min(Number(order.discountAmount || 0), subtotal);
  const discountedSubtotal = Math.max(subtotal - discountAmount, 0);
  const serviceChargeRate = order.serviceChargeEnabled ? Number(order.serviceChargeRate || 0.1) : 0;
  const serviceCharge     = discountedSubtotal * serviceChargeRate;
  const taxableBase       = discountedSubtotal + serviceCharge;
  const tax = subtotal > 0
    ? (order.items || [])
        .filter(i => !i.isVoided && !i.isComp)
        .reduce((sum, item) => {
          const rate   = (item.taxRate != null && item.taxRate !== "") ? Number(item.taxRate) : 5;
          const weight = Number(item.price || 0) * Number(item.quantity || 0) / subtotal;
          return sum + taxableBase * weight * rate / 100;
        }, 0)
    : 0;
  const total = Math.round(discountedSubtotal + serviceCharge + tax);
  const paidAmount = (order.payments || []).reduce((sum, payment) => sum + Number(payment.amount || 0), 0);

  return {
    subtotal,
    discountAmount,
    serviceCharge,
    tax,
    total,
    paidAmount,
    remainingAmount: Math.max(total - paidAmount, 0)
  };
}

function splitOrderBill(tableId, actor = "System") {
  const order = findOrder(tableId);
  assertOrderOpen(order, "split bill");
  const maxSplits = Math.min(Math.max(Number(order.guests || 0), 2), 4);
  order.billSplitCount = order.billSplitCount >= maxSplits ? 1 : (order.billSplitCount || 1) + 1;
  order.notes = `Bill split updated to ${order.billSplitCount}`;
  appendAudit(order, buildAuditEntry("Split bill updated", actor, "Now"));
  return clone(order);
}

function addOrderPayment(tableId, payload, actor = "System") {
  const order = findOrder(tableId);
  assertOrderOpen(order, "add payment");
  const totals = calculateOrderTotals(order);
  const requestedAmount = Number(payload.amount || 0);
  const amount = Math.min(requestedAmount, totals.remainingAmount);

  if (amount <= 0) {
    throw new ApiError(400, "INVALID_PAYMENT_AMOUNT", "Payment amount must be greater than zero");
  }

  order.payments = order.payments || [];
  order.payments.push({
    id: payload.id || `payment-${Date.now()}`,
    method: payload.method || "cash",
    label: payload.label || String(payload.method || "cash").toUpperCase(),
    amount,
    ...(payload.reference ? { reference: String(payload.reference).slice(0, 60) } : {}),
    ...require("./tips").cleanTip(payload),
  });
  order.notes = "Payment collected";
  appendAudit(order, buildAuditEntry("Payment added", actor, "Now"));
  appendEvent(order, "PAYMENT_ADDED", actor, { method: payload.method || "cash", amount });
  order.orderVersion = (order.orderVersion || 1) + 1;
  return clone(order);
}

function closeOrder(tableId, actor = "System") {
  const order = findOrder(tableId);
  const totals = calculateOrderTotals(order);

  if (totals.total <= 0 || totals.remainingAmount > 0) {
    throw new ApiError(409, "ORDER_NOT_SETTLED", "Order must be fully paid before closing");
  }

  order.isClosed = true;
  order.closedAt = "Closed just now";
  order.billRequested = false;
  order.notes = "Invoice ready and settled";
  appendAudit(order, buildAuditEntry("Order settled", actor, "Now"));
  appendEvent(order, "ORDER_CLOSED", actor, { total: totals.total });
  order.orderVersion = (order.orderVersion || 1) + 1;
  return clone(order);
}

function approveDiscount(tableId, actor = "Manager OTP") {
  const order = findOrder(tableId);

  if (!order.discountOverrideRequested) {
    throw new ApiError(409, "DISCOUNT_APPROVAL_NOT_PENDING", "Discount approval is not pending");
  }

  order.discountOverrideRequested = false;
  order.discountApprovalStatus = "Approved";
  order.discountApprovedBy = actor;
  order.notes = "Discount approved by manager/owner";
  appendAudit(order, buildAuditEntry("Discount approved", actor, "Now"));
  appendEvent(order, "DISCOUNT_APPROVED", actor);
  order.orderVersion = (order.orderVersion || 1) + 1;
  return clone(order);
}

function approveVoid(tableId, actor = "Manager OTP") {
  const order = findOrder(tableId);

  if (!order.voidRequested) {
    throw new ApiError(409, "VOID_APPROVAL_NOT_PENDING", "Void approval is not pending");
  }

  order.voidRequested = false;
  order.voidApprovedBy = actor;
  order.notes = "Void approved via OTP";
  appendDeletedBill(order, actor);
  appendAudit(order, buildAuditEntry("Void approved", actor, "Now"));
  appendEvent(order, "VOID_APPROVED", actor);
  order.orderVersion = (order.orderVersion || 1) + 1;
  return clone(order);
}

function recordReprint(tableId, reason, actor = "Manager") {
  const order = findOrder(tableId);
  order.printCount = Number(order.printCount || 0) + 1;
  order.lastPrintLabel = "Reprinted just now";
  order.reprintReason = reason || "Audit copy";
  order.reprintApprovedBy = actor;
  appendReprintLog(order, actor, order.reprintReason);
  appendAudit(order, buildAuditEntry("Bill reprinted", actor, "Now"));
  appendEvent(order, "BILL_REPRINTED", actor, { reason: order.reprintReason });
  order.orderVersion = (order.orderVersion || 1) + 1;
  return clone(order);
}

function requestVoidApproval(tableId, reason, actor = "Cashier") {
  const order = findOrder(tableId);
  order.voidRequested = true;
  order.voidReason = reason || "Manager cancellation";
  order.voidApprovedBy = "Pending OTP";
  order.notes = "Void above cashier limit needs manager/owner OTP approval";
  order.controlAlerts = [
    `Void above Rs ${_current().permissionPolicies["cashier-void-limit-amount"] || 200} requested`,
    ...(order.controlAlerts || []).filter((message) => !message.startsWith("Void above Rs "))
  ].slice(0, 4);
  appendAudit(order, buildAuditEntry("Void requested", actor, "Now"));
  appendEvent(order, "VOID_REQUESTED", actor, { reason: order.voidReason });
  order.orderVersion = (order.orderVersion || 1) + 1;
  return clone(order);
}

function getControlLogs() {
  const orders = Object.values(_current().orders);

  return {
    reprints: orders.flatMap((order) =>
      (order.reprintLog || []).map((entry) => ({
        id: `${order.tableId}-${entry.id}`,
        outlet: order.outletName || order.areaName,
        tableId: order.tableId,
        tableNumber: entry.tableNumber,
        orderNumber: entry.orderNumber,
        reason: entry.reason,
        actor: entry.approvedBy,
        time: "Now",
        type: "reprint"
      }))
    ),
    deletedBills: orders.flatMap((order) =>
      (order.deletedBillLog || []).map((entry) => ({
        id: `${order.tableId}-${entry.id}`,
        outlet: order.outletName || order.areaName,
        tableId: order.tableId,
        tableNumber: entry.tableNumber,
        orderNumber: entry.orderNumber,
        reason: entry.reason,
        actor: entry.approvedBy,
        time: "Now",
        type: "deleted-bill"
      }))
    ),
    voidRequests: orders
      .filter((order) => order.voidRequested)
      .map((order) => ({
        id: `${order.tableId}-void-request`,
        outlet: order.outletName || order.areaName,
        tableId: order.tableId,
        tableNumber: order.tableNumber,
        orderNumber: order.orderNumber,
        reason: order.voidReason,
        actor: order.voidApprovedBy || "Pending OTP",
        time: order.billRequestedAt || "Now",
        type: "void-request",
        status: "Pending OTP"
      }))
  };
}

// Resets the in-memory slot for tableId to a fresh empty order after settlement.
// Called by the device close handler so the next GET /operations/order for the same table
// returns a clean slate instead of the just-settled order.
// Silently skips unknown tableIds (counter/online orders have no catalog entry).
function clearOrderAfterSettle(tableId) {
  const meta = getTableMeta(tableId);
  if (!meta) return; // counter/online — not in catalog, nothing to reset
  _current().orders[tableId] = buildEmptyOrder(tableId, nextOrderNumber());
}

function updateOrderStatus(tableId, pickupStatus, actor = "System") {
  const order = findOrder(tableId);
  const statusMap = {
    new: {
      note: "KOT moved back to new",
      auditLabel: "Moved to new"
    },
    preparing: {
      note: "KOT accepted by kitchen",
      auditLabel: "Accepted in kitchen"
    },
    ready: {
      note: "Ready for pickup",
      auditLabel: "Marked ready"
    },
    picked: {
      note: "Picked from kitchen",
      auditLabel: "Picked from kitchen"
    },
    delivered: {
      note: "Delivered to table",
      auditLabel: "Delivered to table"
    }
  };
  const nextStatus = statusMap[pickupStatus];

  if (!nextStatus) {
    throw new ApiError(400, "INVALID_ORDER_STATUS", `Unsupported pickup status: ${pickupStatus}`);
  }

  order.pickupStatus = pickupStatus;
  order.notes = nextStatus.note;
  appendAudit(order, buildAuditEntry(nextStatus.auditLabel, actor, "Now"));
  return clone(order);
}

module.exports = {
  getState,
  resetState,
  resetStateForTest,
  hydrateState,
  listOrders,
  getOrder,
  getSummary,
  getCashShifts,
  markCashMismatchUnderReview,
  approveClosingState,
  reopenClosingState,
  createDemoOrder,
  moveTable,
  mergeTables,
  markKotSent,
  assertOrderOpen,
  stampBillNo,
  stampSplitBills,
  requestBill,
  updateGuests,
  updateDiscount,
  assignWaiter,
  addOrderItem,
  removeOrderItem,
  getOrCreateOrder,
  updateOrderItem,
  splitOrderBill,
  addOrderPayment,
  closeOrder,
  approveDiscount,
  approveVoid,
  updateOrderStatus,
  clearOrderAfterSettle,
  recordReprint,
  requestVoidApproval,
  getControlLogs
};
