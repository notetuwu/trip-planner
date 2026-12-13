// The days of the trip in front, as a portal's chat plans and changes them (server/portal-days.ts, the day tools in
// server/portal-tools.ts). The planner's own planning (routes/itinerary.ts planItinerary) is a fake here: no model runs.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "trip-days-"));
vi.mock("../server/config", async (orig) => ({ ...(await orig<typeof import("../server/config")>()), ROOT: root, SAVES_DIR: path.join(root, "saves"), PORT: 1 }));
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); });

/** The fake planner: each day asked for comes back with the stops the travelers named (minus the last, which a small
 *  model might drop), or with two stops of its own. */
const calls: any[] = [];
vi.mock("../server/routes/itinerary", () => ({
  validateTrip: () => null,
  planItinerary: vi.fn(async (req: any) => {
    calls.push(req);
    // (The fix round after a plan: each day with a problem comes back with a dinner added.)
    if (req.fix) {
      const want = [...new Set(req.fix.problems.map((p: any) => p.day))] as number[];
      return { reasoning: "", durationMs: 1, engine: "fake", itinerary: { summary: "", totalEstimatedCost: 0, days: want.map((i) => { const d = req.fix.itinerary.days[i]; return { ...d, items: [...d.items, { time: "19:00", place: `Dinner ${d.date}`, description: "", kind: "meal" }] }; }) } };
    }
    const { itinerary, days, agreed = [] } = req.edit;
    return {
      reasoning: "", durationMs: 1, engine: "fake",
      itinerary: {
        summary: "", totalEstimatedCost: 0,
        days: days.map((i: number) => {
          const d = itinerary.days[i], mine = agreed.filter((a: any) => a.date === d.date);
          const items = mine.length
            ? mine.slice(0, -1).map((a: any, k: number) => ({ time: `${String(8 + k).padStart(2, "0")}:30`, place: a.place, description: "", kind: a.kind }))
            : [{ time: "10:00", place: `Old town ${d.date}`, description: "" }, { time: "12:30", place: `Lunch ${d.date}`, description: "", kind: "meal" }];
          return { date: d.date, city: d.city, title: "Planned", estimatedCost: 40, items };
        }),
      },
    };
  }),
}));
// (Never a real model list: no cloud provider asked, no local server probed.)
vi.mock("../server/ai/local-models", async (orig) => ({ ...(await orig<typeof import("../server/ai/local-models")>()), detectLocalModels: async () => [] }));
vi.mock("../server/ai/cloud-models", async (orig) => ({ ...(await orig<typeof import("../server/ai/cloud-models")>()), cloudModels: async () => ({ models: [], errors: {} }) }));
vi.mock("../server/ai/claude-bin", () => ({ findClaude: () => null }));
const geocode = vi.fn(async (_q: string) => null as any);
vi.mock("../server/geo/geocode", async (orig) => ({ ...(await orig<typeof import("../server/geo/geocode")>()), geocodeOne: (q: string) => geocode(q), locateTown: async () => ({ lat: 47.05, lng: 8.31, name: "Lucerne" }) }));

const { front, settle, undo } = await import("../server/portal-trip");
const { writeCurrent } = await import("../server/routes/current");
const { matchPlaces, whichDay, parseTime } = await import("../server/portal-days");
const { liveTools } = await import("../server/portal-tools");

const tools = Object.fromEntries(liveTools({ modelId: () => "fake", routeCard: async () => ({ text: "" }) }).map((t) => [t.name, t]));
const ctx = { chat: "c1" };
const call = (name: string, args: Record<string, unknown>) => tools[name].run(args, { ctx, status: () => {}, signal: new AbortController().signal });

function trip() {
  const t: any = {
    saveName: "", travelers: 2, dailyBudget: 120, currency: "CHF", model: "default",
    stays: [
      { city: "Zurich, Switzerland", start: "2027-06-01", nights: 0, hotel: "" },
      { city: "Lucerne, Switzerland", start: "", nights: 3, hotel: "" },
      { city: "Zurich, Switzerland", start: "", nights: 0, hotel: "" },
    ],
    meta: { pois: [{ name: "Vitznau", lat: 47.01, lng: 8.48 }, { name: "Rigi Kulm", lat: 47.06, lng: 8.49 }] },
  };
  settle(t);
  return t;
}

beforeEach(() => { calls.length = 0; geocode.mockClear(); });

