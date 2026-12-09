// The map's search box and "what's at this point" for clicks on the map.
import type { GeoHit, ReverseHit } from "../../shared/types";
import { foodWish, kindFilters, plainWord } from "../../shared/place-kinds";
import { errMsg } from "../config";
import { searchAreaKinds, searchAreaNames } from "./area-search";
import { geoCache } from "./geocode";
import { nominatim, nominatimHit, photon, photonHit, photonNear } from "./providers";

/** Looks like an address: a number in it ("Rathausplatz 1", "1-22-14 Udagawachō"), or Japanese or Chinese script. */
export const looksLikeAddress = (q: string) => /\d/.test(q) || /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(q);

const kmBetween = (a: GeoHit, b: GeoHit) => Math.hypot(a.lat - b.lat, (a.lng - b.lng) * Math.cos((a.lat * Math.PI) / 180)) * 111.2;

/** A part of the world and not something in it: a town, a quarter, an island, a river, a mountain (not a restaurant,
 *  a shop or a bus stop that carries its name). */
export const isArea = (h: GeoHit) => (h.key ? /^(place|boundary|waterway|natural)$/.test(h.key)
  : /^(country|state|region|province|county|city|town|village|hamlet|suburb|quarter|neighbourhood|district|borough|locality|island|river|canal|peak)$/.test(h.kind));

/** A search's results in the order a maps app has them: a big city or a country that leads stays first ("Paris",
 *  typed anywhere); then the area that has the very name typed (`q`: "Montmartre" is the quarter in Paris, before
 *  the cafés called that around where the map happens to be), and the areas whose name starts with it ("Montmartre
 *  Hill"); then what's in the map's view, what's near it (within 30 km, or twice the view), the trip's countries,
 *  and the rest; each group in the order found. So "Rathaus" typed over a town lists the ones around
 *  there before a place of that name 100 km away (a word for a kind of place means the kind, not a hamlet called it). */
export function nearFirst(hits: GeoHit[], center: { lat: number; lng: number } | null, box?: [number, number, number, number], ccs: string[] = [], q = ""): GeoHit[] {
  if (!center) return [...hits].sort((a, b) => Number(ccs.includes(b.cc)) - Number(ccs.includes(a.cc)));
  const near = Math.max(30, box ? kmBetween({ lat: box[0], lng: box[1] } as GeoHit, { lat: box[2], lng: box[3] } as GeoHit) : 0);
  const inView = (h: GeoHit) => !!box && h.lat >= box[0] && h.lat <= box[2] && h.lng >= box[1] && h.lng <= box[3];
  const big = hits.findIndex((h) => /^(city|country|state)$/.test(h.kind));
  const typed = q && !kindFilters(q).length && !foodWish(q) ? plainWord(q) : "";
  const named = (h: GeoHit) => { const n = plainWord(h.name); return !typed || !isArea(h) ? 0 : n === typed ? 0.5 : n.startsWith(`${typed} `) ? 0.6 : 0; };
  const rank = (h: GeoHit, i: number) => (i === big && big === hits.findIndex((x) => !inView(x)) ? 0 : named(h) || (inView(h) ? 1 : kmBetween(h, center as GeoHit) <= near ? 2 : ccs.includes(h.cc) ? 3 : 4));
  return hits.map((h, i) => ({ h, r: rank(h, i), i })).sort((a, b) => a.r - b.r || a.i - b.i).map((x) => x.h);
}

/** "montmartre restaurant", "pizza in naples", "pharmacy near union square": a kind of place and where, taken apart.
 *  The kind is one or two words at the end or the start that mean a kind of place or something to eat (shared/
 *  place-kinds.ts); the rest is the where. Null when it isn't that (a name, or a kind alone). */
