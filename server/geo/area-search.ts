// "McDonald's in this area", like a maps app's search for a chain or a kind of place, in the map's view. Three parts:
// names (and brands) from Photon ("mcdonalds" finds every McDonald's, "ramen" the places with ramen in their name);
// for everyday words, the kind of place itself, also from Photon ("Rathaus" or "atm" finds every one, whatever it's
// called: shared/place-kinds.ts), and for something to eat ("vegetarian", "ramen") the eating places there whose tags
// say they have it; and then what OpenStreetMap says about each place found (opening hours, phone, website, what it
// offers), from Nominatim by its id. The kinds Photon can't ask for (a temple, a cash machine inside a bank) come from
// Overpass with the details, when its public servers answer (they're often busy, so nothing waits for them long).
// The page shows the places at once and adds the rest when it comes. Kept 10 minutes.
import type { GeoHit } from "../../shared/types";
import { foodWish, kindFilters, kindTags, plainWord, servesWish } from "../../shared/place-kinds";
import { USER_AGENT } from "../config";
import { zoneAt } from "../trip/daylight";
import { openNow, weekHours } from "../trip/hours";
import { OVERPASS } from "../trip/overpass";
import { nominatim, photon, photonNear } from "./providers";

export { kindFilters };

/** Where the map shows: south, west, north, east. */
export type Box = [number, number, number, number];
export type AreaHit = GeoHit;

const word = (q: string) => q.trim().toLowerCase().replace(/\s+/g, " ");

/** The Overpass query for the kinds of place an everyday word means, in a box ("" when it means none). */
export function kindQuery(q: string, box: Box, limit = 200): string {
  const filters = kindFilters(q);
  if (!filters.length) return "";
  const bbox = box.map((n) => n.toFixed(5)).join(",");
  return `[out:json][timeout:20];(${filters.map((f) => `nwr${f}(${bbox});`).join("")});out center tags ${limit};`;
}

function checkBox(box: Box) {
  const [s, w, n, e] = box;
  if (!box.every(Number.isFinite) || s >= n || w >= e) throw new Error("Not an area on the map.");
  if (n - s > 0.6 || e - w > 0.8) throw new Error("Zoom in a little to search this area (it's too big to search at once).");
}
const inBox = (h: GeoHit, [s, w, n, e]: Box) => h.lat >= s && h.lat <= n && h.lng >= w && h.lng <= e;
const km = (aLat: number, aLng: number, bLat: number, bLng: number) => Math.hypot(aLat - bLat, (aLng - bLng) * Math.cos((aLat * Math.PI) / 180)) * 111.2;
/** Nearest the middle of the view first. */
const fromMiddle = (hits: AreaHit[], [s, w, n, e]: Box) => {
  const lat = (s + n) / 2, lng = (w + e) / 2;
  return hits.sort((a, b) => km(a.lat, a.lng, lat, lng) - km(b.lat, b.lng, lat, lng));
};

const cache = new Map<string, { at: number; hits: AreaHit[] }>();
async function kept(key: string, get: () => Promise<AreaHit[]>) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.hits;
  const hits = await get();
  cache.set(key, { at: Date.now(), hits });
  if (cache.size > 300) cache.delete(cache.keys().next().value!);
  return hits;
}
const keyOf = (what: string, q: string, box: Box) => `${what}|${word(q)}|${box.map((x) => x.toFixed(3)).join(",")}`;

// ---- What a place is, in words ----
const TYPES: Record<string, string> = {
  fast_food: "Fast food", townhall: "Town hall", place_of_worship: "Place of worship", convenience: "Convenience store", fuel: "Petrol station",
  atm: "Cash machine", guest_house: "Guest house", public_bath: "Public bath", charging_station: "Charger", bus_stop: "Bus stop", halt: "Train stop",
  station: "Station", tram_stop: "Tram stop", attraction: "Sight", post_office: "Post office", ice_cream: "Ice cream", doctors: "Doctor", yes: "",
};
const SHOPS = /^(supermarket|convenience|bakery|kiosk|mall|department_store|butcher|chemist|laundry|florist|greengrocer|hairdresser|optician|travel_agency|car_repair|dry_cleaning|pastry|confectionery|deli)$/;
const words = (v: string) => v.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
/** "Fast food", "Clothes shop", "Museum": from the OpenStreetMap key and value. */
export function typeOf(key: string, value: string): string {
  const v = value.split(";")[0].trim();
  if (!v || !/^[a-z_]+$/.test(v)) return "";
  if (v in TYPES) return TYPES[v];
  if (key === "shop" && !SHOPS.test(v)) return `${words(v)} shop`;
  return words(v);
}
/** The keys that say what a place is, the most telling first. */
const KIND_KEYS = ["amenity", "shop", "tourism", "leisure", "historic", "railway", "office", "craft", "healthcare", "natural", "highway", "place", "building"];

