// The checked planner's road sense and what follows from it: which travel day a stop on the way belongs to, which
// stay a day trip is made from, where stops named after towns are, days that go too far or sit empty, real
// restaurants for meals without one, and the opening hours found online read before any day is rewritten.
import { describe, expect, it } from "vitest";
import type { Day, Place } from "../shared/types";
import { km } from "../shared/route";
import { buildFrames, placeDayTrips, placeWayStops } from "../server/ai/checked/frames";
import { closedOnly, contextFor, fillGaps, finishDay, nameMeals, prepareFrames } from "../server/ai/checked/planner";
import { type Located, resolveDays, spotKey } from "../server/ai/checked/resolve";
import { isFrameDrive, nameParts, tidyProse, townCore } from "../server/ai/checked/text";
import { type CheckContext, orderByRoute, shiftTimes, stayNotDrive, validatePlan } from "../server/ai/checked/validate";
import { eateries } from "../server/trip/nearby";
import { NO_PREFS, softenMix } from "../server/trip/prefs";
import { minutes } from "../server/ai/checked/text";
import { frameLine } from "../server/ai/checked/prompts";
import { ANNECY, CHAMONIX, GENOA, LYON, TURIN, fakeGeo, fakeRoute, fixturePlaces, fixtureTrip, goodPlan, stop } from "./fixtures/checked-trip";

const ISOLA = { lat: 45.89, lng: 8.52 };
const locate = async (name: string, near: { lat: number; lng: number }) => (await fakeGeo(name, undefined, null, "town")) || (await fakeGeo(name, undefined, [near.lat, near.lng], "stop"));
const codes = (issues: { code: string; date?: string }[], date: string) => issues.filter((x) => x.date === date).map((x) => x.code);

describe("a stop on the way, by road", () => {
  it("goes on the travel day it adds the least driving to, whatever leg the page's straight lines picked", async () => {
    // Asti lies between Turin and Genoa; the request has it on the drive Annecy → Turin (45 km past Turin).
    const trip = fixtureTrip();
    const places: Place[] = [...fixturePlaces, { title: "Asti", lat: 44.9, lng: 8.2 }];
    trip.mustSee = [...trip.mustSee, "Asti"];
    trip.mustSeeRoute = { ...trip.mustSeeRoute, Asti: { how: "way", onWay: true, leg: { from: "Annecy, France", to: "Turin, Italy", date: "2030-06-14", detourKm: 90, legKm: 160 } } };
    const frames = buildFrames(trip, places);
    expect(frames[4].legs[0].stops.map((s) => s.name)).toEqual(["Chamonix, France", "Asti"]);
    const notes = await placeWayStops(frames, trip, fakeRoute);
    expect(frames[4].legs[0].stops.map((s) => s.name)).toEqual(["Chamonix, France"]);
    expect(frames[7].legs[0].stops.map((s) => s.name)).toEqual(["Asti"]);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/"Asti" is a stop on the drive Turin → Genoa on 2030-06-17 \(adds about \d+ min by road\), not on 2030-06-14/);
    // What the prompts say about it follows.
    expect(trip.mustSeeRoute!.Asti.leg).toMatchObject({ from: "Turin, Italy", to: "Genoa, Italy", date: "2030-06-17" });
    // Chamonix, which is where the page put it, stays.
    expect(trip.mustSeeRoute!["Chamonix, France"].leg!.date).toBe("2030-06-14");
  });
});

describe("a day trip, from the stay it is nearest to", () => {
  it("moves to a much nearer stay with a full day to spare, and stays when there is none", async () => {
    // Chamonix as a day trip from Lyon (2 h 50 by the fake roads): an hour from Annecy, which has a free full day.
    const trip = fixtureTrip();
    trip.stays[0].dayTrips = [{ place: "Chamonix", mode: "car" }];
    // Portofino from Turin: Genoa is nearer but has no full day, so it stays.
    trip.stays[2].dayTrips = [{ place: "Portofino", mode: "car" }];
    const frames = buildFrames(trip, fixturePlaces);
    const { notes, moves } = await placeDayTrips(frames, trip, fakeRoute, locate);
    expect(moves).toEqual([{ place: "Chamonix", from: "Lyon, France", to: "Annecy, France" }]);
    expect(notes[0]).toMatch(/The day trip to Chamonix is planned from Annecy \((?:\d h )?\d+ min by car each way, routing service\) instead of Lyon \(2 h \d\d min\)/);
    expect(frames.find((f) => f.date === "2030-06-11")!.dayTrips).toEqual([]);
    expect(frames.find((f) => f.date === "2030-06-13")).toMatchObject({ dayTrips: ["Chamonix"], tripSpots: [{ name: "Chamonix", lat: CHAMONIX.lat }] });
    expect(frames.find((f) => f.date === "2030-06-15")!.tripSpots).toMatchObject([{ name: "Portofino", drive: { km: expect.any(Number) } }]);
    expect(trip.stays[1].dayTrips).toEqual([{ place: "Chamonix", mode: "car" }]);
    // Asked again with the stays as they are now (the page took the move over): nothing moves back or doubles.
    const again = buildFrames(trip, fixturePlaces);
    expect((await placeDayTrips(again, trip, fakeRoute, locate)).moves).toEqual([]);
    expect(again.find((f) => f.date === "2030-06-13")!.tripSpots).toHaveLength(1);
  });
  it("doesn't move one that only part of the group makes, or one by train", async () => {
    const trip = fixtureTrip();
    trip.stays[0].dayTrips = [{ place: "Chamonix", mode: "train" }];
    const frames = buildFrames(trip, fixturePlaces);
    expect((await placeDayTrips(frames, trip, fakeRoute, locate)).moves).toEqual([]);
  });
});

