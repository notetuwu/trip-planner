// Where every stop of a plan is, worked out in code from its name: the travelers' saved places, the real places from
// OpenStreetMap the model was given, the stay for hotel stops, a transfer's destination, and otherwise a lookup of the
// name around the town the stop is in. That town is what the model says in the stop's "where" ("Trastevere, Rome": the
// district, then the town), which a small local model knows even when its coordinates are wrong; without one, the
// town the day is in. Nothing comes from the model's idea of coordinates (a town's middle for every stop, an invented
// street), so the checks measure real distances and the map pins what was planned. A stop that isn't found is put
// roughly in the town (or district) it says, marked as a guess: never in another town, and never as certain.
import type { Day, ItineraryItem, Place } from "../../../shared/types";
import type { GeoHit } from "../../../shared/geo";
import { km } from "../../../shared/route";
import type { NearbyList } from "../../trip/nearby";
import type { Frame } from "./frames";
import { GENERIC_DEST, GENERIC_MEAL, GENERIC_WORDS, isCheckIn, isCheckOut, isHotelStop, isRide, isTransfer, lc, mealSpot, MEAL_WORD, nameParts, namedMeal, names, norm, short, townCore, transferEnds, words } from "./text";

/** A lookup: a stop's name around a town ("stop"), or a town by its name ("town"). Null when nothing is found. */
export type GeoFn = (q: string, cc: string | undefined, near: [number, number] | null, kind: "stop" | "town") => Promise<GeoHit | null>;

export interface Town { name: string; lat: number; lng: number; cc?: string; /** What the lookup says it is ("village", "peak"). */ kind?: string }
export type How = "saved" | "poi" | "stay" | "fixed" | "geocoded" | "near";
/** Where a stop is and how that was found; "near": only roughly (a meal near a named spot), not shown as exact. */
export interface Spot { lat: number; lng: number; how: How; name: string; hours?: string; cc?: string; /** What kind of place it is, when OpenStreetMap says ("museum", "public bath"). */ kind?: string; /** Only the town's middle (a meal that says no more than the town). */ rough?: boolean; /** Not found on the map: only the middle of the town or district its "where" says. */ guess?: boolean }
export type Located = Map<string, Spot>;
export const spotKey = (date: string, i: number) => `${date}#${i}`;

export interface ResolveInput {
  frames: Frame[];
  stays: { city: string; lat?: number; lng?: number; cc?: string; hotel?: string; dayTrips?: { place: string }[] }[];
  saved: Place[];
  nearby: NearbyList[];
  /** Country codes of the trip ("at,hu,hr"), for lookups. */
  countries: string;
  geo: GeoFn;
}

const at = (p?: { lat?: number; lng?: number } | null): p is { lat: number; lng: number } => typeof p?.lat === "number" && typeof p?.lng === "number" && Number.isFinite(p.lat) && Number.isFinite(p.lng);
/** How far a stop of a town may be from the town's point to count as found there. */
const TOWN_REACH_KM = 60;
/** How far from the town (or from where they are) a restaurant, café or fast-food branch of the name still is the one meant. */
const EATERY_REACH_KM = 15;
/** How far a ride out of a town of the day can go (a ferry to an island, a train to the next city). */
const RIDE_REACH_KM = 150;
/** A transfer's destination or a day-trip town can't be farther from the day than this. */
const DAY_REACH_KM = 300;
/** A place found farther than this from the district the stop says it's in is looked up again in the district. */
const DISTRICT_KM = 2.5;

/** A found place really has the stop's name: a distinctive word of the name (not "museum", "square" or the town) is in the hit's names. */
export function sameName(query: string, hit: Pick<GeoHit, "name" | "label" | "names">, townWords: Set<string> = new Set(), inTown = false, searched: Set<string> = townWords) {
  const raw = words(query.split(",")[0]);
  // (A name the map gives in brackets counts too: "St. Leodegar im Hof (Hofkirche)".)
  const found = new Set([hit.name || "", String(hit.label || "").split(",")[0], ...(hit.names || [])].flatMap((n) => words(String(n).replace(/[()]/g, " "))));
  const distinct = raw.filter((w) => !GENERIC_WORDS.has(w) && !townWords.has(w));
  // A longer word may be inflected differently in the local name ("Prešeren" / "Prešernov", "Marin Držić" /
  // "Marina Držića"): the stem counts.
  const stem = (w: string) => (w.length >= 5 ? w.slice(0, 5) : w);
  // (Between words of about the same length: "Brauhaus" isn't "Bräuhausstraße", "Eibsee" not "Eibseestraße".)
  const alike = (w: string) => [...found].some((f) => f.length >= 5 && stem(f) === stem(w) && Math.abs(f.length - w.length) <= 3);
  if (distinct.length) {
    const matched = distinct.filter((w) => found.has(w) || (w.length >= 5 && alike(w)));
    // Most of the real words, and among them a substantial one ("Sea Organ" isn't the "Californian sea lion").
    return matched.length >= Math.ceil(distinct.length / 2) && (matched.length === distinct.length || matched.some((w) => w.length >= 5));
  }
  // Only generic words left ("Old Town Square"): all of them must be there, and the town too when the name had it,
  // unless the place found is right in that town ("Split Port" isn't any port 50 km away; "Dubrovnik City Walls" is
  // the "City Walls" a kilometre from Dubrovnik's centre).
  const generic = raw.filter((w) => !townWords.has(w)), town = raw.filter((w) => townWords.has(w));
  return generic.length > 0 && generic.every((w) => found.has(w)) && (!town.length || town.some((w) => found.has(w)) || (inTown && town.some((w) => searched.has(w))));
}

/** A stop's "where" that says it is by the hotel ("near the hotel", "at our hotel"). */
export const BY_HOTEL = /^(?:near|at|by|next to|around)\s+(?:the|our|your)\s+hotel$/i;
interface District { name: string; lat: number; lng: number; /** A building, a station, a quarter: not a whole ward. */ fine: boolean }

