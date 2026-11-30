// The checked planner (Settings → Plan style → Planner → Checked, experimental). Works with every model.
//
// One go, then checked (the usual way; checkWritten): the model's usual planner writes the whole trip in one request,
// because a model that sees the whole trip plans it better than one fed an outline and a few days at a time (a small
// local model above all: it kept every request in one go and lost half of them in steps). Then, in code:
//   1. where every stop is (resolve.ts): found on the map by its name in the town and district the stop says it is in
//      ("Trastevere, Rome"), never taken from the model's coordinates; a stop the map doesn't know is shown roughly there
//   2. the checks that are certain whatever wrote the plan (validate.ts, CERTAIN_CHECKS): a place that isn't on the map
//      or is twice in the trip, a way that can't be done in the time the plan itself gives it, what the travelers
//      asked for (read into a checklist by one short request) or ruled out, a day without a meal
//   3. repairs as small as the problem: in code where that is certain (a repeat left out, a meal added), one stop at a
//      time where a place is made up or misplaced (the model is asked for that stop alone, and the map has to confirm
//      the answer); a must-see or request that is on no day is reported, never forced in by rewriting a day
// Nothing else of the plan is changed: no times shifted on estimates, no stops added.
//
// In steps (when one go fails: an answer cut off, a model that can't hold the trip), through askModel (ask.ts), which
// enforces the JSON schemas where the provider can:
//   0. model: before any planner runs (routes/itinerary.ts), their interests, wishes and notes are read into diets,
//             allergies and the kinds of place they asked for (trip/prefs.ts), so the place lists suit them and a wish
//             that no stop meets is sent back as a problem (validate.ts)
//   1. code:  the trip's frame (frames.ts): dates, travel/full days, where they sleep, routed drives through the stops
//             on the way, holidays where they actually are; research lines dated outside their stay are marked
//   2. model: their own requests as a checklist, then the outline: which day gets which places (short answers)
//   3. model: the days in detail, a few at a time, with a shared ledger of what earlier days already use. The model
//             names places, the town each is in, times and how to get there; no coordinates, no drives as stops.
//   4. code:  where every stop is (resolve.ts), the real time between stops that are far apart (routing service), then
//             the checks (validate.ts)
//   5. model: only the days with problems go back, with the problems; a rewrite is kept only if it's better
//   6. code:  assembly: the drives between towns written into the first stop there with the routed time, costs added
//             up, local currency, holidays and events filtered, must-sees left out reported
// The page's own fix round (closed places, repeats it finds) comes back here too (fixChecked), so one set of rules
// applies throughout. Re-planning a day, changes and revisions still go through the usual planner (routes/itinerary.ts).
import type { Day, HolidayOrEvent, ItineraryItem, Place, PlanChecks, RunResult } from "../../../shared/types";
import type { GeoHit } from "../../../shared/geo";
import { km } from "../../../shared/route";
import { DAY_SIZE, paceOf } from "../../../shared/planner";
import { errMsg } from "../../config";
import { geoCache, geocodeOne, geoKey, locateTown } from "../../geo/geocode";
import { reverseGeocode, stopsNear } from "../../geo/search";
import { railJourney, waitForRoute } from "../../geo/routing";
import { researchWith } from "../../research/research-model";
import { checkHours } from "../../trip/hours";
import { type Eatery, eateries, type NearbyPlace } from "../../trip/nearby";
import { eateriesAround, type OsmElement, pool } from "../../trip/overpass";
import { DIET_LABEL, NO_PREFS } from "../../trip/prefs";
import { askModel, TruncatedError } from "../ask";
import { parseCloudId } from "../cloud-models";
import { placesByStay, outlineProblems } from "../local-steps";
import { parseModelId, serverName } from "../local-models";
import { addMissingMustSees, normalizeItinerary, parseJsonLoose } from "../output";
import type { OnEvent, Trip } from "../types";
import { annotateResearch, buildFrames, type Frame, type LocateFn, localCurrency, placeDayTrips, placeWayStops, routeFrames, type RouteFn, travelLoad, TOO_LONG_HOURS } from "./frames";
import { asksPrompt, batchPrompt, outlinePrompt, repairPrompt, splitPrompt, swapPrompt } from "./prompts";
import { type JourneyIo, settleJourneys } from "./journey";
import { type GeoFn, type Located, resolveDays, type Spot, spotKey } from "./resolve";
import { ASKS_SCHEMA, SPLIT_SCHEMA, SWAP_SCHEMA, CHECKED_VERSION, daysSchema, dropNulls, KINDS, OUTLINE_SCHEMA, type SchemaOptions } from "./schema";
import { clock, doers, hm, isCheckIn, isDriveTransfer, isHotelStop, isMealStop, isRide, isTransfer, lc, mealSpot, minutes, namedMeal, norm, short, tidyProse, transferEnds } from "./text";
import { type Ask, askMissing, CERTAIN_CHECKS, type CheckContext, defaultMinutes, dropSameDayRepeats, dropStandIns, filterEvents, foldTransfers, isSubstantive, type Issue, mealsAtPlaces, names, orderByRoute, quickFixHours, quickFixMeals, score, shiftTimes, stayNotDrive, stripFrameDrives, tidyDays, unverifiedTimes, validatePlan, visits } from "./validate";

/** How far off the way (there and on, against going straight on) a restaurant may be before the meal is one eaten where they are. */
const MEAL_DETOUR_KM = 8;

/** Tunable limits (code-level settings of the checked planner). */
export const CHECKED_LIMITS = {
  /** Days written per request: local models get fewer (smaller prompts, less to keep in mind). */
  batchLocal: 2, batchCloud: 4,
  /** Rounds of sending broken days back, and days per repair request. */
  repairRounds: 2, repairBatch: 3,
  /** How long one answer may take. */
  timeoutMs: 15 * 60_000,
  /** Stops at least this far apart get their time between them from the routing service. */
  routeFromKm: 15,
};

interface OutlineDay { date: string; title: string; theme: string; places: string[] }
interface Outline {
  destination: string; summary: string; planningNotes: string; tips: string[]; days: OutlineDay[];
  essentials?: { town: string; places: string[] }[];
  unused: { place: string; reason: string }[]; events: { date: string; name: string; where: string; impact: string }[];
}
type Plans = Map<string, { title: string; theme: string; places: string[] }>;

const at = (p?: { lat?: number; lng?: number } | null): p is { lat: number; lng: number } => typeof p?.lat === "number" && typeof p?.lng === "number";
const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
const ROAD = new Set(["car", "bus", "bike", ""]);

/** Which model and how it's paid for, as the result names it. */
function engineOf(id: string): { engine: string; billing: RunResult["billing"]; local: boolean } {
  if (id.startsWith("local|")) { const { kind, base, model } = parseModelId(id); return { engine: `${model} (${serverName(kind, base)}, checked planner)`, billing: "local", local: true }; }
  if (id.startsWith("api|")) { const { provider, model } = parseCloudId(id); return { engine: `${model} via ${provider} API, checked planner`, billing: "api", local: false }; }
  return { engine: `${id && id !== "default" ? id : "Claude"} via Claude Code, checked planner`, billing: "plan", local: false };
}

/** A real road route, from the routing service (cached on disk). */
const roadRoute: RouteFn = async (a, b) => {
  if (!at(a) || !at(b)) return undefined;
  const r = await waitForRoute("car", [a.lat, a.lng], [b.lat, b.lng], 25000).catch(() => undefined);
  return r ? { hours: r.t / 3600, km: Math.round(r.d / 1000) } : r;
};

/** The timetable and the station names the journeys between stays are built from (journey.ts), with the real services. */
export const realJourney: Pick<JourneyIo, "rail" | "nameAt"> = {
  rail: (from, to, when) => railJourney(from, to, when),
  nameAt: async (lat, lng) => (await stopsNear(lat, lng, 0.5)).find((s) => s.kind === "station")?.name || "",
};

/** Lookups through the same disk cache the page uses (so what's found here is known to the map at once). */
export const geoCached: GeoFn = async (q, cc, near, kind) => {
  if (kind === "town") return locateTown(q, cc);
  const key = geoKey(q, cc, near, true);
  if (key in geoCache.data) { const v = geoCache.data[key]; return v && typeof v === "object" && "lat" in v ? (v as GeoHit) : null; }
  // A lookup that failed (the service refusing or down) says nothing about the place: asked once more, and never
  // kept as "not found" (which would hide the place from every later plan).
  let hit: GeoHit | null;
  try { hit = await geocodeOne(q, cc, near, true); }
  catch {
    await new Promise((r) => setTimeout(r, 2500));
    try { hit = await geocodeOne(q, cc, near, true); } catch { return null; }
  }
  geoCache.data[key] = hit; geoCache.save();
  return hit;
};

/** A day from a model's answer, coerced into the app's shape (strict schemas send nulls; small models stray). The
 *  model's coordinates (if it gave any anyway) are dropped: resolve.ts finds the stop by its name in the town it says. */
export function coerceDay(raw: any, written = false): Day | null {
  if (!raw || typeof raw !== "object" || !/^\d{4}-\d{2}-\d{2}$/.test(String(raw.date))) return null;
  const d = dropNulls(raw);
  const items: ItineraryItem[] = (Array.isArray(d.items) ? d.items : []).filter((x: any) => x && typeof x.place === "string" && x.place.trim()).map((x: any) => {
    const item: ItineraryItem = { ...x, time: String(x.time ?? "").trim(), place: String(x.place).trim(), description: tidyProse(String(x.description ?? "")) };
    if (!KINDS.includes(item.kind as any)) item.kind = "other";
    if (item.cost != null) item.cost = Number(item.cost);
    if (item.durationMinutes != null) item.durationMinutes = Number(item.durationMinutes);
    // (`written`: a day of a plan the usual planner wrote: its coordinates stay as a hint for stops the map doesn't
    // know, and its links stay.)
    if (!item.pinned && !item.fixed && !written) { delete item.lat; delete item.lng; }
    // (Where it says it is, "Trastevere, Rome", stays: the stop is looked up there.)
    if (typeof item.where === "string" && item.where.trim()) item.where = item.where.trim().slice(0, 120); else delete item.where;
    if (!written) delete (item as any).website;
    return item;
  });
  return { date: String(d.date), city: String(d.city ?? ""), title: String(d.title ?? d.city ?? ""), notes: d.notes ? tidyProse(String(d.notes), 450) || undefined : undefined, estimatedCost: written ? Number(d.estimatedCost) || 0 : 0, items };
}

/** The days of an answer, or null when it isn't one. */
function daysOf(text: string): Day[] | null {
  let o: any;
  try { o = parseJsonLoose(text); } catch { return null; }
  if (!o || !Array.isArray(o.days)) return null;
  return o.days.map(coerceDay).filter((d: Day | null): d is Day => !!d);
}

/**
 * A place of the outline by its name alone: small models add remarks in brackets ("Old Castle (Historic Site)",
 * "Alfama (Lunch & Shopping)", "… (MUST SEE)") and list what isn't a place ("Return to Lisbon", the hotel, the
 * airport). A saved place keeps its title as it is; "" for what isn't a place to visit.
 */
export function outlinePlace(raw: string, saved: Set<string> = new Set()) {
  const n = raw.trim();
  if (saved.has(lc(n))) return n;
  const name = n.replace(/\s*[(\[]\s*[a-z][^)\]]*[)\]]\s*$/, "").replace(/\s*[(\[][^)\]]*\b(?:must[- ]?see|historic|lunch|dinner|breakfast|walk|shopping|optional|otherwise|if |stop|check[- ]?in|check[- ]?out|booked|visit|views?|site|lesser|light|evening|morning|afternoon|anime|figures?|experience|on the way|day trip)\b[^)\]]*[)\]]\s*$/i, "").replace(/\s+[-–]\s+(?:lunch|dinner|walk|shopping|visit|must[- ]?see).*$/i, "").trim();
  if (!name || /^(return|back|travel|transfer|arrive|arrival|depart|departure|flight|fly|drive|check[- ]?(in|out))\b/i.test(name) || /^(the\s+)?(airport|station|airport\s*\/\s*station)$/i.test(name) || isHotelStop({ place: name })) return "";
  return name;
}

/** The checklist from a model's answer: entries with something to check them by, their dates within the trip. */
export function asksOf(raw: any, frames: Frame[]): Ask[] {
  const first = frames[0]?.date || "", last = frames.at(-1)?.date || "";
  const list = (v: unknown) => (Array.isArray(v) ? v.map((s) => String(s ?? "").trim()).filter((s) => s.length >= 3 && s.length <= 60) : []);
  return (Array.isArray(raw?.asks) ? raw.asks : []).map((a: any): Ask | null => {
    const what = String(a?.what ?? "").trim(), names = list(a?.names), words = names.length ? [] : list(a?.words);
    if (!what || (!names.length && !words.length)) return null;
    const m = /^(\d{4}-\d{2}-\d{2})(?:\s*\.\.\s*(\d{4}-\d{2}-\d{2}))?$/.exec(String(a?.when ?? "").trim());
    let from = m ? m[1] : "", to = m ? m[2] || m[1] : "";
    if (from && (from > to || to < first || from > last)) { from = ""; to = ""; }
    return { what: what.slice(0, 160), names: names.slice(0, 4), words: words.slice(0, 3), from, to };
  }).filter((a: Ask | null): a is Ask => !!a).slice(0, 12);
}

/** Groups of consecutive days to write together: the days of one stay, at most `size` at a time. */
export function batchFrames(frames: Frame[], size: number): Frame[][] {
  const out: Frame[][] = [];
  let cur: Frame[] = [], key = -2;
  for (const f of frames) {
    const k = f.sleep ? f.sleep.idx : key; // the last day goes with the stay it leaves
    if (cur.length && (cur.length >= size || k !== key)) { out.push(cur); cur = []; }
    cur.push(f); key = k;
  }
  if (cur.length) out.push(cur);
  return out;
}

const schemaOptions = (trip: Trip): SchemaOptions => ({
  splits: Object.values(trip.mustSeeWho || {}).some((n) => n < trip.travelers) || trip.stays.some((s) => (s.dayTrips || []).some((d) => d.people && d.people < trip.travelers)),
  named: !!trip.people?.length,
});

/** The stops of a day in the order each group does them (everyone's stops belong to every subgroup's timeline). */
function timelines(items: ItineraryItem[]): number[][] {
  const lines = new Map<string, number[]>();
  items.forEach((x, i) => { for (const g of x.who?.length || x.group ? [doers(x)] : [""]) lines.set(g, [...(lines.get(g) || []), i]); });
  const together = lines.get("") || [];
  for (const [g, idx] of lines) if (g) lines.set(g, [...idx, ...together].sort((a, b) => a - b));
  return [...lines.values()];
}

/** Minutes by road between stops that are far apart (by `${date}#${index}` of the stop reached), from the routing service. */
export async function travelNeeds(days: Day[], located: Located, route: RouteFn, into: Record<string, number> = {}, wakeOf: (date: string) => { lat: number; lng: number; name: string } | null = () => null) {
  for (const d of days) for (const line of timelines(d.items)) {
    // The last stop of the timeline whose place is known; before any, where they woke up.
    let anchor: { lat: number; lng: number; name: string } | null = wakeOf(d.date);
    for (const i of line) {
      const x = d.items[i], s = located.get(spotKey(d.date, i));
      if (!s || isDriveTransfer(x)) continue;
      if (anchor && !isRide(x) && !/\b(ferry|boat|catamaran|flight|plane|train|rail|shinkansen|express)\b/i.test(x.transport || "")) {
        if (km(anchor, s) >= CHECKED_LIMITS.routeFromKm) {
          const r = await route(anchor, { ...s, name: x.place });
          if (r) into[spotKey(d.date, i)] = r.hours * 60;
        }
      }
      anchor = { ...s, name: x.place };
    }
  }
  return into;
}

