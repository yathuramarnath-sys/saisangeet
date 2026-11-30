import { api } from "../../lib/api";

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
