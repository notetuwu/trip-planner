// The rest of what a portal's chat does with the trip in front by voice (server/portal-more.ts, portal-settings.ts and
// the voice paths in portal-app.ts): its settings, bookings and places to see, a new trip set up as it's started, a
// route card taken on a spoken yes, the ways between stops worked out after a small edit, and files saved for someone
// who can't click. No model runs: the planner's own planning, routing and lookups are fakes here.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "trip-more-"));
vi.mock("../server/config", async (orig) => ({ ...(await orig<typeof import("../server/config")>()), ROOT: root, SAVES_DIR: path.join(root, "saves"), PORT: 1 }));
vi.mock("node:os", async (orig) => { const o = await orig<typeof import("node:os")>(); return { ...o, default: { ...o, homedir: () => root } }; });
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); vi.unstubAllGlobals(); });

/** The planner's own server, as the tools reach it: saves are written to the saves folder, files come back as text. */
const asked: string[] = [];
vi.stubGlobal("fetch", vi.fn(async (url: string, init: any = {}) => {
  asked.push(`${init.method || "GET"} ${url}`);
  const save = /\/api\/saves\/([^/?]+)$/.exec(url);
  if (save && init.method === "PUT") { fs.mkdirSync(path.join(root, "saves"), { recursive: true }); fs.writeFileSync(path.join(root, "saves", `${decodeURIComponent(save[1])}.json`), init.body); }
  if (save && init.method === "DELETE") fs.rmSync(path.join(root, "saves", `${decodeURIComponent(save[1])}.json`), { force: true });
  return new Response(`file for ${url}`, { status: 200 });
}));

// (Never a real model list: no cloud provider asked, no local server probed.)
vi.mock("../server/ai/local-models", async (orig) => ({ ...(await orig<typeof import("../server/ai/local-models")>()), detectLocalModels: async () => [] }));
vi.mock("../server/ai/cloud-models", async (orig) => ({ ...(await orig<typeof import("../server/ai/cloud-models")>()), cloudModels: async () => ({ models: [], errors: {} }) }));
vi.mock("../server/ai/claude-bin", () => ({ findClaude: () => null }));
const calls: any[] = [];
vi.mock("../server/routes/itinerary", () => ({
  validateTrip: () => null,
  planItinerary: vi.fn(async (req: any) => {
    calls.push(req);
    const it = (req.edit || req.fix).itinerary, idx = req.edit ? req.edit.days : [];
    return { reasoning: "", itinerary: { summary: "", totalEstimatedCost: 0, days: idx.map((i: number) => ({ ...it.days[i], items: [{ time: "10:00", place: "Old town", description: "" }, { time: "12:30", place: "Lunch", kind: "meal", description: "" }, { time: "19:00", place: "Dinner", kind: "meal", description: "" }] })) } };
  }),
}));
vi.mock("../server/geo/geocode", async (orig) => ({ ...(await orig<typeof import("../server/geo/geocode")>()), geocodeBatch: () => ({ results: {}, pending: 0 }), geocodeOne: async (q: string) => (/chapel/i.test(q) ? { name: "Chapel Bridge", lat: 47.0516, lng: 8.3075 } : null), locateTown: async () => ({ lat: 47.05, lng: 8.31, name: "Lucerne" }) }));
const route = vi.fn(async (_mode: string, _a: unknown, _b: unknown) => ({ d: 850, t: 660, c: [] }) as any);
vi.mock("../server/geo/routing", async (orig) => ({ ...(await orig<typeof import("../server/geo/routing")>()), waitForRoute: (m: string, a: unknown, b: unknown) => route(m, a, b) }));
vi.mock("../server/trip/route-plan", () => ({
  planRoute: async () => ({
    title: "Lakes of Central Switzerland", summary: "Two lakes.", start: "Zurich", end: "Zurich", startDate: "2027-06-01", nights: 3, homeTravel: "train",
    stays: [{ city: "Lucerne", country: "Switzerland", nights: 3, why: "the lake", travel: "train", lat: 47.05, lng: 8.31 }], legs: [{ from: "Zurich", to: "Lucerne", km: 50, hours: 0.8 }, { from: "Lucerne", to: "Zurich", km: 50, hours: 0.8 }],
  }),
}));