describe("stops named after towns", () => {
  const input = async (trip = fixtureTrip()) => {
    const frames = buildFrames(trip, fixturePlaces);
    await prepareFrames(frames, trip, fakeRoute, fakeGeo);
    return { frames, stays: trip.stays, saved: fixturePlaces, nearby: [], countries: "fr,it", geo: fakeGeo };
  };
  const day = (date: string, items: Day["items"]): Day => ({ date, city: "", title: "", estimatedCost: 0, items });
  const where = (located: Located, date: string, i: number) => located.get(spotKey(date, i));

  it("puts a day trip's town, a part of it no map names, and the dinner back in town where they are", async () => {
    const trip = fixtureTrip();
    trip.stays[2].dayTrips = [{ place: "Isola Bella", mode: "car" }];
    const d = day("2030-06-15", [
      { time: "09:30", place: "Isola Bella", kind: "sight", description: "", transport: "Drive from Turin, 1 h 55 min" },
      { time: "11:00", place: "Isola Bella Old Town", kind: "sight", description: "", transport: "Walk, 5 min" },
      { time: "12:30", place: "Lunch in Isola Bella", kind: "meal", description: "", transport: "Walk, 5 min" },
      { time: "19:30", place: "Dinner in Turin", kind: "meal", description: "", transport: "Drive from Isola Bella, 1 h 55 min" },
      { time: "21:00", place: "Turin Old Town", kind: "sight", description: "", transport: "Walk, 5 min" },
    ]);
    const { located } = await resolveDays([d], await input(trip));
    expect(where(located, d.date, 0)).toMatchObject({ lat: ISOLA.lat, lng: ISOLA.lng, how: "geocoded" });
    expect(km(where(located, d.date, 1)!, ISOLA)).toBeLessThan(2);
    expect(km(where(located, d.date, 2)!, ISOLA)).toBeLessThan(2);
    expect(where(located, d.date, 3)).toMatchObject({ how: "near", rough: true, lat: TURIN.lat });
    expect(km(where(located, d.date, 4)!, TURIN)).toBeLessThan(2);
    // With a geocoder that knows no "Old Town" by that name (the real one mostly doesn't): the town's own middle.
    const base = await input(trip);
    const fresh = day(d.date, d.items.map(({ lat, lng, fixed, ...x }) => x));
    const r2 = await resolveDays([fresh], { ...base, geo: async (q, cc, near, kind) => (kind === "stop" && /old town/i.test(q) ? null : fakeGeo(q, cc, near, kind)) });
    expect(where(r2.located, d.date, 1)).toMatchObject({ lat: ISOLA.lat, lng: ISOLA.lng, how: "geocoded", name: "Isola Bella" });
    expect(where(r2.located, d.date, 4)).toMatchObject({ lat: TURIN.lat, lng: TURIN.lng, name: "Turin" });
  });
  it("looks a stop after a long drive up in the day-trip town the stated time fits, and what follows there too", async () => {
    const trip = fixtureTrip();
    trip.stays[2].dayTrips = [{ place: "Portofino", mode: "car" }, { place: "Isola Bella", mode: "car" }];
    const d = day("2030-06-15", [
      // 1 h 55 min: Isola Bella (about 1 h 55 by the fake roads), not Portofino (some 3 h), not Turin itself.
      { time: "09:30", place: "Borromeo Palace", kind: "sight", description: "", transport: "Drive from Turin, 1 h 55 min" },
      { time: "12:30", place: "Lunch near the pier", kind: "meal", description: "", transport: "Walk, 5 min" },
      { time: "19:30", place: "Piazza Castello", kind: "sight", description: "", transport: "Drive, 1 h 55 min" },
    ]);
    const { located } = await resolveDays([d], await input(trip));
    expect(km(where(located, d.date, 0)!, ISOLA)).toBeLessThan(2);
    expect(km(where(located, d.date, 1)!, ISOLA)).toBeLessThan(2);
    expect(km(where(located, d.date, 2)!, TURIN)).toBeLessThan(2); // and back
    // The day trip's place written as the way there, a ride up to its summit, and lunch "at" it are all there.
    const up = day("2030-06-16", [
      { time: "08:00", place: "Isola Bella", kind: "transfer", description: "", transport: "Drive from Turin, 1 h 55 min" },
      { time: "10:00", place: "Lakeside → Isola Bella Summit (cable car)", kind: "transfer", description: "", transport: "Cable car, 15 min" },
      { time: "12:00", place: "Lunch at Isola Bella Summit", kind: "meal", description: "", transport: "Walk, 0 min" },
    ]);
    const base = await input(trip);
    const r = await resolveDays([up], { ...base, geo: async (q, cc, near, kind) => (kind === "stop" ? null : fakeGeo(q, cc, near, kind)) });
    expect(where(r.located, up.date, 0)).toMatchObject({ lat: ISOLA.lat, lng: ISOLA.lng });
    expect(where(r.located, up.date, 1)).toMatchObject({ lat: ISOLA.lat, lng: ISOLA.lng });
    expect(where(r.located, up.date, 2)).toMatchObject({ lat: ISOLA.lat, how: "near", rough: true });
  });
  it("finds a town the day wasn't known to go to within what the drive allows, and a name the town's own search misses", async () => {
    const d = day("2030-06-15", [
      { time: "10:00", place: "Chamonix Old Town", kind: "sight", description: "", transport: "Drive from Turin, 2 h" },
      { time: "12:30", place: "Lunch in Chamonix", kind: "meal", description: "", transport: "Walk, 5 min" },
    ]);
    // (As the real geocoder: no "Chamonix Old Town" in Turin.)
    const base = await input();
    const { located } = await resolveDays([d], { ...base, geo: async (q, cc, near, kind) => (kind === "stop" && /chamonix/i.test(q) ? null : fakeGeo(q, cc, near, kind)) });
    expect(km(where(located, d.date, 0)!, CHAMONIX)).toBeLessThan(2);
    expect(km(where(located, d.date, 1)!, CHAMONIX)).toBeLessThan(2);
    // "Faraway" is a town too, but no 30-minute drive from Turin.
    const far = day("2030-06-16", [{ time: "10:00", place: "Faraway Old Town", kind: "sight", description: "", transport: "Drive, 30 min" }]);
    const r2 = await resolveDays([far], { ...base, geo: async (q, cc, near, kind) => (kind === "stop" ? null : fakeGeo(q, cc, near, kind)) });
    expect(where(r2.located, far.date, 0)).toBeUndefined();
    // A mountain 15 km out isn't "in" the town for the geocoder: the name alone, searched around the town, finds it.
    const peak = day("2030-06-16", [{ time: "10:00", place: "Sacra Summit Abbey", kind: "sight", description: "" }]);
    const asked: string[] = [];
    const r3 = await resolveDays([peak], { ...base, geo: async (q, cc, near, kind) => { asked.push(q); return kind === "stop" && !/,/.test(q) ? { lat: TURIN.lat + 0.1, lng: TURIN.lng, name: "Sacra Summit Abbey", label: "Sacra Summit Abbey, Susa Valley", country: "", cc: "it", kind: "attraction" } : null; } });
    expect(asked.slice(0, 2)).toEqual(["Sacra Summit Abbey, Turin", "Sacra Summit Abbey"]);
    expect(where(r3.located, peak.date, 0)).toMatchObject({ lat: TURIN.lat + 0.1, how: "geocoded" });
  });
  it("doesn't walk to a day trip's town from the stay, nor take a street for the place that shares its start", async () => {
    const trip = fixtureTrip();
    trip.stays[2].dayTrips = [{ place: "Isola Bella", mode: "car" }];
    const d = day("2030-06-15", [
      { time: "10:00", place: "Museo Egizio", kind: "sight", description: "", transport: "Walk, 10 min" },
      // Found only near Isola Bella (110 km off): not a 15-minute walk from the museum in Turin.
      { time: "13:00", place: "Gasthaus Lago", kind: "meal", description: "", transport: "Walk, 15 min" },
      { time: "15:00", place: "Palazzo Reale", kind: "sight", description: "", transport: "Walk, 10 min" },
    ]);
    const base = await input(trip);
    const geo: typeof fakeGeo = async (q, cc, near, kind) => {
      if (kind === "stop" && /gasthaus lago/i.test(q)) return near && km({ lat: near[0], lng: near[1] }, ISOLA) < 5 ? { lat: ISOLA.lat + 0.004, lng: ISOLA.lng, name: "Gasthaus Lago", label: "Gasthaus Lago, Isola Bella", country: "", cc: "it", kind: "restaurant" } : null;
      return fakeGeo(q, cc, near, kind);
    };
    const { located } = await resolveDays([d], { ...base, geo });
    expect(where(located, d.date, 1)).toBeUndefined();
    expect(km(where(located, d.date, 2)!, TURIN)).toBeLessThan(2); // and the day goes on in Turin
    const { sameName } = await import("../server/ai/checked/resolve");
    expect(sameName("Brauhaus St. Peter", { name: "Bräuhausstraße", label: "Bräuhausstraße, Salzburg" })).toBe(false);
    expect(sameName("Eibsee Lake", { name: "Eibseestraße", label: "" })).toBe(false);
    expect(sameName("Prešeren Square", { name: "Prešernov trg", label: "" })).toBe(true);
  });
  it("looks the day trip's stops up in the day trip's town, by the ride's station or the day's title", async () => {
    const trip = fixtureTrip();
    trip.stays[2].dayTrips = [{ place: "Isola Bella", mode: "train" }, { place: "Portofino", mode: "car" }];
    const items = (first: string): Day["items"] => [
      { time: "08:30", place: first, kind: "transfer", description: "", transport: "Train, 1 h 15 min" },
      // The fake geocoder finds any name near any town it is asked about: only the town decides.
      { time: "10:00", place: "San Marco Square", kind: "sight", description: "", transport: "Walk, 20 min" },
      { time: "12:30", place: "Trattoria del Ponte", kind: "meal", description: "", transport: "Walk, 5 min" },
      { time: "19:30", place: "Dinner in Turin", kind: "meal", description: "", transport: "Train, 1 h 15 min" },
    ];
    const base = await input(trip);
    // A station named after the town.
    const a: Day = { ...day("2030-06-15", items("Turin Porta Nuova → Isola Bella Centrale (train)")), title: "A day out" };
    const ra = await resolveDays([a], base);
    for (const i of [0, 1, 2]) expect(km(where(ra.located, a.date, i)!, ISOLA)).toBeLessThan(2);
    expect(km(where(ra.located, a.date, 3)!, TURIN)).toBeLessThan(2);
    // A station by a name of its own, on a day whose title names the day trip.
    const b: Day = { ...day("2030-06-16", items("Mestre → Santa Lucia (train)")), title: "Isola Bella Day Trip" };
    const rb = await resolveDays([b], base);
    for (const i of [1, 2]) expect(km(where(rb.located, b.date, i)!, ISOLA)).toBeLessThan(2);
    // Without either, the stops stay in town (and aren't looked for in a day trip's town).
    const c: Day = { ...day("2030-06-16", items("Mestre → Santa Lucia (train)")), title: "A day out" };
    const asked: string[] = [];
    await resolveDays([c], { ...base, geo: async (q, cc, near, kind) => { asked.push(q); return fakeGeo(q, cc, near, kind); } });
    expect(asked.filter((q) => /San Marco Square/.test(q)).every((q) => !/Isola|Portofino/.test(q))).toBe(true);
  });
  it("takes a name looked up by itself only when the place is near (or the way there is a ride or a drive)", async () => {
    const base = await input();
    const hit = (dLat: number): typeof fakeGeo => async (q, _cc, _near, kind) => (kind === "stop" && !/,/.test(q) ? { lat: TURIN.lat + dLat, lng: TURIN.lng, name: "Museo Civico", label: "Museo Civico, Somewhere", country: "", cc: "it", kind: "museum" } : null);
    const d = (transport: string) => day("2030-06-15", [{ time: "10:00", place: "Museo Civico", kind: "sight", description: "", transport }]);
    // 25 km up the valley after "a 10-minute walk": another town's museum.
    expect(where((await resolveDays([d("Walk, 10 min")], { ...base, geo: hit(0.23) })).located, "2030-06-15", 0)).toBeUndefined();
    expect(where((await resolveDays([d("Walk, 10 min")], { ...base, geo: hit(0.03) })).located, "2030-06-15", 0)).toBeDefined();
    expect(where((await resolveDays([d("Drive, 35 min")], { ...base, geo: hit(0.23) })).located, "2030-06-15", 0)).toBeDefined();
  });
  it("reads names: the town a stop means, another name in brackets, the planner's own drives", () => {
    expect(townCore("Salzburg Old Town")).toBe("salzburg");
    expect(townCore("Hallstatt Village & Lake View")).toBe("hallstatt");
    expect(townCore("Venice, Italy")).toBe("venice");
    expect(townCore("Zugspitze Summit")).toBe("zugspitze");
    expect(townCore("Zugspitze Summit", true)).toBe(""); // a summit is a place of its own unless the town is the day's
    expect(townCore("Ortisei Old Town", true)).toBe("ortisei");
    expect(townCore("Old Town")).toBe("");
    expect(nameParts("Lucerne Museum of Art (Kunstmuseum Luzern)")).toEqual(["Lucerne Museum of Art", "Kunstmuseum Luzern"]);
    expect(nameParts("Hallstatt Salt Mine (Optional)")).toEqual(["Hallstatt Salt Mine"]);
    expect(isFrameDrive({ kind: "transfer", place: "Verona → Bolzano (car)", description: "1 h 41 min, 153 km (routing service)." })).toBe(true);
    expect(isFrameDrive({ kind: "transfer", place: "Verona → Bolzano (car)", description: "A scenic drive up the valley." })).toBe(false);
    expect(isFrameDrive({ kind: "transfer", place: "Split → Hvar (ferry)", description: "1 h (routing service)." })).toBe(false);
  });
});