/** Where they wake up on a date: the stay slept at the night before, else the stay the day's first leg leaves. */
export function wakeStay(frames: Frame[], stays: Trip["stays"], date: string) {
  const i = frames.findIndex((f) => f.date === date);
  if (i < 0) return null;
  const idx = i > 0 && frames[i - 1].sleep ? frames[i - 1].sleep!.idx : frames[i].legs[0]?.fromIdx;
  const s = idx != null ? stays[idx] : null;
  return s && at(s) ? { lat: s.lat, lng: s.lng, name: short(s.city) } : null;
}

interface Setup { trip: Trip; places: Place[]; frames: Frame[]; route: RouteFn; geo: GeoFn }

/** The trip as the planner may change it: its own copy of the stays' day trips (one may move to a nearer stay). */
const ownStays = (trip: Trip): Trip["stays"] => trip.stays.map((s) => ({ ...s, dayTrips: s.dayTrips ? [...s.dayTrips] : s.dayTrips }));

/** The frame's road facts: each stop on the way on the leg it suits by road, each day trip found and planned from the
 *  stay it's nearest to, every leg routed through its stops. Returns notes on what moved. */
export async function prepareFrames(frames: Frame[], trip: Trip, route: RouteFn, geo: GeoFn) {
  const countries = [...new Set(trip.stays.map((s) => lc(s.cc || "")).filter(Boolean))].join(",") || undefined;
  const locate: LocateFn = async (name, near) => {
    const town = await geo(name, countries, null, "town").catch(() => null);
    if (town && km(town, near) <= 300) return town;
    return geo(name, countries, [near.lat, near.lng], "stop").catch(() => null);
  };
  const way = await placeWayStops(frames, trip, route);
  const trips = await placeDayTrips(frames, trip, route, locate);
  await routeFrames(frames, trip, route);
  for (const [i, where] of await hotelPlaces(trip, countries, geo)) for (const f of frames) if (f.sleep?.idx === i) f.sleep.where = where;
  return { notes: [...way, ...trips.notes], moves: trips.moves };
}

/** The saved places without the ones that are a stay (their home address picked on the map, a hotel): accommodation, not stops. */
export function withoutStays(trip: Pick<Trip, "stays">, places: Place[]) {
  return places.filter((p) => !trip.stays.some((s) => lc(short(s.city)) === lc(short(p.title)) || (at(s) && at(p) && !(Number(s.nights) > 0) && km(s, p) < 0.3)));
}

/** The context the checks run in: the frame, where every stop of these days is, and the routed time between far-apart stops. */
export async function contextFor({ trip, places, frames, route, geo }: Setup, days: Day[]): Promise<{ ctx: CheckContext; notes: string[] }> {
  const ctx: CheckContext = {
    frames, stays: trip.stays, mustSee: trip.mustSee || [], skip: trip.skip || [], saved: places, pace: paceOf(trip.pace), getAround: trip.getAround || "",
    dailyBudget: trip.budgetPer === "person" ? trip.dailyBudget * (Number(trip.travelers) || 1) : trip.dailyBudget,
    known: [...(trip.trains || []), trip.researchNotes || "", trip.notes || "", ...(trip.bookings || []).map((b) => `${b.name} ${b.from || ""} ${b.to || ""}`)].join("\n"),
    located: new Map(), hops: {}, wants: trip.prefs?.wants || [], wished: trip.nearby || [], dayStart: trip.dayStart || "", breakfast: trip.breakfast || "",
  };
  const notes = await refresh({ trip, places, frames, route, geo }, ctx, days);
  return { ctx, notes };
}

const countriesOf = (trip: Trip) => [...new Set(trip.stays.map((s) => lc(s.cc || "")).filter(Boolean))].join(",");

/** Locates these days' stops again (after a rewrite or a fold) and their routed hops; the other days' stay as they are. */
async function refresh({ trip, places, frames, route, geo }: Setup, ctx: CheckContext, days: Day[]) {
  const dates = new Set(days.map((d) => d.date));
  for (const k of [...ctx.located!.keys()]) if (dates.has(k.split("#")[0])) ctx.located!.delete(k);
  for (const k of Object.keys(ctx.hops!)) if (dates.has(k.split("#")[0])) delete ctx.hops![k];
  const { notes } = await resolveDays(days, { frames, stays: trip.stays, saved: places, nearby: trip.nearby || [], countries: countriesOf(trip), geo }, ctx.located!);
  await travelNeeds(days, ctx.located!, route, ctx.hops!, (date) => wakeStay(frames, trip.stays, date));
  return notes;
}

/** Puts a stop into a day at a position, with where it is: the stops after it (and their routed times) move one on. */
export function insertStop(d: Day, at: number, item: ItineraryItem, spot: Spot | undefined, located: Located, hops: Record<string, number> = {}) {
  for (let k = d.items.length - 1; k >= at; k--) {
    const from = spotKey(d.date, k), to = spotKey(d.date, k + 1), s = located.get(from), h = hops[from];
    located.delete(from); delete hops[from];
    if (s) located.set(to, s); else located.delete(to);
    if (typeof h === "number") hops[to] = h; else delete hops[to];
  }
  d.items.splice(at, 0, item);
  if (spot) located.set(spotKey(d.date, at), spot);
}

/**
 * The drives between towns, from the frame: written into the first stop in each town ("Drive from Vienna, 1 h 05 min
 * (80 km)", keeping the model's parking note), or, when nothing follows the last drive of the day (the drive home), a
 * transfer stop at the end. The day's "city" names the towns it goes through, for the page.
 */
export function finishDay(d: Day, f: Frame, trip: Trip, located: Located, hops: Record<string, number> = {}, more: { places?: Place[]; unused?: string[] } = {}): string[] {
  const notes: string[] = [];
  // The drives between the day's towns, as stops before the first stop in each town (written in at the end, so the
  // stops keep their numbers until then): the page shows the journey as a card with the stops on the way in between.
  const drives: { before: number; item: ItineraryItem; to: { lat: number; lng: number } }[] = [];
  const spot = (i: number) => located.get(spotKey(d.date, i));
  const stayPt = (i: number) => ({ name: trip.stays[i].city, lat: trip.stays[i].lat, lng: trip.stays[i].lng });
  const towns = f.legs.flatMap((l) => [short(l.from), ...l.stops.map((s) => short(s.name)), short(l.to)]);
  d.city = [...new Set(f.kind === "full" && f.sleep ? [short(f.sleep.city)] : towns.length ? towns : f.sleep ? [short(f.sleep.city)] : [])].join(" / ") || d.city;
  for (const leg of f.legs) {
    const road = ROAD.has(leg.mode);
    const pts = [stayPt(leg.fromIdx), ...leg.stops, stayPt(leg.toIdx)];
    const segs = leg.segments.length === pts.length - 1 ? leg.segments : [{ from: leg.from, to: leg.to, drive: leg.direct }];
    const segPts = leg.segments.length === pts.length - 1 ? pts : [pts[0], pts[pts.length - 1]];
    let cursor = 0;
    for (let s = 0; s < segs.length; s++) {
      const seg = segs[s], from = segPts[s], to = segPts[s + 1];
      if (!at(to)) continue;
      // The first stop in the next town: after the last stop known to be in the town they leave; a stop whose place
      // isn't known counts when its name names no earlier town of the day and it starts late enough for the drive.
      let leftAt = -1;
      // "In the town they leave": within 20 km of it, or less when the next point is nearer than that (two stops on the way close together).
      const reach = at(from) ? Math.min(20, km(from, to) / 2) : 20;
      if (at(from)) d.items.forEach((x, i) => { if (i >= cursor && spot(i) && km(spot(i)!, from) < reach && !isDriveTransfer(x) && !isRide(x)) { cursor = i + 1; leftAt = minutes(x.time) + (Number(x.durationMinutes) || defaultMinutes(x)); } });
      const earlier = segPts.slice(0, s + 1).map((p) => lc(short(p.name))).filter(Boolean);
      const soonEnough = (x: ItineraryItem) => leftAt < 0 || !seg.drive || Number.isNaN(minutes(x.time)) || minutes(x.time) >= leftAt + seg.drive.hours * 60 * 0.8;
      const fits = (x: ItineraryItem, i: number) => i >= cursor && !isRide(x) && !isDriveTransfer(x) && !doers(x);
      // Checking in is in the town they arrive at, wherever the lookup put it (or didn't).
      const known = d.items.findIndex((x, i) => fits(x, i) && ((spot(i) && km(spot(i)!, to) < reach) || (s === segs.length - 1 && isCheckIn(x.place))));
      const unknown = d.items.findIndex((x, i) => fits(x, i) && !spot(i) && !earlier.some((n) => lc(x.place).includes(n)) && soonEnough(x));
      const idx = known >= 0 && unknown >= 0 ? Math.min(known, unknown) : Math.max(known, unknown);
      const mode = road ? "Drive" : cap(leg.mode);
      const text = `${mode} from ${short(from.name)}${seg.drive ? `, ${hm(seg.drive.hours * 60)} (${seg.drive.km} km)` : ""}`;
      if (idx >= 0) {
        if (road) {
          const x = d.items[idx], own = (x.transport || "").trim();
          const park = /\bpark/i.test(own) ? own.slice(own.search(/\bpark/i)).replace(/^[^a-z]*/i, "") : "";
          x.transport = park ? `${text}; ${park}` : text;
          if (seg.drive && (leg.mode === "car" || leg.mode === "bike" || !leg.mode)) {
            const mins = Math.round(seg.drive.hours * 60), t = minutes(x.time);
            drives.push({ before: idx, to: { lat: to.lat, lng: to.lng }, item: {
              time: Number.isNaN(t) ? "" : clock(Math.max(0, t - mins)), durationMinutes: mins, place: `${short(from.name)} → ${short(to.name)} (${leg.mode === "bike" ? "bike" : "car"})`,
              kind: "transfer", description: `${hm(mins)}, ${seg.drive.km} km (routing service).`, transport: `${leg.mode === "bike" ? "Bike" : "Car"}, ${hm(mins)}`, lat: to.lat, lng: to.lng, fixed: true,
            } });
          }
        }
        cursor = idx + 1;
        continue;
      }
      // A must-see they wanted as a stop on this drive, which the day doesn't have (and the plan doesn't say why):
      // put in here, after the last stop in the town they leave, with the routed drive. Not when the frame says the
      // day is too long with all its stops: leaving one out is the honest answer then.
      const load = travelLoad(f);
      if (s < segs.length - 1 && road && (trip.mustSee || []).includes(to.name) && !d.items.some((x) => !isTransfer(x) && names(x.place, to.name))
        && !(more.unused || []).some((u) => names(u, to.name) || names(to.name, u)) && !(load && load.total > TOO_LONG_HOURS)) {
        const prev = d.items[cursor - 1];
        const left = prev && Number.isFinite(minutes(prev.time)) ? minutes(prev.time) + (Number(prev.durationMinutes) || defaultMinutes(prev)) : 8 * 60 + 30;
        const mins = seg.drive ? Math.round(seg.drive.hours * 60) : 60;
        const errand = /\b(airport|station|terminal|port|harbou?r)\b/i.test(to.name);
        const note = more.places?.find((p) => p.title === to.name)?.note;
        const stopItem: ItineraryItem = {
          time: clock(left + mins), durationMinutes: errand ? 30 : 60, place: short(to.name), kind: errand ? "other" : "sight", fromList: true,
          description: `${note ? `${note.trim().replace(/[.\s]*$/, ".")} ` : ""}A stop on the way you marked as a must-see: the plan had left it out, so it was put in here with the real drive. Adjust how long you stay.`,
          transport: text, lat: to.lat, lng: to.lng, fixed: true,
        };
        insertStop(d, cursor, stopItem, { lat: to.lat, lng: to.lng, how: "saved", name: to.name }, located, hops);
        if (seg.drive && (leg.mode === "car" || leg.mode === "bike" || !leg.mode)) {
          drives.push({ before: cursor, to: { lat: to.lat, lng: to.lng }, item: {
            time: clock(Math.max(0, left)), durationMinutes: mins, place: `${short(from.name)} → ${short(to.name)} (${leg.mode === "bike" ? "bike" : "car"})`,
            kind: "transfer", description: `${hm(mins)}, ${seg.drive.km} km (routing service).`, transport: `${leg.mode === "bike" ? "Bike" : "Car"}, ${hm(mins)}`, lat: to.lat, lng: to.lng, fixed: true,
          } });
        }
        notes.push(`${d.date}: added your must-see "${short(to.name)}" as a stop on the drive ${short(leg.from)} → ${short(leg.to)} (the day had left it out).`);
        cursor++;
        continue;
      }
      if (s === segs.length - 1 && road && !d.items.some((x, i) => i >= cursor && isDriveTransfer(x))) {
        const lastItem = d.items[d.items.length - 1];
        const start = lastItem && Number.isFinite(minutes(lastItem.time)) ? minutes(lastItem.time) + (Number(lastItem.durationMinutes) || defaultMinutes(lastItem)) : 9 * 60;
        const mins = seg.drive ? Math.round(seg.drive.hours * 60) : 60;
        d.items.push({ time: clock(start), durationMinutes: mins, place: `${short(from.name)} → ${short(to.name)} (car)`, kind: "transfer", description: seg.drive ? `${hm(mins)}, ${seg.drive.km} km (routing service).` : `${text}.`, transport: `Car, ${hm(mins)}`, lat: to.lat, lng: to.lng, fixed: true });
        located.set(spotKey(d.date, d.items.length - 1), { lat: to.lat, lng: to.lng, how: "stay", name: short(to.name) });
        notes.push(`${d.date}: added the drive ${short(from.name)} → ${short(to.name)} at the end of the day.`);
      }
    }
    if (!road && !d.items.some(isRide)) {
      const mins = leg.direct ? Math.round(leg.direct.hours * 60) : 60;
      const to = stayPt(leg.toIdx);
      const first = d.items.findIndex((x, i) => spot(i) && at(to) && km(spot(i)!, to) < 20);
      const before = first > 0 ? d.items[first - 1] : null;
      const start = before && Number.isFinite(minutes(before.time)) ? minutes(before.time) + (Number(before.durationMinutes) || defaultMinutes(before)) : 9 * 60;
      const ride: ItineraryItem = { time: clock(start), durationMinutes: mins, place: `${short(leg.from)} → ${short(leg.to)} (${leg.mode})`, kind: "transfer", description: `By ${leg.mode}; check the current timetable.`, transport: cap(leg.mode), ...(at(to) ? { lat: to.lat, lng: to.lng, fixed: true } : {}) };
      d.items.splice(first >= 0 ? first : d.items.length, 0, ride);
      notes.push(`${d.date}: added the ${leg.mode} ${short(leg.from)} → ${short(leg.to)}, which the day didn't spell out.`);
    }
  }
  if (drives.length) {
    // Where every stop is, by its new number.
    const old = d.items.map((_, i) => located.get(spotKey(d.date, i)));
    for (const k of [...located.keys()]) if (k.startsWith(`${d.date}#`)) located.delete(k);
    const spots: (Spot | undefined)[] = [...old];
    // (The routed minutes to each stop move with it.)
    const routed: (number | undefined)[] = d.items.map((_, i) => hops[spotKey(d.date, i)]);
    for (const k of Object.keys(hops)) if (k.startsWith(`${d.date}#`)) delete hops[k];
    for (const dr of drives.sort((a, b) => b.before - a.before)) {
      d.items.splice(dr.before, 0, dr.item);
      spots.splice(dr.before, 0, { lat: dr.to.lat, lng: dr.to.lng, how: "fixed", name: dr.item.place });
      routed.splice(dr.before, 0, undefined);
    }
    spots.forEach((s, i) => { if (s) located.set(spotKey(d.date, i), s); });
    routed.forEach((m, i) => { if (typeof m === "number") hops[spotKey(d.date, i)] = m; });
  }
  return notes;
}