const { front, settle, undo } = await import("../server/portal-trip");
const { writeCurrent } = await import("../server/routes/current");
const { TOOLS } = await import("../server/portal-app");

const tools = Object.fromEntries(TOOLS.map((t) => [t.name, t]));
const ctx = { chat: "m1", view: { text: "" } };
const call = (name: string, args: Record<string, unknown>, c: Record<string, unknown> = ctx) => tools[name].run(args, { ctx: c as never, status: () => {}, signal: new AbortController().signal });

function trip(name = "Swiss lakes") {
  const t: any = {
    saveName: name, travelers: 2, dailyBudget: 100, currency: "EUR", pace: "balanced (3-5 stops per day)", model: "default",
    stays: [
      { city: "Zurich, Switzerland", start: "2027-06-01", nights: 0, hotel: "" },
      { city: "Lucerne, Switzerland", start: "", nights: 3, hotel: "", travel: "train" },
      { city: "Zurich, Switzerland", start: "", nights: 0, hotel: "", travel: "train" },
    ],
  };
  settle(t);
  return t;
}
/** Time passes (the user answers a question the tool asked) before a confirm code counts. */
const later = () => vi.setSystemTime(Date.now() + 5000);

beforeEach(() => { calls.length = 0; asked.length = 0; route.mockClear(); vi.useFakeTimers({ toFake: ["Date"] }); });

describe("the trip's settings by voice", () => {
  it("sets the budget, currency, pace, names and more in one change, says what changed, and undoes it", async () => {
    writeCurrent(trip());
    const r = await call("settings", { daily_budget: 150, currency: "CHF", pace: "relaxed", names: ["Me", "Anna", "Ben"], get_around: "transit", interests: "lakes, old towns", model: "sonnet" });
    const t = front()!;
    expect([t.dailyBudget, t.currency, t.pace, t.people, t.travelers, t.getAround, t.interests, t.model]).toEqual([150, "CHF", "relaxed (2-3 main stops per day, late starts)", ["Me", "Anna", "Ben"], 3, "transit", "lakes, old towns", "sonnet"]);
    expect(r.text).toMatch(/budget 150 CHF a day per person \(was 100 EUR\)/);
    expect(r.text).toMatch(/pace relaxed \(was balanced\)/);
    expect(r.text).toMatch(/3 travelers \(one for each name\)/);
    await undo(1);
    expect([front()!.dailyBudget, front()!.currency, front()!.people]).toEqual([100, "EUR", undefined]);
  });

  it("are what the next planning request uses", async () => {
    writeCurrent(trip());
    await call("settings", { daily_budget: 80, currency: "CHF", pace: "packed", fitness: "fit", breakfast: "hotel", names: ["Me", "Anna"], notes: "vegetarian" });
    await call("plan_days", {});
    const req = calls.find((c) => c.edit);
    expect([req.dailyBudget, req.currency, req.pace, req.fitness, req.breakfast, req.people, req.notes]).toEqual([80, "CHF", "packed (as much as possible, early starts)", "fit", "hotel", ["Me", "Anna"], "vegetarian"]);
  });

  it("reads them back when nothing is to change, and refuses what the page doesn't offer", async () => {
    writeCurrent(trip());
    expect((await call("settings", {})).text).toMatch(/budget 100 EUR a day per person; 2 travelers; pace balanced/);
    await expect(call("settings", { currency: "XYZ" })).rejects.toThrow(/Nothing was changed/);
    await expect(call("settings", { model: "gpt-9" })).rejects.toThrow(/No model the planner offers matches "gpt-9"/);
  });

  it("renames the trip; undo brings the old name back", async () => {
    writeCurrent(trip("Old name"));
    const r = await call("settings", { rename: "Lakes 2027" });
    expect(front()!.saveName).toBe("Lakes 2027");
    expect(r.text).toMatch(/renamed to "Lakes 2027" \(was "Old name"\)/);
    expect(asked).toContain("DELETE http://127.0.0.1:1/api/saves/Old%20name");
    await undo(1);
    expect(front()!.saveName).toBe("Old name");
  });

  it("a new trip takes what was said up front and says which defaults it used", async () => {
    writeCurrent(trip());
    const r = await call("new_trip", { name: "Alps", travelers: 2, names: ["Me", "Anna"], currency: "CHF" });
    const t = front()!;
    expect([t.saveName, t.travelers, t.people, t.currency, t.dailyBudget]).toEqual(["Alps", 2, ["Me", "Anna"], "CHF", 100]);
    expect(r.text).toMatch(/defaults for a new trip are used: a budget of 100 CHF a day per person, a balanced pace, no interests given/);
    await undo(1);
  });
});

