# Plato Partner — Rider App Plan (verification first)

Status: draft for review · 24 Nov 2026 (revised after market research) · Owner: Amarnath
Context: Plato's own delivery network, city by city (see memory "Plato own delivery" and the
20 Nov plan). **Principle: no rider receives a single order until a Plato admin has approved them.**

---

## 1. Who can become a rider

| Type | Example | Verification |
|---|---|---|
| **Plato rider** | Independent partner delivering for many restaurants in a zone | Full KYC + checks + admin approval |
| **Restaurant's own staff** | Saisangeet's delivery boy | Same KYC; restaurant owner vouches; admin approval; can be limited to that restaurant |

Basic eligibility (checked before KYC starts): age 18+, Android smartphone, bank account in
their own name, lives in an active Plato city, and one of these vehicles:

| Vehicle | Needs |
|---|---|
| Petrol / high-speed electric two-wheeler (own, rented or family) | **Permanent** DL (learner's licence not accepted), RC, valid insurance; if not the RC owner → owner's consent or rental agreement |
| Low-speed e-bike (≤25 km/h, no registration) or bicycle | No DL / RC; shorter delivery radius |

---

## 1a. What the market leaders do (researched 24 Nov 2026)

| | Swiggy | Zomato / Blinkit | Zepto | Porter |
|---|---|---|---|---|
| Documents | Aadhaar / Voter ID, PAN, DL, bank; cycles, e-bikes, rented bikes allowed | Aadhaar, PAN, DL, RC, bank | Aadhaar, PAN, permanent DL, RC, bank, selfie | DL, RC, insurance, ID + address proof, bank |
| Checks | Paperless, automated name matching across documents | DigiLocker / OTP Aadhaar, penny-drop bank; name mismatch = top rejection | Digital verification → in-app training → partner ID | OCR + central KYC registry; earlier hub visit + dummy order |
| Background | — | Independent screening partners: eCourt + criminal records, every rider | Some cities add a BGV fee (~₹150–200) | "Background verification" in agreement |
| Time to go live | ~24 h – few days | 12–48 h | same day – 48 h | up to ~10 working days |
| Fees | ~₹1,500 onboarding, recovered from payouts | kit ~₹800–1,200, recovered from payouts | free; refundable kit deposit | — |
| ID-sharing control | — | random selfie during shift | (Blinkit) selfie each time the rider goes online | — |

Also: Bengaluru police have said police verification will become mandatory for quick-commerce
riders; customers publicly complain about deliveries marked done without an OTP.
Sources are mostly third-party guides (fees/timings unverified); Zomato's BGV statement and
Porter's pages/agreement are official. Plato's plan below follows these practices.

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
| V9 | **Background check (mandatory, every rider)** | Independent screening provider (e.g. AuthBridge, IDfy): eCourt + criminal records — as Zomato/Blinkit do. Field ready for a police clearance certificate (PCC) if police verification becomes mandatory | Clear / record found → always goes to manual review |
| V10 | **Emergency contact** | Name + phone, OTP to that phone | Reachable contact |
| V11 | **Agreement + consent** | Rider partner agreement (independent partner, not employee), code of conduct, DPDP consent | Signed in app with timestamp + IP |

Approximate vendor cost: ₹40–150 per rider for V2–V9 together (confirm quotes with 2–3 KYC providers).

### Automatic red flags (send to manual review, never auto-approve)
- Name mismatch between Aadhaar, DL and bank account beyond small spelling differences
- Face match below threshold or liveness failed
- DL expired / learner's licence / not two-wheeler; RC not two-wheeler; insurance expiring in < 30 days
- Rider is not the RC owner and no owner consent / rental agreement uploaded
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
- **Review time target: 24–48 hours** from complete submission (market standard); the queue
  shows age and alerts the reviewer when a rider waits longer.
- An approved rider stays **"Orientation pending"** until they finish the **in-app training +
  short quiz** (app use, food handling, delivery OTP, customer behaviour, safety) and **one test
  order** (Porter's dummy order), and the kit (bag, T-shirt) is issued. In the Ambur pilot the
  city manager also meets each rider in person.
- **Same-person checks (stops ID renting / sharing):** a **selfie every time the rider goes
  online** (Blinkit) matched to the approved photo, plus **random selfie requests during a shift**
  (Zomato). A failed match takes the rider offline and flags the account for review.
- **Delivery OTP is mandatory:** an order can't be marked delivered without the customer's code.
- **Re-verification:** alerts 30 days before DL / insurance expiry; rider paused on the expiry
  date if not renewed.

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
4. After approval: training + quiz → test order → kit → **Go online** (selfie every time) → available

Later phases (after verification is live):
- Order offers (pickup + drop distance, pay), accept / reject without penalty
- Navigation, pickup confirmation at restaurant, **delivery OTP** from the customer
- Live location → customer tracking map + ETA
- Earnings: instant payout per delivery to the verified bank account (Route / RazorpayX), history
- SOS button, support call

---

## 7. Decided (24 Nov 2026)

- **No joining fee.**
- **Driver checks are mandatory for every rider**, done **in-house with AI automation** for now;
  a verification / background-check agency is hired later as the company grows.
- **A Plato admin always makes the final decision.** AI prepares the evidence and a recommendation; it never approves on its own.

### How each check runs now (no vendor)

| Check | In-house automation | Confidence | Later (agency / API) |
|---|---|---|---|
| Aadhaar | Rider scans the **secure QR** on Aadhaar / e-Aadhaar; Plato verifies **UIDAI's digital signature** offline (free) → name, DOB, gender, photo, last 4 digits. Store only masked number + hash for duplicates | High (cryptographic) | DigiLocker requester API |
| Selfie / same person | Liveness prompt (blink / turn head) + open-source face-matching model vs the Aadhaar QR photo | Good; admin sees both | Vendor liveness |
| DL, RC, insurance | AI (Claude vision) reads the photos: numbers, names, DOB, vehicle class, expiry; cross-checks with Aadhaar; flags learner's licence, expiry, edits / inconsistencies | Medium (no govt lookup) | Parivahan / Vahan lookups |
| Bank | Razorpay fund-account validation (₹1 penny drop) if available; else AI reads passbook / cheque and matches the name | High / medium | — |
| Background | Rider uploads **Police Clearance Certificate** (TN Police online) — AI reads name, date, result; self-declaration; admin may search eCourts manually | Medium | eCourt + criminal check agency |
| Duplicates | Same Aadhaar hash, DL, bank, phone, device **or face** on another rider → review | High | — |

Each application gets an **AI summary card** for the admin: every field side by side, mismatches
highlighted, red flags, and "Recommend approve" or "Needs review" with reasons.

## 8. Build order

| Phase | Scope | Depends on |
|---|---|---|
| **R1** | Rider sign-up (phone OTP) + KYC wizard: Aadhaar secure-QR verify, selfie + liveness, DL / RC / insurance / bank / PCC photos, emergency contact, agreement; AI document reading + face match + duplicate checks + summary card; admin queue, decision panel, audit log | Claude API key on Railway |
| **R2** | Training + quiz, test order, kit issue, selfie at every go-online + random in-shift selfie, expiry alerts | R1 |
| **R3** | Dispatch, delivery OTP, live tracking (customer map) | R1 |
| **R4** | Instant rider payouts | Razorpay Route / RazorpayX approval |
| **R5** | Replace in-house checks with an agency / government APIs where they add assurance | Agency contract |

R1 + R2 are enough for the Ambur pilot.

---

## 9. Still to decide

1. **Who reviews** — you only at first, or a city manager per city?
2. **Restaurant staff riders** — same full checks (recommended: yes, the customer can't tell the difference)?
3. **Cycles / low-speed e-bikes** — allow from day one in small towns?
4. **PCC fee** — rider pays (small govt fee), or Plato reimburses it from the first payouts?
5. **Kit** — free, or a refundable deposit?
6. **Rider agreement** — lawyer to draft the independent-partner agreement and code of conduct.
