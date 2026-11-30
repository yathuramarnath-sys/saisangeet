# Plato Online Store — WhatsApp / Web Ordering Plan

Status: approved 2026-11-22 · Owner: Amarnath

## Goal

Every Plato restaurant gets its own ordering link — `<brand>.dinexpos.in` — that it shares on
WhatsApp, Instagram and as a QR. Customers pick a branch, browse that branch's live Plato menu
(categories with timings), choose Pickup or Delivery (whatever the branch enabled), log in with a
WhatsApp OTP, pay, and track the order. The order lands **automatically in the Plato POS Online
Orders panel**; Accept → KOT → bill, exactly like Swiggy/Zomato today.

Replaces Tezzu for Saisangeet's 4 branches; sold to other Plato restaurants as a feature/add-on.

## Customer flow

```
saisangeet.dinexpos.in
  ├─ 1 branch?  → straight to menu
  └─ N branches → "Choose your branch" (or nearest by location)
       saisangeet.dinexpos.in/ambur   ← direct per-branch link / QR / WhatsApp greeting
            ↓
Menu (branch's own items, online price, category timings, out-of-stock hidden)
            ↓
Cart → Pickup | Delivery (only enabled modes) → address + zone check → min order
            ↓
WhatsApp OTP login (MSG91 SMS fallback until Meta approval)
            ↓
Pay: PhonePe online | Cash / Pay at counter (if allowed)  → optional preorder slot
            ↓
Order placed → POS panel 🟢 "Store" → Accept / Reject (or auto-accept)
            ↓
Tracking page + WhatsApp: Received → Accepted → Preparing → Ready / Out for delivery → Delivered
```

## What we reuse vs build

| Area | Existing code | Work |
|---|---|---|
| Menu + category timings | `menu.service.js` — `fetchMenuItems(outletId)`, category `availableFrom/To`, item `onlinePrice`, `takeawayPackingCharge`, `deliveryPackingCharge`, `salesAvailability`, `outletAvailability` | Reuse; add store-shaped public endpoint |
| Order into POS | `online-orders` module, socket `online:order:new`, `OnlineOrdersPanel.jsx`, `App.jsx handleAcceptOnlineOrder` | Reuse; persist to DB; carry real `menuItemId` |
| Delivery | `borzo` module + `BorzoDispatchModal` | Reuse |
| Payments | `phonepe` module (counter QR flow) | Add online checkout (redirect + webhook) |
| Customers | `customers` module | Link store customers by phone |
| Store website | `customer-web` is dine-in table QR only | **New app `apps/store-web`** |
| OTP / WhatsApp | MSG91 key in env, Twilio BYO bill sender | **New** OTP + Meta Cloud API sender |

## Data model

### Tenant JSON (`owner-setup-store`) — settings, edited in Owner Web

```js
onlineStore: {
  enabled: true,
  slug: "saisangeet",                    // → saisangeet.dinexpos.in (unique, reserved words blocked)
  brandName, logoUrl, bannerUrl, themeColor,
  outlets: {
    [outletId]: {
      enabled: true,
      slug: "ambur",                     // → /ambur
      paused: false, pausedUntil: null,  // quick "kitchen busy"
      hours: [{ day: 0-6, open: "07:00", close: "22:30" }],
      pickup:   { enabled: true,  prepMins: 20 },
      delivery: { enabled: false, radiusKm: 5, charge: 30, freeAbove: 500,
                  zones: [] /* later: polygons */, provider: "self" | "borzo" },
      minOrder: 50,
      payment:  { online: true, cash: false, payAtCounter: true },
      preorder: { enabled: true, daysAhead: 7, slotMins: 30 },
      autoAccept: false,
      lat, lng, address, phone,
    }
  }
}
```

### Postgres (new tables, created in `db/migrate.js`)

```sql
-- brand slug = tenant_billing.subdomain (existing, unique). Custom domains:
store_domains (domain TEXT PK, tenant_id TEXT UNIQUE, status TEXT, detail JSONB, created_at, updated_at)

-- replaces in-memory online-orders.store.js (fixes orders lost on restart)
online_orders (
  id TEXT PK, tenant_id TEXT, outlet_id TEXT,
  platform TEXT,            -- Swiggy | Zomato | Store | ...
  external_id TEXT,         -- platform order id / store order number
  status TEXT,              -- pending | accepted | rejected | preparing | ready | dispatched | delivered | cancelled
  payload JSONB,            -- customer, items (with menuItemId), totals, mode, address, slot
  payment_status TEXT,      -- unpaid | pending | paid | refunded | cod
  received_at, accepted_at, updated_at TIMESTAMPTZ
)  INDEX (tenant_id, outlet_id, status, received_at)

store_customers (tenant_id, phone, name, addresses JSONB, last_order_at, PK(tenant_id, phone))

store_otps (phone, code_hash, expires_at, attempts, created_at)   -- or Redis-free table w/ TTL cleanup
```

