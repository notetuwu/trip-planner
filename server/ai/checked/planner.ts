// The checked planner (Settings → Plan style → Planner → Checked, the default). Works with every model through
// askModel (ask.ts), which enforces the JSON schemas where the provider can:
//   0. model: before any planner runs (routes/itinerary.ts), their interests, wishes and notes are read into diets,
//             allergies and the kinds of place they asked for (trip/prefs.ts), so the place lists suit them and a wish
//             that no stop meets is sent back as a problem (validate.ts)
//   1. code:  the trip's frame (frames.ts): dates, travel/full days, where they sleep, routed drives through the stops
//             on the way, holidays where they actually are; research lines dated outside their stay are marked
//   2. model: the outline: which day gets which places (short answer, one request)
//   3. model: the days in detail, a few at a time, with a shared ledger of what earlier days already use. The model
//             names places, times and how to get there; it gives no coordinates and writes no drives as stops.
//   4. code:  where every stop is (resolve.ts: saved places, OpenStreetMap, the stay, lookups by name), the real time
//             between stops that are far apart (routing service), then the checks (validate.ts)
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
import { waitForRoute } from "../../geo/routing";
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
import { batchPrompt, outlinePrompt, repairPrompt } from "./prompts";
import { type GeoFn, type Located, resolveDays, type Spot, spotKey } from "./resolve";
import { CHECKED_VERSION, daysSchema, dropNulls, KINDS, OUTLINE_SCHEMA, type SchemaOptions } from "./schema";
import { clock, doers, hm, isCheckIn, isDriveTransfer, isHotelStop, isMealStop, isRide, isTransfer, lc, mealSpot, minutes, namedMeal, norm, short, tidyProse, transferEnds } from "./text";
import { type CheckContext, defaultMinutes, dropSameDayRepeats, dropStandIns, filterEvents, foldTransfers, isSubstantive, type Issue, names, orderByRoute, quickFixHours, quickFixMeals, score, shiftTimes, stayNotDrive, stripFrameDrives, tidyDays, unverifiedTimes, validatePlan, visits } from "./validate";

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

/** Lookups through the same disk cache the page uses (so what's found here is known to the map at once). */
export const geoCached: GeoFn = async (q, cc, near, kind) => {
  if (kind === "town") return locateTown(q, cc);
  const key = geoKey(q, cc, near, true);
  if (key in geoCache.data) { const v = geoCache.data[key]; return v && typeof v === "object" && "lat" in v ? (v as GeoHit) : null; }
  const hit = await geocodeOne(q, cc, near, true).catch(() => null);
  geoCache.data[key] = hit; geoCache.save();
  return hit;
};

/** A day from a model's answer, coerced into the app's shape (strict schemas send nulls; small models stray). The
 *  model's idea of where a stop is (if it gave one anyway) is dropped: resolve.ts finds that out. */
export function coerceDay(raw: any): Day | null {
  if (!raw || typeof raw !== "object" || !/^\d{4}-\d{2}-\d{2}$/.test(String(raw.date))) return null;
  const d = dropNulls(raw);
  const items: ItineraryItem[] = (Array.isArray(d.items) ? d.items : []).filter((x: any) => x && typeof x.place === "string" && x.place.trim()).map((x: any) => {
    const item: ItineraryItem = { ...x, time: String(x.time ?? "").trim(), place: String(x.place).trim(), description: tidyProse(String(x.description ?? "")) };
    if (!KINDS.includes(item.kind as any)) item.kind = "other";
    if (item.cost != null) item.cost = Number(item.cost);
    if (item.durationMinutes != null) item.durationMinutes = Number(item.durationMinutes);
    if (!item.pinned && !item.fixed) { delete item.lat; delete item.lng; }
    delete item.where; delete (item as any).website;
    return item;
  });
  return { date: String(d.date), city: String(d.city ?? ""), title: String(d.title ?? d.city ?? ""), notes: d.notes ? tidyProse(String(d.notes), 450) || undefined : undefined, estimatedCost: 0, items };
}

