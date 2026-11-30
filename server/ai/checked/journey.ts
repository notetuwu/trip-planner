// The journey between two stays by train, built in code (checked planner).
//
// A model writes it differently every run, and often wrong: from a station the hotel isn't near, in two parts with a
// lunch and a garden in between (with the luggage), to the wrong town first. A train journey is a ticket from A to B,
// so on a travel day by train the plan's own rides between the stays are replaced by the connection the timetable
// gives from the hotel they leave to the one they arrive at:
//   1. the way to the station the main train leaves (by the rides the timetable has, else "bus or taxi" by road)
//   2. the train itself, as one item, changes included (a ride they booked is this item, at its time)
//   3. the way from the station it arrives at to the hotel
// Stops the plan had in between go to after the arrival (they are in the town they arrive in) or are left out (in the
// middle of nowhere on the way); the day before the journey and after it stays as the model wrote it, with its times
// moved where the journey needs them. Without a timetable connection the plan's own rides stay, put one after the other.
import type { Booking, Day, ItineraryItem } from "../../../shared/types";
import type { LatLng, Ride, Route } from "../../../shared/geo";
import { bookingIsRide, rideDestination, shortWhere } from "../../../shared/bookings";
import { km } from "../../../shared/route";
import type { Trip } from "../types";
import type { Frame, RouteFn } from "./frames";
import { spotKey } from "./resolve";
import { clock, hm, isCheckIn, isMealStop, isRide, isTransfer, minutes, namedMeal, short } from "./text";
import { type CheckContext, defaultMinutes } from "./validate";

/** The train connection between two points with its rides (server/geo/routing.ts railJourney); null: none. */
export type RailFn = (from: LatLng, to: LatLng, when?: string) => Promise<Route | null | undefined>;
/** The name of the station at a point, in Latin letters, "" when it can't be told. */
export type StopNameFn = (lat: number, lng: number) => Promise<string>;
export interface JourneyIo { rail: RailFn; road: RouteFn; nameAt: StopNameFn }

interface Pt { lat: number; lng: number; name: string }
const at = (p?: { lat?: number; lng?: number } | null): p is { lat: number; lng: number } => typeof p?.lat === "number" && typeof p?.lng === "number";
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const round5 = (n: number) => Math.round(n / 5) * 5;

const rideKm = (r: Ride) => (r.c && r.c.length > 1 ? r.c.slice(1).reduce((n, p, k) => n + km({ lat: r.c![k][0], lng: r.c![k][1] }, { lat: p[0], lng: p[1] }), 0) : km(r.on, r.off));
/** A ride that is the journey itself, not the way to or from its station. */
const isLong = (r: Ride) => /HIGHSPEED|LONG_DISTANCE|NIGHT_RAIL|COACH|FERRY/.test(r.mode) || rideKm(r) >= 20;
const speed = (r: Ride) => (/HIGHSPEED/.test(r.mode) ? 180 : /LONG_DISTANCE|NIGHT_RAIL/.test(r.mode) ? 90 : /RAIL|SUBURBAN|SUBWAY|METRO/.test(r.mode) ? 45 : 25);
const rideMin = (r: Ride) => (r.mins && r.mins > 0 ? r.mins : Math.max(3, Math.round((rideKm(r) / speed(r)) * 60)));
export const modeWord = (mode: string) => (/HIGHSPEED/.test(mode) ? "high-speed train" : /SUBWAY|METRO/.test(mode) ? "metro" : /TRAM/.test(mode) ? "tram" : /COACH/.test(mode) ? "coach" : /BUS/.test(mode) ? "bus"
  : /FERRY/.test(mode) ? "ferry" : /FUNICULAR|AERIAL|GONDOLA|CABLE/.test(mode) ? "cable car" : "train");