## Backend — new module `modules/store/`

Public (no JWT, rate-limited):

| Method | Path | Purpose |
|---|---|---|
| GET | `/store/:slug` | Brand info + list of enabled branches (name, slug, open now, modes) |
| GET | `/store/:slug/:outletSlug/menu` | Categories (with timings + `availableNow`) and items (online price, veg, image, packing charges); hides disabled / out-of-stock |
| POST | `/store/:slug/quote` | Validate cart server-side → item prices, packing, delivery charge, GST, total, min-order check, zone check |
| POST | `/store/auth/otp/send` · `/otp/verify` | OTP → short-lived customer JWT (`scope: store`) |
| POST | `/store/:slug/orders` | Place order (re-prices server-side, never trusts client totals) → `online_orders` → socket `online:order:new` → payment init if online |
| GET | `/store/orders/:id` | Tracking (customer JWT) |
| GET | `/store/me/orders` | History / reorder |
| POST | `/webhooks/phonepe/store` | Payment callback → mark paid → only then push to POS |

POS-side changes (JWT):
- `online-orders` routes read/write `online_orders` table instead of memory.
- New `POST /online-orders/:id/status` (preparing / ready / dispatched / delivered) → WhatsApp update.
- Accept/Reject on a `Store` order fires a WhatsApp status message instead of UrbanPiper callback.
- Auto-accept: when enabled, server accepts on arrival and emits `online:order:auto-accepted`;
  POS creates the KOT on receipt.

CORS: allow `https://*.dinexpos.in` in `app.js`.

## Frontend

### `apps/store-web` (new, React 19 + Vite, mobile-first)
Screens: Branch picker → Menu (sticky category tabs, search, veg filter, "Available from 12 pm") →
Item sheet → Cart (mode toggle, slot picker, notes) → Login (OTP) → Address (map pin / typed) →
Payment → Tracking (live via polling, 15s) → Order history.
Resolves slug from `window.location.hostname` (`saisangeet.dinexpos.in`) with `?s=` fallback for dev.
Cart in `localStorage`. Lighthouse budget: < 200 KB JS.

### Owner Web — Settings → Online Store
Brand slug + logo/banner, per-branch toggles (pickup, delivery, hours, min order, payments, preorder,
auto-accept), copy link / download QR / WhatsApp greeting text.

### Operations POS
- 🟢 `Store` platform style in `OnlineOrdersPanel.jsx`; badge Pickup/Delivery + slot time + paid/COD.
- `handleAcceptOnlineOrder` uses real `menuItemId` when present (fixes reports/inventory for online items).
- Status buttons after accept: Preparing → Ready / Out for delivery → Delivered.
- "Pause store 30 min" quick toggle.

## Domains (decided 2026-11-22)
Each restaurant chooses:
- **Plato subdomain** `<slug>.dinexpos.in` — slug = `tenant_billing.subdomain` (auto-assigned at signup,
  editable in Owner Web → Online Store). Branches are paths: `/<branch>`.
- **Own domain** e.g. `order.brand.com` — restaurant adds one CNAME → `cname.vercel-dns.com`, clicks Verify.