export function kindAndWhere(q: string): { kind: string; where: string } | null {
  const words = plainWord(q).split(" ").filter(Boolean);
  if (words.length < 2 || words.length > 7 || kindFilters(q).length || foodWish(q)) return null;
  const isKind = (text: string) => kindFilters(text).length > 0 || !!foodWish(text);
  const where = (rest: string[]) => rest.filter((w, i) => !((i === 0 || i === rest.length - 1) && /^(in|near|at|around|by|close|to)$/.test(w))).join(" ");
  // ("… in …", "… near …": the two sides are told apart for us.)
  const joint = words.findIndex((w, i) => i > 0 && i < words.length - 1 && /^(in|near|at|around)$/.test(w));
  if (joint > 0) {
    const a = words.slice(0, joint).join(" "), b = words.slice(joint + 1).join(" ");
    if (isKind(a) && b.length >= 3) return { kind: a, where: b };
    if (isKind(b) && a.length >= 3) return { kind: b, where: a };
  }
  for (const n of [2, 1]) {
    if (words.length <= n) continue;
    for (const [kind, rest] of [[words.slice(-n), words.slice(0, -n)], [words.slice(0, n), words.slice(n)]] as [string[], string[]][]) {
      const place = where(where(rest).split(" "));
      if (isKind(kind.join(" ")) && place.length >= 3 && !isKind(place)) return { kind: kind.join(" "), where: place };
    }
  }
  return null;
}

/** Name search: Photon biased to the map view, Nominatim as a fallback; places in the trip's countries first.
 *  `quick`: asked as they type, so Photon only (Nominatim's rules don't allow a search per key press). An address searched
 *  for (not quick) asks both, as each finds addresses the other doesn't; when neither finds the house number, the street
 *  or area without it (marked "near"). */
/** Photon is a free public service and is sometimes away for a while; until then it isn't asked (see byPhoton). */
let photonAwayUntil = 0;