/** The parts of a stop's "where", the town last ("Trastevere, Rome" → ["Trastevere", "Rome"]; "Sintra" → ["Sintra"]). */
export function whereParts(where: unknown): string[] {
  return String(where ?? "").split(/[,;·|/]/).map((s) => s.replace(/\s*\([^)]*\)/g, "").trim()).filter((s) => s.length >= 2 && s.length <= 60);
}

/** The words of a name for telling two saved places apart: every one counts ("North", "South", "II"). */
const nameWords = (s: string) => norm(s.split(",")[0]).split(" ").filter(Boolean);
/**
 * A stop's name is a saved place's: the same words, or one name is the start of the other ("Light Museum" for
 * "Light Museum: Tower Building…", the long title cut at its colon, bar or bracket), or one has all the other's
 * words and one more. A shared word is not enough: "Linden Chapel" isn't "Rose Chapel", "Lakeside accommodation"
 * isn't "Lakeside Chapel", "Hilltop Temple" isn't the "Hilltop Temple Mountain Ropeway", and a store in one town isn't
 * the one in another.
 */
export function sameSaved(a: string, b: string) {
  const A = nameWords(a), B = nameWords(b);
  const [s, l] = A.length <= B.length ? [A, B] : [B, A];
  if (!s.length) return false;
  if (s.length === l.length) return s.every((w, i) => w === l[i]) || (s.length > 1 && [...s].sort().join(" ") === [...l].sort().join(" "));
  if (s.length < 2) return false;
  if (l.length - s.length <= 1 && s.every((w) => l.includes(w))) return true;
  // The longer title's own first part: what stands before its ":", "|", " - " or bracket.
  const long = A.length <= B.length ? b : a;
  const head = nameWords(long.split(/\s*(?::|\||｜|\s[-–—]\s|\(|（)/)[0]);
  return head.length === s.length && s.every((w, i) => w === head[i]);
}

/** The towns a day happens in, in the order the day goes: where they wake up, the stops on the way, where they arrive. */
export function dayTowns(f: Frame, i: number, frames: Frame[], stays: ResolveInput["stays"]): Town[] {
  const out: Town[] = [];
  const add = (name: string, p?: { lat?: number; lng?: number; cc?: string } | null) => {
    if (!at(p) || out.some((t) => lc(short(t.name)) === lc(short(name)))) return;
    out.push({ name, lat: p.lat, lng: p.lng, cc: (p as { cc?: string }).cc });
  };
  const wake = i > 0 ? frames[i - 1].sleep : null;
  if (wake) add(stays[wake.idx].city, stays[wake.idx]);
  for (const l of f.legs) {
    add(stays[l.fromIdx].city, stays[l.fromIdx]);
    for (const s of l.stops) add(s.name, s);
    add(stays[l.toIdx].city, stays[l.toIdx]);
  }
  if (f.sleep) add(stays[f.sleep.idx].city, stays[f.sleep.idx]);
  return out;
}

const SETTLEMENT = /^(city|town|village|hamlet|suburb|quarter|neighbourhood|locality|administrative|municipality|borough|district|island|county|state|region)$/;
/** A part of a "where" that names a region, not a town ("Nagano Prefecture", "Tyrol region", "Nagano-ken"). */
const REGION_WORD = /\b(prefecture|province|region|county|state|canton|district of|oblast|department)\b|[-\s](ken|fu|gun)$/i;
const RAIL = /\b(train|rail|railway|shinkansen|metro|subway|tram|s-?bahn|u-?bahn)\b/i;
const BOAT = /\b(ferry|ferries|boat|catamaran|ship|hydrofoil|cruise)\b/i;

/**
 * Locates the stops of these days in place: lat/lng and `fixed` on the ones found for certain, lat/lng alone on rough
 * ones (a meal near a named spot). Whatever location the model wrote is dropped first. Returns where each stop is, by
 * `${date}#${index}`, and notes on what was renamed.
 */
export async function resolveDays(days: Day[], input: ResolveInput, located: Located = new Map()): Promise<{ located: Located; notes: string[] }> {
  const notes: string[] = [];
  const byDate = new Map(input.frames.map((f, i) => [f.date, i]));
  const savedExact = new Map(input.saved.map((p) => [lc(p.title), p]));
  // A saved place under a slightly different name ("Chamonix" for "Chamonix, France", a long title cut short): see sameSaved.
  const savedNamed = (name: string): Place | null => {
    const n = lc(name).trim();
    const exact = savedExact.get(n) || savedExact.get(lc(namedMeal(name)));
    if (exact) return exact;
    const hits = input.saved.filter((p) => sameSaved(name, p.title));
    return hits.length === 1 ? hits[0] : null;
  };
  const stayNamed = (name: string) => input.stays.find((s) => at(s) && (lc(s.city) === lc(name) || lc(short(s.city)) === lc(short(name)))) || null;
  const townCache = new Map<string, Town | null>();
  const districts = new Map<string, District | null>();
  const townLookup = async (name: string, refs: Town[]): Promise<Town | null> => {
    const key = lc(name);
    if (!townCache.has(key)) {
      const hit = await input.geo(name, input.countries || undefined, null, "town").catch(() => null);
      const ok = hit && (SETTLEMENT.test(hit.kind || "") || sameName(name, hit)) && (!refs.length || refs.some((t) => km(t, hit) <= DAY_REACH_KM));
      townCache.set(key, ok ? { name, lat: hit.lat, lng: hit.lng, cc: hit.cc, kind: hit.kind } : null);
    }
    return townCache.get(key) || null;
  };

  for (const d of days) {
    const fi = byDate.get(d.date);
    if (fi == null) continue;
    const f = input.frames[fi];
    const towns = dayTowns(f, fi, input.frames, input.stays);
    // Day trips planned from this stay are towns of the day too (Hvar on a Split day).
    const sleep = f.sleep ? input.stays[f.sleep.idx] : null;
    // (Where the frame found them; looked up here when it didn't.)
    const tripFrom = towns.length;
    if (f.kind === "full" && sleep) for (const t of sleep.dayTrips || []) {
      if (!t.place) continue;
      const known = f.tripSpots?.find((s) => lc(s.name) === lc(t.place));
      const town = known ? { name: known.name, lat: known.lat, lng: known.lng } : await townLookup(t.place, towns);
      if (town && !towns.some((x) => lc(short(x.name)) === lc(short(town.name)))) towns.push(town);
    }
    if (!towns.length) continue;
    // The towns the day itself names ("Zurich / Thun / Bern": a day trip asked for only in the notes), for the
    // stops that don't say where they are.
    for (const seg of String(d.city || "").split("/").map((s) => s.trim()).filter((s) => s && s.length <= 40)) {
      if (towns.some((t) => norm(short(t.name)) === norm(short(seg)))) continue;
      const t = await townLookup(seg, towns);
      if (t && /^(city|town|village|hamlet|suburb|administrative|municipality|island)$/i.test(t.kind || "") && !towns.some((o) => km(o, t) < 2)) towns.push({ ...t, name: seg });
    }
    const wake = fi > 0 && input.frames[fi - 1].sleep ? input.stays[input.frames[fi - 1].sleep!.idx] : f.legs[0] ? input.stays[f.legs[0].fromIdx] : sleep;
    const arrive = f.legs.length ? input.stays[f.legs[f.legs.length - 1].toIdx] : sleep;
    const pois = input.nearby.filter((n) => towns.some((t) => lc(short(t.name)) === lc(short(n.city)))).flatMap((n) => [...n.sights, ...n.food, ...(n.wished || [])]);
    const townWords = new Set(towns.flatMap((t) => words(short(t.name))));
    const poiNamed = (name: string, here: { lat: number; lng: number }) => {
      const n = norm(name), m = norm(namedMeal(name) || "");
      const hits = pois.filter((p) => { const pn = norm(p.name); return pn && (pn === n || pn === m || (pn.length >= 6 && pn.includes(" ") && ` ${n} `.includes(` ${pn} `))); });
      return hits.sort((a, b) => km(a, here) - km(b, here))[0] || null;
    };
    // The day trip the day is about, by its title ("Venice Day Trip"), when it names one.
    const titled = f.legs.length ? -1 : towns.findIndex((t, k) => k >= tripFrom && names(d.title || "", short(t.name)));
    let current = 0;
    /** The town the stop being looked up says it's in (its index among the day's towns), or -1. */
    let said = -1;
    /** The district the stop being looked up says it's in, when it was found. */
    let area: District | null = null;
    const districtOf = async (name: string, town: Town) => {
      const key = `${lc(name)}|${lc(town.name)}`;
      if (!districts.has(key)) {
        const cc = [...new Set([...(input.countries || "").split(",").filter(Boolean), lc(town.cc || "")].filter(Boolean))].join(",");
        const hit = norm(name) === norm(short(town.name)) ? null : await input.geo(`${name}, ${short(town.name)}`, cc || undefined, [town.lat, town.lng], "stop").catch(() => null);
        // (Fine: a building, a station, a quarter. A ward or borough is a part of town whose middle says little.)
        districts.set(key, hit && km(hit, town) < 40 ? { name, lat: hit.lat, lng: hit.lng, fine: !/^(administrative|city|town|borough|city_district|district|county|state|province|suburb|municipality)$/i.test(hit.kind || "") } : null);
      }
      return districts.get(key) || null;
    };
    const rideTowns = new Set<number>();
    let here: { lat: number; lng: number } = towns[0];
    // Whether "here" is only roughly known (a ride found as the whole island it goes to, a meal somewhere in town).
    let hereRough = false;
    const isTownName = (s: string) => towns.some((t) => lc(short(t.name)) === lc(short(s)) || lc(short(t.name)) === lc(s.replace(/^the\s+/i, "")));
    /** The town of the day a stop means by its name alone ("Sirmione", "Salzburg Old Town", "Zugspitze Summit"), or -1. */
    const townMeant = (s: string) => { const core = townCore(s); return core ? towns.findIndex((t) => norm(short(t.name)) === core) : -1; };
    const townSpot = (i: number): Spot => ({ lat: towns[i].lat, lng: towns[i].lng, how: "geocoded", name: short(towns[i].name), cc: towns[i].cc });
    /** Minutes a stop's own "transport" says the way there takes (0 when it doesn't say). */
    const wayMinutes = (x?: ItineraryItem) => {
      const m = /(\d+)\s*h(?:ours?|rs?)?(?:\s*(\d+)\s*min)?|(\d+)\s*min/i.exec(x?.transport || "");
      return m ? (m[3] ? Number(m[3]) : Number(m[1]) * 60 + Number(m[2] || 0)) : 0;
    };
    /** A town that isn't one of the day's (the model drives to "Ortisei", "Bad Ischl"): found by name within what the
     *  way there allows, it becomes a town of the day from here on. Null when the name is no town near enough. */
    const otherTown = async (s: string, here: { lat: number; lng: number }, x?: ItineraryItem): Promise<number> => {
      const core = townCore(s, true);
      if (!core || core.split(" ").length > 3 || core.split(" ").some((w) => GENERIC_WORDS.has(w))) return -1;
      const t = await townLookup(core, towns);
      const mins = wayMinutes(x), limit = mins ? mins * 1.3 + 10 : 150;
      if (!t || !/^(city|town|village|hamlet|suburb|administrative|municipality|island)$/i.test(t.kind || "") || km(t, here) > limit) return -1;
      const known = towns.findIndex((x) => km(x, t) < 2);
      if (known >= 0) return known;
      towns.push({ ...t, name: core.replace(/(^|\s)\p{L}/gu, (c) => c.toUpperCase()) });
      rideTowns.add(towns.length - 1);
      return towns.length - 1;
    };
    /** How far from the stop before a place can be, by how they get there: a walk of a few minutes isn't 30 km. */
    const reachOf = (x?: ItineraryItem) => {
      const t = x?.transport || "", m = /(\d+)\s*h(?:ours?|rs?)?(?:\s*(\d+)\s*min)?|(\d+)\s*min/i.exec(t);
      const mins = m ? (m[3] ? Number(m[3]) : Number(m[1]) * 60 + Number(m[2] || 0)) : 0;
      if (/\b(walk|walking|on foot|stroll)\b/i.test(t) && !/\b(drive|car|bus|tram|metro|train|ferry|taxi|line|jr|rail|railway|subway|shinkansen|express|monorail|s-?bahn|u-?bahn)\b/i.test(t)) return Math.max(2, (mins || 15) * 0.1);
      if (/\b(metro|tram|bus|subway|u-?bahn|s-?bahn|funicular|cable ?car|lift)\b/i.test(t) && mins && mins <= 45) return Math.max(8, mins * 1.2);
      if (/\b(taxi|drive|driving|car|uber)\b/i.test(t) && mins && mins <= 60) return Math.max(10, mins * 1.3 + 5);
      return Infinity;
    };
    /** A restaurant or café by its name: a village that shares the name ("Rukavac" for "Konoba Rukavac") isn't it. */
    const EATERY = /^(konoba|restaurant|ristorante|restoran|trattoria|osteria|gostilna|gasthaus|gasthof|caf[ée]|caffè|kavarna|kavana|bistro|pizzeria|wirtshaus|brasserie|taverna|tavern|bar|pub|vegetari\p{L}+|vegan\p{L}*)(?![\p{L}])/iu;
    const SETTLEMENT = /^(city|town|village|hamlet|suburb|locality|island|islet|administrative|municipality|county|state|neighbourhood|quarter|isolated_dwelling|farm|postcode|street|road)$/i;
    // The district the stop says it's in ("Alfama, Lisbon"): a place of the name found elsewhere in town (the
    // other branch of a shop, a temple of the same name) gives way to one found in the district.
    const inDistrict = async (part: string, far: Spot | null, eatery: boolean): Promise<Spot | null> => {
      if (!area || (far && km(far, area) <= DISTRICT_KM)) return far;
      const town = towns[current], cc = [...new Set([...(input.countries || "").split(",").filter(Boolean), lc(town.cc || "")].filter(Boolean))].join(",");
      for (const q of [`${part}, ${area.name}, ${short(town.name)}`, `${part}, ${area.name}`]) {
        const hit = await input.geo(q, cc || undefined, [area.lat, area.lng], "stop").catch(() => null);
        if (hit && km(hit, area) <= DISTRICT_KM && sameName(part, hit, townWords, true, new Set(words(short(town.name)))) && !(eatery && SETTLEMENT.test(hit.kind || ""))) return { lat: hit.lat, lng: hit.lng, how: "geocoded", name: hit.name || part, cc: hit.cc, kind: hit.kind };
      }
      return far;
    };
    const geocodeNear = async (name: string, here: { lat: number; lng: number }, reach = Infinity, eatery = EATERY.test(name)): Promise<Spot | null> => {
      if (!name || isTownName(name)) return null;
      // The town the day has got to first, then the others by distance; a name that carries one of the day's towns
      // ("Ljubljana Old Town") is looked up in that town only (Split has an old town too).
      // On a full day only the town they are in: the day trips' towns aren't on the way anywhere (a trattoria on the
      // day in Sirmione isn't looked for in Venice).
      const order = f.legs.length ? [towns[current], ...towns.filter((t) => t !== towns[current]).sort((a, b) => km(a, here) - km(b, here))].slice(0, 3) : [towns[current]];
      // A name looked up by itself may be any place of that name in the region ("Museo Civico" 25 km up the valley):
      // it has to be near, unless the way there is a ride or a drive.
      const bareLimit = Number.isFinite(reach) ? Math.max(10, reach) : 25;
      // A name that carries one of the day's towns ("Thun old town & the lake") is in that town, whichever
      // of its parts the map knows: not at an "Inland Sea" 20 km out.
      const anchor = towns.find((t) => short(t.name).length >= 4 && ` ${norm(name)} `.includes(` ${norm(short(t.name))} `));
      for (const part of nameParts(name)) {
        if (isTownName(part) || words(part).length === 0) continue;
        const named = towns.find((t) => lc(part).includes(lc(short(t.name))));
        // Around where they are, too, when that's away from the town's middle (Hvar town, not the island's centre).
        const spots = (named ? [named] : order).flatMap((t) => (!hereRough && km(here, t) > 3 && km(here, t) < 40 ? [t, { ...t, lat: here.lat, lng: here.lng }] : [t]));

        for (const town of spots) {
          const cc = [...new Set([...(input.countries || "").split(",").filter(Boolean), lc(town.cc || "")].filter(Boolean))].join(",");
          const tw = short(town.name);
          // "Dubrovnik City Walls": as written, then "City Walls, Dubrovnik" (how the page looks it up, and how the
          // geocoder knows it); "City Walls": with the town added.
          const bare = lc(part).includes(lc(tw)) ? part.replace(new RegExp(`\\b${tw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i"), "").replace(/\s{2,}/g, " ").replace(/^[\s,'-]+|[\s,'-]+$/g, "").trim() : "";
          // A name without the town is also looked up by itself around there: a mountain 15 km off, a castle in the
          // next district aren't "in" the town for the geocoder ("Rigi Kulm, Lucerne" finds nothing).
          const queries = lc(part).includes(lc(tw)) ? [part, ...(words(bare).length ? [`${bare}, ${tw}`] : [])] : [`${part}, ${tw}`, part];
          for (const q of queries) {
            const hit = await input.geo(q, cc || undefined, [town.lat, town.lng], "stop").catch(() => null);
            if (!hit || km(hit, town) >= TOWN_REACH_KM || !sameName(part, hit, townWords, km(hit, town) < 5, new Set(words(short(town.name))))) continue;
            if (q === part && !lc(part).includes(lc(tw)) && km(hit, town) > bareLimit && km(hit, here) > bareLimit) continue;
            if (eatery && SETTLEMENT.test(hit.kind || "")) continue;
            if (anchor && !named && km(hit, anchor) > EATERY_REACH_KM) continue;
            // Somewhere to eat is in the town they are in, not a branch of the name 50 km away (the nearest
            // "Burger Barn" the map knows, on a day in a town that has none).
            if (eatery && km(hit, town) > EATERY_REACH_KM && km(hit, here) > EATERY_REACH_KM) continue;
            // Farther than the walk from the stop before allows, and away from every town the day is still in or going
            // to: another place of the name (a church 30 km up the coast, a café back in the town they left this
            // morning); in such a town it stands, the walk being the model's error.
            // (A day trip's town counts only while they're in it: a walk from the fortress in Salzburg doesn't end
            // at an inn of that name near Hallstatt.)
            if (!named && !hereRough && km(hit, here) > reach && towns.every((t, k) => (k < current && !rideTowns.has(k)) || (k >= tripFrom && k !== current && !rideTowns.has(k)) || km(hit, t) > 5)) continue;
            // A name that carries the town, found much nearer to another town of the day: that town's place, not this
            // one's (the cathedral of Split for "Hvar Cathedral"). A name without a town may be anywhere the day goes.
            if (named && towns.some((t) => t.name !== town.name && km(hit, t) < km(hit, named) / 2)) continue;
            return inDistrict(part, { lat: hit.lat, lng: hit.lng, how: "geocoded", name: hit.name || part, cc: hit.cc, kind: hit.kind }, eatery);
          }
        }
        const local = await inDistrict(part, null, eatery);
        if (local) return local;
      }
      return null;
    };
    const stayOf = (s: typeof wake): Spot | null => (s && at(s) ? { lat: s.lat, lng: s.lng, how: "stay", name: s.hotel || short(s.city), cc: s.cc } : null);
    const findPlace = async (raw: string, here: { lat: number; lng: number }, mark?: ItineraryItem, reach = reachOf(mark)): Promise<Spot | null> => {
      // "Dubrovnik: Old Town Walls": the town is a prefix, not part of the name.
      const name = raw.replace(/^([^:]{2,40}):\s+/, (m, t) => (isTownName(t) ? "" : m));
      const p = savedNamed(name);
      // A saved place of that name far from everywhere the day goes (a "Chain Bridge" in another country's list) is
      // another place of the same name: looked up here instead.
      if (p && (!at(p) || towns.some((t) => km(t, p) <= TOWN_REACH_KM))) {
        if (mark) { if (lc(p.title) !== lc(name)) notes.push(`"${name}" is your saved "${p.title}".`); mark.fromList = true; }
        // Coordinates that were only looked up by the title (a list that has none) may be another place of the
        // name: in another town than the stop says it's in they don't count, and away from the district it names the
        // place found in that district wins.
        const elsewhere = at(p) && p.guessed && said >= 0 && km(p, towns[said]) > TOWN_REACH_KM;
        if (at(p) && !elsewhere) {
          const saved: Spot = { lat: p.lat, lng: p.lng, how: "saved", name: p.title };
          if (!p.guessed) return saved;
          // Looked-up coordinates that contradict the plan itself: "Walk, 5 min" from a stop whose place is
          // certain, yet kilometres away. The plan knows the two are next to each other (the shop in the tower's
          // mall); the lookup found another branch. Looked for by the stop before, else shown roughly there.
          // (Nothing of the name by the stop before, and the lookup found a place called exactly this: that is the
          // place, and the plan has it in the wrong part of town. It stays where it is, and the walk is what's wrong.)
          // ("The Lakeside Sculpture Park" found as "Lakeside Sculpture Park" is found exactly, too.)
          const bare = (s: string) => norm(s).replace(/^the /, "");
          const exact = !!p.foundAs && bare(p.foundAs) === bare(p.title);
          if (mark && !hereRough && Number.isFinite(reach) && reach <= 3 && km(p, here) > Math.max(3, reach * 2)) {
            const by = await geocodeNear(name, here, reach);
            return by && km(by, here) <= reach ? by : exact ? saved : { lat: here.lat, lng: here.lng, how: "near", name: p.title, rough: true, guess: true };
          }
          const local = await inDistrict(name, saved, false);
          if (local !== saved) return local;
          // Not found in the district either. A building or quarter it names, kilometres from the looked-up spot,
          // is still the better guess (a mall in the district the plan names, not a namesake across town); a whole ward isn't (its
          // middle is far from everything in it, and the model may have the ward wrong).
          // (Unless the lookup found the place under a shorter form of its own name, "City Aquarium" for "City
          // Aquarium Oceanworld": then it found the place, and the district the plan gives is what's wrong.)
          const tw = new Set(words(p.title)), fw = words(p.foundAs || "");
          const close = exact || (fw.length >= 2 && fw.every((w) => tw.has(w)));
          return area?.fine && !close && km(p, area) > 2 * DISTRICT_KM ? { lat: area.lat, lng: area.lng, how: "near", name: p.title, rough: true, guess: true } : saved;
        }
      }
      const poi = poiNamed(name, here);
      if (poi && !(!hereRough && km(poi, here) > reach && km(poi, towns[current]) > 10)) return { lat: poi.lat, lng: poi.lng, how: "poi", name: poi.name, hours: poi.hours, kind: poi.kind };
      const eatery = mark?.kind === "meal" || EATERY.test(name);
      const found = await geocodeNear(name, here, reach, eatery);
      if (found || eatery) return found;
      // The town itself, or a part of it no map names ("Sirmione", "Salzburg Old Town", "Zugspitze Summit"): its middle.
      const ti = townMeant(name);
      if (ti >= 0) return townSpot(ti);
      // A town the day wasn't known to go to ("Ortisei Old Town" by car from Bolzano).
      const oi = mark ? await otherTown(name, here, mark) : -1;
      return oi >= 0 ? townSpot(oi) : null;
    };

    // Which of the day's towns the plan has got to: on from the start when a stop's own transport is a long drive or
    // ride, or when a stop turns out to be in a later town; hotel stops and lookups go by it.
    const nearestTown = (p: { lat: number; lng: number }) => towns.reduce((b, t, i) => (km(t, p) < km(towns[b], p) ? i : b), 0);
    const inArrival = () => !!arrive && at(arrive) && km(towns[current], arrive) < 20;
    const movedOn = (x: ItineraryItem) => {
      const t = x.transport || "", m = /(\d+)\s*h(?:ours?|rs?)?(?:\s*(\d+)\s*min)?|(\d+)\s*min/i.exec(t);
      const mins = m ? (m[3] ? Number(m[3]) : Number(m[1]) * 60 + Number(m[2] || 0)) : 0;
      return mins >= 40 && /\b(drive|driving|car|train|bus|coach|ferry|boat|flight)\b/i.test(t);
    };
    for (let i = 0; i < d.items.length; i++) {
      const x = d.items[i], key = spotKey(d.date, i);
      located.delete(key);
      // (On a travel day the towns are in driving order; on a full day the day trips aren't, so the stops say where it goes.)
      if (f.legs.length && movedOn(x) && current < tripFrom - 1) { current++; here = towns[current]; }
      // A long drive on a full day, to a stop that doesn't say where: the town of the day the stated time fits (out to
      // the day trip that is 1 h 30 away, back to the stay in the evening), so the stop is looked up there.
      else if (!f.legs.length && towns.length > 1 && !isTransfer(x) && movedOn(x) && townMeant(x.place) < 0 && townMeant(mealSpot(x.place) || "") < 0) {
        const mins = wayMinutes(x);
        const est = (a: number, b: number) => {
          const trip = (i: number) => f.tripSpots?.find((s) => lc(s.name) === lc(towns[i].name))?.drive;
          const known = a === 0 ? trip(b) : b === 0 ? trip(a) : null;
          return known ? known.hours * 60 : km(towns[a], towns[b]) * 1.3 + 10;
        };
        const fit = towns.map((_, i) => ({ i, off: Math.abs(est(current, i) - mins) })).filter((c) => c.i !== current && c.off <= Math.max(20, mins * 0.4)).sort((p, q) => p.off - q.off)[0];
        if (fit) { current = fit.i; here = towns[current]; hereRough = true; }
        // (No time that fits, but the day is about a day trip and they're still at the stay: that's where it goes.)
        else if (titled >= 0 && current < tripFrom) { current = titled; here = towns[current]; hereRough = true; }
      }
      // Where the stop itself says it is ("Trastevere, Rome"; "Sintra" on a day they sleep in Lisbon): the day has got to
      // that town, known to the frame or not, and the stop is looked up there, around its district when it names one.
      area = null;
      const parts = isHotelStop(x) ? [] : whereParts(x.where);
      said = -1;
      // A town of the day named anywhere in it comes first ("Seedorf, Lakeside, Uri": Lakeside); otherwise the
      // last part that is a town and not its region or country ("Matsumoto, Nagano Prefecture": Matsumoto).
      let ki = -1;
      // (The most exact first: "Seedorf, Altdorf" is in Seedorf. Then a part that carries a town's name, "Mount Seedorf",
      // "Altdorf Station"; not a region's, "Nagano Prefecture" for a stop in Matsumoto.)
      for (let k = 0; k < parts.length && said < 0; k++) { said = towns.findIndex((t) => norm(short(t.name)) === norm(parts[k])); if (said >= 0) ki = k; }
      for (let k = 0; k < parts.length && said < 0; k++) {
        if (REGION_WORD.test(parts[k])) continue;
        said = towns.findIndex((t) => { const n = norm(short(t.name)); return n.length >= 4 && ` ${norm(parts[k])} `.includes(` ${n} `); });
        if (said >= 0) ki = k + 1; // (the part itself is the place in the town, so it may be the district)
      }
      // A town before another one ("Seedorf, Altdorf, Uri Canton"): the first is the one meant, the more exact
      // of the two, when it is a town in its own right near where the day goes.
      for (let k = 0; k < parts.length - 1 && said < 0; k++) {
        // (Not a ward: "Chuo-ku, Sapporo" is in Sapporo, and Fukuoka has a Chuo-ku too.)
        if (REGION_WORD.test(parts[k]) || /(-ku|-shi|-cho|-machi| ward| district| borough)$/i.test(parts[k])) continue;
        const t = await townLookup(parts[k], towns);
        if (!t || !/^(city|town|administrative|municipality)$/.test(t.kind || "") || !towns.some((o) => km(o, t) <= TOWN_REACH_KM)) continue;
        ki = k;
        said = towns.findIndex((o) => km(o, t) < 2);
        if (said < 0) { towns.push({ ...t, name: parts[k] }); said = towns.length - 1; rideTowns.add(said); }
      }
      for (let k = parts.length - 1; k >= 0 && said < 0; k--) {
        if (REGION_WORD.test(parts[k])) continue;
        let t = await townLookup(parts[k], towns);
        if (!t || /^(country|state|region|province|county)$/.test(t.kind || "")) continue;
        ki = k;
        // (A region the map files like a town, with the town itself before it: "Matsumoto, Nagano".)
        if (t.kind === "administrative" && k > 0 && !REGION_WORD.test(parts[k - 1])) {
          const inner = await townLookup(parts[k - 1], towns);
          if (inner && /^(city|town|village)$/.test(inner.kind || "") && km(inner, t) < 80) { t = inner; ki = k - 1; }
        }
        const found = t;
        said = towns.findIndex((o) => km(o, found) < 2);
        if (said < 0) { towns.push({ ...found, name: parts[ki] }); said = towns.length - 1; rideTowns.add(said); }
      }
      // The district: the most exact part before the town that the map knows ("Harbour Arcade, Alfama, Lisbon":
      // the building, else the ward), at most two looked up.
      if (said >= 0 && ki > 0) {
        // (Not the place's own name again: "The Model Shop Lisbon, Harbour Plaza 7F, Docklands, Lisbon". A district
        // whose name is merely part of the place's is still its district: "Alfama" for "Glass Studio … Alfama Arcade".)
        const ownName = (s: string) => norm(x.place).includes(norm(s)) && norm(s).length >= norm(x.place).length * 0.6;
        const before = parts.slice(0, ki).filter((s) => /\p{L}{3,}/u.test(s) && !/^\d+\s*f$/i.test(s) && !sameSaved(s, x.place) && !ownName(s) && !BY_HOTEL.test(s));
        for (const part of [...new Set([before[0], before.at(-1)])].filter((s): s is string => !!s)) { area = await districtOf(part, towns[said]); if (area) break; }
      }
      // "near the hotel, Lakeside": around the hotel itself, which the plan can't name any other way when the marker
      // stands on a road with a number (the planner is told to write exactly that; a model left to name the hotel's
      // part of town makes one up, and the stop lands in the middle of town).
      if (parts.some((s) => BY_HOTEL.test(s))) {
        const to = said >= 0 ? towns[said] : here;
        const st = [arrive, wake].filter((s): s is NonNullable<typeof s> & { lat: number; lng: number } => !!s && at(s)).sort((p, q) => km(p, to) - km(q, to))[0];
        if (st && (said < 0 || km(st, towns[said]) < 40)) { area = { name: "the hotel", lat: st.lat, lng: st.lng, fine: true }; if (said < 0) said = nearestTown(st); }
      }
      if (said >= 0) {
        current = said;
        const centre = area || towns[said];
        if (km(here, centre) > (area ? DISTRICT_KM : 30)) { here = centre; hereRough = true; }
      }
      const keep = (x.pinned || x.fixed) && at(x);
      // The model's own coordinates, when it gave some: never taken as the place, but a better guess than a town's
      // middle for a stop the map doesn't know, as long as they are where the stop says it is.
      const hint = !keep && at(x) ? { lat: x.lat, lng: x.lng } : null;
      if (!keep) { delete x.lat; delete x.lng; delete x.fixed; }
      let spot: Spot | null = null;
      if (keep) spot = { lat: x.lat!, lng: x.lng!, how: "fixed", name: x.place };
      else if (isTransfer(x)) {
        const dest = transferEnds(x.place)?.[1] || /\bto\s+([^,()]+?)\s*$/i.exec(x.place.replace(/\s*\([^)]*\)/g, ""))?.[1] || "";
        const stay = dest ? stayNamed(dest) : null;
        // A station named after one of the day's towns ("Venice Santa Lucia"): in that town, and so is what follows.
        const station = dest && !stay && isRide(x) ? towns.findIndex((t) => norm(dest).split(" ").length > 1 && ` ${norm(dest)} `.includes(` ${norm(short(t.name))} `)) : -1;
        if (stay) spot = stayOf(stay);
        else if (station >= 0) { current = station; here = towns[station]; hereRough = true; spot = (await geocodeNear(dest, here)) || townSpot(station); }
        else if (dest && /\b(hotel|accommodation|home)\b/i.test(dest) && GENERIC_DEST.test(dest.trim())) spot = stayOf(inArrival() ? arrive : wake);
        else if (dest && GENERIC_DEST.test(dest.trim())) spot = await geocodeNear(dest, here); // "Old Port": only around the town they're in
        else if (dest && townMeant(dest) >= 0) spot = townSpot(townMeant(dest)); // "→ Zugspitze Summit": the day trip's own place
        else if (dest) {
          const way = f.legs.flatMap((l) => l.stops).find((s) => at(s) && (names(dest, s.name) || names(s.name, dest)));
          const p = way ? null : savedNamed(dest);
          const town = way || (p && at(p) ? p : null) || (await townLookup(dest, towns));
          // A town of that name on the other side of the country ("Upper Lakes" in Hungary for a shuttle in Plitvice) isn't it.
          if (town && at(town) && towns.some((t) => km(t, town) <= RIDE_REACH_KM)) spot = { lat: town.lat, lng: town.lng, how: way || p ? "saved" : "geocoded", name: dest };

          // No town of that name within reach, on a ride that doesn't go far (the cable car up to "Seegrube"): a
          // place around where they are. (A shuttle bus "to Faraway" may go anywhere: left unknown.)
          else if (/\b(cable ?car|cableway|gondola|funicular|ropeway|chair ?lift|lift|cog|rack)\b/i.test(`${x.place} ${x.transport || ""}`)) spot = await geocodeNear(dest, here, 15);
          // A ride to somewhere that isn't one of the day's towns (the ferry to Hvar from Split): the day goes on
          // there, so the stops after it are looked up around it, not around the town the ride left.
          if (spot && isRide(x) && towns.every((t) => km(t, spot!) > 10)) { towns.push({ name: dest, lat: spot.lat, lng: spot.lng, cc: spot.cc }); current = towns.length - 1; rideTowns.add(current); }
        } else if (!GENERIC_DEST.test(x.place.replace(/\s*\([^)]*\)/g, "").trim())) {
          // "Split Riva Ferry Terminal": a place of its own; "Zugspitze" written as the way there: the day trip's place.
          spot = townMeant(x.place) >= 0 ? townSpot(townMeant(x.place)) : await geocodeNear(x.place, here);
        }
        // A train arrives at the town's station, not in the town's middle (nor at the hotel: that stays as it is).
        if (spot && spot.how === "geocoded" && dest && !stay && RAIL.test(`${x.place} ${x.transport || ""}`) && !/\bstation\b/i.test(dest)) {
          const st = await input.geo(`${dest} Station`, input.countries || undefined, [spot.lat, spot.lng], "stop").catch(() => null);
          if (st && km(st, spot) < 15 && /station|halt|stop|platform/i.test(st.kind || "")) spot = { lat: st.lat, lng: st.lng, how: "geocoded", name: `${dest} Station`, cc: st.cc };
        }
      } else if (isHotelStop(x) && !savedExact.has(lc(x.place))) {
        const checkIn = isCheckIn(x.place), out = isCheckOut(x.place) || /breakfast/i.test(x.place);
        spot = stayOf(checkIn || (inArrival() && !out) ? arrive : wake);
      } else if ((MEAL_WORD.test(x.place) || GENERIC_MEAL.test(x.place)) && !namedMeal(x.place)) {
        // "Lunch near the Great Market Hall": roughly at the hall; "Dinner in Zagreb", "Lunch": roughly in the town
        // they're in (so the day's timeline can be checked), not pinned.
        let nearWhat = mealSpot(x.place);
        // "Breakfast near the hotel", or a meal whose "where" is the hotel: there (never another hotel the map knows).
        const hotel = /^(?:the\s+|our\s+|your\s+)?hotel\b/i.test(nearWhat) || area?.name === "the hotel";
        const home = hotel ? (area?.name === "the hotel" ? area : stayOf(inArrival() ? arrive : wake)) : null;
        if (home) nearWhat = "";
        // "Dinner in Salzburg" after a day in Hallstatt is in Salzburg; "Lunch in Bad Ischl" in Bad Ischl.
        let ti = nearWhat ? townMeant(nearWhat) : -1;
        let s = nearWhat && ti < 0 ? await findPlace(nearWhat, here, undefined, reachOf(x)) : null;
        // (A "Burger Barn" 60 km away isn't the one the meal is near: then it is where they are.)
        if (s && km(s, here) > 25) { s = null; nearWhat = ""; }
        if (home) s = { lat: home.lat, lng: home.lng, how: "near", name: "the hotel" };
        if (nearWhat && ti < 0 && !s) ti = await otherTown(nearWhat, here, x);
        if (ti >= 0) { current = ti; if (km(here, towns[ti]) >= 30) here = towns[ti]; }
        const town = towns[current];
        // (A meal that names no town is where they are then: lunch after the castle on a day trip, not back where they sleep.)
        const stay = ti < 0 || km(here, town) < 30;
        spot = s ? { ...s, how: "near" } : town ? { lat: stay ? here.lat : town.lat, lng: stay ? here.lng : town.lng, how: "near", name: short(town.name), rough: true } : null;
      } else {
        spot = await findPlace(x.place, here, x);
        // "Lunch at Zugspitze Summit": no restaurant of that name, but they eat there: roughly at the place.
        if (!spot && x.kind === "meal") { const ti = townMeant(namedMeal(x.place) || x.place); if (ti >= 0) spot = { ...townSpot(ti), how: "near", rough: true }; }
      }
      // The first ride of a day that is about a day trip, to somewhere that isn't known to be elsewhere: it goes there
      // ("Mestre → Venezia S. Lucia" on the Venice day), and the stops after it are looked up there.
      if (isRide(x) && titled >= 0 && current < tripFrom && !(spot && km(spot, towns[0]) < 10)) {
        current = titled; here = towns[titled]; hereRough = true;
        if (!spot) spot = townSpot(titled);
      }
      // Not found, but it says where it is: roughly there (the district's or the town's middle), as a guess, so the
      // map shows it in the right town and the stops after it are looked up around it.
      if (!spot && said >= 0 && !isHotelStop(x)) {
        const c = area || towns[said], own = hint && km(hint, c) <= (area ? 2 * DISTRICT_KM : 12) ? hint : c;
        spot = { lat: own.lat, lng: own.lng, how: "near", name: x.place, cc: towns[said].cc, rough: true, guess: true };
      } else if (!spot && hint && !isHotelStop(x) && !isTransfer(x) && towns.some((t) => km(hint, t) <= 12)) spot = { lat: hint.lat, lng: hint.lng, how: "near", name: x.place, cc: towns[current].cc, rough: true, guess: true }; // (in any town of the day: up on the day trip's mountain)
      if (!spot) continue;
      located.set(key, spot);
      if (spot.hours) located.get(key)!.hours = spot.hours;
      x.lat = spot.lat; x.lng = spot.lng;
      if (spot.how === "near") delete x.fixed; else x.fixed = true;
      here = spot; hereRough = !!spot.rough || (isTransfer(x) && spot.how === "geocoded");
      const ni = nearestTown(spot);
      // On to a later town of the day; back only on a spot that's certain (the stay the ferry lands at, a saved or
      // listed place), not on a lookup that may have found the wrong town; always to and from a ride's town.
      if (km(towns[ni], spot) < 30 && (ni > current || spot.how !== "geocoded" || rideTowns.has(ni) || rideTowns.has(current) || ni >= tripFrom || current >= tripFrom)) current = ni;
    }
    // A ride found only as the whole place it goes to (the island of Hvar, its middle) lands where the day goes on:
    // the first stop after it that was found, when that is near.
    for (let i = 0; i < d.items.length; i++) {
      const x = d.items[i], s = located.get(spotKey(d.date, i));
      // (A boat: a train's station is where it is, however near the first sight.)
      if (!s || !isRide(x) || s.how !== "geocoded" || !BOAT.test(`${x.place} ${x.transport || ""}`)) continue;
      const next = d.items.slice(i + 1).map((y, j) => ({ y, s: located.get(spotKey(d.date, i + 1 + j)) })).find((o) => o.s && !isTransfer(o.y) && o.s.how !== "near");
      if (next && km(next.s!, s) < 25 && km(next.s!, s) > 0.5) { s.lat = next.s!.lat; s.lng = next.s!.lng; x.lat = s.lat; x.lng = s.lng; }
    }
  }
  return { located, notes };
}
