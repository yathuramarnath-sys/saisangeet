/**
 * api.js — store-web ↔ Plato backend (/public/store/*)
 *
 * Which restaurant? Decided by the hostname:
 *   saisangeet.dinexpos.in / order.saisangeet.com → backend resolves it
 *   localhost → ?s=<slug> or VITE_STORE_SLUG (development)
 */

const API = import.meta.env.VITE_API_BASE_URL || "https://api.dinexpos.in/api/v1";
const DEV_SLUG = import.meta.env.VITE_STORE_SLUG || "";

const TOKEN_KEY   = "plato-store-token";
const PROFILE_KEY = "plato-store-profile";

// ── storage (never trust it to exist) ─────────────────────────────────────────

export function load(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function save(key, value) {
  try {
    if (value === null || value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch { /* private mode / storage blocked */ }
}

export const session = {
  get token()   { return load(TOKEN_KEY, null)?.token || null; },
  get phone()   { return load(TOKEN_KEY, null)?.phone || null; },
  set(auth)     { save(TOKEN_KEY, auth); },
  clear()       { save(TOKEN_KEY, null); },
  get profile() { return load(PROFILE_KEY, { name: "", address: "", landmark: "" }); },
  saveProfile(p){ save(PROFILE_KEY, p); },
};

// ── fetch ─────────────────────────────────────────────────────────────────────

async function request(path, { method = "GET", body, auth = false } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (auth && session.token) headers.Authorization = `Bearer ${session.token}`;
  let res;
  try {
    res = await fetch(`${API}/public/store${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error("No internet connection. Please try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && auth) session.clear();
  if (!res.ok) {
    const err = new Error(data.message || "Something went wrong. Please try again.");
    err.status = res.status;
    throw err;
  }
  return data;
}

export function resolveStore() {
  const params = new URLSearchParams(window.location.search);
  const slug   = params.get("s") || DEV_SLUG;
  const host   = window.location.hostname;
  const isDev  = host === "localhost" || /^\d+\.\d+\.\d+\.\d+$/.test(host);
  const query  = slug && isDev ? `slug=${encodeURIComponent(slug)}` : `host=${encodeURIComponent(host)}`;
  return request(`/resolve?${query}`).then(store => {
    // Uploaded images come back as API paths ("/public/store/…") → absolute URLs
    const abs = (u) => (u && u.startsWith("/") ? `${API}${u}` : u || "");
    return { ...store, logoUrl: abs(store.logoUrl), bannerUrl: abs(store.bannerUrl) };
  });
}

export const api = {
  menu:      (slug, branch)       => request(`/${slug}/${branch}/menu`),
  // Sends the login token when there is one (first-order offer); never logs out on its own
  quote:     (slug, branch, cart) => request(`/${slug}/${branch}/quote`, { method: "POST", body: cart, auth: !!session.token }),
  sendOtp:   (phone)              => request(`/otp/send`, { method: "POST", body: { phone } }),
  verifyOtp: (phone, code)        => request(`/otp/verify`, { method: "POST", body: { phone, code } }),
  linkLogin: (token)              => request(`/link/verify`, { method: "POST", body: { token } }),
  startWaLogin: (slug, branch)    => request(`/${slug}/login/whatsapp`, { method: "POST", body: { branch } }),
  pollWaLogin:  (code, key)       => request(`/login/whatsapp/poll`, { method: "POST", body: { code, key } }),
  placeOrder:(slug, branch, body) => request(`/${slug}/${branch}/orders`, { method: "POST", body, auth: true }),
  order:     (slug, id)           => request(`/${slug}/orders/${id}`, { auth: true }),
  cancelOrder: (slug, id)         => request(`/${slug}/orders/${id}/cancel`, { method: "POST", body: {}, auth: true }),
  myOrders:  (slug)               => request(`/${slug}/me/orders`, { auth: true }),
  me:        (slug)               => request(`/${slug}/me`, { auth: true }),
  verifyPayment: (slug, resp)     => request(`/${slug}/payments/verify`, { method: "POST", body: resp, auth: true }),
  saveMe:    (slug, body)         => request(`/${slug}/me`, { method: "PUT", body, auth: true }),
};

/** Load Razorpay Checkout once (only when the customer chooses online payment). */
let razorpayScript;
export function loadRazorpay() {
  if (window.Razorpay) return Promise.resolve(window.Razorpay);
  razorpayScript ||= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://checkout.razorpay.com/v1/checkout.js";
    s.onload = () => resolve(window.Razorpay);
    s.onerror = () => { razorpayScript = null; reject(new Error("Could not open payment. Check your internet and try again.")); };
    document.head.appendChild(s);
  });
  return razorpayScript;
}

export const rupees = (n) => `₹${Number(n || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

/** "919876543210" → "+91 98765 43210" */
export function prettyPhone(p) {
  const d = String(p || "").replace(/\D/g, "");
  return d.length === 12 ? `+${d.slice(0, 2)} ${d.slice(2, 7)} ${d.slice(7)}` : p ? `+${d}` : "";
}

/** Google Maps navigation to the shop (opens the Maps app on phones). */
export function directionsUrl(location) {
  return location ? `https://www.google.com/maps/dir/?api=1&destination=${location.lat},${location.lng}` : null;
}

/** "13:30" → "1:30 pm" */
export function prettyTime(hhmm) {
  if (!hhmm) return "";
  const [h, m] = hhmm.split(":").map(Number);
  const suffix = h >= 12 ? "pm" : "am";
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${suffix}`;
}

/**
 * Menu link from WhatsApp ("…?t=<token>"): log the customer in without an OTP,
 * then remove the token from the address bar so it isn't shared or bookmarked.
 */
export async function loginFromWhatsAppLink() {
  const url = new URL(window.location.href);
  const t = url.searchParams.get("t");
  if (!t) return null;
  url.searchParams.delete("t");
  window.history.replaceState(null, "", url.pathname + (url.search || "") + url.hash);
  try {
    const auth = await api.linkLogin(t);
    session.set(auth);
    return auth;
  } catch (err) {
    return { error: err.message };
  }
}
