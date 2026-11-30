// The train journey between two stays, built in code from the timetable (server/ai/checked/journey.ts): no model, no
// network. A made-up trip: Westport (a hotel by its station) to Lakeside, 100 km on, with a fake timetable.
import { describe, expect, it } from "vitest";
import type { Day, ItineraryItem } from "../shared/types";
import type { Ride, Route } from "../shared/geo";
import { latinName, settleJourneys } from "../server/ai/checked/journey";
import { mealDetours, ridesArrive } from "../server/ai/checked/planner";
import type { CheckContext } from "../server/ai/checked/validate";
import { spotKey } from "../server/ai/checked/resolve";
import { namedMeal } from "../server/ai/checked/text";
import { comingWeek, overshoots } from "../server/geo/routing";

const DATE = "2030-05-04";
const A = { city: "Westport", start: "2030-05-01", nights: 3, lat: 45.0, lng: 7.0 }, B = { city: "Lakeside", start: DATE, nights: 2, lat: 45.3, lng: 8.2, travel: "train" };
const STATION_A = { n: "Westport Hbf", lat: 45.003, lng: 7.003 }, JUNCTION = { n: "中央 Junction", lat: 45.02, lng: 7.06 }, CENTRAL = { n: "Lakeside Central", lat: 45.28, lng: 8.15 }, PARK = { n: "Park Street", lat: 45.299, lng: 8.198 };
const ride = (mode: string, on: typeof JUNCTION, off: typeof JUNCTION, mins: number, line = ""): Ride => ({ mode, on, off, stops: [], to: off.n, mins, ...(line ? { line } : {}) });
const RIDES = [ride("REGIONAL_RAIL", STATION_A, JUNCTION, 8, "S1"), ride("HIGHSPEED_RAIL", JUNCTION, CENTRAL, 40, "ICE 5"), ride("SUBWAY", CENTRAL, PARK, 6, "M2")];
const route = (rides: Ride[]): Route => ({ d: 100000, t: 3600, c: [[rides[0].on.lat, rides[0].on.lng], [rides.at(-1)!.off.lat, rides.at(-1)!.off.lng]], rides });

function setup(items: (ItineraryItem & { at?: { lat: number; lng: number } })[], mode = "train") {
  const d: Day = { date: DATE, city: "Westport / Lakeside", title: "Express to Lakeside & the lake", items: items.map(({ at: _at, ...x }) => x) } as Day;
  const located = new Map(items.flatMap((x, i) => (x.at ? [[spotKey(DATE, i), { ...x.at, how: "geocoded", name: x.place }]] : [])) as any);
  const ctx = {
    frames: [{ date: DATE, weekday: "Sat", kind: "travel", sleep: { idx: 1, city: "Lakeside" }, legs: [{ fromIdx: 0, toIdx: 1, from: "Westport", to: "Lakeside", mode, stops: [], segments: [] }], dayTrips: [], holidays: [], countries: [] }],
    stays: [A, { ...B, travel: mode }], located,
  } as unknown as CheckContext;
  return { d, ctx };
}
const io = (rides: Ride[] | null, asked: string[] = []) => ({
  rail: async (from: [number, number], to: [number, number]) => { asked.push(`${from}>${to}`); return rides ? route(rides) : null; },
  road: async () => ({ hours: 0.5, km: 18 }),
  nameAt: async () => "",
});
const at = (p: { lat: number; lng: number }) => ({ lat: p.lat, lng: p.lng });
const written = () => [
  { time: "08:00", place: "Breakfast & check-out", kind: "other", description: "", at: at(A) },
  { time: "09:30", place: "Westport → Lakeside Old Town (Express)", kind: "transfer", description: "", cost: 80, at: { lat: 45.25, lng: 8.1 } },
  { time: "11:00", place: "Lunch near Old Town", kind: "meal", description: "", at: { lat: 45.25, lng: 8.1 } },
  { time: "12:30", place: "Lake Garden", kind: "sight", description: "", at: { lat: 45.26, lng: 8.12 } },
  { time: "14:00", place: "Old Town → Park Street (metro)", kind: "transfer", description: "", at: at(PARK) },
  { time: "15:00", place: "Check-in – Lakeside hotel", kind: "other", description: "", at: at(B) },
  { time: "16:00", place: "Harbour walk", kind: "sight", description: "", at: { lat: 45.301, lng: 8.203 } },
] as (ItineraryItem & { at: { lat: number; lng: number } })[];