describe("planning a day from a description", () => {
  it("finds the day they mean: by date, the n-th day in a town, its number, or the day picked in the page", () => {
    const t = trip();
    expect(whichDay(t, { date: "2027-06-03" }, undefined, "x")).toBe(2);
    expect(whichDay(t, { stop: "Lucerne", nth: 2 }, undefined, "x")).toBe(1);
    expect(whichDay(t, { day: 4 }, undefined, "x")).toBe(3);
    expect(whichDay(t, {}, { text: "Day 3 (Thu 3 Jun, Lucerne) is picked on the map." }, "x")).toBe(2);
    expect(parseTime("3pm")).toBe(900);
    expect(parseTime("15:30")).toBe(930);
  });

  it("lands on the right day with the named stops in their order, misheard names matched, nothing dropped", async () => {
    writeCurrent(trip());
    const r = await call("plan_day", {
      stop: "Lucerne", nth: 2, description: "light breakfast at the port, ferry to Witsenau, cog railway up to Rigikulm, lunch up there, same way back, dinner in Lucerne",
      stops: [{ place: "Lucerne harbour", kind: "meal", note: "light breakfast" }, { place: "Ferry to Witsenau", kind: "transfer" }, { place: "Rigikulm", kind: "sight" }, { place: "Lunch on Rigi Kulm", kind: "meal" }, { place: "Dinner in Lucerne", kind: "meal" }],
    });
    expect(calls.filter((c) => c.edit)).toHaveLength(1);
    expect(calls[0].model).toBe("default");
    expect(calls[0].edit.days).toEqual([1]);
    expect(calls[0].edit.request).toMatch(/"Rigikulm" is Rigi Kulm/);
    const days = front()!.itinerary.days;
    expect(days[1].date).toBe("2027-06-02");
    // (The fake dropped the last stop: it's put back.)
    expect(days[1].items.map((x: any) => x.place)).toEqual(["Lucerne harbour", "Ferry to Witsenau", "Rigi Kulm", "Lunch on Rigi Kulm", "Dinner in Lucerne"]);
    expect(days[0].items).toEqual([]);
    expect(days[2].items).toEqual([]);
    expect(r.text).toMatch(/"Rigikulm" is Rigi Kulm/);
    expect(r.open).toMatchObject({ view: "day", day: 2 });
  });

  it("matches a misheard name to a real place found near the stay, and says so", async () => {
    geocode.mockImplementation(async (q: string) => (/vitsenau/i.test(q) ? { name: "Vitznau", lat: 47.01, lng: 8.48 } : null));
    const t = trip();
    delete t.meta;
    const m = await matchPlaces(t, t.itinerary.days[1], ["Witsenau", "Lucerne", "Nowhere Special"]);
    expect(m.map((x) => [x.heard, x.name, x.how])).toEqual([["Witsenau", "Vitznau", "sounds like"], ["Lucerne", "Lucerne", "known"], ["Nowhere Special", "Nowhere Special", "not found"]]);
    geocode.mockImplementation(async () => null);
  });

  it("asks first before replacing a day that has a plan, and goes ahead on the yes", async () => {
    const t = trip();
    t.itinerary.days[1].items = [{ time: "09:00", place: "Lion Monument", description: "" }];
    writeCurrent(t);
    const r = await call("plan_day", { day: 2, description: "a lazy day by the lake", stops: [{ place: "Lake promenade" }, { place: "Dinner" }] });
    expect(r.text).toMatch(/Nothing has changed yet/);
    expect(calls).toHaveLength(0);
    expect(front()!.itinerary.days[1].items[0].place).toBe("Lion Monument");
    const code = /confirm: "(\w+)"/.exec(r.text!)![1];
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 10_000);
    try { await call("plan_day", { day: 2, description: "a lazy day by the lake", stops: [{ place: "Lake promenade" }, { place: "Dinner" }], confirm: code }); }
    finally { vi.restoreAllMocks(); }
    expect(front()!.itinerary.days[1].items.map((x: any) => x.place).slice(0, 2)).toEqual(["Lake promenade", "Dinner"]);
  });

  it("is taken back by undo", async () => {
    writeCurrent(trip());
    const was = front()!.itinerary.days;
    await call("plan_day", { day: 3, description: "museum and lunch", stops: [{ place: "Swiss Museum of Transport" }, { place: "Lunch" }] });
    expect(front()!.itinerary.days[2].items.length).toBeGreaterThan(0);
    const r = await undo(1);
    expect(r.undone[0]).toMatch(/Planned day 3/);
    expect(front()!.itinerary.days).toEqual(was);
  });
});