describe("bookings by voice", () => {
  it("adds a hotel with its price and confirmation, lists it, and ticks it in Book ahead", async () => {
    writeCurrent(trip());
    const r = await call("bookings", { action: "add", kind: "stay", stop: "Lucerne", name: "Hotel Schweizerhof", cost: 420, confirmation: "ABC123", date: "2027-06-01" });
    const t = front()!;
    expect(t.stays[1].hotel).toBe("Hotel Schweizerhof");
    expect(t.bookings).toEqual([{ name: "Check-in: Hotel Schweizerhof (ref ABC123)", date: "2027-06-01", where: "Hotel Schweizerhof, Lucerne", cost: 420, countCost: false }]);
    expect(t.booked["hotel|2027-06-01|Lucerne, Switzerland"]).toBe(true);
    expect(r.text).toMatch(/Added the booking Check-in: Hotel Schweizerhof \(ref ABC123\), Tue 1 Jun, 420 EUR paid/);
    const list = await call("bookings", { action: "list" });
    expect(list.text).toMatch(/1\. Check-in: Hotel Schweizerhof \(ref ABC123\)/);
    expect(list.text).toMatch(/Ticked as booked in Book ahead: the stay in Lucerne/);
    expect(list.text).toMatch(/Still to book \(Book ahead\): the train from Zurich to Lucerne/);
  });

  it("marks the ferry of a planned day as booked, and changes a booking's time", async () => {
    const t = trip();
    t.itinerary.days[1].items = [{ time: "10:00", place: "Ferry to Vitznau", description: "", kind: "transfer", booking: "recommended" }];
    t.bookings = [{ name: "Rigi day pass", date: "2027-06-02" }];
    writeCurrent(t);
    const r = await call("bookings", { action: "booked", booking: "the ferry" });
    expect(front()!.booked["2027-06-02|Ferry to Vitznau"]).toBe(true);
    expect(r.text).toMatch(/Ticked Ferry to Vitznau on day 2 .* as booked/);
    await call("bookings", { action: "update", booking: "rigi", from: "9am", cost: 120 });
    expect(front()!.bookings[0]).toMatchObject({ from: "09:00", cost: 120 });
  });

  it("asks before removing one, removes it after the user's yes, and undo brings it back", async () => {
    const t = trip();
    t.bookings = [{ name: "Rigi day pass", date: "2027-06-02" }];
    writeCurrent(t);
    const q = await call("bookings", { action: "remove", booking: "Rigi" });
    expect(q.text).toMatch(/Nothing has changed yet. Ask the user: "Remove the booking "Rigi day pass"/);
    expect(front()!.bookings).toHaveLength(1);
    const code = /confirm: "(\w+)"/.exec(q.text)![1];
    later();
    const r = await call("bookings", { action: "remove", booking: "Rigi", confirm: code });
    expect(r.text).toMatch(/Removed the booking Rigi day pass/);
    expect(front()!.bookings).toHaveLength(0);
    await undo(1);
    expect(front()!.bookings).toHaveLength(1);
  });
});

describe("places to see by voice", () => {
  it("adds a must-see in a town, matched on the map, and the next day planning takes it in", async () => {
    writeCurrent(trip());
    const r = await call("places", { action: "add", place: "the chapel bridge", town: "Lucerne" });
    const t = front()!;
    expect(t.customPlaces[0]).toMatchObject({ title: "Chapel Bridge", lat: 47.0516, address: "Lucerne", custom: true });
    expect(t.marks["Chapel Bridge"]).toBe("must");
    expect(r.text).toMatch(/Must-see: Chapel Bridge \(Lucerne\)/);
    await call("plan_days", {});
    const req = calls.find((c) => c.edit);
    expect(req.mustSee).toContain("Chapel Bridge");
    expect(req.extraPlaces.map((p: any) => p.title)).toContain("Chapel Bridge");
  });

  it("skips a place, lists them, takes one out, and undoes", async () => {
    const t = trip();
    t.customPlaces = [{ title: "Glacier Garden", custom: true }]; t.marks = { "Glacier Garden": "must" };
    writeCurrent(t);
    await call("places", { action: "skip", place: "Lucerne Zoo" });
    expect((await call("places", { action: "list" })).text).toMatch(/Must-sees: Glacier Garden\.[\s\S]*Never planned: Lucerne Zoo/);
    await call("places", { action: "remove", place: "glacier garden" });
    expect(front()!.customPlaces).toEqual([]);
    expect(front()!.marks).toEqual({ "Lucerne Zoo": "skip" });
    await undo(1);
    expect(front()!.marks["Glacier Garden"]).toBe("must");
  });
});

describe("the way between stops after a small edit", () => {
  it("is worked out on the map instead of left cleared", async () => {
    const t = trip();
    t.itinerary.days[1].items = [
      { time: "09:00", place: "Chapel Bridge", description: "", lat: 47.0516, lng: 8.3075 },
      { time: "10:30", place: "Jesuit Church", description: "", lat: 47.0503, lng: 8.3049, transport: "walk from Chapel Bridge" },
      { time: "12:00", place: "Lion Monument", description: "", lat: 47.0585, lng: 8.3104, transport: "walk from Jesuit Church, 15 min" },
    ];
    writeCurrent(t);
    const r = await call("edit_day", { day: 2, changes: [{ do: "remove", stop: "Jesuit Church" }] });
    expect(route).toHaveBeenCalledWith("foot", [47.0516, 8.3075], [47.0585, 8.3104]);
    expect(front()!.itinerary.days[1].items[1].transport).toBe("On foot, 11 min (0.8 km)");
    expect(r.text).toMatch(/the way to Lion Monument: on foot, 11 min/);
  });
});

describe("a route card taken on a spoken yes", () => {
  it("writes the route into a new trip, without the card's button or the page's import question", async () => {
    writeCurrent(trip());
    const card = await call("plan_route", { start: "Zurich", end: "Zurich", days: 4, travelers: 2, mode: "train", description: "lakes" }, { chat: "m2", model: { kind: "anthropic", name: "fake", baseUrl: "", local: false } });
    const key = /key "([\w-]+)"/.exec(card.text)![1];
    const r = await call("accept_route", { key, name: "Lakes by train" }, { chat: "m2" });
    const t = front()!;
    expect(t.saveName).toBe("Lakes by train");
    expect(t.stays.map((s: any) => [s.city, s.nights])).toEqual([["Zurich", 0], ["Lucerne, Switzerland", 3], ["Zurich", 0]]);
    expect(r.text).toMatch(/now the trip "Lakes by train" in the planner/);
    // (The card's own button still hands it to the page to import, as before.)
    expect((await call("accept_route", { key }, { chat: "m2", byPerson: true })).open).toHaveProperty("import");
    await undo(1);
    expect(front()!.saveName).toBe("Swiss lakes");
  });
});

describe("files by voice", () => {
  it("saves the trip's files into the Downloads folder and says where", async () => {
    const t = trip("Alps");
    t.itinerary.days[1].items = [{ time: "10:00", place: "Old town", description: "" }];
    fs.mkdirSync(path.join(root, "saves"), { recursive: true });
    fs.writeFileSync(path.join(root, "saves", "Alps.json"), JSON.stringify(t));
    fs.mkdirSync(path.join(root, "Downloads"), { recursive: true });
    writeCurrent(t);
    const r = await call("export", { trip: "Alps", save: true });
    expect(fs.readdirSync(path.join(root, "Downloads")).sort()).toEqual(["Alps calendar.ics", "Alps.trip.json"]);
    expect(r.text).toMatch(/Saved into .*Downloads on this computer: Alps calendar\.ics, Alps\.trip\.json/);
    // Again: new names, nothing written over.
    await call("export", { trip: "Alps", save: true, files: ["trip"] });
    expect(fs.existsSync(path.join(root, "Downloads", "Alps (2).trip.json"))).toBe(true);
  });
});
