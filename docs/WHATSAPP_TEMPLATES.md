# WhatsApp message templates (Plato's number)

Create these in **WhatsApp Manager → Message templates → Create template** for Plato's
WhatsApp Business Account. Names and variable order must match exactly — the backend
sends them by name (`backend/src/services/whatsapp-cloud.service.js`,
`backend/src/modules/online-store/store-notify.service.js`). Language: **English (en)**.

## 1. `plato_login_code` — Authentication

- Category: **Authentication**
- Code delivery: **Copy code** button
- Options: tick "Add security recommendation" ("For your security, do not share this code.")
  and set code expiry to **5 minutes** (matches the server).
- Meta generates the body text for authentication templates:
  *"{{1}} is your verification code. For your security, do not share this code."*
- Sample for review: `482913`

Sent when a customer logs in on a restaurant's ordering page.

## 2. `plato_order_update` — Utility

- Category: **Utility**
- Body:

```
Hello! Update from {{1}}: your order #{{2}} is {{3}}.

Track your order: {{4}}

You are receiving this because you placed an order on this restaurant's Plato ordering page.
```

- Samples for review:
  - {{1}} `Hotel Saisangeet`
  - {{2}} `1124-01`
  - {{3}} `accepted and will be ready in about 20 minutes`
  - {{4}} `https://saisangeet.dinexpos.in/order/ol-1795529250731-c65b`

What {{3}} says at each step (set in `store-notify.service.js`):

| Event | {{3}} |
|---|---|
| Order placed / paid | received. The restaurant will confirm it shortly |
| Accepted | accepted and will be ready in about N minutes |
| Food ready (pickup) | ready — please collect it at the counter |
| Food ready (delivery) | packed and waiting for the delivery rider |
| Out for delivery | out for delivery |
| Delivered / picked up | delivered. Enjoy your meal! / picked up. Enjoy your meal! |
| Rejected | cancelled by the restaurant (reason). Your payment will be refunded in full |

## 3. `plato_staff_order_alert` — Utility

Sent to the owner / manager phones set per branch (Online Store → branch → New-order
alerts), for every new order and again if nobody accepts it in time.

- Category: **Utility**
- Body:

```
🔔 {{1}}

Order #{{2}} · {{3}}
{{4}}
Total ₹{{5}}

Accept it in Plato POS → Online Orders.
```

- Samples for review:
  - {{1}} `New online order — Saisangeet Ambur`
  - {{2}} `1130-01`
  - {{3}} `Delivery · Paid online`
  - {{4}} `2× Masala Dosa, 1× Filter Coffee`
  - {{5}} `398`

## Customer says "Hi" → menu link (no template needed)

When a customer messages Plato's number, the reply (menu link with a **View menu**
button) is a normal session message, allowed for 24 h after the customer writes — no
template approval needed. The link logs them in for 30 minutes, once, without an OTP.

## Railway variables (after the number is connected)

| Variable | Where to find it |
|---|---|
| `META_WA_TOKEN` | Business settings → System users → Generate token (permissions: whatsapp_business_messaging, whatsapp_business_management), never expires |
| `META_WA_PHONE_ID` | App dashboard → WhatsApp → API Setup → **Phone number ID** (not the number) |
| `META_WA_VERIFY_TOKEN` | Any long random string; type the same into the webhook settings |
| `META_WA_APP_SECRET` | App settings → Basic → App secret (verifies webhook signatures) |
| `META_WA_GRAPH_VERSION` | Optional, defaults to `v23.0` |
| `META_WA_DISPLAY_NUMBER` | Plato's WhatsApp number with country code, digits only (e.g. `91xxxxxxxxxx`) — used for the "Order on WhatsApp" wa.me link and QR |

Webhook (App dashboard → WhatsApp → Configuration):
- Callback URL: `https://api.dinexpos.in/api/v1/public/store/whatsapp/webhook`
- Verify token: the `META_WA_VERIFY_TOKEN` value
- Subscribe to: **messages**

Until these are set, OTPs fall back to SMS (if configured) and, in development only, a test code.