/** A Photon place as a result in the area. */
function photonAreaHit(f: any): AreaHit {
  const p = f.properties, [lng, lat] = f.geometry.coordinates;
  // (Some streets come with the number already: "nám. Přemysla Otakara II. 1".)
  // (And a Czech house has two numbers, "12/8", which Photon gives with a space.)
  const number = String(p.housenumber || "").trim().replace(/^(\d+)\s+(\d+\w?)$/, "$1/$2");
  const address = p.street ? (number && !String(p.street).endsWith(` ${number}`) ? `${p.street} ${number}` : p.street) : "";
  const town = p.city || p.district || p.locality || p.county || "";
  const type = typeOf(p.osm_key || "", p.osm_value || "");
  const name = p.name || type || address;
  return {
    lat, lng, name, label: [...new Set([name, address, town, p.country].filter(Boolean))].join(", "), country: p.country || "", cc: (p.countrycode || "").toLowerCase(),
    kind: p.osm_value || "", ...(type ? { type } : {}), ...(address ? { address } : {}), ...(p.osm_type && p.osm_id ? { id: `${p.osm_type}${p.osm_id}` } : {}),
  };
}

/** Places in the box whose name or brand matches (Photon: at once). Streets aren't places to list. */
export function searchAreaNames(q: string, box: Box): Promise<AreaHit[]> {
  checkBox(box);
  if (!word(q)) throw new Error("Type a name or a kind of place.");
  const [s, w, n, e] = box;
  return kept(keyOf("n", q, box), async () => {
    // Something to eat is asked by its own word ("vegetarian restaurant" is "vegetarian"), and only a name that really
    // has it counts (Photon also finds names that are merely alike: a "Vegashop" for "vegan").
    const wish = foodWish(q), want = wish ? (wish.dish || wish.diet!).replace(/_/g, " ") : "";
    const params = new URLSearchParams({ q: want || word(q), bbox: [w, s, e, n].map((x) => x.toFixed(5)).join(","), limit: "50", lang: "en" });
    return fromMiddle((await photon(params)).filter((f) => f.properties?.osm_key !== "highway" || /bus_stop|platform/.test(f.properties.osm_value)).map(photonAreaHit)
      .filter((h) => h.name && (!want || plainWord(h.name).replace(/-/g, " ").includes(want))), box);
  });
}

/** The keys Photon knows places by. */
const PHOTON_KEYS = /^(amenity|shop|tourism|leisure|railway|historic|highway|natural):/;
/** Where something to eat is looked for. */
const EATING = ["amenity:restaurant", "amenity:cafe", "amenity:fast_food"];

/** Photon's places of these kinds in the box (the 50 nearest the middle of each). */
async function photonKinds(tags: string[], box: Box): Promise<AreaHit[]> {
  const [s, w, n, e] = box, lat = (s + n) / 2, lng = (w + e) / 2;
  const radius = Math.max(1, Math.ceil(km(s, w, n, e) / 2));
  const found = await Promise.all(tags.map((tag) => photonNear(new URLSearchParams({ lat: lat.toFixed(5), lon: lng.toFixed(5), osm_tag: tag, radius: String(radius), limit: "50", lang: "en" }))));
  const hits = found.flat().map(photonAreaHit).filter((h) => h.name && inBox(h, box));
  return fromMiddle(hits.filter((h, i) => !h.id || hits.findIndex((x) => x.id === h.id) === i), box);
}

/** Places in the box of the kind an everyday word means (Photon: at once); for something to eat, the eating places
 *  there whose tags say they have it (a few seconds: their tags are looked up). [] for a word that isn't a kind of
 *  place, or one Photon can't ask for (those come with the details). */
