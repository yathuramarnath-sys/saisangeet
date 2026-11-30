import { api } from "../../lib/api";

export const API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "http://localhost:4000/api/v1";

/** Upload logo/banner as a data URL (already resized) → overview */
export function uploadStoreImage(kind, dataUrl) {
  return api.put(`/online-store/brand/${kind}`, { dataUrl });
}

export function removeStoreImage(kind) {
  return api.delete(`/online-store/brand/${kind}`);
}

export function fetchOnlineStore() {
  return api.get("/online-store");
}

export function saveOnlineStore(payload) {
  return api.put("/online-store", payload);
}

export function saveStoreSlug(slug) {
  return api.put("/online-store/slug", { slug });
}

/** (Re)create <slug>.dinexpos.in on Cloudflare + Vercel → { active, overview } */
export function activateStoreSubdomain() {
  return api.post("/online-store/subdomain/activate", {});
}

export function connectCustomDomain(domain) {
  return api.post("/online-store/domain", { domain });
}

export function verifyCustomDomain() {
  return api.post("/online-store/domain/verify", {});
}

export function removeCustomDomain() {
  return api.delete("/online-store/domain");
}

/** Google Maps link or "lat, lng" → { lat, lng } */
export function resolveShopLocation(input) {
  return api.post("/online-store/location/resolve", { input });
}
