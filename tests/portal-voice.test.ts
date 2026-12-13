// The planner by voice alone (server/portal-voice.ts, portal-checks.ts and the windows of trip_show): the page's checks
// after days planned by the chat, the way between two places looked up, the packing list, the ideas, the journal, the
// photos, the models, trips named by a reference, the page's windows and the files only the page makes. No model runs:
// the planner, the lookups, the routing and the model lists are fakes here.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "trip-voice-"));
vi.mock("../server/config", async (orig) => ({ ...(await orig<typeof import("../server/config")>()), ROOT: root, SAVES_DIR: path.join(root, "saves"), PORT: 1 }));
vi.mock("node:os", async (orig) => { const o = await orig<typeof import("node:os")>(); return { ...o, default: { ...o, homedir: () => root } }; });
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); vi.unstubAllGlobals(); });

vi.stubGlobal("fetch", vi.fn(async (url: string, init: any = {}) => {
  const save = /\/api\/saves\/([^/?]+)$/.exec(url);
  if (save && init.method === "PUT") { fs.mkdirSync(path.join(root, "saves"), { recursive: true }); fs.writeFileSync(path.join(root, "saves", `${decodeURIComponent(save[1])}.json`), init.body); }
  return new Response(`file for ${url}`, { status: 200 });
}));

/** The fake planner: a day of the Lucerne trip with a garden planned before it opens and a museum on its closed day,
 *  the places it looked up sent along (as the real one does); the fix round puts the museum on another day's slot. */
const calls: any[] = [];
const POIS = [{ name: "Glacier Garden", lat: 47.0577, lng: 8.3113, hours: "Mo-Su 10:00-18:00" }, { name: "Bourbaki Panorama", lat: 47.0573, lng: 8.3106, hours: "We-Su 10:00-17:00" }];
vi.mock("../server/routes/itinerary", () => ({
  validateTrip: () => null,
  planItinerary: vi.fn(async (req: any, onEvent: (ev: any) => void) => {
    calls.push(req);
    if (req.fix) {
      const want = [...new Set(req.fix.problems.map((p: any) => p.day))] as number[];
      return { reasoning: "", itinerary: { summary: "", totalEstimatedCost: 0, days: want.map((i) => { const d = req.fix.itinerary.days[i]; return { ...d, items: d.items.map((x: any) => (x.place === "Bourbaki Panorama" ? { ...x, place: "Rosengart Collection" } : x)) }; }) } };
    }
    onEvent({ type: "pois", places: POIS });
    return { reasoning: "", itinerary: { summary: "", totalEstimatedCost: 0, days: req.edit.days.map((i: number) => {
      const d = req.edit.itinerary.days[i];
      return { date: d.date, city: d.city, title: "Planned", estimatedCost: 40, items: [
        { time: "09:30", place: "Glacier Garden", description: "", lat: 47.0577, lng: 8.3113 }, { time: "12:30", place: "Lunch", kind: "meal", description: "" },
        { time: "14:00", place: "Bourbaki Panorama", description: "" }, { time: "15:30", place: "Chapel Bridge", description: "" }, { time: "16:30", place: "Old town", description: "" }, { time: "19:00", place: "Dinner", kind: "meal", description: "" },
      ] };
    }) } };
  }),
}));
vi.mock("../server/geo/geocode", async (orig) => ({ ...(await orig<typeof import("../server/geo/geocode")>()), geocodeBatch: () => ({ results: {}, pending: 0 }),
  geocodeOne: async (q: string) => (/wits|vitz|vits/i.test(q) ? { name: "Vitznau", lat: 47.0098, lng: 8.4839 } : /chapel/i.test(q) ? { name: "Chapel Bridge", lat: 47.0516, lng: 8.3075 } : /ichiran/i.test(q) ? { name: "Ichiran", lat: 47.05, lng: 8.30 } : null),
  locateTown: async () => ({ lat: 47.05, lng: 8.31, name: "Lucerne", cc: "CH", country: "Switzerland" }) }));
const route = vi.fn(async (mode: string, _a: unknown, _b: unknown) => (mode === "ferry" ? null : { d: 27000, t: 2100, c: [] }) as any);
vi.mock("../server/geo/routing", async (orig) => ({ ...(await orig<typeof import("../server/geo/routing")>()), waitForRoute: (m: string, a: unknown, b: unknown) => route(m, a, b) }));
// (Never a real model list: no cloud provider asked, no local server probed.)
vi.mock("../server/ai/local-models", async (orig) => ({ ...(await orig<typeof import("../server/ai/local-models")>()), detectLocalModels: async () => [] }));
vi.mock("../server/ai/cloud-models", async (orig) => ({ ...(await orig<typeof import("../server/ai/cloud-models")>()), cloudModels: async () => ({ models: [{ id: "api|gemini|gemini-2.5-flash", name: "Gemini 2.5 Flash", provider: "gemini" }], errors: {} }) }));
vi.mock("../server/ai/claude-bin", () => ({ findClaude: () => "claude" }));