describe("a train journey between two stays", () => {
  it("is the timetable's connection from hotel to hotel: to the station, one train, on to the hotel; nothing in between", async () => {
    const { d, ctx } = setup(written());
    const { notes, changed } = await settleJourneys([d], ctx, {}, io(RIDES));
    expect(changed).toEqual([d]);
    expect(d.items.map((x) => `${x.time} ${x.place}`)).toEqual([
      "08:00 Breakfast & check-out",
      "08:50 Hotel → Junction Station (train)",
      "09:30 Junction → Lakeside Central (high-speed train)",
      "10:20 Lakeside Central → Park Street (metro)",
      "10:40 Check-in – Lakeside hotel",
      "11:05 Lunch in Lakeside",
      "13:05 Lake Garden",
      "16:00 Harbour walk",
    ]);
    // The train arrives where the timetable says, keeps what the plan's rides cost, and says its changes.
    expect(d.items[2]).toMatchObject({ kind: "transfer", lat: CENTRAL.lat, lng: CENTRAL.lng, fixed: true, cost: 80, durationMinutes: 40 });
    expect(d.items[1].transport).toContain("S1 Westport Hbf → Junction");
    expect(d.items[4].description).toMatch(/leave the bags/);
    expect(d.title).toBe("Westport to Lakeside & the lake");
    expect(notes[0]).toMatch(/Junction Station → Lakeside Central.*"Lunch in Lakeside", "Lake Garden" moved to after the arrival/);
  });
  it("goes to the station by road when no ride the timetable knows leaves near the hotel", async () => {
    const far = { n: "Valley Halt", lat: 45.05, lng: 7.1 }; // 9 km from the hotel
    const { d, ctx } = setup(written());
    await settleJourneys([d], ctx, {}, io([ride("REGIONAL_RAIL", far, JUNCTION, 12), ride("HIGHSPEED_RAIL", JUNCTION, CENTRAL, 40)]));
    expect(d.items[1]).toMatchObject({ place: "Hotel → Junction Station (bus or taxi)", lat: JUNCTION.lat });
    expect(d.items[1].transport).toMatch(/About 18 km by road: 30 min by taxi/);
    expect(d.items[3]).toMatchObject({ place: "Lakeside Central → Hotel (bus or taxi)", lat: B.lat, lng: B.lng });
  });
  it("takes a ride they booked as the train, at its time, with the ways to and from its stations", async () => {
    const { d, ctx } = setup(written());
    const booked = [{ name: "Fast train to Lakeside", date: DATE, from: "12:18", to: "13:05", where: "Junction", lat: JUNCTION.lat, lng: JUNCTION.lng, toWhere: "Lakeside Central", toLat: CENTRAL.lat, toLng: CENTRAL.lng }];
    await settleJourneys([d], ctx, { bookings: booked }, io(null));
    const trains = d.items.filter((x) => x.kind === "transfer");
    expect(trains.map((x) => `${x.time} ${x.place}`)).toEqual(["11:05 Hotel → Junction Station (bus or taxi)", "12:18 Junction → Lakeside Central (train)", "13:15 Lakeside Central → Hotel (bus or taxi)"]);
    expect(trains[1]).toMatchObject({ durationMinutes: 47, lat: CENTRAL.lat });
  });
  it("leaves a drive alone, and a journey with a place of their own in the middle", async () => {
    const car = setup(written(), "car");
    expect((await settleJourneys([car.d], car.ctx, {}, io(RIDES))).changed).toEqual([]);
    const mid = written();
    mid.splice(2, 2, { time: "11:00", place: "Halfway Castle", kind: "sight", description: "", fromList: true, at: { lat: 45.15, lng: 7.6 } } as any);
    const own = setup(mid);
    expect((await settleJourneys([own.d], own.ctx, {}, io(RIDES))).changed).toEqual([]);
  });
  it("without a timetable, puts the plan's own rides one after the other", async () => {
    const { d, ctx } = setup(written());
    await settleJourneys([d], ctx, {}, io(null));
    expect(d.items.map((x) => x.place)).toEqual(["Breakfast & check-out", "Westport → Lakeside Old Town (Express)", "Old Town → Park Street (metro)", "Check-in – Lakeside hotel", "Lunch in Lakeside", "Lake Garden", "Harbour walk"]);
  });
});