/** Places to eat around a point (OpenStreetMap elements); null when it couldn't be asked. */
export type EatFn = (lat: number, lng: number) => Promise<OsmElement[] | null>;

/**
 * Hours of a full day in town that are still empty after the model was asked to fill them (a morning that starts at
 * noon, nothing between lunch and dinner): a well-known real place near where they are then goes in, from
 * OpenStreetMap's list for the stay: not used anywhere in the trip, open then when its hours are known, a walk away.
 * At most two a day, and none on a day out of town. The stop says it was added in code, so they can swap it.
 */
export function fillGaps(trip: Trip, ctx: CheckContext, days: Day[], only?: Set<string>): string[] {
  const notes: string[] = [];
  const startOfDay = Number.isNaN(minutes(trip.dayStart || "")) ? 9 * 60 + 30 : minutes(trip.dayStart!);
  for (const f of ctx.frames) {
    const d = days.find((x) => x.date === f.date);
    const stay = f.sleep ? trip.stays[f.sleep.idx] : null;
    if (!d || f.kind !== "full" || !stay || !at(stay) || (only && !only.has(f.date))) continue;
    // (Places one goes to and spends a while at: not a lake's middle, a peak, a fountain or a library.)
    const list = (trip.nearby || []).filter((n) => lc(n.city) === lc(stay.city)).flatMap((n) => n.sights)
      .filter((p) => p.known && /attraction|museum|castle|palace|church|cathedral|monastery|viewpoint|tower|bridge|garden|park|zoo|aquarium|gallery|monument|memorial|artwork|ruins|fort|gate|theatre|marketplace|bath|square|citadel|basilica|chapel|synagogue|mosque|temple/.test(p.kind));
    for (let round = 0; round < 2 && list.length; round++) {
      const issue = validatePlan(days, ctx, new Set([d.date])).find((x) => x.code === "late-start" || x.code === "idle-gap");
      if (!issue || issue.item == null) break;
      const next = d.items[issue.item], prev = issue.code === "idle-gap" ? d.items[issue.item - 1] : null;
      const from = prev ? minutes(prev.time) + (Number(prev.durationMinutes) || defaultMinutes(prev)) : startOfDay;
      const prevAt = prev ? ctx.located?.get(spotKey(d.date, issue.item - 1)) : null, nextAt = ctx.located?.get(spotKey(d.date, issue.item));
      // Out of town before or after (a day trip): what is around the stay is no use for that gap.
      if ((prevAt && km(prevAt, stay) >= 15) || (nextAt && km(nextAt, stay) >= 15)) break;
      const here = prevAt || stay;
      const used = days.flatMap((x) => x.items.map((y) => y.place));
      // (Not a place the trip already goes to under another name: "Mozarts Geburtshaus" is "Mozart's Birthplace".)
      const visited = [...(ctx.located?.values() || [])];
      const pick = list.find((p) => km(p, here) <= 2.5 && !used.some((u) => names(u, p.name) || names(p.name, u)) && !visited.some((v) => v.how !== "near" && km(v, p) < 0.15)
        && (!p.hours || !["closed", "closed-all-day", "closes-early", "opens-later"].includes(checkHours({ hours: p.hours, date: d.date, time: clock(from + 15), minutes: 45, lat: p.lat, lng: p.lng, cc: "" } as any).status)));
      if (!pick) break;
      const walk = Math.max(5, Math.round(km(pick, here) * 14 / 5) * 5);
      const room = minutes(next.time) - 10 - from - walk;
      if (room < 30) break;
      const usual = /museum|castle|palace|zoo|aquarium|gallery|theme/.test(pick.kind) ? 90 : /park|garden|viewpoint|church|cathedral|monument|memorial|bridge|square|fountain|tower|gate/.test(pick.kind) ? 45 : 60;
      const item: ItineraryItem = {
        time: clock(from + walk), durationMinutes: Math.min(usual, room), place: pick.name, kind: "sight",
        description: `${cap(pick.kind)}${pick.hours ? `; hours ${pick.hours}` : ""}. One of the well-known places near where you are then (OpenStreetMap), added in code because nothing was planned between ${clock(from)} and ${next.time}: swap it for something you'd rather do.`,
        transport: `Walk, ${walk} min`, lat: pick.lat, lng: pick.lng, fixed: true,
      };
      insertStop(d, issue.item, item, { lat: pick.lat, lng: pick.lng, how: "poi", name: pick.name, hours: pick.hours, kind: pick.kind }, ctx.located!, ctx.hops);
      notes.push(`${d.date}: added "${pick.name}" (${pick.kind}) at ${item.time}: nothing was planned between ${clock(from)} and ${next.time}.`);
    }
  }
  return notes;
}

/** What a country's own kitchen is filed as in OpenStreetMap's "cuisine" (besides "regional" and "local", which count anywhere). */
const HOME_CUISINE: Record<string, RegExp> = {
  AT: /austrian|tyrol|vienn|styrian/, DE: /german|bavarian|swabian|franconian|baden/, CH: /swiss|fondue|raclette/, LI: /swiss|liechtenstein/, IT: /italian|pizza|pasta|tyrol|venetian|tuscan|sicilian|ligurian/,
  FR: /french|crepe|savoyard|alsatian|provencal/, ES: /spanish|tapas|catalan|basque|paella/, PT: /portuguese/, GR: /greek/, HR: /croatian|dalmatian|istrian/, SI: /slovenian/, HU: /hungarian/,
  CZ: /czech|bohemian/, SK: /slovak/, PL: /polish/, NL: /dutch/, BE: /belgian|friture/, GB: /british|english|scottish|welsh|fish_and_chips/, IE: /irish/, DK: /danish/, SE: /swedish/, NO: /norwegian/,
  FI: /finnish/, TR: /turkish/, JP: /japanese|sushi|ramen|udon|soba|tempura|yakitori|izakaya|okonomiyaki|kaiseki|tonkatsu|yakiniku/, KR: /korean/, CN: /chinese/, TH: /thai/, VN: /vietnamese/, MX: /mexican/, US: /american|burger|bbq|barbecue/,
};
/** How good a pick a place to eat is for a planned meal, besides how near: the country's own cooking first, a chain or a counter last. */
const tableScore = (p: Eatery, cc: string) => p.score + (/regional|local|traditional/.test(p.cuisine || "") || HOME_CUISINE[cc.toUpperCase()]?.test(p.cuisine || "") ? 4 : 0) - (p.quick ? 6 : 0);

/** A meal the picker may name: lunch or dinner with no restaurant of its own, not at the hotel (near it is fine), not a picnic. */
const pickable = (x: ItineraryItem) => isMealStop(x) && !namedMeal(x.place) && /\b(lunch|dinner|supper)\b/i.test(x.place) && (!isHotelStop(x) || /\b(near|by|around|close to)\s+(the\s+|your\s+)?hotel\b/i.test(x.place)) && !/\b(picnic|packed|supermarket|self[- ]cater|on the (road|way|go)|at home|sister|friends?|family)\b/i.test(`${x.place} ${x.description || ""}`);

/**
 * "Lunch near the castle", "Dinner in town": a real restaurant near that spot instead, from OpenStreetMap (the lists
 * of the stays, else what is within a kilometre): one that suits their diets when one is tagged so, open then when
 * its hours are known, and not used on another day. OpenStreetMap has no ratings, so the stop says to check reviews.
 * A meal with no real place near stays as it was. Returns a note for the report.
 */
export async function nameMeals(trip: Trip, ctx: CheckContext, days: Day[], around: EatFn = eateriesAround, budgetMs = 180_000): Promise<string[]> {
  const prefs = trip.prefs || NO_PREFS;
  const targets = days.flatMap((d) => d.items.map((x, i) => ({ d, x, i, s: ctx.located?.get(spotKey(d.date, i)) })).filter(({ x, s }) => pickable(x) && !!s));
  if (!targets.length) return [];
  // (The stays' own lists mark what suits a diet in words: "vegetarian options".)
  const listed = (trip.nearby || []).flatMap((n) => n.food.map((p) => ({ ...p, score: 3, suits: prefs.diet.every((d) => p.extras.some((e) => e.includes(DIET_LABEL[d]))) })));
  const used = new Set(days.flatMap((d) => d.items.filter((x) => isMealStop(x) && namedMeal(x.place)).map((x) => norm(namedMeal(x.place)))));
  // Each spot's surroundings once (cached on disk), two at a time, as long as the time allows.
  const cell = (s: { lat: number; lng: number }) => `${(Math.round(s.lat * 200) / 200).toFixed(3)},${(Math.round(s.lng * 200) / 200).toFixed(3)}`;
  const found = new Map<string, OsmElement[] | null>();
  const deadline = Date.now() + budgetMs;
  await pool([...new Map(targets.map((t) => [cell(t.s!), t.s!])).entries()], 2, async ([key, s]) => {
    if (Date.now() > deadline) return;
    found.set(key, await Promise.race([around(s.lat, s.lng).catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), Math.max(1000, deadline - Date.now())))]));
  });
  let named = 0, listed1 = 0;
  const offered = new Set<string>();
  for (const { d, x, i, s } of targets) {
    const dinner = /\b(dinner|supper)\b/i.test(x.place);
    const all: Eatery[] = [...listed, ...eateries(found.get(cell(s!)) || [], prefs)];
    const cc = s!.cc || ctx.frames.find((f) => f.date === d.date)?.countries[0] || "";
    const open = (p: NearbyPlace) => !p.hours || !["closed", "closed-all-day", "closes-early"].includes(checkHours({ hours: p.hours, date: d.date, time: x.time, minutes: Number(x.durationMinutes) || 60, lat: p.lat, lng: p.lng, cc: "" } as any).status);
    const fits = (reach: number) => all.filter((p) => km(p, s!) <= reach && (dinner ? /restaurant|biergarten|pub/ : /restaurant|cafe|biergarten|pub/).test(p.kind) && !used.has(norm(p.name)) && open(p))
      .sort((a, b) => Number(b.suits) - Number(a.suits) || (tableScore(b, cc) - km(b, s!) * 4) - (tableScore(a, cc) - km(a, s!) * 4));
    const reach = s!.rough ? 1.2 : 0.7;
    // A diet that most kitchens can't simply cook around (vegan, gluten-free, halal, kosher) takes only a place
    // tagged for it, looked for a little farther out; with none, the meal stays as the model wrote it ("Dinner near
    // the station", with what to ask for) rather than becoming the grill house that happens to be nearest.
    const strict = prefs.diet.some((d) => d === "vegan" || d === "gluten_free" || d === "halal" || d === "kosher");
    const pick = strict ? [...fits(reach), ...fits(reach * 1.6), ...fits(reach * 3)].find((p) => p.suits) : fits(reach)[0] || fits(reach * 1.6)[0];
    if (!pick) {
      // None tagged for their diet: the meal keeps its name ("Lunch near the castle"), with the places that are
      // there to choose from, and the warning that none says it caters for them.
      // (Other places each evening of a stay, as far as there are some.)
      const all3 = [...new Map([...fits(reach), ...fits(reach * 1.6)].map((p) => [norm(p.name), p])).values()];
      const near = [...all3.filter((p) => !offered.has(norm(p.name))), ...all3.filter((p) => offered.has(norm(p.name)))].slice(0, 3);
      for (const p of near) offered.add(norm(p.name));
      if (strict && near.length && !/Places to eat (near|by)/.test(x.description || "")) {
        x.description = `${(x.description || "").trim()} Places to eat near here: ${near.map((p) => `${p.name} (${p.kind}, ${Math.max(50, Math.round(km(p, s!) * 20) * 50)} m)`).join(", ")}. From OpenStreetMap, where none of them is tagged as catering for their diet: ask before sitting down, and check reviews.`.trim();
        listed1++;
      }
      continue;
    }
    // (Two more that would do as well, to choose from on the spot.)
    const others = [...new Map([...fits(reach), ...fits(reach * 1.6)].filter((p) => p !== pick && norm(p.name) !== norm(pick.name) && (p.suits || !pick.suits)).map((p) => [norm(p.name), p])).values()].slice(0, 2);
    const where = mealSpot(x.place), far = Math.round(km(pick, s!) * 20) * 50;
    const what = [pick.kind, ...pick.extras].join(", ");
    const diet = prefs.diet.length && !pick.suits ? ` Not tagged as catering for their diet: ask before sitting down.` : "";
    x.description = `${(x.description || "").trim()} ${pick.name} (${what}) is ${far < 100 ? "right" : `about ${far} m`} ${where ? `from ${where}` : "from where they are then"}: picked from OpenStreetMap, which has no ratings, so check reviews first.${diet}${others.length ? ` Also near: ${others.map((p) => `${p.name} (${p.kind}, ${Math.max(50, Math.round(km(p, s!) * 20) * 50)} m)`).join(", ")}.` : ""}`.trim();
    x.place = pick.name; x.kind = "meal"; x.lat = pick.lat; x.lng = pick.lng; x.fixed = true;
    ctx.located!.set(spotKey(d.date, i), { lat: pick.lat, lng: pick.lng, how: "poi", name: pick.name, hours: pick.hours, kind: pick.kind });
    used.add(norm(pick.name));
    named++;
  }
  return [
    ...(named ? [`${named} of ${targets.length} meals without a restaurant got a real one near where they are then (OpenStreetMap; no ratings there, so check reviews).`] : []),
    ...(listed1 ? [`${listed1} meal${listed1 > 1 ? "s" : ""} without a restaurant list the places to eat near there (none tagged for their diet).`] : []),
  ];
}

/**
 * The outline's full days of one stay must differ: a place (or a day trip) assigned to several of them stays on the
 * first and is taken off the others, which are then written as days in the town itself. Returns notes.
 */
export function dedupeOutline(plans: Plans, frames: Frame[], trip: Trip) {
  const notes: string[] = [];
  const used = new Map<number, Set<string>>();
  for (const f of frames) {
    const p = plans.get(f.date);
    if (!p || f.kind !== "full" || !f.sleep) continue;
    const seen = used.get(f.sleep.idx) || new Set<string>();
    const keep = p.places.filter((x) => !seen.has(norm(x)));
    if (keep.length < p.places.length) {
      const gone = p.places.filter((x) => seen.has(norm(x)));
      notes.push(`${f.date}: ${gone.join(", ")} ${gone.length > 1 ? "were" : "was"} already on an earlier day of the stay; this day gets other places.`);
      p.places = keep;
      if (!keep.length) { p.title = `${short(trip.stays[f.sleep.idx].city)}: another day`; p.theme = `A different day in ${short(trip.stays[f.sleep.idx].city)} itself (or a different day trip): places not used on the other days, from the lists.`; }
    }
    for (const x of keep) seen.add(norm(x));
    used.set(f.sleep.idx, seen);
  }
  return notes;
}

interface Asker { (label: string, prompt: string, schema: { name: string; schema: object }, info: string): Promise<string> }

/**
 * Sends the broken days back, a few at a time, and keeps a rewrite only when it scores better (and keeps most of the
 * day and its must-sees). `extra` are problems from outside these checks (the page's), which a rewrite is trusted
 * to have addressed when it makes nothing else worse. Returns the issues still found.
 */
