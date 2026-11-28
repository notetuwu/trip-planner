// The outline of a country, a state or a town, for the map to draw when its name is clicked (as a maps app does). From
// Nominatim (OpenStreetMap's boundaries), simplified to what a screen can show, asked once and kept for a day.
import { nominatim } from "./providers";

export interface Boundary {
  /** GeoJSON: a Polygon or a MultiPolygon. */
  shape: { type: string; coordinates: unknown };
  /** South, west, north, east. */
  box: [number, number, number, number];
}

const kept = new Map<string, { at: number; value: Boundary | null }>();

/** How coarse the outline may be (degrees), and what Nominatim calls the kind of place. */
const HOW: Record<string, { fine: number; type: string }> = {
  continent: { fine: 0.05, type: "" }, country: { fine: 0.02, type: "country" }, state: { fine: 0.008, type: "state" }, province: { fine: 0.008, type: "state" },
};

/** The outline of the place of that name at (or around) the point; null when OpenStreetMap has none for it. `kind`:
 *  what the map calls it (country, state, city, town, village…). */
export async function boundaryOf(name: string, lat: number, lng: number, kind: string): Promise<Boundary | null> {
  const q = name.trim();
  if (!q || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const key = `${kind}|${q.toLowerCase()}|${lat.toFixed(2)},${lng.toFixed(2)}`, had = kept.get(key);
  if (had && Date.now() - had.at < 864e5) return had.value;
  const how = HOW[kind] || { fine: 0.0015, type: "city" };
  const params = new URLSearchParams({ q, format: "jsonv2", limit: "6", polygon_geojson: "1", polygon_threshold: String(how.fine), "accept-language": "en" });
  if (how.type) params.set("featureType", how.type);
  const found = ((await nominatim("search", params)) as any[]).filter((h) => /Polygon$/.test(String(h.geojson?.type || "")) && Array.isArray(h.boundingbox));
  // The one the point lies in (its box), else the nearest; a country's or a state's name is far from most of its edge.
  const box = (h: any): [number, number, number, number] => [+h.boundingbox[0], +h.boundingbox[2], +h.boundingbox[1], +h.boundingbox[3]];
  const inside = (b: number[]) => lat >= b[0] && lat <= b[2] && lng >= b[1] && lng <= b[3];
  const far = (h: any) => Math.hypot(+h.lat - lat, (+h.lon - lng) * Math.cos((lat * Math.PI) / 180));
  const hit = found.filter((h) => inside(box(h))).sort((a, b) => far(a) - far(b))[0] || (how.type !== "city" ? found.sort((a, b) => far(a) - far(b))[0] : undefined);
  const value: Boundary | null = hit ? { shape: hit.geojson, box: box(hit) } : null;
  kept.set(key, { at: Date.now(), value });
  if (kept.size > 200) kept.delete(kept.keys().next().value!);
  return value;
}