describe("the map's train line", () => {
  it("knows a way that passes where it is going and comes back", () => {
    const line = (lngs: number[]) => lngs.map((x) => [45, x] as [number, number]);
    expect(overshoots(line([7, 7.5, 8, 8.5, 9, 8.5, 8]))).toBe(true); // on past 8.0 to 9.0 (80 km) and back
    expect(overshoots(line([7, 7.5, 8]))).toBe(false);
    expect(overshoots(line([7, 7.5, 8.05, 8]))).toBe(false); // the platform is a little past the town
  });
  it("asks for the same weekday in the week to come when the day is long past or far ahead", () => {
    const now = Date.parse("2030-06-05T12:00:00Z"); // a Wednesday
    expect(comingWeek("2030-05-13T09:00:00.000Z", now)).toBe("2030-06-10T09:00:00.000Z"); // a Monday, the next Monday
    expect(comingWeek("2030-06-07T09:00:00.000Z", now)).toBe("");
  });
});

describe("names", () => {
  it("a restaurant's name may be in a script without capitals; a station's Latin part is its name", () => {
    expect(namedMeal("Dinner – 山の茶屋 (Yama no Chaya)")).toBe("山の茶屋");
    expect(namedMeal("Lunch near the castle")).toBe("");
    expect(namedMeal("Lunch – 21 Tables")).toBe("21 Tables");
    expect(namedMeal("Lunch – 12:30")).toBe("");
    expect(latinName("金沢 Kanazawa")).toBe("Kanazawa");
    expect(latinName("新大阪")).toBe("");
  });
});

