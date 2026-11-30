/**
 * location.service.js
 * Read shop coordinates from what an owner pastes: a Google Maps link
 * (short maps.app.goo.gl or full google.com/maps) or plain "lat, lng".
 *
 * No Google API key needed. Short links are followed server-side, but only
 * through Google Maps hosts (prevents using this as an open URL fetcher).
 */

const ALLOWED_HOSTS = /^(maps\.app\.goo\.gl|goo\.gl|(www\.)?google\.[a-z.]+|maps\.google\.[a-z.]+)$/i;
const MAX_REDIRECTS = 5;

function valid(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
}

function pair(a, b) {
  const lat = Number(a), lng = Number(b);
  return valid(lat, lng) ? { lat, lng } : null;
}

/** Pull coordinates out of a Google Maps URL or "lat, lng" text. Most precise pattern first. */
function parseCoordinates(text) {
  const s = decodeURIComponent(String(text || "")).trim();
  const patterns = [
    /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/,                                   // place pin
    /[?&](?:q|query|ll|destination|center|daddr)=(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/, // query params
    /@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/,                                        // map viewport
    /^(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)$/,                                    // typed "lat, lng"
  ];
  for (const re of patterns) {
    const m = s.match(re);
    const p = m && pair(m[1], m[2]);
    if (p) return p;
  }
  return null;
}

/**
 * @param {string} input — link or "lat, lng"
 * @returns {Promise<{ lat, lng }>} throws a readable Error if not found
 */
async function resolveLocation(input) {
  const direct = parseCoordinates(input);
  if (direct) return direct;

  let url;
  try { url = new URL(String(input).trim()); } catch {
    throw new Error("Paste a Google Maps link of your shop, or coordinates like 12.9692, 79.1559");
  }

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (url.protocol !== "https:" || !ALLOWED_HOSTS.test(url.hostname)) {
      throw new Error("Only Google Maps links are supported.");
    }
    const found = parseCoordinates(url.href);
    if (found) return found;

    const res = await fetch(url.href, { redirect: "manual", headers: { "User-Agent": "Mozilla/5.0 PlatoLocation/1.0" } });
    const next = res.headers.get("location");
    if (next && res.status >= 300 && res.status < 400) {
      url = new URL(next, url);
      continue;
    }
    // Final page: coordinates are often embedded in the HTML
    const body = await res.text().catch(() => "");
    const inPage = parseCoordinates(body.match(/https:\/\/www\.google\.[^"'\s]+\/maps[^"'\s]*/)?.[0] || "") ||
                   parseCoordinates((body.match(/\[null,null,(-?\d+\.\d+),(-?\d+\.\d+)\]/) || []).slice(1).join(","));
    if (inPage) return inPage;
    break;
  }
  throw new Error("Couldn't read the location from that link. Open it in Google Maps, long-press the shop pin and copy the coordinates instead.");
}

/** Straight-line distance in km (Haversine). */
function distanceKm(a, b) {
  const R = 6371, rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

module.exports = { parseCoordinates, resolveLocation, distanceKm };
