// Plan a route with "however long" a travel day: the model is asked for a surprise anywhere (keeping what's ruled out),
// flights stay flights though they drive on the ground, and no leg counts as too long.
import { describe, expect, it, vi } from "vitest";

let asked = "";
vi.mock("../server/ai/ask", () => ({ askModel: async (_m: string, prompt: string) => { asked = prompt; return JSON.stringify({ title: "Far", summary: "",
  stays: [{ city: "Kyoto", country: "Japan", nights: 3, travel: "flight", dayTrips: [{ place: "Kiyomizu-dera, Japan", why: "" }] }, { city: "Nara", country: "Japan", nights: 1, travel: "train" }], homeTravel: "flight" }); } }));
vi.mock("../server/geo/geocode", () => ({ locateTown: async (q: string) => (q.startsWith("Kyoto") || q.startsWith("Kiyomizu") ? { lat: 35, lng: 135.7 } : q.startsWith("Nara") ? { lat: 34.7, lng: 136.5 } : { lat: 48, lng: 11 }) }));
vi.mock("../server/geo/routing", () => ({ waitForRoute: async () => ({ d: 5_000_000, t: 200_000 }) }));
vi.mock("../server/trip/stops", () => ({ townAt: async () => null }));
const { planRoute, rollDice, REGIONS } = await import("../server/trip/route-plan");

describe("plan a route, however long a day", () => {
  it("asks for a surprise anywhere and keeps flights", async () => {
    const plan = await planRoute({ start: "Munich", startDate: "2027-04-01", days: 5, mode: "car", maxHours: 0, description: "", model: "default" });
    expect(asked).toMatch(/your choice, anywhere in the world/);
    expect(asked).toMatch(/however long it takes/);
    expect(asked).toContain("no preferences: surprise them");
    expect(asked).not.toMatch(/at most about/);
    expect(plan.stays.map((s) => s.travel)).toEqual(["flight", "car"]);
    expect(plan.homeTravel).toBe("flight");
    expect(plan.legs.some((l) => l.tooLong)).toBe(false);
  });

  it("keeps the daily limit otherwise", async () => {
    await planRoute({ start: "Munich", startDate: "2027-04-01", days: 5, mode: "car", maxHours: 5, description: "lakes", model: "default" });
    expect(asked).toMatch(/at most about 5 h/);
    expect(asked).not.toMatch(/Surprise them/);
  });
});

describe("however long a day: well planned or fully random", () => {
  it("plans one region properly unless it's fully random", async () => {
    await planRoute({ start: "Munich", startDate: "2027-04-01", days: 21, mode: "car", maxHours: 0, description: "", model: "default" });
    expect(asked).toMatch(/pick ONE destination region/);
    expect(asked).not.toMatch(/the dice picked/);
  });

  it("lets the dice pick the regions for a fully random trip, and not again when the route is changed", async () => {
    const spy = vi.spyOn(Math, "random").mockReturnValue(0);
    await planRoute({ start: "Munich", startDate: "2027-04-01", days: 21, mode: "car", maxHours: 0, surprise: "random", description: "", model: "default" });
    expect(asked).toContain(`the dice picked where this trip goes, in this order or whichever order makes the shortest flights: ${REGIONS.slice(0, 3).join("; ")}.`);
    expect(asked).toContain("Theme, also picked by the dice: food and markets");
    expect(asked).not.toMatch(/pick ONE destination region/);
    await planRoute({ start: "Munich", startDate: "2027-04-01", days: 21, mode: "car", maxHours: 0, surprise: "random", description: "", model: "default",
      conversation: [{ route: "Kyoto (4 nights)", said: "one more night in Kyoto" }] });
    expect(asked).not.toMatch(/the dice picked/);
    spy.mockRestore();
  });

  it("rolls one region a week or so, all different", () => {
    expect(rollDice(7).regions).toHaveLength(1);
    expect(rollDice(14).regions).toHaveLength(2);
    const r = rollDice(30, () => 0.999).regions;
    expect(new Set(r).size).toBe(3);
  });

  it("drops a day trip to a sight in the stay's own town", async () => {
    const plan = await planRoute({ start: "Munich", startDate: "2027-04-01", days: 5, mode: "car", maxHours: 0, description: "", model: "default" });
    expect(plan.stays.flatMap((s) => s.dayTrips || []).map((t) => t.place)).not.toContain("Kiyomizu-dera, Japan");
  });
});

describe("the route chat", () => {
  it("offers to just answer a question, only while a route is being talked about", async () => {
    await planRoute({ start: "Munich", startDate: "2027-04-01", days: 5, mode: "car", maxHours: 5, description: "lakes", model: "default",
      conversation: [{ route: "Kyoto (4 nights)", said: "why Kyoto?", qa: [{ q: "is it far?", a: "Yes." }] }] });
    expect(asked).toContain('reply with only {"answer": "your answer"}');
    expect(asked).toContain('They asked: "is it far?"');
    await planRoute({ start: "Munich", startDate: "2027-04-01", days: 5, mode: "car", maxHours: 5, description: "lakes", model: "default" });
    expect(asked).not.toContain('{"answer"');
  });
});