describe("a day at a stay whose hotel is out of town", () => {
  const HOME = { city: "Highvale", start: "2030-05-01", nights: 3, lat: 45.2, lng: 7.03 };
  const day = (items: (ItineraryItem & { at?: { lat: number; lng: number }; how?: string })[]) => {
    const d = { date: "2030-05-02", city: "Highvale", title: "Museums", items: items.map(({ at: _a, how: _h, ...x }) => x) } as Day;
    const located = new Map(items.flatMap((x, i) => (x.at ? [[spotKey(d.date, i), { ...x.at, how: x.how || "geocoded", name: x.place }]] : [])) as any);
    const frames = [{ date: d.date, weekday: "Thu", kind: "full", sleep: { idx: 0, city: "Highvale" }, legs: [], dayTrips: [], holidays: [], countries: [] }];
    return { d, ctx: { frames, stays: [HOME], located } as unknown as CheckContext, frames: frames as any };
  };
  const MUSEUM = { lat: 45.243, lng: 7.054 }, GLASS = { lat: 45.266, lng: 7.018 }, TOWN = { lat: 45.233, lng: 7.115 };
  it("a lunch pinned down in town between two sights up the hill is eaten where they are, its rides gone", () => {
    const { d, ctx, frames } = day([
      { time: "08:00", place: "Breakfast at hotel", kind: "meal", description: "", at: HOME },
      { time: "09:30", place: "Sculpture Park", kind: "sight", description: "", at: MUSEUM },
      { time: "12:00", place: "Lunch – Trattoria Monte", kind: "meal", description: "", at: TOWN, how: "near" },
      { time: "13:00", place: "Town → Crystal Hall (bus)", kind: "transfer", description: "", at: TOWN },
      { time: "13:45", place: "Crystal Hall", kind: "sight", description: "", at: GLASS },
      { time: "16:00", place: "Crystal Hall → Town (bus)", kind: "transfer", description: "", at: TOWN },
      { time: "18:00", place: "Dinner – 喜之助 (Kinosuke)", kind: "meal", description: "", at: TOWN },
    ]);
    const { notes } = mealDetours([d], ctx, frames, [HOME] as any);
    expect(d.items.map((x) => x.place)).toEqual(["Breakfast at hotel", "Sculpture Park", "Lunch near Sculpture Park", "Crystal Hall", "Dinner in Highvale"]);
    expect(d.items[4].where).toBe("near the hotel, Highvale");
    expect(notes).toHaveLength(2);
  });
  it("a local ride arrives at the stop it is for, not where its name was found", () => {
    const { d, ctx } = day([
      { time: "09:30", place: "Sculpture Park", kind: "sight", description: "", at: MUSEUM },
      { time: "13:00", place: "Museum → Lakeside-machi (bus)", kind: "transfer", description: "", at: TOWN },
      { time: "13:45", place: "Crystal Hall", kind: "sight", description: "", at: GLASS },
      { time: "15:00", place: "Crystal Hall → Oldtown (car)", kind: "transfer", description: "", at: TOWN },
      { time: "15:30", place: "Sculpture Park", kind: "sight", description: "", at: MUSEUM },
    ]);
    expect(ridesArrive([d], ctx)).toHaveLength(1);
    expect(d.items[1]).toMatchObject({ lat: GLASS.lat, lng: GLASS.lng });
    expect(d.items[3]).not.toHaveProperty("lat"); // a drive to a town is a drive to the town
  });
});

describe("meals close to where they are (Settings → Meals)", () => {
  const HOME = { city: "Bigcity", start: "2030-05-01", nights: 3, lat: 45.0, lng: 7.0 };
  const HARBOUR = { lat: 44.97, lng: 6.93 }, ACROSS = { lat: 44.985, lng: 6.955 }; // 2.6 km apart
  const day = () => {
    const items = [
      { time: "15:00", place: "Harbour Museum", kind: "sight", description: "", at: HARBOUR },
      { time: "18:30", place: "Dinner – Osteria Lontana", kind: "meal", description: "", at: ACROSS },
      { time: "20:30", place: "Night view by the Harbour Museum", kind: "sight", description: "", at: HARBOUR },
    ];
    const d = { date: "2030-05-02", city: "Bigcity", title: "", items: items.map(({ at: _a, ...x }) => x) } as Day;
    const located = new Map(items.map((x, i) => [spotKey(d.date, i), { ...x.at, how: "geocoded", name: x.place }]) as any);
    const frames = [{ date: d.date, weekday: "Thu", kind: "full", sleep: { idx: 0, city: "Bigcity" }, legs: [], dayTrips: [], holidays: [], countries: [] }];
    return { d, ctx: { frames, stays: [HOME], located } as unknown as CheckContext, frames: frames as any };
  };
  it("a restaurant across town becomes a meal by the sight; set to 'worth a ride' it stays", () => {
    const near = day();
    const got = mealDetours([near.d], near.ctx, near.frames, [HOME] as any, true);
    expect(near.d.items[1].place).toBe("Dinner near Harbour Museum");
    // (What the plan had is kept, to put back when no real place is found there.)
    expect([...got.soft.values()][0].place).toBe("Dinner – Osteria Lontana");
    const ride = day();
    expect(mealDetours([ride.d], ride.ctx, ride.frames, [HOME] as any, false).changed).toEqual([]);
    expect(ride.d.items[1].place).toBe("Dinner – Osteria Lontana");
  });
});