export async function searchPlaces(q: string, lat: number, lng: number, cc: string, quick = false, view?: { box: [number, number, number, number]; zoom: number }): Promise<GeoHit[]> {
  const ccs = (cc || "").split(",").filter(Boolean);
  const address = !quick && looksLikeAddress(q);
  // For an address, Nominatim answers in the local names ("1, Rathausplatz, Wien", not "City Hall Square") and Photon in
  // English ("Udagawachō, Shibuya", not "宇田川町"), so what was typed matches one of them, in either script.
  const byPhoton = async (text: string, inView = false) => {
    const params = new URLSearchParams({ q: text, limit: inView ? "4" : "8", lang: "en" });
    if (isFinite(lat) && isFinite(lng)) { params.set("lat", String(lat)); params.set("lon", String(lng)); }
    // (How far the map is zoomed in says how local the search is meant.)
    if (view && isFinite(view.zoom)) params.set("zoom", String(Math.max(3, Math.min(18, Math.round(view.zoom)))));
    if (inView && view) { const [s, w, n, e] = view.box; params.set("bbox", [w, s, e, n].map((x) => x.toFixed(5)).join(",")); }
    // (Photon didn't answer a moment ago: not asked again for five minutes, so a search goes straight on to Nominatim
    // and doesn't wait out Photon's time limit first. And it gets 3 seconds here, not its usual 8: it answers in a
    // fraction of one when it's there, and someone is waiting at the search box.)
    if (Date.now() < photonAwayUntil) return [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const slow = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("no answer in 3 s")), 3000); });
      const answer = photon(params);
      // (Whichever of the two loses is still settled later: neither may be left as an error nobody handles.)
      answer.catch(() => {});
      return (await Promise.race([answer, slow])).map(photonHit);
    } catch (e) {
      if (!/HTTP 4\d\d/.test(errMsg(e))) photonAwayUntil = Date.now() + 5 * 60_000;
      console.error("Photon:", errMsg(e));
      return [];
    } finally { clearTimeout(timer); }
  };
  const byNominatim = async (text: string) => {
    const np = new URLSearchParams({ q: text, format: "jsonv2", limit: "6", addressdetails: "1", ...(address ? {} : { "accept-language": "en" }) });
    if (cc) np.set("countrycodes", cc);
    try { return ((await nominatim("search", np)) as unknown[]).map(nominatimHit); } catch (e) { console.error("Nominatim:", errMsg(e)); return []; }
  };
  if (!address) {
    const center = isFinite(lat) && isFinite(lng) ? { lat, lng } : null;
    // A kind of place somewhere ("montmartre restaurant"): the where is looked up (the area of that name, as a search
    // for it alone would put first), then the places of that kind around it, the nearest its middle first. (As they
    // type, something to eat is found by the places' names only: what each one serves takes a slower lookup.)
    const around = async (): Promise<GeoHit[]> => {
      const parts = kindAndWhere(q);
      if (!parts) return [];
      try {
        const at = nearFirst(await byPhoton(parts.where), center, view?.box, ccs, parts.where).find(isArea);
        if (!at) return [];
        // (Around a quarter, a station's area or a village: a good kilometre each way. In a city or a town: four.)
        const wide = /^(city|town|county|state)$/.test(at.kind) ? 4 : 1;
        const box: [number, number, number, number] = [at.lat - 0.011 * wide, at.lng - 0.014 * wide, at.lat + 0.011 * wide, at.lng + 0.014 * wide];
        const kinds = quick && foodWish(parts.kind) ? [] : await searchAreaKinds(parts.kind, box);
        return (kinds.length ? kinds : await searchAreaNames(parts.kind, box)).slice(0, 8);
      } catch (e) { console.error("Search around:", errMsg(e)); return []; }
    };
    // With the map's view known (and no bigger than a region): what matches in the view is asked for too.
    const local = !!view && view.box[2] - view.box[0] < 3 && view.box[3] - view.box[1] < 4;
    const [all, seen] = await Promise.all([byPhoton(q), local ? byPhoton(q, true) : []]);
    let hits = [...seen, ...all.filter((h) => !seen.some((x) => kmBetween(x, h) < 0.05 && x.name === h.name))];
    // Nothing that carries all of what was typed in its own name ("Union Station" for "union station" is the station,
    // not the stations around a place called Union): the places of that kind there, before whatever else was found.
    const typed = plainWord(q).split(" "), full = (h: GeoHit) => typed.every((w) => plainWord(h.name).includes(w));
    const there = hits.some(full) ? [] : await around();
    if (!hits.length && !there.length && !quick) hits = await byNominatim(q);
    const ordered = nearFirst(hits, center, view?.box, ccs, q);
    return [...there.slice(0, 7), ...ordered.filter((h) => !there.some((x) => kmBetween(x, h) < 0.05 && x.name === h.name))].slice(0, 8);
  }
  // How well a result matches the address: the words typed (street, area, town) it has, then its numbers.
  const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const words = [...new Set(norm(q).split(/[^\p{L}]+/u).filter((w) => w.length >= 3 && /^\p{Script=Latin}+$/u.test(w)))];
  const nums = [...new Set(q.match(/\d+/g) || [])];
  const fit = (h: GeoHit) => {
    const text = norm(`${h.name}, ${h.label}`);
    return { words: words.filter((w) => text.includes(w)).length, nums: nums.filter((n) => new RegExp(`(^|\\D)${n}(\\D|$)`).test(text)).length };
  };
  const center = { lat, lng } as GeoHit;
  const ranked = (hits: GeoHit[]) => hits.map((h) => ({ h, f: fit(h) })).sort((a, b) => b.f.words - a.f.words || b.f.nums - a.f.nums
    || Number(ccs.includes(b.h.cc)) - Number(ccs.includes(a.h.cc)) || (isFinite(lat) ? kmBetween(a.h, center) - kmBetween(b.h, center) : 0));
  /** Both services, the same place once; somewhere outside the trip's countries (a "31-2" abroad) left out. */
  const both = async (text: string) => {
    const [n, p] = await Promise.all([byNominatim(text), byPhoton(text)]);
    return [...n, ...p.filter((h) => !n.some((x) => kmBetween(x, h) < 0.05))].filter((h) => !ccs.length || ccs.includes(h.cc));
  };
  let found = ranked(await both(q));
  // Not found with all of what was typed (no such number, or a building in the next district): the street or area too.
  if (!found.length || found[0].f.words < words.length || (nums.length && !found[0].f.nums)) {
    const area = q.replace(/[\d０-９]+(?:\s*[-‐−ー－丁目番地号の]\s*[\d０-９]*)*[丁目番地号]?/g, " ").replace(/\s*,\s*,/g, ",").replace(/^[\s,]+|[\s,]+$/g, "").replace(/\s{2,}/g, " ");
    if (area && area !== q && area.replace(/[\s,]/g, "").length >= 2) {
      const more = (await both(area)).filter((h) => !found.some((x) => kmBetween(x.h, h) < 0.05));
      found = ranked([...found.map((x) => x.h), ...more]);
    }
  }
  // Without any of the numbers typed: the street or area it's in, not the address itself.
  return found.map(({ h, f }) => (nums.length && !f.nums ? { ...h, near: true } : h));
}