const { front, settle, undo } = await import("../server/portal-trip");
const { writeCurrent } = await import("../server/routes/current");
const { TOOLS } = await import("../server/portal-app");
const { photosReported, pageJobs, pageFileDone } = await import("../server/portal-voice");

const tools = Object.fromEntries(TOOLS.map((t) => [t.name, t]));
const ctx = { chat: "v1", view: { text: "" } };
const call = (name: string, args: Record<string, unknown>, c: Record<string, unknown> = ctx) => tools[name].run(args, { ctx: c as never, status: () => {}, signal: new AbortController().signal });
const later = () => vi.setSystemTime(Date.now() + 5000);

function trip(name = "Swiss lakes") {
  const t: any = {
    saveName: name, travelers: 2, dailyBudget: 100, currency: "CHF", pace: "balanced (3-5 stops per day)", model: "default", interests: "lakes",
    stays: [{ city: "Zurich, Switzerland", start: "2027-06-01", nights: 0, hotel: "" }, { city: "Lucerne, Switzerland", start: "", nights: 3, hotel: "", travel: "train" }, { city: "Zurich, Switzerland", start: "", nights: 0, hotel: "", travel: "train" }],
  };
  settle(t);
  return t;
}
const saveAs = (t: any) => { fs.mkdirSync(path.join(root, "saves"), { recursive: true }); fs.writeFileSync(path.join(root, "saves", `${t.saveName}.json`), JSON.stringify(t)); };

beforeEach(() => { calls.length = 0; route.mockClear(); vi.useFakeTimers({ toFake: ["Date"] }); });