describe("days that go too far, to another stay's day trip, or sit empty", () => {
  // (As the real geocoder: a town's name isn't found as a sight in another town.)
  const geo: typeof fakeGeo = async (q, cc, near, kind) => (kind === "stop" && /^(lyon|chamonix)\b/i.test(q) ? null : fakeGeo(q, cc, near, kind));
  const ctxFor = async (days: Day[], trip = fixtureTrip()) => {
    const frames = buildFrames(trip, fixturePlaces);
    await prepareFrames(frames, trip, fakeRoute, geo);
    return (await contextFor({ trip, places: fixturePlaces, frames, route: fakeRoute, geo }, days)).ctx;
  };
  it("sends back a day trip hours away and one that belongs to another stay", async () => {
    const trip = fixtureTrip();
    trip.stays[1].dayTrips = [{ place: "Chamonix", mode: "car" }];
    const days = goodPlan();
    // From Turin to Lyon (some 220 km) for the afternoon; and Chamonix, Annecy's day trip, on a day in Turin.
    days[5].items[3] = stop("14:30", "Lyon", "sight", TURIN, { transport: "Drive, 3 h 30 min" });
    days[6].items[3] = stop("14:30", "Chamonix", "sight", TURIN, { transport: "Drive, 2 h" });
    const ctx = await ctxFor(days, trip);
    const found = validatePlan(days, ctx);
    expect(codes(found, "2030-06-15")).toContain("far-day-trip");
    expect(found.find((x) => x.code === "far-day-trip")!.message).toMatch(/"Lyon" is about 2\d\d km from Turin, where they sleep: hours of driving each way/);
    expect(codes(found, "2030-06-16")).toContain("foreign-day-trip");
    expect(found.find((x) => x.code === "foreign-day-trip")!.message).toMatch(/"Chamonix" is the day trip to Chamonix, which is planned from Annecy/);
    // The day it belongs to is fine with it.
    expect(codes(found, "2030-06-13")).not.toContain("foreign-day-trip");
    // A day out that ends with dinner back in town ends where they sleep; without it, it doesn't.
    const out = goodPlan();
    out[6].items = [stop("09:30", "Isola Bella", "sight", ISOLA, { transport: "Drive, 1 h 55 min", durationMinutes: 240 }), stop("13:30", "Lunch by the lake", "meal", ISOLA), stop("15:00", "Borromeo Gardens", "sight", ISOLA, { durationMinutes: 120 }), stop("19:45", "Dinner in Turin", "meal", TURIN, { transport: "Drive, 1 h 55 min" })];
    const located = new Map(out.flatMap((d) => d.items.map((x, i) => [spotKey(d.date, i), { lat: x.lat!, lng: x.lng!, how: (x.kind === "meal" ? "near" : "geocoded") as "near" | "geocoded", name: x.place }] as const)));
    expect(codes(validatePlan(out, { ...(await ctxFor(goodPlan())), located }), "2030-06-16")).not.toContain("wrong-base");
    out[6].items.pop();
    expect(codes(validatePlan(out, { ...(await ctxFor(goodPlan())), located }), "2030-06-16")).toContain("wrong-base");
    // Getting off the boat at the place it goes to takes no time.
    const ride = goodPlan();
    ride[6].items = [stop("09:00", "Turin → Isola Bella (ferry)", "transfer", ISOLA, { durationMinutes: 60 }), stop("10:00", "Isola Bella", "sight", { lat: ISOLA.lat + 0.02, lng: ISOLA.lng }), ...ride[6].items.slice(2)];
    const at = new Map(ride.flatMap((d) => d.items.map((x, i) => [spotKey(d.date, i), { lat: x.lat!, lng: x.lng!, how: "geocoded" as const, name: x.place }] as const)));
    expect(validatePlan(ride, { ...(await ctxFor(goodPlan())), located: at }).filter((x) => x.date === "2030-06-16" && x.code === "no-time-between" && /"Isola Bella" starts/.test(x.message))).toEqual([]);
  });
  it("sends back a morning that starts at noon and an afternoon left empty, not a day one big thing fills", async () => {
    const days = goodPlan();
    days[5].items = days[5].items.slice(2); // lunch at 12:30 is the first stop
    days[6].items.splice(3, 1);             // nothing between lunch and dinner
    const found = validatePlan(days, await ctxFor(days));
    expect(codes(found, "2030-06-15")).toContain("late-start");
    expect(found.find((x) => x.code === "late-start")!.message).toMatch(/first stop is "Trattoria 2030-06-15" at 12:30: the morning is empty/);
    expect(codes(found, "2030-06-16")).toContain("idle-gap");
    expect(found.find((x) => x.code === "idle-gap")!.message).toMatch(/Nothing is planned between 13:30 and 19:00/);
    expect(found.filter((x) => /late-start|idle-gap/.test(x.code)).every((x) => x.severity === "repair")).toBe(true);
    // Travelers whose days start at 11:30 are not late at 12:30.
    expect(codes(validatePlan(days, { ...(await ctxFor(days)), dayStart: "11:30" }), "2030-06-15")).not.toContain("late-start");
    // The trip's first day isn't late at noon: they arrive then (their requests say when), and the prompt says so.
    const arriving = await ctxFor(days);
    arriving.frames = arriving.frames.map((f) => (f.date === "2030-06-15" ? { ...f, first: true } : f));
    expect(codes(validatePlan(days, arriving), "2030-06-15")).not.toContain("late-start");
    expect(frameLine(arriving.frames.find((f) => f.date === "2030-06-15")!)).toMatch(/first day of the trip: they arrive today/);
    // A long drive between two stops isn't empty time.
    const drive = goodPlan();
    drive[6].items.splice(3, 1);
    drive[6].items[3] = { ...drive[6].items[3], transport: "Drive, 3 h 30 min" };
    expect(codes(validatePlan(drive, await ctxFor(drive)), "2030-06-16")).not.toContain("idle-gap");
  });
  it("wants each sight a town is known for on a day, unless it was left out on purpose", async () => {
    const days = goodPlan();
    const ctx: CheckContext = { ...(await ctxFor(days)), essentials: [{ town: "Turin", place: "Mole Antonelliana" }, { town: "Lyon", place: "Old Town walk 2030-06-10" }] };
    const found = validatePlan(days, ctx).filter((x) => x.code === "essential-missing");
    // Asked for on a full day in Turin; the one that is planned raises nothing.
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: "repair", date: "2030-06-15" });
    expect(found[0].message).toMatch(/"Mole Antonelliana" is one of the sights Turin is known for and isn't on any day/);
    expect(validatePlan(days, { ...ctx, unused: ["Mole Antonelliana"] }).filter((x) => x.code === "essential-missing")).toEqual([]);
    days[6].items[3] = stop("14:30", "Mole Antonelliana", "sight", TURIN);
    expect(validatePlan(days, { ...ctx, located: (await ctxFor(days)).located }).filter((x) => x.code === "essential-missing")).toEqual([]);
  });
});