async function repairLoop(setup: Setup, ctx: CheckContext, days: Day[], ask: Asker, outlineText: string, stats: PlanChecks, onEvent: OnEvent, opts: { only?: Set<string>; extra?: Issue[]; rounds?: number } = {}) {
  const { trip, frames } = setup;
  const mustOn = (d: Day) => ctx.mustSee.filter((t) => visits(d, t)).length;
  const ledgerOf = (others: Day[]) => [...new Set(others.flatMap((d) => d.items.filter((x) => isSubstantive(x) || (isMealStop(x) && namedMeal(x.place))).map((x) => namedMeal(x.place) || x.place)))];
  let issues = validatePlan(days, ctx, opts.only);
  const rounds = opts.rounds ?? CHECKED_LIMITS.repairRounds;
  for (let round = 1; round <= rounds; round++) {
    const extra = round === 1 ? opts.extra || [] : [];
    const all = [...issues, ...extra];
    const broken = [...new Set(all.filter((x) => x.severity === "repair" && x.date && (!opts.only || opts.only.has(x.date))).map((x) => x.date!))].sort();
    if (!broken.length) break;
    stats.repairRounds = round;
    for (let i = 0; i < broken.length; i += CHECKED_LIMITS.repairBatch) {
      const these = broken.slice(i, i + CHECKED_LIMITS.repairBatch);
      onEvent({ type: "status", text: `Step 5: fixing ${these.join(", ")} (round ${round} of ${rounds})…` });
      const old = days.filter((d) => these.includes(d.date));
      const fr = frames.filter((f) => these.includes(f.date));
      const theirs = all.filter((x) => x.date && these.includes(x.date));
      let reply: Day[] | null = null;
      try {
        reply = daysOf(await ask(`Step 5: fix ${these.join(", ")}`, repairPrompt(trip, fr, old, theirs, ledgerOf(days.filter((d) => !these.includes(d.date))), outlineText), { name: "days", schema: daysSchema(schemaOptions(trip)) }, `${theirs.filter((x) => x.severity === "repair").length} problem(s) on ${these.length} day(s)`));
      } catch (e) {
        if (setup.trip && (e as any)?.name === "AbortError") throw e;
        if (e instanceof TruncatedError || /ran out of room/.test(errMsg(e))) stats.truncated++;
        else if (/Stopped/.test(errMsg(e))) throw e;
      }
      for (const date of these) {
        const cand = reply?.find((d) => d.date === date);
        if (!cand) continue;
        const before = days.find((d) => d.date === date)!;
        const tidied = tidyDays([cand], ctx).days[0];
        if (!tidied) continue;
        dropStandIns([tidied], { frames, stays: trip.stays, saved: setup.places });
        const only = new Set([date]);
        const now = score(validatePlan(days, ctx, only)) + 10 * extra.filter((x) => x.date === date).length;
        // The rewritten day's places and hops replace the old day's, in a trial context first.
        const trialLocated: Located = new Map([...ctx.located!].filter(([k]) => !k.startsWith(`${date}#`)));
        const trialHops = Object.fromEntries(Object.entries(ctx.hops!).filter(([k]) => !k.startsWith(`${date}#`)));
        await resolveDays([tidied], { frames, stays: trip.stays, saved: setup.places, nearby: trip.nearby || [], countries: countriesOf(trip), geo: setup.geo }, trialLocated);
        await travelNeeds([tidied], trialLocated, setup.route, trialHops, (date) => wakeStay(frames, trip.stays, date));
        shiftTimes([tidied], { ...ctx, located: trialLocated, hops: trialHops });
        const trial = days.map((d) => (d.date === date ? tidied : d));
        const next = score(validatePlan(trial, { ...ctx, located: trialLocated, hops: trialHops }, only));
        // A rewrite that empties the day passes the checks easily, so it also has to keep most of what the day held.
        // ...and may not come back with fewer sights than the day had, unless it had more than a day's worth (a fix
        // that drops a sight to pass a check leaves a thin day behind).
        const sights = (d: Day) => d.items.filter((x) => isSubstantive(x)).length;
        const holds = tidied.items.length >= Math.ceil(before.items.length * 0.6) && sights(tidied) >= Math.min(sights(before), DAY_SIZE[ctx.pace].full[1]);
        if (next < now && holds && mustOn(tidied) >= mustOn(before)) {
          days.splice(days.findIndex((d) => d.date === date), 1, tidied);
          ctx.located = trialLocated; ctx.hops = trialHops;
          stats.daysRepaired++;
        }
      }
    }
    issues = validatePlan(days, ctx, opts.only);
  }
  return issues;
}

/** The outline's list of what each stay's town is known for (at most five a town, real stays only). */
function essentialsOf(o: Outline, trip: Trip) {
  const towns = new Set(trip.stays.filter((s) => Number(s.nights) > 0).map((s) => lc(short(s.city))));
  return (o.essentials || []).filter((e) => e?.town && towns.has(lc(short(String(e.town))))).flatMap((e) => (Array.isArray(e.places) ? e.places : []).slice(0, 5).map((p) => ({ town: short(String(e.town)), place: String(p) }))).filter((e) => e.place.trim());
}

/**
 * "Check opening hours online" sends every stop it found something for, most of them open: the model reads what was
 * found once, in one short answer, and only the stops that are clearly closed at their planned time stay problems (so
 * days whose stops are all open aren't rewritten for nothing). When the answer can't be read, all stay, as before.
 */