/** Things nobody means by a click on the map, though they're often the nearest object there; and "names" that are only
 *  a number or a code ("2-6010-19337" on a post box). */
const FURNITURE = /^(post_box|toilets|bench|waste_basket|waste_disposal|recycling|vending_machine|atm|telephone|drinking_water|bicycle_parking|motorcycle_parking|parking|parking_entrance|parking_space|fire_hydrant|street_lamp|surveillance|information|guidepost|board|map|charging_station|shelter|picnic_table|water_point|hunting_stand|survey_point|mast|pole|substation|transformer|defibrillator|pitch|clock|emergency_phone|fire_extinguisher|life_ring|grit_bin|bollard|gate|yes)$/;
export const isFurniture = (kind: string, name: string) => FURNITURE.test(kind) || !/\p{L}{2}/u.test(name);

/** What a point lies inside, and what it's right beside, when the nearest object itself isn't worth naming. `within`:
 *  the named thing around it, a castle's grounds, a park, a museum's building (the biggest of them up to a kilometre or
 *  so across: "Edinburgh Castle", not one of its towers). `beside`: the nearest named place within 60 m (a
 *  mountain station, a restaurant, a viewpoint). Nominatim names only the nearest single object, which is often a
 *  nameless building, a toilet or a post box. From Photon; nothing when it can't be asked. */
type Around = { name: string; id: string; kind: string };
async function aroundWhat(lat: number, lng: number): Promise<{ within: Around | null; beside: Around | null }> {
  try {
    const params = new URLSearchParams({ lat: lat.toFixed(6), lon: lng.toFixed(6), limit: "30", radius: "0.4", lang: "en" });
    for (const not of ["building", "highway", "place", "boundary", "waterway", "railway:rail", "aerialway:gondola", "aerialway:cable_car", "aerialway:chair_lift", "route"]) params.append("osm_tag", `!${not}`);
    const size = (e: number[]) => Math.hypot(e[1] - e[3], (e[2] - e[0]) * Math.cos((lat * Math.PI) / 180)) * 111.2;
    const found = (await photonNear(params)).filter((f) => f.properties?.name && f.properties.osm_type && f.properties.osm_id && !isFurniture(String(f.properties.osm_value || ""), String(f.properties.name)));
    const as = (p: any): Around => ({ name: String(p.name), id: `${p.osm_type}${p.osm_id}`, kind: String(p.osm_value || "") });
    const around = found.map((f) => f.properties).filter((p) => Array.isArray(p.extent) && p.extent.length === 4)
      // (extent: west, north, east, south)
      .filter((p) => lng >= p.extent[0] && lng <= p.extent[2] && lat <= p.extent[1] && lat >= p.extent[3] && size(p.extent) <= 1.5)
      .sort((a, b) => size(b.extent) - size(a.extent));
    const far = (f: any) => Math.hypot(f.geometry.coordinates[1] - lat, (f.geometry.coordinates[0] - lng) * Math.cos((lat * Math.PI) / 180)) * 111.2;
    const near = found.filter((f) => far(f) <= 0.06).sort((a, b) => far(a) - far(b))[0];
    return { within: around[0] ? as(around[0]) : null, beside: near ? as(near.properties) : null };
  } catch { return { within: null, beside: null }; }
}

export interface NearStop { name: string; kind: "station" | "pier" | "bus stop"; lat: number; lng: number; km: number }
/**
 * The stations, piers and bus stops around a point, by name, nearest first: what a hotel is next to says where it is
 * ("by the Seedorf bus stop and Seedorf Pier") when its address is a road number, and what a station is
 * called in Latin letters. From Photon, kept; [] when it can't be asked.
 */