Per-domain model (same as Tezzu), no wildcard, dinexpos.in DNS stays on Cloudflare:
- `<slug>.dinexpos.in` → backend creates Cloudflare CNAME (DNS only) + adds the host to the store-web Vercel project.
- Custom domains → added to the Vercel project via API; `store_domains` table tracks status.
- Backend env: `VERCEL_TOKEN`, `VERCEL_TEAM_ID`, `VERCEL_STORE_PROJECT`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ZONE_ID`.
  Without them the settings page still works and shows DNS steps; hosts are not provisioned.
- Owners keep logging in at `app.dinexpos.in`.

## WhatsApp (decided 2026-11-22) — Meta Cloud API, direct, no BSP
- **Main: restaurant's own number** via Embedded Signup ("Connect your WhatsApp"), assisted by Plato's
  team (10–15 min). Coexistence keeps the WhatsApp Business app working. Meta bills the restaurant.
  Needs Plato to be a Meta Tech Provider (Business Verification → App Review → Access Verification).
- **Backup / default: Plato's own number** ("Plato Orders") sends OTP + order updates for any restaurant
  not yet connected; restaurant name is in the template. Plato pays (~₹0.5/order).
- Plato needs a new number (company SIM/landline, not on WhatsApp). Meta's free test number is used for
  development and App Review videos.
- OTP falls back to SMS (MSG91) until Meta approval.
- Saisangeet keeps Tezzu until Plato's store is fully working, then moves its existing number
  (+91 72990 19099, WABA owned by Saisangeet) to Plato.
- Templates (utility): `store_otp`, `order_received`, `order_accepted`, `order_ready`, `order_out_for_delivery`, `order_rejected`.
- Cost ≈ ₹0.115 per utility message; ~4 per order ≈ ₹0.5/order.

## Phases

| Phase | Scope | Est. |
|---|---|---|
| **1. Groundwork** ✅ | `online_orders` table; `onlineStore` settings + Owner Web page; store link + custom domains (`store_domains`); public resolve; CORS; POS `Store` style + real menuItemId | done 2026-11-22 |
| **2. Store web MVP** ✅ | `apps/store-web`, public store APIs, quote + place order, pickup + delivery, cash/pay-at-counter, tracking + history, SMS OTP (Fast2SMS OTP route) | done 2026-11-22 — delivery radius / address map check still open |
| **3. Payments + WhatsApp** | PhonePe online checkout; Meta Cloud API OTP + status messages; POS status buttons; auto-accept | 1–2 weeks (+ Meta approval) |
| **4. Extras** | Preorder slots, coupons, reorder, custom domains, Borzo auto-dispatch, ratings, broadcasts, Embedded Signup | ongoing |

Saisangeet moves from Tezzu after Phase 3 is live on one branch (Ambur pilot) for 1 week.

## Rules
- All store queries scoped by tenant resolved from slug — never trust a `tenantId` sent by the browser.
- Server re-prices every order; client totals are display-only.
- Online-paid orders reach POS only after payment is confirmed.
- Rate-limit OTP (per phone + per IP) and order placement.

## Online payments — Razorpay Route (decided 2026-11-22)
Same model as Tezzu: Plato's Razorpay account collects, each restaurant gets a **Route linked account**
(`acc_…`) created from Owner Web with its bank details; money settles to the restaurant T+2.

- **Fees:** Razorpay gateway fee (~2% + GST) is borne by the **restaurant**; Plato keeps a **flat ₹10 per
  online-paid order**. Restaurant receives `total − gateway fee − ₹10`. Cash orders: no fee.
- **Flow:** store-web opens Razorpay Checkout → webhook `payment.captured` → read the actual `fee + tax`
  from the payment → create transfer to the restaurant's linked account → push order to POS.
  Unpaid orders never reach the POS.
- **Reject / cancel:** full refund to the customer with the transfer reversed.
- **Onboarding (Owner Web → Online Store → Payments):** business name, type, PAN, GSTIN (optional),
  contact, bank account + IFSC + holder name → Razorpay `/v2/accounts` + stakeholder + Route product →
  status `activated` after Razorpay's bank / KYC checks. Show Account / KYC / Bank status like Tezzu.
- **Later:** rider delivery fee as a second transfer to the rider's linked account ([[Plato Delivery]]).
- **Needs:** Route enabled on Plato's Razorpay account (Dashboard → Route → activate), test keys for development.
- Saisangeet's existing linked account belongs to Tezzu's Razorpay — it is re-created under Plato.

## Plato vs Tezzu (reviewed 2026-11-30) and what we built

Plato already wins on: one menu shared with the POS (no re-entry, sold-out/prices in sync),
orders straight into POS Online Orders with KOT, all branches under one link, delivery
radius from the shop's map pin, and remembered customer details.

Built before the Ambur pilot (branch feat/store-pilot-features):
1. Logo, banner and description (store_assets table; images resized in the browser).
2. Opening hours per weekday, closed days, after-midnight closing, clear "Opens tomorrow at …".
3. Auto-ticking "Get your store live" checklist on the Online Store page.
4. Customer says "Hi" on WhatsApp → menu link with a View menu button, logged in without OTP
   (30-min single-use token); "Order on WhatsApp" wa.me link + QR for the owner. Order again
   on the menu page.
5. WhatsApp new-order alerts to up to 3 owner/manager phones per branch, plus a reminder if
   still pending (template plato_staff_order_alert).
6. Bank account card (Razorpay Route linked account) — waits for Route to be enabled (D2).

After the pilot: restaurant's own WhatsApp number (Embedded Signup, after Meta verification
and Tech Provider), scheduled delivery/pickup slots, multiple pickup points, table-QR dine-in
into POS tables, ratings and campaigns, own riders with live tracking.