/** Minutes from "08:14" to "10:02" (over midnight too); NaN when either is missing. */
const span = (dep?: string, arr?: string) => { const a = minutes(dep || ""), b = minutes(arr || ""); return Number.isNaN(a) || Number.isNaN(b) ? NaN : (b - a + 1440) % 1440; };
/** A run of rides one after the other, changes included. */
function runMin(rides: Ride[]) {
  const byClock = span(rides[0]?.dep, rides.at(-1)?.arr);
  const sum = rides.reduce((n, r) => n + rideMin(r), 0) + (rides.length - 1) * 8;
  return !Number.isNaN(byClock) && byClock >= sum * 0.6 && byClock <= sum * 2 + 30 ? byClock : sum;
}

/** The part of a stop's name in Latin letters ("金沢 Kanazawa" → "Kanazawa"), "" when it has none. */
export const latinName = (n: string) => (/\p{Script=Latin}{3}/u.test(n) ? n.replace(/[^\p{Script=Latin}\d\s'’.()-]/gu, " ").replace(/\(\s*\)/g, "").replace(/\s+/g, " ").trim() : "");

/** What a title says about a train the day no longer takes ("Express to Milan & the market"). */
const TRAIN_NAME = /\b(romance ?car|shinkansen|bullet train|limited express|express|railjet|tgv|ice|eurostar|frecciarossa|italo|thalys|ave)\b/i;

/**
 * Rewrites the train journeys of travel days (see the top of this file). Returns notes, and the days it changed:
 * their stops have to be found on the map again.
 */
export async function settleJourneys(days: Day[], ctx: CheckContext, trip: Pick<Trip, "bookings">, io: JourneyIo): Promise<{ notes: string[]; changed: Day[] }> {
  const notes: string[] = [], changed: Day[] = [];
  for (const d of days) {
    const f = ctx.frames.find((x) => x.date === d.date);
    if (!f) continue;
    try {
      const note = await journeyOf(d, f, ctx, trip.bookings || [], io);
      if (note) { notes.push(note); changed.push(d); }
    } catch (e) { if ((e as any)?.name === "AbortError") throw e; /* the day stays as the model wrote it */ }
  }
  return { notes, changed };
}

async function journeyOf(d: Day, f: Frame, ctx: CheckContext, bookings: Booking[], io: JourneyIo): Promise<string> {
  if (f.kind !== "travel" || f.legs.length !== 1 || f.legs[0].stops.length) return "";
  const leg = f.legs[0], A = ctx.stays[leg.fromIdx], B = ctx.stays[leg.toIdx];
  if (!at(A) || !at(B) || d.items.some((x) => x.who?.length || x.group)) return "";
  const direct = km(A, B);
  if (direct < 30) return "";
  const items = d.items, spot = (i: number) => ctx.located?.get(spotKey(d.date, i));
  // By train: chosen for this stay, or not chosen and the plan itself goes by train.
  const byTrain = leg.mode === "train" || (!leg.mode && items.some((x) => isRide(x) && /\b(train|rail|railway|shinkansen|express|jr|ice|tgv|s-?bahn)\b/i.test(`${x.place} ${x.transport || ""}`)));
  if (!byTrain) return "";

  // Which end of the journey each stop is at.
  const near = clamp(direct * 0.25, 20, 60);
  let last: "A" | "B" | "mid" = "A";
  const side = items.map((_, i) => { const s = spot(i); if (s) last = km(s, A) <= near && km(s, A) <= km(s, B) ? "A" : km(s, B) <= near ? "B" : "mid"; return last; });
  // The journey as written: from the first ride after which nothing more happens where they leave, to the last ride
  // before they check in (or the rides that follow the first one directly).
  const lastA = items.reduce((n, x, i) => (!isTransfer(x) && side[i] === "A" ? i : n), -1);
  let s = items.findIndex((x, i) => i > lastA && isTransfer(x));
  const none = s < 0;
  if (none) s = lastA + 1;
  const ci = items.findIndex((x, i) => i >= s && isCheckIn(x.place));
  let e = none ? s - 1 : s;
  if (!none) {
    if (ci > s) e = items.reduce((n, x, i) => (i > s && i < ci && isTransfer(x) ? i : n), s);
    else while (e + 1 < items.length && isTransfer(items[e + 1])) e++;
  }
  const rides = items.slice(s, e + 1).filter((x) => isTransfer(x));
  const between = items.slice(s, e + 1).map((x, k) => ({ x, i: s + k })).filter((o) => !isTransfer(o.x));
  // A place of their own in the middle of the way (saved, a must-see, booked): a journey in two parts they meant.
  if (between.some((o) => side[o.i] === "mid" && (o.x.fromList || o.x.mustSee || /already booked/i.test(o.x.description || "")))) return "";
  const dropped = between.filter((o) => side[o.i] === "mid"), moved = between.filter((o) => side[o.i] === "B"), kept = between.filter((o) => side[o.i] === "A");

  // A ride they booked for that day, from this end to that one.
  const booked = bookings.find((b) => bookingIsRide(b) && b.date === d.date && !(b.until && b.until > b.date)
    && (!at({ lat: b.toLat, lng: b.toLng }) || km({ lat: b.toLat!, lng: b.toLng! }, A) > near) && (!at(b) || km(b as { lat: number; lng: number }, B) > near));
  // (Their stations by the map's name for them: the address a booking was given reads "Central Station Line, Castle Hill 1".)
  const stationAt = async (lat: number, lng: number, fallback: string) => (await io.nameAt(lat, lng).catch(() => "")) || fallback || "the station";
  const bookedFrom: Pt | null = booked && at(booked) ? { lat: booked.lat!, lng: booked.lng!, name: await stationAt(booked.lat!, booked.lng!, shortWhere(booked.where)) } : null;
  const bookedTo: Pt | null = booked && at({ lat: booked.toLat, lng: booked.toLng }) ? { lat: booked.toLat!, lng: booked.toLng!, name: await stationAt(booked.toLat!, booked.toLng!, shortWhere(booked.toWhere) || rideDestination(booked.name)) } : null;
  const written = minutes(rides[0]?.time || "");
  let T = booked?.from && !Number.isNaN(minutes(booked.from)) ? minutes(booked.from) : !Number.isNaN(written) ? written : 10 * 60;
  const when = (t: number) => (/^\d{4}-\d{2}-\d{2}$/.test(d.date) ? `${d.date}T${clock(clamp(t, 0, 1439))}` : undefined);
  const ll = (p: { lat: number; lng: number }): LatLng => [p.lat, p.lng];
  const nameOf = async (p: { n?: string; name?: string; lat: number; lng: number }) => latinName(p.n || p.name || "") || (await io.nameAt(p.lat, p.lng).catch(() => "")) || p.n || p.name || "the station";
  const station = (n: string) => (/\b(station|airport|terminal|port|pier|hbf|bahnhof|gare|stazione|centrale|central)\b/i.test(n) ? n : `${n} Station`);

  // --- The three parts: to the station (first), the train (block), on to the hotel (final) ---
  type Part = { rides: Ride[]; from: Pt; to: Pt; min: number };
  let first: Part | null = null, block: Part | null = null, final: Part | null = null;
  const usable = (r: Route | null | undefined, a: { lat: number; lng: number }, b: { lat: number; lng: number }) => !!r?.rides?.length && km(r.rides[0].on, a) <= 1.2 && km(r.rides.at(-1)!.off, b) <= 1.2;
  if (bookedFrom && bookedTo) {
    const mid = await io.rail(ll(bookedFrom), ll(bookedTo), when(T));
    const to = !Number.isNaN(minutes(booked!.to || "")) ? (minutes(booked!.to!) - T + 1440) % 1440 : NaN;
    block = { rides: [], from: bookedFrom, to: bookedTo, min: !Number.isNaN(to) && to > 0 ? to : mid ? Math.round(mid.t / 60) : Math.round((km(bookedFrom, bookedTo) / 120) * 60) + 15 };
    if (km(A, bookedFrom) >= 1) {
      const r = await io.rail(ll(A), ll(bookedFrom), when(T - 60));
      if (usable(r, A, bookedFrom)) first = { rides: r!.rides!, from: { ...A, name: "Hotel" }, to: bookedFrom, min: runMin(r!.rides!) + 10 };
    }
    if (km(bookedTo, B) >= 1) {
      const r = await io.rail(ll(bookedTo), ll(B), when(T + block.min + 10));
      if (usable(r, bookedTo, B)) final = { rides: r!.rides!, from: bookedTo, to: { ...r!.rides!.at(-1)!.off, name: await nameOf(r!.rides!.at(-1)!.off) }, min: runMin(r!.rides!) + 8 };
    }
  } else {
    const whole = await io.rail(ll(A), ll(B), when(T));
    const all = whole?.rides || [];
    if (all.length) {
      let b0 = all.findIndex(isLong), b1 = all.reduce((n, r, k) => (isLong(r) ? k : n), -1);
      if (b0 < 0) { b0 = 0; b1 = all.length - 1; }
      const P: Pt = { ...all[b0].on, name: await nameOf(all[b0].on) }, Q: Pt = { ...all[b1].off, name: await nameOf(all[b1].off) };
      block = { rides: all.slice(b0, b1 + 1), from: P, to: Q, min: runMin(all.slice(b0, b1 + 1)) };
      if (b0 > 0 && km(all[0].on, A) <= 1.2) first = { rides: all.slice(0, b0), from: { ...A, name: "Hotel" }, to: P, min: runMin(all.slice(0, b0)) + 10 };
      const lastOff = all.at(-1)!.off;
      if (b1 < all.length - 1 && km(lastOff, B) <= 1.2) final = { rides: all.slice(b1 + 1), from: Q, to: { ...lastOff, name: await nameOf(lastOff) }, min: runMin(all.slice(b1 + 1)) + 8 };
    }
  }

  const out: ItineraryItem[] = [];
  let arrive: number, how = "";
  const cost = rides.reduce((n, x) => n + (Number(x.cost) || 0), 0);
  if (block) {
    // The way to the station and on from it, by road, where the timetable has no rides for it (a bus it doesn't know).
    const byRoad = async (a: Pt, b: Pt) => {
      const r = await io.road(a, b).catch(() => undefined), far = r ? r.km : Math.round(km(a, b) * 1.4), min = r ? Math.round(r.hours * 60) : Math.round((far / 35) * 60);
      return { text: `About ${far} km by road: ${hm(round5(Math.max(5, min)))} by taxi, longer by bus (ask at the hotel which one goes)`, min: round5(Math.max(10, min * 1.5 + 10)) };
    };
    const ridesText = async (rs: Ride[]) => {
      const parts: string[] = [];
      for (const r of rs) parts.push(`${[r.line, r.name].filter(Boolean).join(" ") || cap(modeWord(r.mode))} ${await nameOf(r.on)} → ${await nameOf(r.off)}`);
      return parts.join(", then ");
    };
    const firstFar = km(A, block.from), finalFar = km(block.to, B);
    const firstRoad = !first && firstFar >= 1 ? await byRoad({ ...A, name: "Hotel" }, block.from) : null;
    const finalRoad = !final && finalFar >= 1 ? await byRoad(block.to, { ...B, name: "Hotel" }) : null;
    const firstMin = first ? first.min : firstRoad ? firstRoad.min : Math.max(5, Math.round(firstFar * 14));
    // (Not booked: the train leaves when what they do before it is over and they have got to the station.)
    const buffer = booked || block.rides.some((r) => /HIGHSPEED|LONG_DISTANCE/.test(r.mode)) ? 20 : 10;
    if (!booked) {
      const free = Math.max(0, ...items.slice(0, s).filter((x) => !isTransfer(x)).map((x) => minutes(x.time) + (Number(x.durationMinutes) || defaultMinutes(x))).filter((n) => !Number.isNaN(n)));
      T = Math.max(T, round5(free + firstMin + buffer));
    }
    const fromName = station(block.from.name), toName = station(block.to.name);
    if (first || firstRoad) {
      out.push({
        time: clock(Math.max(0, round5(T - firstMin - buffer))), place: `Hotel → ${fromName} (${first ? [...new Set(first.rides.map((r) => modeWord(r.mode)))].join(" + ") : "bus or taxi"})`, kind: "transfer",
        description: `To the station in time for the ${clock(T)} train.`, transport: first ? `${await ridesText(first.rides)}, about ${hm(firstMin)}` : firstRoad!.text,
        durationMinutes: firstMin, cost: 0, lat: block.from.lat, lng: block.from.lng, fixed: true,
      });
    }
    // The train: the plan's own item when it already arrives there (its cost, what it says), else a new one.
    const kind = block.rides.length ? [...new Set(block.rides.map((r) => modeWord(r.mode)))].slice(0, 2).join(" + ")
      : booked && /shinkansen|bullet/i.test(booked.name) ? "Shinkansen" : booked && /\b(flight|fly|plane)\b/i.test(booked.name) ? "flight" : booked && /\b(ferry|boat)\b/i.test(booked.name) ? "ferry" : booked && /\b(bus|coach)\b/i.test(booked.name) ? "bus" : "train";
    const changes = Math.max(0, block.rides.length - 1);
    const text = block.rides.length ? `${await ridesText(block.rides)}; about ${hm(block.min)}${changes ? `, ${changes} change${changes > 1 ? "s" : ""}` : ""}` : `From ${fromName}${firstFar < 1 ? ` (walk ${Math.max(5, round5(firstFar * 14))} min from the hotel)` : ""}, about ${hm(block.min)}`;
    const own = rides.find((x) => { const k = items.indexOf(x), p = spot(k); return !!p && km(p, block!.to) <= 3 && /already booked/i.test(x.description || ""); });
    out.push({
      ...(own || {}), time: clock(T), place: own?.place || `${block.from.name.replace(/\s+Station$/i, "")} → ${block.to.name.replace(/\s+Station$/i, "")} (${kind})`, kind: "transfer",
      description: own?.description || (booked ? "" : `One ticket from ${fromName} to ${toName}. The connection is from the timetable: check the times for your day.`),
      transport: text, durationMinutes: block.min, cost: own ? own.cost : cost, lat: block.to.lat, lng: block.to.lng, fixed: true,
    });
    arrive = T + block.min;
    if (final || finalRoad) {
      const min = final ? final.min : finalRoad!.min;
      out.push({
        time: clock(round5(arrive + 10)), place: final ? `${block.to.name.replace(/\s+Station$/i, "")} → ${final.to.name.replace(/\s+Station$/i, "")} (${[...new Set(final.rides.map((r) => modeWord(r.mode)))].join(" + ")})` : `${toName} → Hotel (bus or taxi)`, kind: "transfer",
        description: "On to the hotel.", transport: final ? `${await ridesText(final.rides)}, about ${hm(min)}` : finalRoad!.text,
        durationMinutes: min, cost: 0, lat: final ? final.to.lat : B.lat, lng: final ? final.to.lng : B.lng, fixed: true,
      });
      arrive = round5(arrive + 10) + min + (final ? Math.max(3, Math.round(km(final.to, B) * 14)) : 0);
    } else arrive += Math.max(5, Math.round(finalFar * 14));
    how = `${fromName} → ${toName}${first || firstRoad ? ", with the way to the station" : ""}${final || finalRoad ? " and on to the hotel" : ""}`;
  } else {
    // No timetable for it: the plan's own rides, one after the other.
    if (!between.length || !rides.length) return "";
    let t = T;
    for (const x of rides) { x.time = clock(t); t += Number(x.durationMinutes) > 0 ? Number(x.durationMinutes) : defaultMinutes(x); out.push(x); }
    arrive = t;
    how = "the plan's own rides, one after the other";
  }

  // --- The day around it ---
  const before = [...items.slice(0, s), ...kept.map((o) => o.x)];
  const after: ItineraryItem[] = [];
  let t = arrive + 5;
  const checkIn = ci >= 0 ? items[ci] : null;
  if (checkIn) {
    const was = minutes(checkIn.time);
    checkIn.time = clock(round5(Number.isNaN(was) || moved.length || was < t ? t : was));
    if (minutes(checkIn.time) < 15 * 60 && !/\bbags?\b|luggage/i.test(checkIn.description || "")) checkIn.description = `${checkIn.description || ""} If the room isn't ready yet, leave the bags at the desk.`.trim();
    const finalStop = out.at(-1);
    if (block && finalStop && at(finalStop) && km(finalStop as { lat: number; lng: number }, B) <= 1.5) checkIn.transport = `Walk, ${Math.max(5, round5(km(finalStop as { lat: number; lng: number }, B) * 14))} min`;
    else if (block) checkIn.transport = "At the hotel";
    after.push(checkIn);
    t = minutes(checkIn.time) + 20;
  }
  // What the plan had between its rides, now from the hotel; then the rest of the day, each stop no earlier than the
  // one before it allows.
  let here: { lat: number; lng: number } = B;
  const rest = [...moved.map((o) => ({ x: o.x, i: o.i, moved: true })), ...items.map((x, i) => ({ x, i, moved: false })).filter((o) => o.i > e && o.i !== ci)];
  for (const o of rest) {
    let p = spot(o.i);
    // A meal "near" where the plan got off in between is a meal where they are now.
    const eatHere = o.moved && isMealStop(o.x) && !namedMeal(o.x.place) && (!p || km(p, B) > 3);
    if (eatHere) p = undefined;
    const far = p ? km(here, p) : 0, need = eatHere ? 5 : far < 0.1 ? 0 : far <= 1.5 ? Math.max(5, round5(far * 14)) : round5(15 + far * 4);
    const was = minutes(o.x.time);
    if (o.moved) {
      if (eatHere) {
        o.x.place = `${/dinner|supper/i.test(o.x.place) ? "Dinner" : /breakfast/i.test(o.x.place) ? "Breakfast" : /coffee|cake|snack/i.test(o.x.place) ? "Coffee" : "Lunch"} in ${short(B.city)}`;
        delete o.x.lat; delete o.x.lng; delete o.x.fixed; delete o.x.where;
        o.x.transport = "Walk, 5 min";
      } else o.x.transport = far <= 1.5 ? `Walk, ${Math.max(5, need)} min from the hotel` : `From the hotel, about ${far.toFixed(1)} km (${hm(need)})`;
    }
    if (!Number.isNaN(was)) {
      const start = o.moved || was < t + need ? round5(t + need) : was;
      o.x.time = clock(start);
      t = start + (Number(o.x.durationMinutes) > 0 ? Number(o.x.durationMinutes) : defaultMinutes(o.x));
    }
    if (p && !(isMealStop(o.x) && !namedMeal(o.x.place))) here = p;
    after.push(o.x);
  }
  const same = out.length === rides.length && out.every((x, k) => x === rides[k]) && !between.length;
  if (same) return "";
  d.items = [...before, ...out, ...after];
  // The day's name, when it names a train they no longer take.
  if (block && TRAIN_NAME.test(d.title || "") && !new RegExp(TRAIN_NAME.exec(d.title)![0], "i").test(out.map((x) => `${x.place} ${x.transport}`).join(" "))) {
    const tail = /\s(?:&|and|,)\s(.+)$/.exec(d.title)?.[1];
    d.title = `${short(A.city)} to ${short(B.city)}${tail ? ` & ${tail}` : ""}`;
  }
  return `${d.date}: the journey from ${short(A.city)} to ${short(B.city)} is ${how} (${rides.length ? `the plan had ${rides.map((x) => `"${x.place}"`).join(", ")}` : "the plan had no ride for it"})${moved.length ? `; ${moved.map((o) => `"${o.x.place}"`).join(", ")} moved to after the arrival` : ""}${dropped.length ? `; left out ${dropped.map((o) => `"${o.x.place}"`).join(", ")} (a stop in the middle of the journey)` : ""}.`;
}

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);