export function searchAreaKinds(q: string, box: Box): Promise<AreaHit[]> {
  checkBox(box);
  const wish = foodWish(q);
  const tags = wish ? EATING : kindTags(q).filter((t) => PHOTON_KEYS.test(t)).slice(0, 6);
  if (!tags.length) return Promise.resolve([]);
  return kept(keyOf("k", q, box), async () => {
    const hits = await photonKinds(tags, box);
    if (!wish) return hits;
    const known = await lookupPlaces(hits.map((h) => h.id!).filter(Boolean).slice(0, 150));
    return withOpen(hits.flatMap((h) => { const k = h.id ? known.get(h.id) : null; return k && servesWish(wish, k.tags) ? [{ ...h, ...k.hit, name: h.name, label: h.label, country: h.country, cc: h.cc }] : []; }), box);
  });
}

// ---- What's known about a place: its OpenStreetMap tags, from Nominatim by id (50 a request), kept 10 minutes ----
export interface Known { at: number; hit: AreaHit; tags: Record<string, string> }
const knownPlaces = new Map<string, Known>();
export async function lookupPlaces(ids: string[]): Promise<Map<string, Known>> {
  const out = new Map<string, Known>(), ask: string[] = [];
  for (const id of new Set(ids.filter((i) => /^[NWR]\d+$/.test(i)))) {
    const k = knownPlaces.get(id);
    if (k && Date.now() - k.at < 10 * 60_000) out.set(id, k); else ask.push(id);
  }
  for (let i = 0; i < ask.length; i += 50) {
    const got = (await nominatim("lookup", new URLSearchParams({ osm_ids: ask.slice(i, i + 50).join(","), format: "jsonv2", extratags: "1", addressdetails: "1", "accept-language": "en" }))) as any[];
    for (const h of Array.isArray(got) ? got : []) {
      const a = h.address || {};
      const tags: Record<string, string> = {
        ...(h.extratags || {}), ...(h.category && h.type ? { [h.category]: h.type } : {}), ...(h.name ? { name: h.name } : {}),
        ...(a.road ? { "addr:street": a.road } : {}), ...(a.house_number ? { "addr:housenumber": a.house_number } : {}),
        ...(a.city || a.town || a.village ? { "addr:city": a.city || a.town || a.village } : {}), ...(a.country_code ? { "addr:country": a.country_code } : {}),
      };
      const hit = osmHit({ type: h.osm_type, id: h.osm_id, lat: +h.lat, lon: +h.lon, tags });
      if (hit?.id) { const k = { at: Date.now(), hit, tags }; knownPlaces.set(hit.id, k); out.set(hit.id, k); }
    }
  }
  if (knownPlaces.size > 3000) for (const [id, k] of knownPlaces) if (Date.now() - k.at > 10 * 60_000) knownPlaces.delete(id);
  return out;
}

/** One place with whether it's open right now (by the clock there), and its hours through the week. */
export async function openAt(hit: AreaHit, lat: number, lng: number): Promise<AreaHit> {
  if (!hit.hours) return hit;
  const zone = await zoneAt(lat, lng), open = openNow(hit.hours, hit, zone), week = weekHours(hit.hours, hit, zone);
  return { ...hit, ...(open ? { open } : {}), ...(week ? { week: week.week, ...(week.rules.length ? { rules: week.rules } : {}) } : {}) };
}

/** Whether each place is open right now (by the clock where the box is). */
async function withOpen(hits: AreaHit[], box: Box): Promise<AreaHit[]> {
  if (!hits.some((h) => h.hours)) return hits;
  const zone = await zoneAt((box[0] + box[2]) / 2, (box[1] + box[3]) / 2);
  return hits.map((h) => { const open = h.hours ? openNow(h.hours, h, zone) : undefined; return open ? { ...h, open } : h; });
}