describe("a real restaurant for a meal without one", () => {
  const el = (name: string, dLat: number, tags: Record<string, string>) => ({ lat: TURIN.lat + dLat, lon: TURIN.lng, tags: { name, ...tags } });
  // ~110 m per 0.001° of latitude.
  const around = async () => [
    el("Caffè Presto", 0.0005, { amenity: "cafe", opening_hours: "Mo-Su 18:00-23:00" }),            // nearest, closed at lunch
    el("Osteria Vicina", 0.001, { amenity: "restaurant", cuisine: "italian" }),                      // near, no diet tag
    el("Verde", 0.003, { amenity: "restaurant", cuisine: "italian", "diet:vegetarian": "yes" }),     // 330 m, suits
    el("Burger Stop", 0.0008, { amenity: "fast_food" }),
    el("Trattoria Lontana", 0.03, { amenity: "restaurant", "diet:vegetarian": "only" }),             // 3 km: too far
  ];
  const plan = () => {
    const days = goodPlan();
    days[5].items[2] = stop("12:30", "Lunch near Museo Egizio", "meal", TURIN, { description: "Something quick." });
    days[5].items[4] = stop("19:00", "Dinner near the hotel", "meal", TURIN);
    days[6].items[2] = stop("12:30", "Picnic lunch by the river", "meal", TURIN);
    return days;
  };
  // (Only the two days in Turin are placed: a meal whose place isn't known is left alone.)
  const ctxOf = (days: Day[]): CheckContext => {
    const located: Located = new Map();
    for (const d of days.slice(5, 7)) d.items.forEach((_, i) => located.set(spotKey(d.date, i), { lat: TURIN.lat, lng: TURIN.lng, how: "near", name: "Turin" }));
    return { frames: [], stays: [], mustSee: [], skip: [], saved: [], pace: "balanced", dailyBudget: 0, known: "", located, hops: {} };
  };
  it("picks one that suits their diet, is open then and isn't used yet; says where it came from", async () => {
    const days = plan(), ctx = ctxOf(days);
    const trip = { ...fixtureTrip(), nearby: [], prefs: { ...NO_PREFS, diet: ["vegetarian" as const] } };
    const notes = await nameMeals(trip, ctx, days, around);
    // Lunch: the one tagged vegetarian, though two are nearer (one closed then, one not tagged).
    expect(days[5].items[2]).toMatchObject({ place: "Verde", kind: "meal", fixed: true, lat: TURIN.lat + 0.003 });
    expect(days[5].items[2].description).toMatch(/^Something quick\. Verde \(restaurant, italian, vegetarian options\) is about 350 m from Museo Egizio: picked from OpenStreetMap, which has no ratings, so check reviews first\.$/);
    expect(ctx.located!.get(spotKey("2030-06-15", 2))).toMatchObject({ how: "poi", name: "Verde" });
    // Dinner: Verde is used; the café isn't a place for dinner; the osteria is, and the stop says it isn't tagged.
    expect(days[5].items[4].place).toBe("Osteria Vicina");
    expect(days[5].items[4].description).toMatch(/Not tagged as catering for their diet: ask before sitting down\.$/);
    // Vegan (or gluten-free, halal, kosher) takes only a place tagged for it: with none near, the meal stays as written.
    const strict = plan(), strictCtx = ctxOf(strict);
    await nameMeals({ ...fixtureTrip(), nearby: [], prefs: { ...NO_PREFS, diet: ["vegan" as const] } }, strictCtx, strict, around);
    expect(strict[5].items[2].place).toBe("Lunch near Museo Egizio");
    expect(strict[5].items[4].place).toBe("Dinner near the hotel");
    // A picnic stays a picnic; named restaurants stay as they are.
    expect(days[6].items[2].place).toBe("Picnic lunch by the river");
    expect(days[0].items[2].place).toBe("Trattoria 2030-06-10");
    expect(notes).toEqual(["2 of 2 meals without a restaurant got a real one near where they are then (OpenStreetMap; no ratings there, so check reviews)."]);
  });
  it("takes the country's own cooking before a chain or a counter that is nearer", async () => {
    const days = plan(), ctx = ctxOf(days);
    ctx.frames = [{ date: "2030-06-15", countries: ["IT"] } as any];
    await nameMeals({ ...fixtureTrip(), nearby: [] }, ctx, days, async () => [
      el("Burger Republic", 0.0003, { amenity: "restaurant", cuisine: "burger", brand: "Burger Republic" }),
      el("Canton Take-Away", 0.0004, { amenity: "restaurant", cuisine: "chinese" }),
      el("Sushi Place", 0.0006, { amenity: "restaurant", cuisine: "sushi" }),
      el("Osteria del Borgo", 0.002, { amenity: "restaurant", cuisine: "italian;regional" }),
    ]);
    expect(days[5].items[2].place).toBe("Osteria del Borgo");
    expect(days[5].items[4].place).toBe("Sushi Place");
  });
  it("leaves the meal as it was when nothing real is near, or the servers don't answer", async () => {
    const days = plan(), ctx = ctxOf(days);
    expect(await nameMeals({ ...fixtureTrip(), nearby: [] }, ctx, days, async () => null)).toEqual([]);
    expect(days[5].items[2].place).toBe("Lunch near Museo Egizio");
    expect(await nameMeals({ ...fixtureTrip(), nearby: [] }, ctx, days, async () => [el("Trattoria Lontana", 0.03, { amenity: "restaurant" })])).toEqual([]);
  });
  it("ranks places to eat with their diets first", () => {
    const list = eateries([el("A", 0, { amenity: "restaurant" }), el("B", 0, { amenity: "restaurant", "diet:vegan": "only", "diet:gluten_free": "yes" }), el("Museum", 0, { tourism: "museum" })], { ...NO_PREFS, diet: ["vegan", "gluten_free"] });
    expect(list.map((p) => [p.name, p.suits])).toEqual([["A", false], ["B", true]]);
    expect(list[1].extras).toEqual(["fully vegan", "gluten-free options"]);
  });
});

