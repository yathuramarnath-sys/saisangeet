/**
 * LocationPicker — customer drops a pin for delivery.
 * "Use my current location" (GPS) or tap / drag the pin on a map.
 * Leaflet + OpenStreetMap, loaded on demand (no API key, nothing loaded for pickup).
 */

import { useEffect, useRef, useState } from "react";

const LEAFLET = "https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4";
let leafletLoad;

function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  leafletLoad ||= new Promise((resolve, reject) => {
    const css = document.createElement("link");
    css.rel = "stylesheet";
    css.href = `${LEAFLET}/leaflet.min.css`;
    document.head.appendChild(css);
    const js = document.createElement("script");
    js.src = `${LEAFLET}/leaflet.min.js`;
    js.onload = () => resolve(window.L);
    js.onerror = () => { leafletLoad = null; reject(new Error("Map could not load")); };
    document.head.appendChild(js);
  });
  return leafletLoad;
}

const INDIA = { lat: 12.97, lng: 79.15 };   // fallback view (Vellore region) when nothing else is known

export function LocationPicker({ value, shop, distanceKm, radiusKm, onChange }) {
  const box = useRef(null);
  const map = useRef(null);
  const pin = useRef(null);
  const [mapError, setMapError] = useState("");
  const [gps, setGps] = useState("");

  // Create the map once
  useEffect(() => {
    let alive = true;
    loadLeaflet().then(L => {
      if (!alive || !box.current || map.current) return;
      const start = value || shop || INDIA;
      map.current = L.map(box.current, { zoomControl: true, attributionControl: true })
        .setView([start.lat, start.lng], value ? 17 : 15);
      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19, attribution: "© OpenStreetMap",
      }).addTo(map.current);
      if (shop) {
        L.circleMarker([shop.lat, shop.lng], { radius: 7, color: "#0f7a55", fillOpacity: 0.9 })
          .addTo(map.current).bindTooltip("Restaurant");
      }
      pin.current = L.marker([start.lat, start.lng], { draggable: true }).addTo(map.current);
      const report = ({ lat, lng }) => onChange({ lat: +lat.toFixed(6), lng: +lng.toFixed(6) });
      pin.current.on("dragend", () => report(pin.current.getLatLng()));
      map.current.on("click", e => { pin.current.setLatLng(e.latlng); report(e.latlng); });
      // No report on load: the starting view is a guess, the customer must place the pin
    }).catch(err => setMapError(err.message));
    return () => { alive = false; map.current?.remove(); map.current = null; };
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps

  // Follow outside changes (GPS, a saved address)
  useEffect(() => {
    if (value && pin.current && map.current) {
      pin.current.setLatLng([value.lat, value.lng]);
      map.current.setView([value.lat, value.lng], Math.max(map.current.getZoom(), 16));
    }
  }, [value?.lat, value?.lng]);   // eslint-disable-line react-hooks/exhaustive-deps

  function useGps() {
    if (!navigator.geolocation) return setGps("Your browser can't share location — move the pin on the map.");
    setGps("Finding you…");
    navigator.geolocation.getCurrentPosition(
      p => { onChange({ lat: +p.coords.latitude.toFixed(6), lng: +p.coords.longitude.toFixed(6) }); setGps(""); },
      () => setGps("Location is off — move the pin on the map instead."),
      { enableHighAccuracy: true, timeout: 15000 }
    );
  }

  const outside = distanceKm != null && radiusKm > 0 && distanceKm > radiusKm;

  return (
    <div className="loc-picker">
      <button type="button" className="btn btn-outline gps-btn" onClick={useGps}>📍 Use my current location</button>
      {gps && <small className="muted">{gps}</small>}
      {mapError
        ? <p className="form-error">Map could not load. Use your current location instead.</p>
        : <div ref={box} className="loc-map" role="application" aria-label="Delivery location map — tap or drag the pin" />}
      <small className={outside ? "form-error" : "muted"}>
        {distanceKm != null
          ? `${distanceKm} km from the restaurant${radiusKm ? ` · delivers within ${radiusKm} km` : ""}`
          : "Tap the map or drag the pin to your door."}
      </small>
    </div>
  );
}