/** The word's kinds of place in the box that Photon can't ask for, from Overpass ([] when its servers are busy). */
async function overpassKinds(q: string, box: Box): Promise<AreaHit[]> {
  const plain = new Set(kindTags(q).filter((t) => PHOTON_KEYS.test(t)));
  if (foodWish(q) || kindFilters(q).length === 0 || kindTags(q).length === kindFilters(q).length && kindTags(q).every((t) => plain.has(t))) return [];
  const query = kindQuery(q, box);
  return kept(keyOf("o", q, box), async () => {
    for (const url of OVERPASS) {
      try {
        const res = await fetch(url, { method: "POST", body: new URLSearchParams({ data: query }), headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(15000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return fromMiddle(((((await res.json()) as any).elements || []) as any[]).map(osmHit).filter((h): h is AreaHit => !!h), box);
      } catch { /* the next server */ }
    }
    throw new Error("busy");
  }).catch(() => []);
}

/** What OpenStreetMap says about the places found (by their ids: opening hours, phone, website, what they offer), and
 *  the word's kinds of place that weren't among them. Whether each is open is worked out as asked. */
export async function searchAreaDetails(q: string, box: Box, ids: string[]): Promise<AreaHit[]> {
  checkBox(box);
  const [known, more] = await Promise.all([
    lookupPlaces(ids.slice(0, 100)).catch(() => { throw new Error("Opening hours and other details aren't available right now."); }),
    overpassKinds(q, box),
  ]);
  const hits = [...known.values()].map((k) => k.hit);
  return withOpen([...hits, ...more.filter((m) => !hits.some((h) => h.id === m.id))], box);
}

const yes = (v: unknown) => v === "yes" || v === "designated" || v === "only";
/** Short facts about a place from its tags: what it serves, how, and for whom. */
function factsOf(t: Record<string, string>): string[] {
  const out: string[] = [];
  for (const c of String(t.cuisine || "").split(";").map((x) => x.trim()).filter(Boolean).slice(0, 2)) out.push(words(c));
  if (yes(t.takeaway)) out.push("Takeaway");
  if (yes(t.delivery)) out.push("Delivery");
  if (yes(t.drive_through)) out.push("Drive-through");
  if (yes(t.outdoor_seating)) out.push("Outdoor seating");
  if (yes(t["diet:vegan"])) out.push("Vegan options"); else if (yes(t["diet:vegetarian"])) out.push("Vegetarian options");
  if (yes(t.wheelchair)) out.push("Wheelchair access");
  if (t.internet_access === "wlan" || yes(t.internet_access)) out.push("Wi-Fi");
  if (t.fee === "no") out.push("Free"); else if (yes(t.fee)) out.push("Fee");
  return out;
}

/** A place from OpenStreetMap as a search result: its English name where it has one, with the local one. */
function osmHit(el: any): AreaHit | null {
  const t = el.tags || {}, lat = el.lat ?? el.center?.lat, lng = el.lon ?? el.center?.lon;
  if (typeof lat !== "number" || typeof lng !== "number") return null;
  const local = t.name || "", en = t["name:en"] || t["brand:en"] || "";
  const key = KIND_KEYS.find((k) => t[k]) || "", kind = key ? String(t[key]) : "";
  const type = typeOf(key, kind);
  const name = en || local || t.brand || t.operator || type;
  if (!name) return null;
  // (A road known only by its number isn't an address to show.)
  const road = String(t["addr:street"] || t["addr:place"] || "");
  // (Nor is a house number without its street.)
  const address = road && !/^\d+$/.test(road) ? [road, t["addr:housenumber"]].filter(Boolean).join(" ") : "";
  const label = [name, en && local && en !== local ? local : "", address, t["addr:city"] || t["addr:suburb"] || ""].filter(Boolean).join(", ");
  const site = String(t.website || t["contact:website"] || t.url || "").split(";")[0].trim();
  const phone = String(t.phone || t["contact:phone"] || "").split(";")[0].trim();
  const facts = factsOf(t);
  return {
    lat, lng, name, label, country: "", cc: String(t["addr:country"] || "").toLowerCase(), kind,
    id: `${String(el.type || "")[0]?.toUpperCase() || ""}${el.id}`,
    ...(type && type !== name ? { type } : {}), ...(address ? { address } : {}), ...(t.opening_hours ? { hours: String(t.opening_hours) } : {}),
    ...(phone ? { phone } : {}), ...(/^https?:\/\//.test(site) ? { website: site } : {}), ...(facts.length ? { facts } : {}),
  };
}