describe("what code puts into a day itself", () => {
  const ctxFor = async (days: Day[], trip = fixtureTrip()) => {
    const frames = buildFrames(trip, fixturePlaces);
    await prepareFrames(frames, trip, fakeRoute, fakeGeo);
    return (await contextFor({ trip, places: fixturePlaces, frames, route: fakeRoute, geo: fakeGeo }, days)).ctx;
  };
  it("a must-see on the way that the day left out, with the drives around it", async () => {
    const trip = fixtureTrip();
    const days = goodPlan();
    // The travel day Annecy → Turin without Chamonix (and without its lunch there).
    days[4].items = [stop("09:00", "Hotel check-out", "other", ANNECY, { durationMinutes: 15 }), ...days[4].items.slice(2)];
    const ctx = await ctxFor(days, trip);
    const d = days[4];
    const notes = finishDay(d, ctx.frames[4], trip, ctx.located!, ctx.hops, { places: [{ title: "Chamonix, France", note: "The Mont Blanc view", lat: CHAMONIX.lat, lng: CHAMONIX.lng }] });
    expect(d.items.map((x) => x.place)).toEqual(["Hotel check-out", "Annecy → Chamonix (car)", "Chamonix", "Chamonix → Turin (car)", "Hotel check-in Turin", "Dinner 06-14"]);
    // It arrives when the drive from the check-out is done, and says where it came from.
    expect(d.items[1]).toMatchObject({ time: "09:15", durationMinutes: 60 });
    expect(d.items[2]).toMatchObject({ time: "10:15", kind: "sight", fromList: true, fixed: true, lat: CHAMONIX.lat });
    expect(d.items[2].description).toMatch(/^The Mont Blanc view\. A stop on the way you marked as a must-see: the plan had left it out/);
    expect(notes.join(" ")).toMatch(/added your must-see "Chamonix" as a stop on the drive Annecy → Turin/);
    expect(ctx.located!.get(spotKey(d.date, 2))).toMatchObject({ how: "saved", lat: CHAMONIX.lat });
    expect(validatePlan(days, ctx).filter((x) => x.code === "must-see-missing")).toEqual([]);
    // Left out on purpose (the outline's "unused"): it stays out.
    const again = goodPlan();
    again[4].items = [stop("09:00", "Hotel check-out", "other", ANNECY, { durationMinutes: 15 }), ...again[4].items.slice(2)];
    const ctx2 = await ctxFor(again, trip);
    finishDay(again[4], ctx2.frames[4], trip, ctx2.located!, ctx2.hops, { unused: ["Chamonix, France"] });
    expect(again[4].items.map((x) => x.place)).not.toContain("Chamonix");
  });
  it("a usual length for a visit the model made as long as the drive there, and drives that follow their stops", async () => {
    const days = goodPlan();
    const ctx = await ctxFor(days);
    const d = days[4], routed = ctx.hops![spotKey(d.date, 0)];
    d.items[0].durationMinutes = Math.round(routed); // "Chamonix, 1 h 00" after a drive of an hour
    expect(stayNotDrive(days, ctx)).toEqual([`2030-06-14: "Chamonix" was given 1 h 00 min, exactly the drive there; made it 1 h 15 min.`]);
    expect(d.items[0].durationMinutes).toBe(75);
    d.items[0].durationMinutes = 120;
    expect(stayNotDrive(days, ctx)).toEqual([]);
    // After the frame's drives are in, a stop that has to start later takes its drive with it.
    finishDay(d, ctx.frames[4], fixtureTrip(), ctx.located!, ctx.hops);
    const checkIn = d.items.find((x) => /check-in/.test(x.place))!, drive = d.items[d.items.indexOf(checkIn) - 1];
    checkIn.time = "13:00"; // too early for the two-hour drive from Chamonix after lunch
    drive.time = "11:01";
    const notes = shiftTimes(days, ctx);
    expect(notes.join(" ")).toMatch(/"Hotel check-in Turin" moved from 13:00 to 1[45]:\d\d \(getting there from Lunch in Chamonix 06-14/);
    expect(minutes(drive.time) + drive.durationMinutes!).toBe(minutes(checkIn.time));
  });
  it("a well-known place nearby for hours left empty in town, not on a day out", async () => {
    const trip = fixtureTrip();
    const sight = (name: string, dLat: number, more: object = {}) => ({ name, kind: "museum", extras: [], lat: TURIN.lat + dLat, lng: TURIN.lng, known: true, ...more });
    trip.nearby = [{ city: "Turin, Italy", food: [], sights: [
      sight("Museum 2030-06-15", 0.001),                                  // already on another day
      sight("Little Local Collection", 0.001, { known: false }),          // not well known
      sight("Night Gallery", 0.001, { hours: "Mo-Su 19:00-23:00" }),      // closed in the afternoon
      sight("Far Palace", 0.08),                                          // 9 km out
      sight("Palazzo Madama", 0.004, { kind: "palace", hours: "Mo-Su 10:00-18:00" }),
      sight("Mole Antonelliana", 0.006, { kind: "tower" }),
    ] }];
    const days = goodPlan();
    days[6].items.splice(3, 1);             // nothing between lunch (until 13:30) and dinner at 19:00
    days[5].items = days[5].items.slice(2); // lunch at 12:30 is the first stop
    const ctx = await ctxFor(days, trip);
    const notes = fillGaps(trip, ctx, days);
    // The empty morning of the 15th comes first: the palace opens at 10:00, so the tower (open as far as known) goes
    // in there; the 16th's afternoon then gets the palace. Nothing is used twice, and nothing unknown, far or closed.
    expect(days[5].items[0]).toMatchObject({ place: "Mole Antonelliana", time: "09:40", durationMinutes: 45, kind: "sight", fixed: true, transport: "Walk, 10 min" });
    expect(days[5].items[1].place).toBe("Trattoria 2030-06-15");
    expect(days[6].items.map((x) => x.place)).toEqual(["Old Town walk 2030-06-16", "Museum 2030-06-16", "Trattoria 2030-06-16", "Palazzo Madama", "Bistro 2030-06-16"]);
    expect(days[6].items[3]).toMatchObject({ time: "13:35", durationMinutes: 90, kind: "sight", fixed: true, transport: "Walk, 5 min" });
    expect(days[6].items[3].description).toMatch(/^Palace; hours Mo-Su 10:00-18:00\. One of the well-known places near where you are then \(OpenStreetMap\), added in code because nothing was planned between 13:30 and 19:00/);
    // The stops after it are still found where they were.
    expect(ctx.located!.get(spotKey("2030-06-16", 4))).toMatchObject({ name: "Bistro 2030-06-16" });
    expect(ctx.located!.get(spotKey("2030-06-16", 3))).toMatchObject({ name: "Palazzo Madama", how: "poi" });
    expect(validatePlan(days, ctx).filter((x) => x.date === "2030-06-15" && x.code === "late-start")).toEqual([]);
    expect(notes).toEqual([
      '2030-06-15: added "Mole Antonelliana" (tower) at 09:40: nothing was planned between 09:30 and 12:30.',
      '2030-06-16: added "Palazzo Madama" (palace) at 13:35: nothing was planned between 13:30 and 19:00.',
    ]);
    // A place the trip already goes to under another name (the same spot on the map) isn't added again.
    const twice = goodPlan();
    twice[6].items.splice(3, 1);
    twice[0].items[0] = stop("09:00", "Royal Palace of Turin", "sight", { lat: TURIN.lat + 0.004 - 0.002, lng: TURIN.lng - 0.002 });
    const ctx3 = await ctxFor(twice, { ...trip, nearby: [{ city: "Turin, Italy", food: [], sights: [sight("Palazzo Madama", 0.004, { kind: "palace" })] }] });
    ctx3.located!.set(spotKey("2030-06-10", 0), { lat: TURIN.lat + 0.004, lng: TURIN.lng, how: "geocoded", name: "Royal Palace of Turin" });
    expect(fillGaps({ ...trip, nearby: [{ city: "Turin, Italy", food: [], sights: [sight("Palazzo Madama", 0.004, { kind: "palace" })] }] }, ctx3, twice)).toEqual([]);
    // A gap on a day out of town isn't filled with what is around the stay.
    const out = goodPlan();
    out[6].items = [stop("09:30", "Isola Bella", "sight", ISOLA, { transport: "Drive, 1 h 55 min", durationMinutes: 120 }), stop("12:00", "Lunch by the lake", "meal", ISOLA), stop("19:45", "Dinner in Turin", "meal", TURIN, { transport: "Drive, 1 h 55 min" })];
    const located = new Map(out.flatMap((d) => d.items.map((x, i) => [spotKey(d.date, i), { lat: x.lat!, lng: x.lng!, how: "geocoded" as const, name: x.place }] as const)));
    trip.nearby![0].sights.push(sight("Egyptian Museum", 0.002));
    expect(fillGaps(trip, { ...(await ctxFor(goodPlan(), trip)), located }, out)).toEqual([]);
  });
  it("lunch on a day that has none, even when the afternoon has to move for it", async () => {
    // (Through the planner's own settling: see checked-planner.test.ts for the whole run; here the check that asks for it.)
    const days = goodPlan();
    days[5].items.splice(2, 1);
    days[5].items[2].time = "13:00";
    expect(validatePlan(days, await ctxFor(days)).filter((x) => x.date === "2030-06-15" && x.code === "meal-missing").map((x) => x.message)).toEqual([expect.stringMatching(/^No lunch on this day/)]);
  });
  it("a sight the map doesn't know goes back, unless the map knew hardly anything", async () => {
    const days = goodPlan();
    const ctx = await ctxFor(days);
    ctx.located!.delete(spotKey("2030-06-15", 1));
    const found = validatePlan(days, ctx).filter((x) => x.code === "not-found");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: "repair", date: "2030-06-15", item: 1 });
    expect(found[0].message).toMatch(/"Museum 2030-06-15" couldn't be found on the map in or near Turin/);
    // Meals and the hotel aren't asked about; and with the lookups down, nothing is.
    ctx.located!.delete(spotKey("2030-06-15", 2));
    expect(validatePlan(days, ctx).filter((x) => x.code === "not-found")).toHaveLength(1);
    expect(validatePlan(days, { ...ctx, located: new Map() }).filter((x) => x.code === "not-found")).toEqual([]);
  });
});