/** The days of an answer, or null when it isn't one. */
function daysOf(text: string): Day[] | null {
  let o: any;
  try { o = parseJsonLoose(text); } catch { return null; }
  if (!o || !Array.isArray(o.days)) return null;
  return o.days.map(coerceDay).filter((d: Day | null): d is Day => !!d);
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
      if (anchor && !isRide(x) && !/\b(ferry|boat|catamaran|flight|plane|train|rail)\b/i.test(x.transport || "")) {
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
    located: new Map(), hops: {}, wants: trip.prefs?.wants || [], wished: trip.nearby || [], dayStart: trip.dayStart || "",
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
  let named = 0;
  for (const { d, x, i, s } of targets) {
    const dinner = /\b(dinner|supper)\b/i.test(x.place);
    const all: Eatery[] = [...listed, ...eateries(found.get(cell(s!)) || [], prefs)];
    const cc = s!.cc || ctx.frames.find((f) => f.date === d.date)?.countries[0] || "";
    const open = (p: NearbyPlace) => !p.hours || !["closed", "closed-all-day", "closes-early"].includes(checkHours({ hours: p.hours, date: d.date, time: x.time, minutes: Number(x.durationMinutes) || 60, lat: p.lat, lng: p.lng, cc: "" } as any).status);
    const fits = (reach: number) => all.filter((p) => km(p, s!) <= reach && (dinner ? /restaurant|biergarten|pub/ : /restaurant|cafe|biergarten|pub/).test(p.kind) && !used.has(norm(p.name)) && open(p))
      .sort((a, b) => Number(b.suits) - Number(a.suits) || (tableScore(b, cc) - km(b, s!) * 4) - (tableScore(a, cc) - km(a, s!) * 4));
    const reach = s!.rough ? 1.2 : 0.7;
    const pick = fits(reach)[0] || fits(reach * 1.6)[0];
    if (!pick) continue;
    const where = mealSpot(x.place), far = Math.round(km(pick, s!) * 20) * 50;
    const what = [pick.kind, ...pick.extras].join(", ");
    const diet = prefs.diet.length && !pick.suits ? ` Not tagged as catering for their diet: ask before sitting down.` : "";
    x.description = `${(x.description || "").trim()} ${pick.name} (${what}) is ${far < 100 ? "right" : `about ${far} m`} ${where ? `from ${where}` : "from where they are then"}: picked from OpenStreetMap, which has no ratings, so check reviews first.${diet}`.trim();
    x.place = pick.name; x.kind = "meal"; x.lat = pick.lat; x.lng = pick.lng; x.fixed = true;
    ctx.located!.set(spotKey(d.date, i), { lat: pick.lat, lng: pick.lng, how: "poi", name: pick.name, hours: pick.hours, kind: pick.kind });
    used.add(norm(pick.name));
    named++;
  }
  return named ? [`${named} of ${targets.length} meals without a restaurant got a real one near where they are then (OpenStreetMap; no ratings there, so check reviews).`] : [];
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
async function settle(setup: Setup, ctx: CheckContext, days: Day[], issues: Issue[], stats: PlanChecks) {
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
    d.items.splice(before ? before[1] + 1 : d.items.length, 0, meal);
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
  const folded = foldTransfers(days);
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

export async function planChecked(input: Trip, allPlaces: Place[], onEvent: OnEvent, abort: AbortSignal, route: RouteFn = roadRoute, geo: GeoFn = geoCached, eat: EatFn = eateriesAround): Promise<RunResult> {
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
  onEvent({ type: "status", text: "Step 2: deciding which day gets what…" });
  const oPrompt = outlinePrompt({ trip, frames, candidates, unplaced });
  let outline: Outline | null = null;
  for (let attempt = 0; attempt < 2 && !outline; attempt++) {
    const reply = await ask(attempt ? "Outline (asked again)" : "Step 2: the outline", attempt ? `${oPrompt}\n\nYour last answer wasn't usable JSON. Answer with the JSON only.` : oPrompt, { name: "outline", schema: OUTLINE_SCHEMA }, "which day gets which places");
    try { const o = dropNulls(parseJsonLoose(reply)); if (o && Array.isArray(o.days)) outline = o as Outline; } catch { /* asked again */ }
  }
  if (!outline) throw new Error("The model didn't return a usable outline of the days. Try again, or switch Settings → Plan style → Planner back to Standard.");
  const planOf = (o: Outline): Plans => new Map(o.days.filter((d) => d?.date).map((d) => [d.date, { title: String(d.title || ""), theme: String(d.theme || ""), places: [...new Set((d.places || []).concat((d as any).wayStops || []).map(String))] }]));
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
    const prompt = batchPrompt({ trip, frames: batch, outline: outlineText, plans, saved, sights, food, wished, used: used(), research, before });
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
  stats.fixedInCode.push(...renamed);
  stats.fixedInCode.push(...dropSameDayRepeats(days), ...quickFixMeals(days), ...stayNotDrive(days, ctx), ...quickFixHours(days, ctx), ...shiftTimes(days, ctx));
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