describe("the page's checks after days planned by voice", () => {
  it("moves a stop planned before it opens, sends what's closed to the planner once, says it, and undoes it all in one step", async () => {
    writeCurrent(trip());
    const p = await call("plan_days", { setup_done: true });
    const days = front()!.itinerary.days;
    expect(days[0].items[0]).toMatchObject({ place: "Glacier Garden", time: "10:00" });
    const fix = calls.find((c) => c.fix);
    expect(fix.fix.problems.some((x: any) => /Bourbaki Panorama.*Closed on Tuesday/.test(x.text))).toBe(true);
    expect(fix.fix.problems.some((x: any) => /Glacier Garden.*Opens at/.test(x.text))).toBe(false);
    expect(days[0].items.map((x: any) => x.place)).toContain("Rosengart Collection");
    expect(p.text).toMatch(/Glacier Garden opens at ten, so it moved there/);
    expect(p.text).toMatch(/went to the planner, which fixed day 1/);
    expect(p.text).toMatch(/no hours are listed for Chapel Bridge, Old town/);
    // (The places the planner looked up are kept, as the page keeps them.)
    expect(front()!.meta.pois.map((x: any) => x.name)).toEqual(["Glacier Garden", "Bourbaki Panorama"]);
    await undo(1);
    expect(front()!.itinerary.days[0].items).toEqual([]);
  });

  it("leaves the findings alone when the trip's fix is off, and about says what's closed on a day", async () => {
    writeCurrent({ ...trip(), autoFix: false });
    const p = await call("plan_days", { setup_done: true });
    expect(calls.some((c) => c.fix)).toBe(false);
    expect(p.text).toMatch(/left as they are because the trip's "fix what the checks find" is off/);
    const a = await call("about", { question: "day", day: 1 });
    expect(a.text).toMatch(/The checks find: "Bourbaki Panorama" at 14:00: Closed on Tuesday/);
  });
});

describe("how long from one place to another", () => {
  it("looks both places up and answers with the routing's time and the names as matched", async () => {
    writeCurrent(trip());
    const r = await call("travel_time", { from: "Lucerne", to: "Witsenau", way: "car" });
    expect(route).toHaveBeenCalledWith("car", [47.05, 8.31], [47.0098, 8.4839]);
    expect(r.text).toMatch(/Lucerne to Vitznau \("Witsenau"\): 35 minutes by car, 27 km/);
  });
  it("says so instead of estimating when there's no route or a place isn't found, and takes the last place for \"there\"", async () => {
    writeCurrent(trip());
    expect((await call("travel_time", { from: "Lucerne", to: "Vitznau", way: "ferry" })).text).toMatch(/found no way by boat between them.*no estimate/);
    expect((await call("travel_time", { from: "Atlantis", to: "Lucerne" })).text).toMatch(/"Atlantis" couldn't be found on the map/);
    // ("From here to there": Vitznau was the place talked about last.)
    expect((await call("travel_time", { from: "Chapel Bridge" })).text).toMatch(/Chapel Bridge to Vitznau/);
  });
});

describe("the packing list by voice", () => {
  it("adds, ticks, says what's left, takes one off, and undoes", async () => {
    writeCurrent(trip());
    const a = await call("packing", { action: "add", items: ["Hiking poles"] });
    expect(front()!.packingExtra).toEqual(["Hiking poles"]);
    expect(a.open).toMatchObject({ view: "packing" });
    await call("packing", { action: "tick", items: ["passport", "hiking poles"] });
    expect(front()!.packed).toMatchObject({ "Passport or ID card": true, "Hiking poles": true });
    const left = await call("packing", { action: "left", category: "documents" });
    expect(left.text).not.toMatch(/Passport/);
    expect(left.text).toMatch(/Documents & money: .*Travel insurance details/);
    await call("packing", { action: "remove", items: ["hiking poles"] });
    expect(front()!.packingExtra).toBeUndefined();
    await expect(call("packing", { action: "remove", items: ["passport"] })).rejects.toThrow(/Only their own items/);
    await undo(1);
    expect(front()!.packingExtra).toEqual(["Hiking poles"]);
  });
});

describe("ideas by voice", () => {
  it("notes one, puts it on a day as a stop through the day editing, and takes it out", async () => {
    const t = trip();
    t.itinerary.days[1].items = [{ time: "09:00", place: "Chapel Bridge", description: "", lat: 47.0516, lng: 8.3075 }, { time: "19:00", place: "Dinner", kind: "meal", description: "" }];
    writeCurrent(t);
    await call("ideas", { action: "add", idea: "Ichiran - Ken says the ramen is great" });
    expect(front()!.ideas).toBe("Ichiran - Ken says the ramen is great");
    const s = await call("ideas", { action: "to_stop", idea: "1", day: 2, time: "13:00" });
    expect(front()!.itinerary.days[1].items.map((x: any) => x.place)).toEqual(["Chapel Bridge", "Ichiran", "Dinner"]);
    expect(s.text).toMatch(/stays in Ideas & notes/);
    await call("ideas", { action: "remove", idea: "ichiran" });
    expect(front()!.ideas).toBe("");
    expect((await call("ideas", { action: "list" })).text).toMatch(/no ideas/);
  });
});

describe("the journal by voice", () => {
  it("writes a day's entry, asks before replacing it, adds to it, and undo takes it back", async () => {
    writeCurrent(trip());
    await call("journal", { action: "write", day: 2, text: "Skipped the museum, long lunch by the lake." });
    expect(front()!.journal["2027-06-02"].text).toBe("Skipped the museum, long lunch by the lake.");
    const q = await call("journal", { action: "write", day: 2, text: "Rainy." });
    expect(q.text).toMatch(/already has a journal entry .* Replace it, or add to it/);
    await call("journal", { action: "write", day: 2, text: "Rainy evening.", append: true });
    expect(front()!.journal["2027-06-02"].text).toBe("Skipped the museum, long lunch by the lake.\nRainy evening.");
    expect((await call("journal", { action: "read", day: 2 })).text).toMatch(/long lunch by the lake/);
    const code = /confirm: "(\w+)"/.exec(q.text)![1];
    later();
    await call("journal", { action: "write", day: 2, text: "Rainy.", confirm: code });
    expect(front()!.journal["2027-06-02"].text).toBe("Rainy.");
    await undo(1);
    expect(front()!.journal["2027-06-02"].text).toMatch(/Rainy evening/);
  });
});

describe("photos by voice", () => {
  it("lists a day's photos as the page read them, and places one at a place said", async () => {
    writeCurrent(trip());
    expect((await call("photos", { action: "list" })).text).toMatch(/hasn't read this trip's photos yet/);
    photosReported("Swiss lakes", [{ key: "p1", name: "IMG_1.jpg", t: "2027-06-02T10:32:00" }, { key: "p2", name: "IMG_2.jpg", t: "2027-06-03T09:00:00", near: "Chapel Bridge" }]);
    expect((await call("photos", { action: "list", day: 2 })).text).toMatch(/1 photo from day 2.*IMG_1\.jpg/s);
    const r = await call("photos", { action: "place", photo: "10:32", place: "chapel bridge" });
    expect(front()!.photoSpots.p1).toEqual({ lat: 47.0516, lng: 8.3075 });
    expect(r.text).toMatch(/IMG_1\.jpg placed at Chapel Bridge/);
  });
});

describe("models by voice", () => {
  it("lists what can plan without starting anything, and sets one from the list, saying a local one needs starting", async () => {
    const dir = path.join(root, ".ollama", "models", "manifests", "registry.ollama.ai", "library", "qwen3");
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "8b"), "{}");
    writeCurrent(trip());
    const l = await call("models", {});
    expect(l.text).toMatch(/Claude through Claude Code: .*Claude Sonnet/);
    expect(l.text).toMatch(/Google Gemini: Gemini 2\.5 Flash/);
    expect(l.text).toMatch(/Ollama \(not running\): qwen3:8b/);
    await call("settings", { model: "gemini 2.5 flash" });
    expect(front()!.model).toBe("api|gemini|gemini-2.5-flash");
    const r = await call("settings", { model: "qwen3:8b" });
    expect(front()!.model).toBe("local|ollama|http://127.0.0.1:11434|qwen3:8b");
    expect(r.text).toMatch(/qwen3:8b is a local model that isn't running: planning with it starts Ollama/);
  });
});

describe("trips named by a reference", () => {
  it("knows the other trip, the one before and \"my Japan trip\", and asks when it could be more than one", async () => {
    fs.rmSync(path.join(root, "saves"), { recursive: true, force: true });
    const alps = trip("Alps"), japan = { ...trip("Spring"), stays: [{ city: "Tokyo, Japan", start: "2027-04-01", nights: 3, hotel: "" }] };
    saveAs(alps); saveAs(japan);
    writeCurrent(alps);
    await call("show", { place: "trip" });
    expect((await call("show", { place: "trip", trip: "my Japan trip" })).open).toMatchObject({ trip: "Spring" });
    expect((await call("show", { place: "trip", trip: "the one before" })).open).toMatchObject({ trip: "Alps" });
    expect((await call("show", { place: "trip", trip: "the other trip" })).open).toMatchObject({ trip: "Spring" });
    saveAs(trip("Coast"));
    await expect(call("show", { place: "trip", trip: "the other one" }, { chat: "fresh", view: { text: "" } })).rejects.toThrow(/could be more than one trip: it could be "Alps", "Coast"\. Ask the user which one/);
  });
});

describe("the page's windows by voice", () => {
  it("opens a window of the trip and closes what's open", async () => {
    writeCurrent(trip());
    expect((await call("show", { place: "packing" })).open).toMatchObject({ live: 1, view: "packing", trip: "Swiss lakes" });
    expect((await call("show", { place: "costs", tab: "owe" })).open).toMatchObject({ view: "costs", tab: "owe" });
    const c = await call("show", { place: "close" }, { chat: "v1", view: { text: "… Open window: Packing list." } });
    expect(c.open).toEqual({ live: 1, view: "close" });
    expect(c.text).toMatch(/Closed Packing list/);
  });
});

describe("files only the page makes", () => {
  it("asks the open page for the phone file and saves it into Downloads; the printout says why not", async () => {
    const t = trip("Alps");
    t.itinerary.days[1].items = [{ time: "10:00", place: "Old town", description: "" }];
    saveAs(t); writeCurrent(t);
    fs.mkdirSync(path.join(root, "Downloads"), { recursive: true });
    const going = call("export", { trip: "Alps", files: ["phone"] }, { chat: "v1", view: { text: "x" } });
    // (The page takes the job with /api/portal/live and sends the file back.)
    for (let n = 0; n < 50 && !pageJobs().length; n++) await new Promise((r) => setTimeout(r, 10));
    const [job] = pageJobs();
    expect(job).toMatchObject({ kind: "phone", trip: "Alps" });
    pageFileDone(job.id, { name: "phone.html", body: "<html>plan</html>" });
    const r = await going;
    expect(fs.readFileSync(path.join(root, "Downloads", "Alps phone.html"), "utf8")).toBe("<html>plan</html>");
    expect(r.text).toMatch(/Saved into .*Downloads on this computer: Alps phone\.html/);
    expect((await call("export", { trip: "Alps", files: ["printout"] })).text).toMatch(/printout can't be made without a click/);
    // (No page in the window: it says so rather than waiting.)
    expect((await call("export", { trip: "Alps", files: ["phone"] }, { chat: "v1" })).text).toMatch(/isn't open in this window/);
  });
});