describe("the order of a day's stops", () => {
  // A valley and a hill: the car park, a castle and an inn at the foot; another castle and a bridge 1.7 km up.
  const FOOT = { lat: 45.0703, lng: 7.6869 }, UP = { lat: 45.0703 + 0.015, lng: 7.6869 };
  const at = (p: { lat: number; lng: number }, dLng = 0) => ({ lat: p.lat - 0.002, lng: p.lng - 0.002 + dLng });
  const hillDay = (): Day => ({ date: "2030-06-15", city: "Turin", title: "", estimatedCost: 0, items: [
    stop("08:30", "Parking at the foot", "other", at(FOOT), { durationMinutes: 30, transport: "Drive, 1 h 06 min" }),
    stop("09:30", "Upper Castle", "sight", at(UP), { durationMinutes: 120, transport: "Walk, 10 min" }),
    stop("12:00", "Lunch near the lake", "meal", at(FOOT, 0.003), { durationMinutes: 60, transport: "Walk, 10 min" }),
    stop("13:30", "Bridge", "sight", at(UP, -0.004), { durationMinutes: 45, transport: "Walk, 10 min" }),
    stop("15:00", "Lower Castle", "sight", at(FOOT, 0.005), { durationMinutes: 90, transport: "Walk, 15 min" }),
    stop("19:00", "Dinner in Annecy", "meal", ANNECY, { transport: "Drive, 1 h 06 min" }),
  ] });
  const ctxOf = (d: Day): CheckContext => ({
    frames: [], stays: [], mustSee: [], skip: [], saved: [], pace: "balanced", dailyBudget: 0, known: "", hops: {},
    located: new Map(d.items.map((x, i) => [spotKey(d.date, i), { lat: x.lat!, lng: x.lng!, how: x.kind === "meal" ? "near" as const : "geocoded" as const, name: x.place }])),
  });
  it("puts sights that lie together together: the foot of the hill first, then what is up it", () => {
    const d = hillDay(), ctx = ctxOf(d);
    const notes = orderByRoute([d], ctx);
    // The car park, lunch and dinner stay in their places; the three sights change slots.
    expect(d.items.map((x) => x.place)).toEqual(["Parking at the foot", "Lower Castle", "Lunch near the lake", "Upper Castle", "Bridge", "Dinner in Annecy"]);
    // Times follow in the same rhythm (the same gaps, each stop its own length); lunch is still lunch.
    expect(d.items.map((x) => x.time)).toEqual(["08:30", "09:30", "11:30", "13:00", "15:45", "19:00"]);
    // The ways between are written anew, by how far it is; the drive to the car park and to dinner are as they were.
    expect(d.items.map((x) => x.transport)).toEqual(["Drive, 1 h 06 min", "Walk, 5 min", "Walk, 5 min", "Walk, 25 min", "Walk, 5 min", "Drive, 1 h 06 min"]);
    expect(ctx.located!.get(spotKey(d.date, 1))).toMatchObject({ name: "Lower Castle" });
    expect(ctx.located!.get(spotKey(d.date, 4))).toMatchObject({ name: "Bridge" });
    expect(notes).toEqual([expect.stringMatching(/^2030-06-15: put "Lower Castle", "Upper Castle", "Bridge" in the order of the way \(about \d\.\d km less walking back and forth\)\.$/)]);
    // Already in a good order: nothing changes.
    expect(orderByRoute([d], ctx)).toEqual([]);
  });
  it("leaves the order alone when a sight would be closed then, or lunch would stop being lunch", () => {
    const d = hillDay(), ctx = ctxOf(d);
    ctx.located!.get(spotKey(d.date, 4))!.hours = "Mo-Su 14:00-18:00"; // the lower castle opens at two
    expect(orderByRoute([d], ctx)).toEqual([]);
    expect(d.items[1].place).toBe("Upper Castle");
    const late = hillDay();
    late.items[4].durationMinutes = 360; // six hours first would put lunch at four
    expect(orderByRoute([late], ctxOf(late))).toEqual([]);
  });
});