export async function stopsNear(lat: number, lng: number, radiusKm = 0.5): Promise<NearStop[]> {
  const key = `@stops:${lat.toFixed(4)},${lng.toFixed(4)},${radiusKm}`;
  if (!(key in geoCache.data)) {
    try {
      const params = new URLSearchParams({ lat: lat.toFixed(6), lon: lng.toFixed(6), limit: "20", radius: String(radiusKm), lang: "en" });
      for (const tag of ["railway:station", "railway:halt", "public_transport:station", "amenity:ferry_terminal", "highway:bus_stop", "amenity:bus_station"]) params.append("osm_tag", tag);
      const far = (f: any) => Math.hypot(f.geometry.coordinates[1] - lat, (f.geometry.coordinates[0] - lng) * Math.cos((lat * Math.PI) / 180)) * 111.2;
      const seen = new Set<string>();
      // (Asked by kind within a radius, Photon takes its time: this is asked once per place and kept.)
      const found: NearStop[] = (await photonNear(params, 25_000)).filter((f) => f.properties?.name && f.geometry?.coordinates)
        .map((f) => ({ name: String(f.properties.name).trim(), kind: (f.properties.osm_value === "ferry_terminal" ? "pier" : /bus/.test(String(f.properties.osm_value)) ? "bus stop" : "station") as NearStop["kind"], lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0], km: +far(f).toFixed(2) }))
        .filter((s) => s.km <= radiusKm && !seen.has(`${s.kind}|${s.name.toLowerCase()}`) && !!seen.add(`${s.kind}|${s.name.toLowerCase()}`))
        .sort((a, b) => a.km - b.km);
      geoCache.data[key] = found as any; geoCache.save();
    } catch { return []; }
  }
  return (geoCache.data[key] as any as NearStop[]) || [];
}

/**
 * What is at a clicked map point. Besides the nearest named thing (shop, sight, street…), returns the broader names
 * for the same spot (neighbourhood, town), because a click on "Venice" usually lands on some shop or cash machine;
 * the page picks one by zoom level and offers the others.
 */
export async function reverseGeocode(lat: number, lng: number): Promise<ReverseHit | null> {
  const key = `@6:${lat.toFixed(5)},${lng.toFixed(5)}`;
  if (!(key in geoCache.data)) {
    const hit = await nominatim("reverse", new URLSearchParams({
      lat: String(lat), lon: String(lng), format: "jsonv2", zoom: "18", addressdetails: "1", "accept-language": "en",
    }));
    if (hit && !hit.error) {
      const a = hit.address || {};
      const town = a.city || a.town || a.village || a.municipality || "";
      const area = a.neighbourhood || a.quarter || a.suburb || a.city_district || "";
      // The nearest object is often not what was meant: a post box, a bench, a toilet, or something "named" by its number.
      const named = hit.name && !isFurniture(String(hit.type || ""), String(hit.name)) ? String(hit.name) : "";
      const own = named && hit.osm_type && hit.osm_id ? { id: `${String(hit.osm_type)[0].toUpperCase()}${hit.osm_id}`, kind: String(hit.type || "") } : {};
      const { within, beside } = await aroundWhat(lat, lng);
      const options = ([
        named && { name: named, level: "place", ...own },
        within && { name: within.name, level: "place", id: within.id, kind: within.kind },
        beside && { name: beside.name, level: "place", id: beside.id, kind: beside.kind },
        area && { name: area, level: "area" },
        town && { name: town, level: "town" },
        !town && a.county && { name: a.county, level: "town" },
      ].filter(Boolean) as ReverseHit["options"]).filter((o, i, all) => all.findIndex((x) => x.name === o.name) === i);
      geoCache.data[key] = {
        name: named || within?.name || beside?.name || "", label: named || !hit.name ? hit.display_name : String(hit.display_name).replace(/^[^,]+,\s*/, ""), options,
        short: [a.road, area, town, a.country].filter(Boolean).join(", "),
        city: town, cc: (a.country_code || "").toLowerCase(),
        ...own,
      };
    } else geoCache.data[key] = null;
    geoCache.save();
  }
  return geoCache.data[key] as ReverseHit | null;
}
