# Plato Partner — Rider App Plan (verification first)

Status: draft for review · 24 Nov 2026 · Owner: Amarnath
Context: Plato's own delivery network, city by city (see memory "Plato own delivery" and the
20 Nov plan). **Principle: no rider receives a single order until a Plato admin has approved them.**

---

## 1. Who can become a rider

| Type | Example | Verification |
|---|---|---|
| **Plato rider** | Independent partner delivering for many restaurants in a zone | Full KYC + checks + admin approval |
| **Restaurant's own staff** | Saisangeet's delivery boy | Same KYC; restaurant owner vouches; admin approval; can be limited to that restaurant |

Basic eligibility (checked before KYC starts): age 18+, valid two-wheeler driving licence,
own or authorised two-wheeler with valid RC and insurance, Android smartphone, bank account
in their own name, lives in an active Plato city.

---

## 2. Verification steps (what the rider submits)

| # | Check | How | Automatic result |
|---|---|---|---|
| V1 | **Mobile number** | OTP (WhatsApp / SMS) | Verified phone, one account per number |
| V2 | **Identity (Aadhaar)** | DigiLocker consent flow through a licensed KYC provider (e.g. Digio, Setu, IDfy, HyperVerge) — rider logs in to DigiLocker and shares their Aadhaar | Name, DOB, address, photo. Store **only the last 4 digits + provider reference**, never the full Aadhaar number (Aadhaar Act) |
| V3 | **Selfie with liveness** | In-app camera, liveness check by the KYC provider | Face match score vs Aadhaar photo (e.g. pass ≥ 80%) |
| V4 | **Driving licence** | Number + DOB → Parivahan/Sarathi lookup via provider; photo of DL front | Valid, not expired, covers two-wheeler (MCWG), name matches Aadhaar |
| V5 | **Vehicle RC** | Number → Vahan lookup via provider; photo of RC | Registered, two-wheeler, owner name (if not rider: owner's consent letter) |
| V6 | **Vehicle insurance** | Photo of policy; expiry date | Valid on the joining date; expiry tracked |
| V7 | **Bank account** | Account + IFSC → penny-drop validation (Razorpay Fund Account Validation) | Account holder name matches Aadhaar name; becomes the rider's payout account |
| V8 | **PAN** (optional at start) | Number → NSDL/Protean via provider | Needed once yearly payouts cross TDS limits |
| V9 | **Background check** | Court-records / police-verification check via a provider (e.g. AuthBridge, IDfy); or the rider uploads a police clearance certificate | Clear / record found → always goes to manual review |
| V10 | **Emergency contact** | Name + phone, OTP to that phone | Reachable contact |
| V11 | **Agreement + consent** | Rider partner agreement (independent partner, not employee), code of conduct, DPDP consent | Signed in app with timestamp + IP |

Approximate vendor cost: ₹40–150 per rider for V2–V9 together (confirm quotes with 2–3 KYC providers).

### Automatic red flags (send to manual review, never auto-approve)
- Name mismatch between Aadhaar, DL and bank account beyond small spelling differences
- Face match below threshold or liveness failed
- DL expired / not two-wheeler; RC not two-wheeler; insurance expiring in < 30 days
- **Duplicate detection:** same Aadhaar reference, DL number, bank account, phone or device already on another rider (including rejected/blocked riders)
- Background check "record found"
- Age under 18 (auto-reject)

---

## 3. Admin approval workflow

```
Applied → Documents submitted → Auto checks running → Ready for review
     → Approved → Orientation done → ACTIVE (can go online)
     → Need more info (rider re-uploads) → Ready for review
     → Rejected (reason shown to rider; can re-apply after 30 days)
ACTIVE → Suspended (by admin, with reason) → Reinstated / Blocked
ACTIVE → Expired document → Paused until re-uploaded and re-approved
```

### Rules
- **Two keys for approval:** the admin who approves must be different from the person who
  referred or onboarded the rider (prevents "friend approvals").
- Approval is **per city** (a Vellore admin approves Vellore riders).
- Every decision is written to an **audit log**: who, when, what they saw (check results),
  decision and reason. Logs can't be edited.
- An approved rider stays **"Orientation pending"** until the city manager confirms training
  (app use, food handling, OTP delivery, customer behaviour) and the kit (bag, T-shirt) is issued.
- **Re-verification:** alerts 30 days before DL / insurance expiry; rider paused on the expiry
  date if not renewed. Selfie re-check at random (e.g. once a month at go-online) so the
  approved person is the one riding.

### Admin console screens (Owner Web → new "Plato Riders" admin area, Plato staff only)
1. **Review queue** — riders waiting, oldest first, with red-flag chips (name mismatch, duplicate, record found).
2. **Rider detail** — side by side: Aadhaar photo, selfie, DL, RC, insurance; extracted fields; each check pass/fail with the provider's reference; duplicate matches linked.
3. **Decision panel** — Approve · Need more info (pick items + note) · Reject (reason from list + note). Approve is disabled while any red flag is open.
4. **Riders list** — status, city, rating, documents expiring soon, last online.
5. **Audit log** — all decisions, filterable by admin and city.

Access: new permission `riders.review` (approve/reject) and `riders.view`, given only to Plato
staff accounts — never to restaurant owners.

---

## 4. Data and privacy (DPDP Act 2023 + Aadhaar Act)

- Aadhaar: keep masked number (last 4) and the KYC provider's reference only.
- Document images in private storage, viewable only by `riders.review` users; access logged.
- Rider sees and can download their own data; delete on request after the legally required
  retention period (payout and tax records kept as required).
- Consent text shown and stored before each check (DigiLocker, background check).
- Customers see only the rider's first name, photo and a masked call number — never the
  rider's real number, and riders see the customer's address only for active orders.

---

## 5. Data model (Postgres)

| Table | Holds |
|---|---|
| `riders` | id, phone, name, city, status, type (plato / restaurant_staff, restaurant tenant id), approved_by, approved_at |
| `rider_documents` | rider_id, kind (aadhaar_ref, selfie, dl, rc, insurance, pan, police_cert), file ref, number (masked where required), expiry, provider_ref |
| `rider_checks` | rider_id, check (v2…v9), status (pending / pass / fail / review), score, raw provider result (minimised), checked_at |
| `rider_reviews` | rider_id, admin_id, decision, reasons, note, created_at — append-only audit |
| `rider_devices` | rider_id, device id, first/last seen (duplicate + fraud detection) |

---

## 6. Rider app

**Plato Partner — Android app (Capacitor, like the Captain app).** A native app is needed for
background location during deliveries, camera for selfie/documents and reliable notifications.

V1 screens, verification first:
1. Phone OTP → eligibility questions
2. KYC wizard: DigiLocker → selfie → DL → RC → insurance → bank → emergency contact → agreement
3. Status screen: "Under review", what's pending, re-upload requests, rejection reason
4. After approval: orientation checklist → **Go online** (selfie re-check) → available

Later phases (after verification is live):
- Order offers (pickup + drop distance, pay), accept / reject without penalty
- Navigation, pickup confirmation at restaurant, **delivery OTP** from the customer
- Live location → customer tracking map + ETA
- Earnings: instant payout per delivery to the verified bank account (Route / RazorpayX), history
- SOS button, support call

---

## 7. Build order

| Phase | Scope | Depends on |
|---|---|---|
| **R1** | Rider sign-up + document upload + **manual** admin review (no KYC vendor yet): phone OTP, photos of Aadhaar/DL/RC/insurance, selfie, bank details; admin queue, decision panel, audit log, duplicate checks on phone/DL/bank | — |
| **R2** | Automated checks via a KYC provider: DigiLocker Aadhaar, liveness + face match, DL + RC lookups, bank penny-drop | KYC provider account + pricing |
| **R3** | Background check provider; expiry alerts; random selfie re-check | Provider contract |
| **R4** | Dispatch + delivery flow + live tracking (customer map) | R1 |
| **R5** | Instant rider payouts | Razorpay Route / RazorpayX approval |

R1 alone is enough for the Ambur pilot with a few known riders; R2 before opening sign-ups to the public.

---

## 8. Decisions needed from you

1. **KYC provider** — get quotes from 2–3 (Digio, IDfy, HyperVerge, Setu) for DigiLocker Aadhaar, liveness, DL, RC, bank validation.
2. **Background check** — vendor check for everyone, or police clearance certificate uploaded by the rider?
3. **Who reviews** — you only at first, or a city manager per city?
4. **Restaurant staff riders** — same full checks, or lighter checks when the restaurant owner vouches?
5. **Rider agreement** — lawyer to draft the independent-partner agreement and code of conduct.