export async function closedOnly(problems: { day: number; text: string }[], ask: Asker): Promise<{ kept: { day: number; text: string }[]; open: number }> {
  const online = problems.filter((p) => /found online:/.test(p.text));
  if (!online.length) return { kept: problems, open: 0 };
  const prompt = `Each line below is a stop of a trip plan with its planned time and weekday, and what a web search found about its opening hours. For each, say whether the place is closed at that time on that weekday.

${online.map((p, i) => `${i + 1}. ${p.text.replace(/\. If it's closed at that time[\s\S]*$/, ".")}`).join("\n")}

"closed": true only when what was found clearly says the place is closed at that time on that weekday (or all that day). When it is open then, when the text doesn't say, or when it is about a different place: false. "open": the hours it is open that day as "HH:MM-HH:MM" when the text gives them, else null.
JSON only: {"stops": [{"n": 1, "closed": false, "open": "09:00-18:00"}, ...]} with one entry per line, in order.`;
  const schema = { name: "hours", schema: { type: "object", additionalProperties: false, required: ["stops"], properties: { stops: { type: "array", items: { type: "object", additionalProperties: false, required: ["n", "closed", "open"], properties: { n: { type: "integer" }, closed: { type: "boolean" }, open: { type: ["string", "null"] } } } } } } };
  let verdicts: { n: number; closed: boolean; open?: string | null }[] | null = null;
  try {
    const o = parseJsonLoose(await ask("Reading the opening hours found online", prompt, schema, `${online.length} stop(s)`));
    if (o && Array.isArray(o.stops) && o.stops.length >= online.length) verdicts = o.stops;
  } catch (e) { if (/Stopped/.test(errMsg(e)) || (e as any)?.name === "AbortError") throw e; }
  if (!verdicts) return { kept: problems, open: 0 };
  const closed = new Map(online.map((p, i) => [p, verdicts!.find((v) => Number(v.n) === i + 1) ?? verdicts![i]]));
  const kept = problems.filter((p) => !closed.has(p) || closed.get(p)?.closed).map((p) => {
    const v = closed.get(p);
    return v ? { day: p.day, text: `${p.text.replace(/\. If it's closed at that time[\s\S]*$/, "")}. It is closed at that time${v.open ? ` (open ${v.open} that day)` : ""}: move it to when it's open (or swap it with another stop that day, or a similar place that's open), and keep everything else on the day as it is.` } : p;
  });
  return { kept, open: online.length - kept.filter((p) => /found online:/.test(p.text)).length };
}

/** Shared by planning and fixing: a sight still repeated after the repairs goes when its day keeps enough; drives the
 *  model wrote as stops are folded into the next stop; departure times without a source are marked. */
async function settle(setup: Setup, ctx: CheckContext, days: Day[], issues: Issue[], stats: PlanChecks, opts: { fold?: boolean } = {}) {
  const size = DAY_SIZE[ctx.pace];
  let changed = new Set<string>();
  // A rewrite may have brought a restaurant back twice in a day, a place twice in a day, or a lunch at dinner time.
  const meals = [...dropSameDayRepeats(days), ...quickFixMeals(days)];
  if (meals.length) { stats.fixedInCode.push(...meals); for (const n of meals) changed.add(n.slice(0, 10)); }
  // A restaurant still on two days after the repairs: the later visit becomes a meal near it (for them to pick a
  // place, or not); a full day still without lunch or dinner gets one near where they are then.
  for (const x of issues.filter((i) => i.code === "duplicate-restaurant" && i.date && i.item != null)) {
    const d = days.find((y) => y.date === x.date)!, stop = d.items[x.item!];
    if (!stop || !namedMeal(stop.place)) continue;
    const t = minutes(stop.time), word = t >= 16 * 60 ? "Dinner" : t >= 11 * 60 ? "Lunch" : t < 10 * 60 + 30 ? "Breakfast" : "Coffee";
    // (The same café for breakfast every morning of a stay is how people travel, not a repeat.)
    if (word === "Breakfast") continue;
    const was = stop.place; stop.place = `${word} near ${namedMeal(stop.place)}`; stop.kind = "meal";
    stats.fixedInCode.push(`${x.date}: "${was}" was already the restaurant on another day; made it "${stop.place}".`);
    changed.add(d.date);
  }
  for (const x of issues.filter((i) => i.code === "closed-then" && i.date && i.item != null)) {
    const d = days.find((y) => y.date === x.date)!, stop = d.items[x.item!];
    if (!stop || !isMealStop(stop) || !namedMeal(stop.place)) continue;
    const t = minutes(stop.time), word = t >= 16 * 60 ? "Dinner" : t >= 11 * 60 ? "Lunch" : "Coffee";
    const f = ctx.frames.find((fr) => fr.date === d.date), town = short(ctx.stays[f?.sleep?.idx ?? 0]?.city || "town");
    const before = d.items.slice(0, x.item!).reverse().find((y) => isSubstantive(y));
    const was = stop.place;
    // (Dinner is back where they sleep; lunch is near what they see before it.)
    stop.place = word === "Lunch" && before ? `Lunch near ${before.place}` : `${word} in ${town}`;
    if (word === "Dinner") stop.where = `near the hotel, ${town}`;
    stop.kind = "meal"; delete stop.lat; delete stop.lng; delete stop.fixed;
    stats.fixedInCode.push(`${x.date}: "${was}" is closed at ${stop.time}; made it "${stop.place}" (a place that is open then is picked instead).`);
    changed.add(d.date);
  }
  for (const x of issues.filter((i) => i.code === "meal-missing" && i.date)) {
    const d = days.find((y) => y.date === x.date)!;
    const lunch = /No lunch/.test(x.message), want = lunch ? 12 * 60 + 30 : 18 * 60 + 45;
    // After the last stop that starts before then (or the last stop of the day), near it.
    const before = d.items.map((y, i) => [y, i] as const).filter(([y]) => !isTransfer(y) && minutes(y.time) <= want).at(-1);
    const after = before ? d.items[before[1] + 1] : undefined;
    const t = before ? Math.max(want, minutes(before[0].time) + (Number(before[0].durationMinutes) || defaultMinutes(before[0]))) : want;
    // (No room before the next stop: lunch goes in anyway and the times after it are shifted; a dinner then, or a
    // day already running late, is left for the notes.)
    const lastEnd = Math.max(...d.items.map((y) => minutes(y.time) + (Number(y.durationMinutes) || defaultMinutes(y))).filter((n) => !Number.isNaN(n)), 0);
    if (after && minutes(after.time) < t + 45 && minutes(after.time) > want - 60 && (!lunch || lastEnd > 20 * 60 + 30)) continue;
    const inTown = `in ${short(ctx.stays[ctx.frames.find((f) => f.date === d.date)?.sleep?.idx ?? 0]?.city || "town")}`;
    // (After a meal with no place of its own, "Coffee in Hallstatt": where that one is, not "near Coffee in Hallstatt".)
    const generic = before && isMealStop(before[0]) && !namedMeal(before[0].place);
    const near = !before || isHotelStop(before[0]) ? inTown : generic ? (mealSpot(before[0].place) ? `near ${mealSpot(before[0].place)}` : inTown) : `near ${namedMeal(before[0].place) || before[0].place}`;
    const meal: ItineraryItem = { time: clock(t), place: `${lunch ? "Lunch" : "Dinner"} ${near}`, kind: "meal", description: "", durationMinutes: lunch ? 60 : 90, transport: "Walk, 5 min" };
    // A day that ends with the ride back (a day trip by train): dinner is where they sleep, after the ride.
    const lastStop = d.items.at(-1);
    if (!lunch && lastStop && isTransfer(lastStop) && !Number.isNaN(minutes(lastStop.time))) {
      meal.time = clock(Math.max(want, minutes(lastStop.time) + (Number(lastStop.durationMinutes) || 120)));
      meal.place = `Dinner ${inTown}`;
      d.items.push(meal);
    } else d.items.splice(before ? before[1] + 1 : d.items.length, 0, meal);
    stats.fixedInCode.push(`${x.date}: added "${meal.place}" at ${meal.time} (the day had no ${lunch ? "lunch" : "dinner"}).`);
    changed.add(d.date);
  }
  // A place still on two days after the repairs: the later copy goes when the day keeps enough (a thin day is
  // better than the same place twice).
  for (const x of issues.filter((i) => i.code === "duplicate-place" && i.date && i.item != null).sort((a, b) => b.item! - a.item!)) {
    const d = days.find((y) => y.date === x.date)!;
    const frame = ctx.frames.find((f) => f.date === x.date)!;
    if (!d.items[x.item!]) continue;
    const left = d.items.filter((y, k) => k !== x.item && isSubstantive(y)).length;
    if (frame.kind === "travel" || left >= size.full[0] - 1) {
      const gone = d.items[x.item!];
      stats.fixedInCode.push(`${x.date}: left out "${gone.place}", already planned on another day.`);
      d.items.splice(x.item!, 1);
      // The ride that brought them there and the one back go with it (the ferry to Lokrum without Lokrum).
      const after = d.items[x.item!], before = d.items[x.item! - 1];
      if (after && isRide(after) && names(transferEnds(after.place)?.[0] || "", gone.place)) d.items.splice(x.item!, 1);
      if (before && isRide(before) && names(transferEnds(before.place)?.[1] || "", gone.place)) d.items.splice(x.item! - 1, 1);
      changed.add(d.date);
    }
  }
  // (Not in a plan the usual planner wrote: its drives between towns are stops of their own, which the page shows as the journey.)
  const folded = opts.fold === false ? [] : foldTransfers(days);
  if (folded.length) {
    stats.fixedInCode.push(`Folded ${folded.length} drive${folded.length > 1 ? "s" : ""} or walk${folded.length > 1 ? "s" : ""} written as stops into the stop${folded.length > 1 ? "s" : ""} they lead to.`);
    for (const n of folded) changed.add(n.slice(0, 10));
  }
  for (const d of days) for (const x of d.items) {
    if (unverifiedTimes(x, ctx.known).length && !/not verified/i.test(x.description)) {
      x.description = `${x.description} (Departure times not verified: check the current timetable.)`.trim();
      stats.fixedInCode.push(`${d.date} "${x.place}": marked its departure times as not verified.`);
    }
  }
  if (changed.size) await refresh(setup, ctx, days.filter((d) => changed.has(d.date)));
}

/**
 * One stop at a time: a sight the map doesn't know (made up, or under a name no map has), or one that isn't where the
 * day is (the way to it can't be done in the time given, and it is far from the stops around it). The model is asked
 * for a replacement for that stop alone; it is taken when the map finds it near the stops around it and the trip
 * doesn't have it yet. Otherwise the stop goes when the day keeps enough, or stays and is reported. The rest of the
 * day is never touched. Returns notes.
 */
async function swapStops(setup: Setup, ctx: CheckContext, days: Day[], ask: Asker, onEvent: OnEvent, limit = 8): Promise<string[]> {
  const notes: string[] = [];
  const tried = new Set<string>();
  for (let n = 0; n < limit; n++) {
    const issue = validatePlan(days, ctx).find((x) => (x.code === "not-found" || x.code === "impossible-way") && x.date && x.item != null && !tried.has(`${x.date}|${days.find((d) => d.date === x.date)?.items[x.item!]?.place}`));
    if (!issue) break;
    const d = days.find((y) => y.date === issue.date)!, i = issue.item!, old = d.items[i];
    tried.add(`${d.date}|${old.place}`);
    const spot = (k: number) => ctx.located?.get(spotKey(d.date, k));
    // Around it: the nearest stops before and after whose places are certain.
    // (Not a meal: a dinner planned next to a stroll that is across the mountain doesn't make the stroll belong there.)
    const anchor = (k: number) => !!spot(k) && spot(k)!.how !== "near" && !isMealStop(d.items[k]);
    const before = d.items.map((_, k) => k).filter((k) => k < i && anchor(k)).at(-1), after = d.items.map((_, k) => k).find((k) => k > i && anchor(k));
    const around = [before, after].filter((k): k is number => k != null).map((k) => spot(k)!);
    if (issue.code === "impossible-way") {
      // Only when the stop itself is the one out of place: far from what is before it and from what is after it. A
      // way that is merely given too little time is the model's wording, and is left as a note.
      const s = spot(i);
      // (A saved place whose own pin is certain is out of place just the same: the plan put a pagoda that stands
      // 60 km away on a day in town, as a five-minute walk. A must-see stays, and is reported.)
      if (!s || !around.length || around.some((a) => km(a, s) < 12) || ctx.mustSee.some((m) => lc(m) === lc(old.place))) continue;
    }
    onEvent({ type: "status", text: `Checking the plan: "${old.place}" on ${d.date.slice(5)} ${issue.code === "not-found" ? "isn't on the map" : "isn't where the day is"}; asking for one that is…` });
    const used = days.flatMap((y) => y.items.filter((x) => isSubstantive(x) || (isMealStop(x) && namedMeal(x.place))).map((x) => namedMeal(x.place) || x.place));
    let got: any = null;
    // (A name the map doesn't know may be a real place under another name: asked for that first.)
    const problem = issue.code === "not-found"
      ? `"${old.place}" wasn't found on the map under that name. If it is a real place, "replace" it with the same place under the name a map shows it by (its official or local name, without remarks). Only if it doesn't exist, or you aren't sure it does, replace it with another real place near the stops around it.`
      : issue.message;
    try { got = dropNulls(parseJsonLoose(await ask(`One stop: ${old.place} (${d.date})`, swapPrompt(setup.trip, setup.frames.find((f) => f.date === d.date)!, d, i, problem, used.filter((u) => u !== old.place)), { name: "swap", schema: SWAP_SCHEMA }, "a replacement for one stop"))); }
    catch (e) { if (/Stopped/.test(errMsg(e)) || (e as any)?.name === "AbortError") throw e; }
    const backup = structuredClone(old);
    const place = String(got?.place ?? "").trim();
    let taken = false;
    if (got?.action === "replace" && place && !used.some((u) => names(u, place) && names(place, u))) {
      d.items[i] = { ...old, place, where: String(got.where ?? old.where ?? "").trim() || undefined, description: tidyProse(String(got.description ?? "")), transport: String(got.transport ?? old.transport ?? "").trim() || undefined, ...(got.cost != null ? { cost: Number(got.cost) } : { cost: undefined }), fromList: undefined, website: undefined, mustSee: undefined };
      delete d.items[i].lat; delete d.items[i].lng; delete d.items[i].fixed;
      await refresh(setup, ctx, [d]);
      const s = spot(i);
      // Taken when the map knows it, near the stops around it, and nothing new is wrong with it.
      taken = !!s && !s.guess && !/^(city|town|village|hamlet|suburb|quarter|neighbourhood|borough|district|administrative|locality)$/i.test(s.kind || "") && !/,/.test(place) && (!around.length || around.some((a) => km(a, s) < 12)) && !validatePlan(days, ctx).some((x) => x.date === d.date && x.item === i && CERTAIN_CHECKS.has(x.code));
      if (taken) notes.push(`${d.date}: "${backup.place}" ${issue.code === "not-found" ? "isn't on the map" : "isn't where the day is"}; "${place}" instead.`);
    }
    if (!taken) {
      // Left out when the day keeps enough to do, or when it is somewhere else altogether; else it stays, reported.
      const left = d.items.filter((y, k) => k !== i && isSubstantive(y)).length;
      // (A place the map doesn't know stays, shown roughly where it should be: it may well be real.)
      if (issue.code === "impossible-way" && left >= 1) {
        d.items.splice(i, 1);
        notes.push(`${d.date}: left out "${backup.place}" (it isn't where the day is, and no replacement near was found).`);
      } else d.items[i] = backup;
      await refresh(setup, ctx, [d]);
    }
  }
  return notes;
}

/**
 * Where each hotel is, in words the model can plan with, when that's away from the middle of its town (a marker set
 * by hand up by the lake, 9 km from the station): how far and which way, and the known place it is next to. By the
 * stay's index.
 */
async function hotelPlaces(trip: Trip, countries: string | undefined, geo: GeoFn, named = false, places: Place[] = []): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  for (const [i, s] of trip.stays.entries()) {
    if (!at(s) || !s.city) continue;
    const centre = await geo(short(s.city), countries, null, "town").catch(() => null);
    const far = centre ? km(s, centre) : 0;
    if (!centre || far < 2 || far > 60) continue;
    const ns = s.lat - centre.lat, ew = (s.lng - centre.lng) * Math.cos(s.lat * Math.PI / 180);
    const dir = [Math.abs(ns) > Math.abs(ew) / 2 ? (ns > 0 ? "north" : "south") : "", Math.abs(ew) > Math.abs(ns) / 2 ? (ew > 0 ? "east" : "west") : ""].filter(Boolean).join("-");
    const mark = (trip.nearby || []).filter((n) => lc(n.city) === lc(s.city)).flatMap((n) => n.sights).filter((p) => km(p, s) <= 1.2).sort((a, b) => Number(!!b.known) - Number(!!a.known) || km(a, s) - km(b, s))[0];
    // (With the real map only: the part of town the marker is in, "Seedorf", says more to a model than a compass point.)
    const area = named && geo === geoCached ? (await reverseGeocode(s.lat, s.lng).catch(() => null))?.options.find((o) => o.level === "area")?.name || "" : "";
    // What it is next to, by name: a compass point means nothing to a model ("8 km south-west of the middle of town"
    // was read as the town's main station), a bus stop, a pier or a place they saved does ("by the Seedorf bus
    // stop and Seedorf Pier, 600 m from the lake chapel").
    const stops = named && geo === geoCached ? await stopsNear(s.lat, s.lng, 0.5).catch(() => []) : [];
    const by = (["station", "pier", "bus stop"] as const).map((k) => stops.find((x) => x.kind === k)).filter((x): x is NonNullable<typeof x> => !!x).slice(0, 2)
      .map((x) => (new RegExp(`\\b(${x.kind === "pier" ? "port|pier|terminal|harbou?r" : x.kind === "station" ? "station" : "bus"})\\b`, "i").test(x.name) ? x.name : `the ${x.name} ${x.kind}`));
    const own = named ? places.flatMap((p) => (at(p) ? [{ title: p.title, far: km({ lat: p.lat, lng: p.lng }, s) }] : [])).filter((p) => p.far <= 1.5 && p.far > 0.05 && lc(short(p.title)) !== lc(short(s.city))).sort((a, b) => a.far - b.far)[0] : undefined;
    const walk = own ? `${own.far < 1 ? `${Math.max(100, Math.round(own.far * 10) * 100)} m` : `${own.far.toFixed(1)} km`} from ${own.title}` : "";
    out.set(i, `${area && lc(area) !== lc(short(s.city)) ? `in ${area}, ` : ""}${by.length ? `by ${by.join(" and ")}, ` : ""}${walk ? `${walk}, ` : ""}about ${Math.round(far)} km ${dir} of the middle of ${short(s.city)}${mark && !own ? `, by ${mark.name}` : ""}`);
  }
  return out;
}

/**
 * A ride arrives where they go next. A local bus or lift written with a name the map files somewhere else ("→
 * Lakeside-machi" found as the town hall, 12 km from the museum the ride is for) drew a line across the mountain and
 * back: its arrival goes to the stop that follows it, when that one is certain and the ride's own pin is far from it.
 * Not a train between towns (a station is where it is), and not the journey between two stays. Returns notes.
 */
export function ridesArrive(days: Day[], ctx: CheckContext): string[] {
  const notes: string[] = [];
  for (const d of days) {
    const f = ctx.frames.find((x) => x.date === d.date);
    if (f?.kind === "travel") continue;
    d.items.forEach((x, i) => {
      const next = d.items[i + 1], s = ctx.located?.get(spotKey(d.date, i)), n = ctx.located?.get(spotKey(d.date, i + 1));
      // (A ride: a drive to a town with a lake 5 km on is a drive to the town.)
      if (!isRide(x) || !next || isTransfer(next) || !s || !n || n.how === "near" || doers(x) !== doers(next)) return;
      if (km(s, n) < 5 || km(s, n) > 40 || /\b(shinkansen|express|intercity|ice|tgv|flight|ferry)\b/i.test(`${x.place} ${x.transport || ""}`)) return;
      notes.push(`${d.date}: "${x.place}" arrives at "${next.place}", the stop it is for (its own name was found ${Math.round(km(s, n))} km from there).`);
      x.lat = n.lat; x.lng = n.lng; x.fixed = true;
      ctx.located!.set(spotKey(d.date, i), { ...n, name: x.place, how: "fixed" });
    });
  }
  return notes;
}

/**
 * A meal that is a trip of its own: a restaurant kilometres off the way from the stop before it to the stop after it
 * (after the last stop: to the hotel), down the mountain for lunch and up again. A meal is eaten where they are, so
 * it becomes "Lunch"/"Dinner" by the stop before, and a real restaurant there is picked for it afterwards (nameMeals).
 * Not a restaurant they saved or asked for themselves. Returns notes; the days changed need their stops found again.
 */
export function mealDetours(days: Day[], ctx: CheckContext, frames: Frame[], stays: Trip["stays"], close = false): { notes: string[]; changed: Day[]; soft: Map<ItineraryItem, ItineraryItem> } {
  const notes: string[] = [], changed: Day[] = [];
  // `close` (Settings → Meals → close to where you are): a restaurant a few kilometres off the way counts too, across
  // a city as well as across a mountain. Those come back as they were when no real place to eat is found where they
  // are (`soft`: the meal as it is now, and as the plan had it).
  const soft = new Map<ItineraryItem, ItineraryItem>();
  for (const d of days) {
    const f = frames.find((x) => x.date === d.date), home = f?.sleep ? stays[f.sleep.idx] : null;
    // (A travel day's rides are the journey, never a ride for a meal: there, only what follows the check-in.)
    const from = f?.kind === "travel" ? d.items.findIndex((y) => isCheckIn(y.place)) : -1;
    if (f?.kind === "travel" && from < 0) continue;
    const rides = new Set<ItineraryItem>();
    d.items.forEach((x, i) => {
      if (i <= from) return;
      const gone: ItineraryItem[] = [];
      const s = ctx.located?.get(spotKey(d.date, i));
      // (A meal with no restaurant named, or one the map only knows roughly, counts when a ride of its own leads to it.)
      const ridden = i > 0 && isTransfer(d.items[i - 1]);
      if (!s || !isMealStop(x) || isHotelStop(x) || (!namedMeal(x.place) && !ridden) || x.fromList || x.who?.length || x.group) return;
      // (Asked for by name: "Café Central". Not by a town's name alone: a request that names Lakeside doesn't ask for
      // every restaurant with Lakeside in its name.)
      const town = (n: string) => stays.some((st) => lc(short(st.city)) === lc(n.trim()));
      if ((ctx.asks || []).some((a) => a.names.some((n) => !town(n)) && !askMissing({ ...a, names: a.names.filter((n) => !town(n)), from: "", to: "" }, new Map([[d.date, x.place]])).missing.length)) return;
      const spot = (k: number) => { const o = ctx.located?.get(spotKey(d.date, k)); return o && !isMealStop(d.items[k]) ? o : null; };
      // (The rides right before the meal, and right after it, are part of going there: "Bus to the valley", dinner in
      // the valley, back up the mountain. The meal is measured from where they were before those.)
      let r0 = i, r1 = i;
      while (r0 > 0 && isTransfer(d.items[r0 - 1])) r0--;
      while (r1 + 1 < d.items.length && isTransfer(d.items[r1 + 1])) r1++;
      const before = d.items.map((_, k) => k).filter((k) => k < r0 && spot(k)).at(-1), after = d.items.map((_, k) => k).find((k) => k > r1 && spot(k));
      const a = before != null ? spot(before)! : null, b = after != null ? spot(after)! : home && at(home) ? home : null;
      if (!a || !b) return;
      gone.push(...d.items.slice(r0, i), ...d.items.slice(i + 1, r1 + 1));
      const detour = km(a, s) + km(s, b) - km(a, b);
      // (With a ride of its own in the plan just for it, less is enough: the plan itself says it is a trip.)
      const hard = detour >= (ridden ? 5 : MEAL_DETOUR_KM) && km(a, s) >= MEAL_DETOUR_KM / 2;
      if (!hard && !(close && namedMeal(x.place) && detour >= 2.5 && km(a, s) >= 1.5)) return;
      if (!hard) soft.set(x, structuredClone(x));
      const t = minutes(x.time), word = /\b(tea|coffee|cake|caf[ée]|snack|dessert)\b/i.test(x.place) ? "Coffee" : t >= 16 * 60 + 30 ? "Dinner" : t >= 11 * 60 ? "Lunch" : "Breakfast", was = x.place, near = (transferEnds(d.items[before!].place)?.[1] || d.items[before!].place).replace(/\s*\([^)]*\)/g, "").trim();
      // (The evening meal, when nothing but the hotel follows: by the hotel. Otherwise by the stop before it.)
      const evening = word === "Dinner" && after == null && !!home && at(home);
      x.place = evening ? `Dinner in ${short(home!.city)}` : `${word} near ${near}`;
      x.description = "";
      x.transport = "Walk, 5 min";
      delete x.lat; delete x.lng; delete x.fixed; delete x.where; delete x.website; delete x.cost;
      if (evening) x.where = `near the hotel, ${short(home!.city)}`;
      notes.push(`${d.date}: "${was}" is ${km(a, s) < 3 ? km(a, s).toFixed(1) : Math.round(km(a, s))} km from "${near}" and not on the way to what follows; made it "${x.place}"${evening ? " by the hotel" : ""} (a place to eat there is picked instead)${gone.length ? `, without ${gone.map((y) => `"${y.place}"`).join(", ")}` : ""}.`);
      for (const y of gone) rides.add(y);
      if (!changed.includes(d)) changed.push(d);
    });
    if (rides.size) d.items = d.items.filter((y) => !rides.has(y));
  }
  return { notes, changed, soft };
}

/**
 * A day the travelers spend apart, written without the fields that say so: their names stand in the stops' names
 * ("Lunch — Bern (Anna & Ben) / Thun (Cleo & Dan)") while no stop has a "who", so the page shows one
 * line of stops instead of each subgroup's own. The model is asked only who does which stop; code sets "who", takes
 * the names out of the stops' names and makes two stops of one that holds what each subgroup does. Nothing else of the
 * day changes, and an answer that doesn't cover the day as it is, is dropped. Returns notes.
 */
async function labelSplits(trip: Trip, days: Day[], ask: Asker, onEvent: OnEvent): Promise<string[]> {
  const people = (trip.people || []).map((p) => String(p).trim()).filter(Boolean), notes: string[] = [];
  if (people.length < 2) return notes;
  const named = (s: string) => people.filter((p) => new RegExp(`(^|[^\\p{L}])${p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\p{L}]|$)`, "iu").test(s));
  for (const d of days) {
    if (d.items.some((x) => x.who?.length || x.group)) continue;
    // Some of them, not all, named in a stop (its name, or what it says about it): that stop is theirs, and the day
    // is one they spend apart. So is a day that calls itself split, or has two rides leaving at the same time.
    const some = (s: string) => { const n = named(s).length; return n > 0 && n < people.length; };
    const twoRides = d.items.some((x, k) => isTransfer(x) && d.items.some((y, j) => j > k && isTransfer(y) && !!x.time && y.time === x.time && y.place !== x.place));
    if (!d.items.some((x) => some(x.place) || some(x.description || "")) && !/\bsplit/i.test(d.title || "") && !twoRides) continue;
    onEvent({ type: "status", text: `Checking the plan: ${d.date.slice(5)} is a day apart, but its stops don't say who does what; asking…` });
    let got: any = null;
    try { got = dropNulls(parseJsonLoose(await ask(`Who does what on ${d.date}`, splitPrompt(people, d, [trip.notes, trip.wishes].map((s) => String(s || "").trim()).filter(Boolean).join("\n").slice(0, 1500)), { name: "split", schema: SPLIT_SCHEMA }, "who does which stop"))); }
    catch (e) { if (/Stopped/.test(errMsg(e)) || (e as any)?.name === "AbortError") throw e; continue; }
    const stops: any[] = Array.isArray(got?.stops) ? got.stops : [];
    const byN = new Map<number, { place: string; who: string[] }[]>();
    for (const s of stops) {
      const parts = (Array.isArray(s?.parts) ? s.parts : []).map((p: any) => ({ place: String(p?.place ?? "").trim(), who: [...new Set((Array.isArray(p?.who) ? p.who : []).map((w: any) => people.find((q) => lc(q) === lc(String(w).trim()))).filter((w: any): w is string => !!w))] as string[] })).filter((p: { place: string; who: string[] }) => p.place && p.who.length);
      if (parts.length) byN.set(Number(s?.n), parts);
    }
    // Every stop answered, and somebody actually apart: otherwise the day stays as it is.
    if (d.items.some((_, k) => !byN.has(k + 1)) || ![...byN.values()].some((ps) => ps.some((p) => p.who.length < people.length))) continue;
    const out: ItineraryItem[] = [];
    d.items.forEach((x, k) => {
      const parts = byN.get(k + 1)!;
      for (const p of parts) {
        const all = p.who.length === people.length;
        // (One part keeps the stop's own name unless it carried names; a stop made into two takes each part's.)
        const place = parts.length > 1 || named(x.place).length ? p.place : x.place;
        const y: ItineraryItem = { ...x, place };
        delete y.group; delete y.people;
        if (all) delete y.who; else y.who = p.who;
        if (parts.length > 1) {
          if (typeof x.cost === "number") y.cost = Math.round(x.cost * p.who.length / parts.reduce((n, q) => n + q.who.length, 0));
          delete y.lat; delete y.lng; delete y.fixed; delete y.where; delete y.fromList; delete y.website;
        }
        out.push(y);
      }
    });
    d.items = out;
    notes.push(`${d.date}: the day is spent apart; set who does which stop (the plan had the names only in the stops' names).`);
  }
  return notes;
}

/** The model's usual planner (the whole trip in one request), as the checked planner calls it. */
export type WriteFn = (trip: Trip, places: Place[], onEvent: OnEvent, abort: AbortSignal) => Promise<RunResult>;

/** What the checks report about a plan, as the planning notes show it. */
function reportOf(stats: PlanChecks, final: Issue[], ctx: CheckContext, days: Day[], how: string) {
  const warnCount = final.filter((x) => x.severity === "warn" && !/cost-unknown|no-duration|needless-transfer/.test(x.code)).reduce<Record<string, number>>((m, x) => ({ ...m, [x.code]: (m[x.code] || 0) + 1 }), {});
  const stops = days.flatMap((d) => d.items.map((_, i) => ctx.located!.get(spotKey(d.date, i))));
  const fixedCount = stops.filter((s) => s && s.how !== "near").length, guessed = stops.filter((s) => s?.guess).length;
  return [
    `**How this plan was checked** (checked planner, ${CHECKED_VERSION})`,
    `- ${how}`,
    `- ${fixedCount} of ${stops.length} stops found on the map by their name in the town they're in (your saved places, OpenStreetMap, lookups)${guessed ? `; ${guessed} not found and shown roughly where they should be` : ""}.`,
    ...(Object.entries(stats.found).some(([, n]) => n) ? [`- The first check found: ${Object.entries(stats.found).filter(([k]) => !/cost-unknown|no-duration|needless-transfer/.test(k)).map(([k, n]) => `${n}× ${k.replace(/-/g, " ")}`).join(", ") || "only notes"}.`] : []),
    ...(stats.fixedInCode.length ? [`- Fixed in code: ${stats.fixedInCode.slice(0, 8).join(" ")}${stats.fixedInCode.length > 8 ? ` (and ${stats.fixedInCode.length - 8} more)` : ""}`] : []),
    stats.open.length ? `- Still open:\n${stats.open.slice(0, 12).map((x) => `  - ${x.date || ""} ${x.message}`).join("\n")}` : "- No open problems in these checks.",
    ...(Object.keys(warnCount).length ? [`- Notes: ${Object.entries(warnCount).map(([k, n]) => `${n}× ${k.replace(/-/g, " ")}`).join(", ")}.`] : []),
  ].join("\n");
}

/**
 * A plan the model's usual planner wrote in one go, checked: every stop found on the map by its name in the town it
 * says, the certain checks run (CERTAIN_CHECKS), only the days with such a problem sent back, and what is still open
 * reported. Nothing else of the plan is changed: no times shifted on estimates, no stops added.
 */
async function checkWritten(first: RunResult, input: Trip, places: Place[], io: { onEvent: OnEvent; abort: AbortSignal; route: RouteFn; geo: GeoFn; eat: EatFn; ask: Asker; stats: PlanChecks; tokens: () => number; t0: number; journey?: Pick<JourneyIo, "rail" | "nameAt"> }): Promise<RunResult> {
  const { onEvent, abort, route, geo, eat, ask, stats } = io;
  const trip: Trip = { ...input, research: false, stays: ownStays(input) };
  const frames = buildFrames(trip, places);
  await prepareFrames(frames, trip, route, geo);
  const dates = new Set(frames.map((f) => f.date));
  const days = (first.itinerary.days || []).map((d) => coerceDay(d, true)).filter((d): d is Day => !!d && dates.has(d.date));
  const setup: Setup = { trip, places, frames, route, geo };
  const split = await labelSplits(trip, days, ask, onEvent);
  onEvent({ type: "status", text: "Checking the plan: finding every stop on the map…" });
  const { ctx, notes: renamed } = await contextFor(setup, days);
  ctx.trust = CERTAIN_CHECKS;
  stats.fixedInCode.push(...split);
  if ([trip.notes, trip.wishes].some((s) => String(s || "").trim().length > 15)) {
    onEvent({ type: "status", text: "Checking the plan: reading your requests into a checklist…" });
    try { ctx.asks = asksOf(dropNulls(parseJsonLoose(await ask("Your requests as a checklist", asksPrompt(trip, frames), { name: "asks", schema: ASKS_SCHEMA }, "what the plan has to contain"))), frames); } catch (e) { if (abort.aborted) throw e; }
  }
  // The journeys between stays by train, from the timetable (journey.ts): before the checks, which then see the day
  // as it will be.
  if (io.journey) {
    onEvent({ type: "status", text: "Checking the plan: the train journeys between your stays, from the timetable…" });
    const j = await settleJourneys(days, ctx, trip, { ...io.journey, road: route });
    if (abort.aborted) throw new Error("Stopped");
    if (j.changed.length) { stats.fixedInCode.push(...j.notes); await refresh(setup, ctx, j.changed); }
  }
  stats.fixedInCode.push(...renamed, ...mealsAtPlaces(days, ctx), ...quickFixMeals(days));
  let issues = validatePlan(days, ctx);
  for (const x of issues) if (x.severity !== "warn") stats.found[x.code] = (stats.found[x.code] || 0) + 1;
  // In code first, what is certain (a place twice in the trip, a day without lunch); then one stop at a time. No day
  // is rewritten: a model asked to fix one thing in a day rewrites the day, and a day the planner wrote with the
  // whole trip in view is better than its rewrite. What is left (a must-see or a request of theirs on no day) is
  // reported, for them to settle in the chat or with Re-plan.
  onEvent({ type: "status", text: "Checking the plan: repeats, meals, places that aren't where the day is…" });
  await settle(setup, ctx, days, issues, stats, { fold: false });
  stats.fixedInCode.push(...await swapStops(setup, ctx, days, ask, onEvent));
  // Meals that are a trip of their own, once the stops around them are where the day is (a meal is measured against
  // the stops before and after it: not against one that is itself 60 km out of place).
  const again = mealDetours(days, ctx, frames, trip.stays, trip.mealsWhere !== "ride");
  if (again.changed.length) { stats.fixedInCode.push(...again.notes); await refresh(setup, ctx, again.changed); }
  await settle(setup, ctx, days, validatePlan(days, ctx), stats, { fold: false });
  stats.fixedInCode.push(...ridesArrive(days, ctx));
  onEvent({ type: "status", text: "Checking the plan: real restaurants for the meals without one…" });
  stats.fixedInCode.push(...await nameMeals(trip, ctx, days, eat));
  // A restaurant a little off the way, with no real place found where they are instead: the plan's own stays.
  for (const [x, was] of again.soft) {
    if (namedMeal(x.place) || x.fixed) continue;
    const now = x.place;
    for (const k of Object.keys(x) as (keyof ItineraryItem)[]) delete x[k];
    Object.assign(x, was);
    const i = stats.fixedInCode.findIndex((n) => n.includes(`"${was.place}"`) && n.includes(`"${now}"`));
    if (i >= 0) stats.fixedInCode.splice(i, 1);
  }
  days.sort((a, b) => a.date.localeCompare(b.date));
  const itinerary = { ...first.itinerary, days };
  addMissingMustSees(itinerary, ctx.mustSee);
  for (const d of itinerary.days) d.estimatedCost = d.items.reduce((n, x) => n + (Number(x.cost) || 0), 0) || d.estimatedCost;
  itinerary.totalEstimatedCost = itinerary.days.reduce((n, d) => n + (Number(d.estimatedCost) || 0), 0) || itinerary.totalEstimatedCost;
  await refresh(setup, ctx, itinerary.days);
  const final = validatePlan(itinerary.days, ctx);
  stats.open = final.filter((x) => x.severity !== "warn").map(({ code, severity, date, message }) => ({ code, severity, date, message }));
  stats.partial = final.some((x) => x.severity === "hard");
  const report = reportOf(stats, final, ctx, itinerary.days, "Planned in one go, then checked in code; only single stops were changed, no day was rewritten.");
  return { ...first, itinerary, reasoning: `${first.reasoning || ""}\n\n${report}`.trim(), durationMs: Date.now() - io.t0, tokens: (first.tokens || 0) + io.tokens(), engine: `${first.engine}, checked planner`, checks: stats };
}

/**
 * The page's fix round for a plan that was written in one go: the usual planner fixes the days it is asked to (as it
 * does without the checked planner), and the days it sends back get their stops found on the map again, by name in
 * the town each says, instead of keeping the model's coordinates. Nothing else is changed.
 */
export async function fixWritten(write: WriteFn, input: Trip, allPlaces: Place[], onEvent: OnEvent, abort: AbortSignal, route: RouteFn = roadRoute, geo: GeoFn = geoCached): Promise<RunResult> {
  const result = await write(input, allPlaces, onEvent, abort);
  try {
    const places = withoutStays(input, allPlaces);
    const trip: Trip = { ...input, research: false, stays: ownStays(input) };
    const frames = buildFrames(trip, places);
    await prepareFrames(frames, trip, route, geo);
    const dates = new Set(frames.map((f) => f.date));
    const days = (result.itinerary.days || []).map((d) => coerceDay(d, true)).filter((d): d is Day => !!d && dates.has(d.date));
    if (days.length === (result.itinerary.days || []).length) {
      onEvent({ type: "status", text: "Finding the fixed days' stops on the map…" });
      await resolveDays(days, { frames, stays: trip.stays, saved: places, nearby: trip.nearby || [], countries: countriesOf(trip), geo });
      result.itinerary = { ...result.itinerary, days };
    }
  } catch (e) { if (abort.aborted) throw e; /* the fix stands as the usual planner wrote it */ }
  return result;
}

/**
 * `write`: the model's usual planner. With it the trip is planned in one go and then checked (checkWritten): a model
 * that sees the whole trip at once plans it better than one fed an outline and a few days at a time, a small local
 * model above all. Planning in steps (below) is what is left when that fails: an answer cut off, a model that can't
 * hold the trip.
 */
export async function planChecked(input: Trip, allPlaces: Place[], onEvent: OnEvent, abort: AbortSignal, route: RouteFn = roadRoute, geo: GeoFn = geoCached, eat: EatFn = eateriesAround, write?: WriteFn, journey: Pick<JourneyIo, "rail" | "nameAt"> | undefined = route === roadRoute ? realJourney : undefined): Promise<RunResult> {
  const t0 = Date.now();
  const places = withoutStays(input, allPlaces);
  const { engine, billing, local } = engineOf(String(input.model || ""));
  const stats: PlanChecks = { version: CHECKED_VERSION, requests: 0, enforced: 0, fallback: 0, truncated: 0, repairRounds: 0, daysRepaired: 0, found: {}, open: [], fixedInCode: [], partial: false };
  let tokens = 0, thinking = "";
  const ask: Asker = async (label, prompt, schema, info) => {
    if (abort.aborted) throw new Error("Stopped");
    onEvent({ type: "prompt", label, info: `${engine} · ${info} · answer as JSON following the "${schema.name}" schema (enforced by the provider where it can, checked in code either way) · ${CHECKED_VERSION}`, text: prompt });
    stats.requests++;
    let start = tokens;
    return askModel(String(input.model), prompt, (n) => { tokens = start + n; onEvent({ type: "tokens", count: tokens, estimated: !local }); }, {
      signal: abort, schema, maxTokens: 32000, timeoutMs: CHECKED_LIMITS.timeoutMs,
      onFormat: (ok) => { if (ok) stats.enforced++; else stats.fallback++; },
      onText: (_r, thought) => { if (thought.length > thinking.length) thinking = thought; },
      onRetry: (msg) => { start = tokens; onEvent({ type: "status", text: msg }); },
    });
  };

  // --- In one go, then checked ---
  if (write) {
    let first: RunResult | null = null;
    // (Where the hotels are, when that isn't the middle of town: the plan's evenings and meals depend on it.)
    let hotelNotes: string[] = [];
    let stays = input.stays;
    try {
      const where = await hotelPlaces(input, countriesOf(input), geo, true, places);
      hotelNotes = [...where].map(([i, w]) => `${short(input.stays[i].city)}: the hotel is ${w}: NOT in the middle of ${short(input.stays[i].city)} and not by its main station. Check-in, breakfast, the evening and dinner there are ${/^in /.test(w) ? w.split(",")[0] : "by the hotel"}; a day there starts and ends at that spot, and what is next to the hotel is the first or the last stop of a day, on foot. For every stop at or next to this hotel (check-in, breakfast, a meal, a stroll or a bath there) write "where" as exactly "near the hotel, ${short(input.stays[i].city)}": never a name of your own for that part of town.`);
      // (In the list of stays too, where a model looks first: the marker's address alone, a road number, says nothing.)
      stays = input.stays.map((s, i) => (where.has(i) ? { ...s, hotel: `a hotel ${where.get(i)}${s.hotel ? ` (${s.hotel})` : ""}` } : s));
    } catch (e) { if (abort.aborted) throw e; }
    try { first = await write({ ...input, stays, whereAlways: true, hotelNotes }, allPlaces, onEvent, abort); }
    catch (e) {
      if (abort.aborted) throw e;
      onEvent({ type: "status", text: `Planning the trip in one go didn't work (${errMsg(e).slice(0, 140)}); planning it step by step instead…` });
    }
    if (first?.itinerary?.days?.length) return checkWritten(first, input, places, { onEvent, abort, route, geo, eat, ask, stats, tokens: () => tokens, t0, journey });
  }

  // --- Research (the route has already used a research model of its own, if one is set) ---
  let notes = input.researchNotes || "", urls: string[] = [];
  if (input.research) {
    if (/^(local\||api\|gemini\|)/.test(String(input.model))) {
      onEvent({ type: "status", text: "Researching the trip online…" });
      try {
        const r = await researchWith(String(input.model), input, places, onEvent, abort);
        notes = r.notes; urls = r.urls;
        if (notes) onEvent({ type: "notes", text: `**Research findings**\n\n${notes}` });
      } catch (e) {
        if (abort.aborted) throw e;
        onEvent({ type: "notes", text: `**No web research:** ${errMsg(e).slice(0, 160)}.` });
      }
    } else {
      onEvent({ type: "notes", text: "**No web research:** the checked planner researches with Gemini or a local model; choose one as the research model under Settings → Search & places to research with this model's plans." });
    }
  }
  const trip: Trip = { ...input, research: false, researchNotes: notes ? annotateResearch(notes, input) : "", stays: ownStays(input) };

  // --- 1. The frame ---
  onEvent({ type: "status", text: "Step 1: working out the days and checking the roads for the stops on the way…" });
  const frames = buildFrames(trip, places);
  if (!frames.length) throw new Error("The trip has no dates.");
  const framed = await prepareFrames(frames, trip, route, geo);
  stats.fixedInCode.push(...framed.notes);
  const setup: Setup = { trip, places, frames, route, geo };
  const schema = daysSchema(schemaOptions(trip));

  // --- 2. The outline ---
  const { perStay, unplaced } = placesByStay(trip, places);
  const nearbyOf = (city: string) => (trip.nearby || []).filter((n) => lc(n.city) === lc(city));
  const sightCount = local ? 10 : 18;
  const candidates = trip.stays.map((s, i) => ({ city: s.city, saved: perStay[i] || [], sights: Number(s.nights) > 0 ? nearbyOf(s.city).flatMap((n) => n.sights).slice(0, (perStay[i] || []).length >= 15 ? 6 : sightCount) : [], wished: Number(s.nights) > 0 ? nearbyOf(s.city).flatMap((n) => n.wished || []) : [] }))
    .filter((c) => c.saved.length || c.sights.length || c.wished.length);
  // What they asked for themselves, as a checklist the outline and the finished days are checked against (a small
  // model reads a paragraph of wishes and plans three of the five).
  let asks: Ask[] = [];
  if ([trip.notes, trip.wishes].some((s) => String(s || "").trim().length > 15)) {
    onEvent({ type: "status", text: "Step 2: reading your requests into a checklist…" });
    try { asks = asksOf(dropNulls(parseJsonLoose(await ask("Step 2: your requests as a checklist", asksPrompt(trip, frames), { name: "asks", schema: ASKS_SCHEMA }, "what the plan has to contain"))), frames); } catch (e) { if (abort.aborted) throw e; }
  }
  onEvent({ type: "status", text: "Step 2: deciding which day gets what…" });
  const oPrompt = outlinePrompt({ trip, frames, candidates, unplaced, asks });
  let outline: Outline | null = null;
  for (let attempt = 0; attempt < 2 && !outline; attempt++) {
    const reply = await ask(attempt ? "Outline (asked again)" : "Step 2: the outline", attempt ? `${oPrompt}\n\nYour last answer wasn't usable JSON. Answer with the JSON only.` : oPrompt, { name: "outline", schema: OUTLINE_SCHEMA }, "which day gets which places");
    try { const o = dropNulls(parseJsonLoose(reply)); if (o && Array.isArray(o.days)) outline = o as Outline; } catch { /* asked again */ }
  }
  if (!outline) throw new Error("The model didn't return a usable outline of the days. Try again, or switch Settings → Plan style → Planner back to Standard.");
  const savedTitles = new Set(places.map((p) => lc(p.title)));
  const planOf = (o: Outline): Plans => new Map(o.days.filter((d) => d?.date).map((d) => [d.date, { title: String(d.title || ""), theme: String(d.theme || ""), places: [...new Set((d.places || []).concat((d as any).wayStops || []).map((n) => outlinePlace(String(n), savedTitles)).filter(Boolean))] }]));
  const outlineCheck = (o: Outline) => {
    const plans = planOf(o);
    const problems = outlineProblems(trip, { days: frames.map((f) => ({ date: f.date, city: f.sleep?.city || f.legs.at(-1)?.to || "", title: plans.get(f.date)?.title, places: plans.get(f.date)?.places || [] })) })
      // Must-sees the model honestly left out (in "unused") aren't a problem of the outline.
      .map((p) => p.replace(/^These must-sees aren't on any day; each must be: (.*)\.$/, (_m, list: string) => {
        const left = list.split("; ").filter((t: string) => !(o.unused || []).some((u) => names(u.place, t)));
        return left.length ? `These must-sees aren't on any day; each must be (or go in "unused" with the reason): ${left.join("; ")}.` : "";
      })).filter(Boolean);
    const missing = frames.filter((f) => !plans.has(f.date)).map((f) => f.date);
    if (missing.length) problems.push(`These dates have no entry: ${missing.join(", ")}.`);
    // Their own requests: each on a day (and remembered there, for writing and checking the days).
    const texts = new Map([...plans].map(([date, p]) => [date, [p.title, p.theme, ...p.places].join(" ")]));
    for (const a of asks) {
      const got = askMissing(a, texts);
      a.date = got.date;
      if (got.missing.length) problems.push(`The travelers asked for this themselves and no day has it: "${a.what}"${a.names.length ? ` (missing: ${got.missing.join(", ")})` : ""}. Put it on ${a.from ? (a.from === a.to ? a.from : `a day between ${a.from} and ${a.to}`) : "a day"} and name it in that day's title and places: a day trip from where they sleep is fine however far, and part of the group may go while the others do something else. Their requests are never left out or put in "unused".`);
    }
    // Its own list of what each town is known for: every one on a day, or left out with a reason.
    const everything = [...plans.values()].flatMap((p) => p.places);
    const lost = essentialsOf(o, trip).filter((e) => !everything.some((x) => names(x, e.place) || names(e.place, x)) && !(o.unused || []).some((u) => names(u.place, e.place) || names(e.place, u.place)));
    if (lost.length) problems.push(`These are in your "essentials" but on no day: ${lost.map((e) => `${e.place} (${e.town})`).join("; ")}. Put each on a day in that town (a full day, or the arrival day if light), or in "unused" with the reason.`);
    // A day trip belongs to its own stay.
    for (const f of frames) {
      if (f.kind !== "full" || !f.sleep) continue;
      const foreign = frames.filter((x) => x.sleep && x.sleep.idx !== f.sleep!.idx).flatMap((x) => x.dayTrips.map((t) => ({ t, city: x.sleep!.city }))).find(({ t }) => !f.dayTrips.includes(t) && (plans.get(f.date)?.places || []).some((x) => names(x, t)));
      if (foreign) problems.push(`${f.date} (in ${short(f.sleep.city)}) has ${foreign.t}, which is the day trip planned from ${short(foreign.city)}: take it off this day and plan the day in or near ${short(f.sleep.city)}.`);
    }
    for (const f of frames) {
      const p = plans.get(f.date);
      if (f.kind === "full" && !(p?.places.length)) problems.push(`${f.date} is a full day in ${short(f.sleep?.city || "")} with no places; give it ${DAY_SIZE[paceOf(trip.pace)].full[0]}-${DAY_SIZE[paceOf(trip.pace)].full[1]}.`);
      // (Not the day they arrive, and one big thing can fill a day: the theme says so then.)
      else if (f.kind === "full" && !f.first && p!.places.length < Math.min(3, DAY_SIZE[paceOf(trip.pace)].full[0]) && !/\b(hike|hiking|trek|all day|whole day|full day|theme park|day trip)\b/i.test(`${p!.title} ${p!.theme}`)) problems.push(`${f.date} has only ${p!.places.length} place${p!.places.length === 1 ? "" : "s"} (${p!.places.join("; ")}): a full day has about ${DAY_SIZE[paceOf(trip.pace)].full[0]}-${DAY_SIZE[paceOf(trip.pace)].full[1]} real sights or activities near each other; add real ones from the lists or that you know, not used on other days.`);
      if (f.kind !== "travel") continue;
      const load = travelLoad(f);
      const wayKept = f.legs.flatMap((l) => l.stops).filter((s) => (p?.places || []).some((x) => names(x, s.name)));
      const extra = (p?.places || []).filter((x) => !f.legs.some((l) => l.stops.some((s) => names(x, s.name))));
      if (load && load.total > TOO_LONG_HOURS && wayKept.length >= f.legs.reduce((n, l) => n + l.stops.length, 0) && f.legs.some((l) => l.stops.length > 1))
        problems.push(`${f.date} keeps every stop on the way although the day comes to about ${Math.round(load.total)} h: move one to a full day nearby (its day-trip option) or to "unused" with the reason.`);
      if (extra.length > 2) problems.push(`${f.date} is a travel day with ${extra.length} other places (${extra.join("; ")}); keep at most 2 light ones.`);
    }
    return problems;
  };
  let problems = outlineCheck(outline);
  if (problems.length) {
    onEvent({ type: "status", text: `Step 2: fixing the outline (${problems.length} problem${problems.length > 1 ? "s" : ""})…` });
    const reply = await ask("Step 2: the outline, fixed", `${oPrompt}\n\n## Your outline so far\n${JSON.stringify(outline)}\n\n## Fix these problems found by checks in code, keep everything else\n${problems.map((p) => `- ${p}`).join("\n")}\n\nAnswer with the whole corrected outline JSON only.`, { name: "outline", schema: OUTLINE_SCHEMA }, `${problems.length} problem(s) found in the outline`);
    try {
      const fixed = dropNulls(parseJsonLoose(reply)) as Outline;
      if (fixed && Array.isArray(fixed.days) && outlineCheck(fixed).length < problems.length) { outline = fixed; problems = outlineCheck(fixed); }
    } catch { /* keeps the first */ }
  }
  if (outline.planningNotes) onEvent({ type: "notes", text: outline.planningNotes });
  const plans = planOf(outline);
  stats.fixedInCode.push(...dedupeOutline(plans, frames, trip));
  outlineCheck(outline); // (the checklist's days as the outline kept has them)
  const askedOn = new Map<string, string[]>();
  for (const a of asks) if (a.date) askedOn.set(a.date, [...(askedOn.get(a.date) || []), a.what]);
  const outlineText = frames.map((f) => { const p = plans.get(f.date); return `- ${f.date} ${f.sleep ? short(f.sleep.city) : "end"}: ${p?.title || ""}${p?.places.length ? ` (${p.places.join("; ")})` : ""}`; }).join("\n");

  // --- 3. The days, a few at a time, with a shared ledger ---
  const byTitle = new Map(places.map((p) => [lc(p.title), p]));
  const findings = (trip.researchNotes || "").split("\n").filter((l) => l.trim());
  const written = new Map<string, Day>();
  let lastError: unknown = null;
  const used = () => [...new Set([...written.values()].flatMap((d) => d.items.filter((x) => (isSubstantive(x) || (isMealStop(x) && namedMeal(x.place))) && !/\bhotel\b/i.test(x.place)).map((x) => namedMeal(x.place) || x.place)))];
  const writeBatch = async (batch: Frame[], label: string, depth = 0): Promise<void> => {
    const cities = new Set(batch.flatMap((f) => [f.sleep?.city, ...f.legs.flatMap((l) => [l.from, l.to])]).filter(Boolean).map(lc));
    const lists = (trip.nearby || []).filter((n) => cities.has(lc(n.city)));
    const named = batch.flatMap((f) => [...(plans.get(f.date)?.places || []), ...f.legs.flatMap((l) => l.stops.map((s) => s.name))]);
    const saved = [...new Set(named.map((n) => byTitle.get(lc(n)) || places.find((p) => names(n, p.title) && names(p.title, n))).filter((p): p is Place => !!p))];
    const allSights = lists.flatMap((n) => n.sights);
    const sights = [...allSights.filter((p) => named.some((n) => lc(n) === lc(p.name))), ...allSights.filter((p) => !named.some((n) => lc(n) === lc(p.name))).slice(0, local ? 6 : 10)];
    const sleepLists = (trip.nearby || []).filter((n) => batch.some((f) => f.sleep && lc(f.sleep.city) === lc(n.city)));
    const food: NearbyPlace[] = sleepLists.flatMap((n) => n.food).slice(0, local ? 12 : 18);
    const wished: NearbyPlace[] = sleepLists.flatMap((n) => n.wished || []);
    const keys = [...named, ...[...cities].map((c) => c.split(",")[0])].map((n) => lc(n).replace(/\(.*$/, "").trim()).filter((n) => n.length > 3);
    const research = findings.filter((l) => keys.some((k) => lc(l).includes(k))).join("\n").slice(0, 3000);
    const before = [...written.values()].filter((d) => d.date < batch[0].date).sort((a, b) => a.date.localeCompare(b.date)).at(-1)?.items.at(-1)?.place;
    const prompt = batchPrompt({ trip, frames: batch, outline: outlineText, plans, saved, sights, food, wished, used: used(), research, before, asks: askedOn });
    const dates = new Set(batch.map((f) => f.date));
    let got: Day[] | null = null;
    for (let attempt = 0; attempt < 2 && !got; attempt++) {
      try {
        got = daysOf(await ask(`${label}${attempt ? " (asked again)" : ""}`, attempt ? `${prompt}\n\nYour last answer wasn't usable. Answer with the JSON only.` : prompt, { name: "days", schema }, `${batch.length} day(s): ${[...dates].join(", ")}`));
      } catch (e) {
        if (abort.aborted) throw e;
        if (e instanceof TruncatedError || /ran out of room/.test(errMsg(e))) { stats.truncated++; break; }
        lastError = e; // asked again; days still missing afterwards are asked for in smaller parts
      }
    }
    // A day that came back without stops wasn't written: asked for again below.
    for (const d of got || []) if (dates.has(d.date) && !written.has(d.date) && d.items.length) written.set(d.date, d);
    const left = batch.filter((f) => !written.has(f.date));
    // Cut off or unusable: the days still missing are asked for in smaller groups (one at a time at the end).
    if (left.length && depth < 2 && (left.length > 1 || depth === 0)) {
      const half = Math.ceil(left.length / 2);
      for (const part of left.length > 1 ? [left.slice(0, half), left.slice(half)] : [left]) await writeBatch(part, `${label}, again for ${part.map((f) => f.date).join(", ")}`, depth + 1);
    }
  };
  const batches = batchFrames(frames, local ? CHECKED_LIMITS.batchLocal : CHECKED_LIMITS.batchCloud);
  for (let i = 0; i < batches.length; i++) {
    const b = batches[i];
    onEvent({ type: "status", text: `Step 3: writing ${b.length > 1 ? `days ${b[0].date.slice(5)} to ${b.at(-1)!.date.slice(5)}` : `${b[0].date.slice(5)}`} (${i + 1} of ${batches.length})…` });
    await writeBatch(b, `Step 3: days ${i + 1} of ${batches.length}`);
    onEvent({ type: "progress", days: written.size });
  }

  // Not one day came out: the model or server is failing, not the plan (no point checking placeholders).
  if (!written.size) throw lastError instanceof Error ? lastError : new Error("The model didn't write any of the days. Try again, or switch Settings → Plan style → Planner back to Standard.");

  // --- 4. Where everything is, then the checks ---
  onEvent({ type: "status", text: "Step 4: locating every stop and checking every day (times between stops, opening hours, repeats, must-sees)…" });
  const { days: tidied, notes: tidyNotes } = tidyDays([...written.values()], { frames });
  let days = tidied;
  stats.fixedInCode.push(...tidyNotes, ...dropStandIns(days, { frames, stays: trip.stays, saved: places }));
  const { ctx, notes: renamed } = await contextFor(setup, days);
  ctx.essentials = essentialsOf(outline, trip);
  ctx.unused = (outline.unused || []).map((u) => String(u?.place || "")).filter(Boolean);
  ctx.asks = asks;
  stats.fixedInCode.push(...renamed);
  stats.fixedInCode.push(...dropSameDayRepeats(days), ...mealsAtPlaces(days, ctx), ...quickFixMeals(days), ...stayNotDrive(days, ctx), ...quickFixHours(days, ctx), ...shiftTimes(days, ctx));
  let issues = validatePlan(days, ctx);
  for (const x of issues) stats.found[x.code] = (stats.found[x.code] || 0) + 1;

  // --- 5. Only the broken days go back ---
  issues = await repairLoop(setup, ctx, days, ask, outlineText, stats, onEvent);
  await settle(setup, ctx, days, issues, stats);
  stats.fixedInCode.push(...orderByRoute(days, ctx), ...fillGaps(trip, ctx, days));
  onEvent({ type: "status", text: "Step 5: finding real restaurants for the meals without one…" });
  stats.fixedInCode.push(...await nameMeals(trip, ctx, days, eat));

  // --- 6. Assembly ---
  for (const f of frames) if (!days.some((d) => d.date === f.date)) {
    const p = plans.get(f.date);
    days.push({ date: f.date, city: f.sleep?.city || f.legs.at(-1)?.to || "", title: p?.title || "Not written", estimatedCost: 0,
      notes: "This day couldn't be written in detail; use Re-plan on it.", items: (p?.places || []).map((n) => ({ time: "", place: n, description: "" })) });
    stats.partial = true;
  }
  days.sort((a, b) => a.date.localeCompare(b.date));
  for (const d of days) stats.fixedInCode.push(...finishDay(d, frames.find((f) => f.date === d.date)!, trip, ctx.located!, ctx.hops, { places, unused: ctx.unused }));
  for (const d of days) d.estimatedCost = d.items.reduce((n, x) => n + (Number(x.cost) || 0), 0);
  const holidays: HolidayOrEvent[] = frames.flatMap((f) => f.holidays.map((h) => ({ date: f.date, name: h.split(",")[0], where: f.countries.join(", "), impact: `Public holiday where they are that day (${h.split(", ").slice(1).join(", ")}): shops and some sights may be closed or busier; check opening hours.` })));
  const events = filterEvents((outline.events || []).filter((e) => e?.name), ctx);
  if (events.dropped.length) stats.fixedInCode.push(...events.dropped.map((x) => `Left out an event: ${x}.`));
  const seen = new Set(holidays.map((h) => lc(h.name)));
  const itinerary = normalizeItinerary({
    summary: outline.summary || "", destination: outline.destination, localCurrency: localCurrency(trip), days, tips: outline.tips || [],
    holidaysAndEvents: [...holidays, ...events.kept.filter((e) => !seen.has(lc(e.name)))],
    unused: (outline.unused || []).filter((u) => u?.place), totalEstimatedCost: 0,
  }, Number(trip.travelers) || 1, trip.people)!;
  // Must-sees left out without a word: the reason when the frame shows the travel day was too long.
  for (const f of frames) for (const l of f.legs) for (const s of l.stops) {
    const load = travelLoad(f);
    if (load && load.total > TOO_LONG_HOURS && !itinerary.days.some((d) => visits(d, s.name)) && !(itinerary.unused || []).some((u) => names(u.place, s.name)))
      itinerary.unused = [...(itinerary.unused || []), { place: s.name, reason: `The travel day ${f.date} would come to about ${Math.round(load.total)} h with all its stops (driving times from a routing service), so it didn't fit${s.alternative ? `; it could be a day trip from ${short(s.alternative.city)}` : ""}.` }];
  }
  addMissingMustSees(itinerary, ctx.mustSee);
  for (const d of itinerary.days) d.estimatedCost = d.items.reduce((n, x) => n + (Number(x.cost) || 0), 0);
  itinerary.totalEstimatedCost = itinerary.days.reduce((n, d) => n + d.estimatedCost, 0);
  if (urls.length || notes) itinerary.sources = [...new Set([...urls, ...(notes.match(/https?:\/\/[^\s)\]]+/g) || [])])];

  // The report: what was checked, what code fixed, what is still open. Normalising may have dropped or merged stops,
  // so where everything is, is indexed again first.
  await refresh(setup, ctx, itinerary.days);
  stats.fixedInCode.push(...shiftTimes(itinerary.days, ctx));
  for (const d of itinerary.days) for (const x of d.items) if (x.transport) x.transport = x.transport.replace(/^\s*start of (the )?day\s*[;,.]?\s*/i, "").trim();
  const final = validatePlan(itinerary.days, ctx);
  stats.open = final.filter((x) => x.severity !== "warn").map(({ code, severity, date, message }) => ({ code, severity, date, message }));
  stats.partial = stats.partial || final.some((x) => x.severity === "hard");
  const warnCount = final.filter((x) => x.severity === "warn").reduce<Record<string, number>>((m, x) => ({ ...m, [x.code]: (m[x.code] || 0) + 1 }), {});
  const stops = itinerary.days.flatMap((d) => d.items.map((x, i) => ctx.located!.get(spotKey(d.date, i))));
  const fixedCount = stops.filter((s) => s && s.how !== "near").length;
  const report = [
    `**How this plan was checked** (checked planner, ${CHECKED_VERSION})`,
    `- ${stats.requests} requests: an outline, the days a few at a time${stats.repairRounds ? `, then ${stats.daysRepaired} day${stats.daysRepaired === 1 ? "" : "s"} rewritten to fix what the checks found` : ""}. The JSON format was enforced by the provider on ${stats.enforced} of ${stats.enforced + stats.fallback}${stats.truncated ? `; ${stats.truncated} answer${stats.truncated > 1 ? "s were" : " was"} cut off and asked for again in smaller parts` : ""}.`,
    `- ${fixedCount} of ${stops.length} stops located in code (your saved places, OpenStreetMap, lookups by name); ${Object.keys(ctx.hops || {}).length} stretch${Object.keys(ctx.hops || {}).length === 1 ? "" : "es"} between stops checked against a routing service; drives between towns written from the routing service; costs added up in code; holidays only where you are that day.`,
    ...(Object.entries(stats.found).some(([, n]) => n) ? [`- The first check found: ${Object.entries(stats.found).filter(([k]) => !/cost-unknown|no-duration|needless-transfer/.test(k)).map(([k, n]) => `${n}× ${k.replace(/-/g, " ")}`).join(", ") || "only notes"}.`] : []),
    ...(stats.fixedInCode.length ? [`- Fixed in code: ${stats.fixedInCode.slice(0, 8).join(" ")}${stats.fixedInCode.length > 8 ? ` (and ${stats.fixedInCode.length - 8} more)` : ""}`] : []),
    stats.open.length ? `- Still open:\n${stats.open.slice(0, 12).map((x) => `  - ${x.date || ""} ${x.message}`).join("\n")}` : "- No open problems in these checks.",
    ...(Object.keys(warnCount).length ? [`- Notes: ${Object.entries(warnCount).map(([k, n]) => `${n}× ${k.replace(/-/g, " ")}`).join(", ")}.`] : []),
  ].join("\n");
  const reasoning = `${outline.planningNotes || ""}\n\n${report}${notes ? `\n\n**Research findings**\n\n${trip.researchNotes}` : ""}`.trim();
  return {
    itinerary, reasoning, thinking: thinking.slice(0, 20000), durationMs: Date.now() - t0, tokens, engine, billing, checks: stats,
    ...(framed.moves.length ? { dayTripMoves: framed.moves } : {}),
  };
}