describe("texts for the travelers", () => {
  it("lose what the model wrote to itself or about its instructions, and long notes are cut at a sentence", () => {
    expect(tidyProse("A hilltop ruin with wide views. This adds a second castle to the day, fulfilling the requirement for multiple sights."))
      .toBe("A hilltop ruin with wide views.");
    expect(tidyProse("The tour takes 40 minutes. This is a must-see for the 'impressive castles' request. Book ahead."))
      .toBe("The tour takes 40 minutes. Book ahead.");
    const wall = "The lake is listed in the plan but is already used on another day. Wait, the prompt says the outline is fixed. Let's use another lake. I will add a note. Tickets sell out: book ahead. The castle is open 09:00-18:00.";
    expect(tidyProse(wall, 450)).toBe("Tickets sell out: book ahead. The castle is open 09:00-18:00.");
    expect(tidyProse(`${"A fine place to see. ".repeat(40)}`, 100).length).toBeLessThanOrEqual(100);
    expect(tidyProse("Open daily. I'm told it is busy at noon.")).toBe("Open daily.");
    expect(tidyProse(undefined)).toBe("");
  });
});

describe("opening hours found online", () => {
  const problems = [
    { day: 3, text: '"Museo Egizio" at 10:00 on Monday: found online: Closed on Mondays; Tue-Sun 9:00-18:30. If it\'s closed at that time on that weekday, move it to when it\'s open (or swap it with another stop that day, or a similar place that\'s open); if it\'s open or the results don\'t say, leave it exactly as it is.' },
    { day: 3, text: '"Mole Antonelliana" at 14:00 on Monday: found online: Open daily 9:00-19:00. If it\'s closed at that time on that weekday, move it to when it\'s open (or swap it with another stop that day, or a similar place that\'s open); if it\'s open or the results don\'t say, leave it exactly as it is.' },
    { day: 4, text: '"Basilica of Superga" is on two days.' },
  ];
  it("are read in one short answer; only the stops closed then stay problems", async () => {
    const prompts: string[] = [];
    const ask = async (_l: string, prompt: string) => { prompts.push(prompt); return JSON.stringify({ stops: [{ n: 1, closed: true, open: null }, { n: 2, closed: false, open: "09:00-19:00" }] }); };
    const { kept, open } = await closedOnly(problems, ask);
    expect(open).toBe(1);
    expect(kept.map((p) => p.day)).toEqual([3, 4]);
    expect(kept[0].text).toMatch(/^"Museo Egizio" at 10:00 on Monday: found online: Closed on Mondays; Tue-Sun 9:00-18:30\. It is closed at that time: move it to when it's open/);
    expect(kept[1]).toBe(problems[2]);
    // The model sees the stops and what was found, not the instruction meant for the rewrite.
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toMatch(/1\. "Museo Egizio" at 10:00 on Monday: found online: Closed on Mondays; Tue-Sun 9:00-18:30\.\n2\. "Mole Antonelliana"/);
    expect(prompts[0]).not.toMatch(/leave it exactly as it is/);
  });
  it("all stay problems when the answer can't be read, and nothing is asked without any", async () => {
    expect((await closedOnly(problems, async () => "I think they are all open!")).kept).toBe(problems);
    let asked = 0;
    expect((await closedOnly([problems[2]], async () => { asked++; return "{}"; })).kept).toEqual([problems[2]]);
    expect(asked).toBe(0);
  });
});

describe("what they said about famous sights and hidden gems", () => {
  it("a wish for hidden gems among other things is a mix; only words that rule the rest out make it one or the other", () => {
    const hidden = { ...NO_PREFS, placeMix: "hidden" as const };
    expect(softenMix(hidden, "I'd like to see the Alps, hidden gems, maybe some alpine lakes").placeMix).toBe("mixed");
    expect(softenMix(hidden, "Only hidden gems please, no tourist traps").placeMix).toBe("hidden");
    expect(softenMix(hidden, "Nur Geheimtipps, keine Touristenfallen").placeMix).toBe("hidden");
    expect(softenMix({ ...NO_PREFS, placeMix: "popular" }, "the famous sights would be nice").placeMix).toBe("mixed");
    expect(softenMix({ ...NO_PREFS, placeMix: "mixed" }, "anything").placeMix).toBe("mixed");
    expect(softenMix(NO_PREFS, "anything").placeMix).toBeUndefined();
  });
});

// (GENOA and LYON are used by the fixture's towns; kept imported for the distances above.)
void GENOA; void LYON;