describe("planning the remaining days", () => {
  it("asks who the trip is for before planning one that has only a new trip's defaults", async () => {
    const t = trip();
    Object.assign(t, { travelers: 1, dailyBudget: 100, currency: "EUR", pace: "balanced: 3-5 stops, some downtime", interests: "", wishes: "" });
    const d = (await import("../server/portal-settings")).newTripDefaults();
    Object.assign(t, { travelers: d.travelers, dailyBudget: d.dailyBudget, currency: d.currency, pace: d.pace });
    writeCurrent(t);
    const before = calls.length;
    const r = await call("plan_days", {});
    expect(r.text).toMatch(/^Not planned yet/);
    expect(r.text).toMatch(/who travels/);
    expect(calls.length).toBe(before);
    expect(front()!.itinerary.days.every((x: any) => !x.items?.length)).toBe(true);
    const go = await call("plan_days", { setup_done: true });
    expect(go.text).toMatch(/Planned \d+ days/);
  });
  it("plans only the empty days and leaves the planned ones exactly as they are", async () => {
    const t = trip();
    const mine = { time: "09:00", place: "Pilatus by hand", description: "ours" };
    t.itinerary.days[1].items = [mine];
    writeCurrent(t);
    const r = await call("plan_days", {});
    const asked = calls.filter((c) => c.edit).flatMap((c) => c.edit.days);
    expect(asked).not.toContain(1);
    expect(asked.sort()).toEqual([0, 2, 3]);
    const days = front()!.itinerary.days;
    expect(days[1].items).toEqual([mine]);
    expect(days[0].items[0].place).toBe("Old town 2027-06-01");
    expect(days[3].items).toHaveLength(2);
    expect(r.text).toMatch(/Planned 3 days/);
    // The page's fix round for what the server can check: the days planned without a dinner got one; the planned day
    // that was theirs wasn't sent.
    const fix = calls.find((c) => c.fix);
    expect(fix.fix.problems.map((p: any) => p.day).sort()).toEqual([0, 2]);
    expect(days[0].items.at(-1).place).toBe("Dinner 2027-06-01");
    expect(r.text).toMatch(/2 problems \(a missing meal or too little on a day\) went to the planner, which fixed day 1, day 3/);
    expect(r.text).toMatch(/1 day that already had a plan was left/);
    // (All of it is one change to undo.)
    await undo(1);
    expect(front()!.itinerary.days[0].items).toEqual([]);
    expect(front()!.itinerary.days[1].items).toEqual([mine]);
  });
});

describe("small changes to a day", () => {
  const planned = () => {
    const t = trip();
    t.itinerary.days[1].items = [
      { time: "09:00", place: "Breakfast at the port", description: "", kind: "meal" },
      { time: "10:00", place: "Ferry to Vitznau", description: "", kind: "transfer", transport: "boat" },
      { time: "12:30", place: "Lunch at Rigi Kulm", description: "", kind: "meal" },
      { time: "15:00", place: "Glacier Garden", description: "", kind: "sight", transport: "walk from Lunch at Rigi Kulm" },
    ];
    return t;
  };

  it("adds a stop at a time without a model, moving what follows later as far as it overlaps", async () => {
    writeCurrent(planned());
    const r = await call("edit_day", { day: 2, changes: [{ do: "add", place: "Witsenau", time: "12:00", kind: "sight", minutes: 60 }] });
    expect(calls).toHaveLength(0);
    const items = front()!.itinerary.days[1].items;
    expect(items.map((x: any) => `${x.time} ${x.place}`)).toEqual(["09:00 Breakfast at the port", "10:00 Ferry to Vitznau", "12:00 Vitznau", "13:00 Lunch at Rigi Kulm", "15:30 Glacier Garden"]);
    expect(r.text).toMatch(/added Vitznau \("Witsenau" is Vitznau\) at 12:00/i);
  });

  it("takes a stop out, moves one, swaps two and starts later, all at once, and undoes together", async () => {
    writeCurrent(planned());
    const was = front()!.itinerary.days[1];
    await call("edit_day", { day: 2, changes: [{ do: "remove", stop: "lunch" }, { do: "move", stop: "Glacier Garden", time: "13:00" }, { do: "shift", minutes: 60 }] });
    expect(calls).toHaveLength(0);
    const items = front()!.itinerary.days[1].items;
    expect(items.map((x: any) => `${x.time} ${x.place}`)).toEqual(["10:00 Breakfast at the port", "11:00 Ferry to Vitznau", "14:00 Glacier Garden"]);
    // (The way to the stop after the one taken out named it: it's not kept.)
    expect(items[2].transport).toBe("");
    await undo(1);
    expect(front()!.itinerary.days[1]).toEqual(was);
  });

  it("fits a stop with no time where the planner judges best, through the planner", async () => {
    writeCurrent(planned());
    await call("edit_day", { day: 2, changes: [{ do: "add", place: "Lion Monument" }] });
    expect(calls).toHaveLength(1);
    expect(calls[0].edit.request).toMatch(/Add "Lion Monument" to this day where it fits best/);
  });

  it("uses the day shown and the stop talked about last for \"this day\" and \"that stop\"", async () => {
    writeCurrent(planned());
    await tools.about.run({ question: "day", stop: "Lucerne", nth: 2 }, { ctx, status: () => {}, signal: new AbortController().signal });
    await call("edit_day", { changes: [{ do: "length", stop: "Ferry to Vitznau", minutes: 180 }] });
    const items = front()!.itinerary.days[1].items;
    expect(items[1].durationMinutes).toBe(180);
    expect(items[2].time).toBe("13:00");
    await call("edit_day", { changes: [{ do: "cost", cost: 70 }] });
    expect(front()!.itinerary.days[1].items[1].cost).toBe(70);
  });
});