/**
 * The page's fix round for a plan: the problems its own checks found (a place closed then, a repeat, a stop far from
 * its day) go back with this planner's rules, so the fix keeps the frame, the real times between stops and the ledger,
 * and a rewrite is kept only when it isn't worse. Only the fixed days come back, as the page expects.
 */
export async function fixChecked(input: Trip, places: Place[], onEvent: OnEvent, abort: AbortSignal, route: RouteFn = roadRoute, geo: GeoFn = geoCached, eat: EatFn = eateriesAround): Promise<RunResult> {
  const t0 = Date.now();
  const fix = input.fix!;
  const { engine, billing, local } = engineOf(String(input.model || ""));
  const stats: PlanChecks = { version: CHECKED_VERSION, requests: 0, enforced: 0, fallback: 0, truncated: 0, repairRounds: 0, daysRepaired: 0, found: {}, open: [], fixedInCode: [], partial: false };
  let tokens = 0;
  const ask: Asker = async (label, prompt, schema, info) => {
    if (abort.aborted) throw new Error("Stopped");
    onEvent({ type: "prompt", label, info: `${engine} · ${info} · ${CHECKED_VERSION}`, text: prompt });
    stats.requests++;
    let start = tokens;
    return askModel(String(input.model), prompt, (n) => { tokens = start + n; onEvent({ type: "tokens", count: tokens, estimated: !local }); }, {
      signal: abort, schema, maxTokens: 32000, timeoutMs: CHECKED_LIMITS.timeoutMs,
      onFormat: (ok) => { if (ok) stats.enforced++; else stats.fallback++; },
      onRetry: (msg) => { start = tokens; onEvent({ type: "status", text: msg }); },
    });
  };
  const trip: Trip = { ...input, research: false, researchNotes: input.researchNotes ? annotateResearch(input.researchNotes, input) : "", stays: ownStays(input) };
  // Opening hours found online: read first, so only the stops that are closed then are problems.
  const read = await closedOnly(fix.problems, ask);
  if (read.open) fix.problems = read.kept;
  if (!fix.problems.length) {
    return { itinerary: { summary: "", days: [], totalEstimatedCost: 0 }, reasoning: `All ${read.open} stops whose opening hours were found online are open at their planned times; nothing was changed.`, durationMs: Date.now() - t0, tokens, engine, billing, checks: stats };
  }
  onEvent({ type: "status", text: "Checking the days against the trip's frame and the map…" });
  const frames = buildFrames(trip, places);
  if (!frames.length) throw new Error("The trip has no dates.");
  await prepareFrames(frames, trip, route, geo);
  const setup: Setup = { trip, places, frames, route, geo };
  const dates = new Set(fix.problems.map((p) => fix.itinerary.days[p.day]?.date).filter((d): d is string => !!d));
  const extra: Issue[] = fix.problems.map((p) => ({ code: "page-check", severity: "repair" as const, date: fix.itinerary.days[p.day]?.date, message: p.text })).filter((x) => x.date);
  const { days } = tidyDays(structuredClone(fix.itinerary.days), { frames });
  stripFrameDrives(days);
  dropStandIns(days.filter((d) => dates.has(d.date)), { frames, stays: trip.stays, saved: places });
  const { ctx } = await contextFor(setup, days);
  const outlineText = days.map((d) => `- ${d.date} ${short(d.city)}: ${d.title}${d.items.length ? ` (${d.items.map((x) => x.place).join("; ")})` : ""}`).join("\n");
  for (const x of [...validatePlan(days, ctx, dates), ...extra]) stats.found[x.code] = (stats.found[x.code] || 0) + 1;
  const issues = await repairLoop(setup, ctx, days, ask, outlineText, stats, onEvent, { only: dates, extra, rounds: 2 });
  await settle(setup, ctx, days.filter((d) => dates.has(d.date)), issues, stats);
  stats.fixedInCode.push(...orderByRoute(days.filter((d) => dates.has(d.date)), ctx), ...fillGaps(trip, ctx, days, dates));
  // (Restaurants only for the days being fixed, but none that another day already has.)
  const others = days.filter((d) => !dates.has(d.date));
  stats.fixedInCode.push(...await nameMeals(trip, ctx, [...days.filter((d) => dates.has(d.date)), ...others.map((d) => ({ ...d, items: d.items.filter((x) => isMealStop(x) && !!namedMeal(x.place)) }))], eat, 60_000));
  const fixed = days.filter((d) => dates.has(d.date));
  for (const d of fixed) {
    stats.fixedInCode.push(...finishDay(d, frames.find((f) => f.date === d.date)!, trip, ctx.located!, ctx.hops, { places, unused: (fix.itinerary.unused || []).map((u) => u.place) }));
    d.estimatedCost = d.items.reduce((n, x) => n + (Number(x.cost) || 0), 0);
  }
  const itinerary = normalizeItinerary({ summary: "", days: fixed, totalEstimatedCost: 0 }, Number(trip.travelers) || 1, trip.people);
  if (!itinerary) throw new Error("Nothing came back for the days to fix.");
  const open = validatePlan(days, ctx, dates).filter((x) => x.severity !== "warn");
  stats.open = open.map(({ code, severity, date, message }) => ({ code, severity, date, message }));
  const reasoning = [read.open ? `${read.open} of the stops whose opening hours were found online are open at their planned times; only the closed ones went back.` : "", `Fixed with the checked planner: ${stats.daysRepaired} of ${dates.size} day${dates.size === 1 ? "" : "s"} rewritten.`, stats.fixedInCode.length ? `Fixed in code: ${stats.fixedInCode.join(" ")}` : "", open.length ? `Still open: ${open.map((x) => `${x.date} ${x.message}`).join(" ")}` : ""].filter(Boolean).join("\n");
  return { itinerary, reasoning, durationMs: Date.now() - t0, tokens, engine, billing, checks: stats };
}

export type { Issue };
