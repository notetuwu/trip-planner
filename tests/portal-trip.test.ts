// The trip in front, as a portal's chat changes it (server/portal-trip.ts): the days follow the stays and keep what was
// planned for the towns that stay, a route goes in the way the page's "Use this route" puts it, stops are found by
// name or number, and the chat's changes can be undone.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "trip-front-"));
vi.mock("../server/config", async (orig) => ({ ...(await orig<typeof import("../server/config")>()), ROOT: root, SAVES_DIR: path.join(root, "saves"), PORT: 1 }));
afterAll(() => { fs.rmSync(root, { recursive: true, force: true }); });

const { commit, daysFor, findStay, front, routeIntoTrip, settle, totalNights, undo, undoable } = await import("../server/portal-trip");
const { writeCurrent } = await import("../server/routes/current");

const trip = () => ({
  saveName: "",
  travelers: 2,
  stays: [
    { city: "Zurich, Switzerland", start: "2027-06-01", nights: 0, hotel: "" },
    { city: "Munich, Germany", start: "", nights: 2, hotel: "" },
    { city: "Salzburg, Austria", start: "", nights: 3, hotel: "" },
    { city: "Zurich, Switzerland", start: "", nights: 0, hotel: "" },
  ],
});

describe("the trip in front", () => {
  it("lays out a day per date in its town, the first a travel day when it sets off from elsewhere", () => {
    const t: any = trip();
    settle(t);
    expect(t.stays.map((s: any) => s.start)).toEqual(["2027-06-01", "2027-06-01", "2027-06-03", "2027-06-06"]);
    expect(t.itinerary.days.map((d: any) => [d.date, d.city.split(",")[0], d.title])).toEqual([
      ["2027-06-01", "Munich", "To Munich"], ["2027-06-02", "Munich", ""], ["2027-06-03", "Salzburg", "To Salzburg"],
      ["2027-06-04", "Salzburg", ""], ["2027-06-05", "Salzburg", ""], ["2027-06-06", "Salzburg", "Departure"],
    ]);
  });

  it("keeps what was planned for the towns that stay when a stop goes", () => {
    const t: any = trip();
    settle(t);
    t.itinerary.days[3].items = [{ place: "Hohensalzburg" }];
    t.stays.splice(1, 1); // Munich out
    settle(t);
    expect(t.itinerary.days[0].city).toBe("Salzburg, Austria");
    expect(t.itinerary.days[1]).toMatchObject({ date: "2027-06-02", items: [{ place: "Hohensalzburg" }] });
    expect(totalNights(t)).toBe(3);
  });

  it("finds a stop by name, part of it, its number or an id from the screen, and says which there are", () => {
    const t: any = trip();
    expect(findStay(t, "salzburg")).toBe(2);
    expect(findStay(t, "stop:Munich")).toBe(1);
    expect(findStay(t, "2")).toBe(2);
    expect(findStay(t, "Zurich")).toBe(0);
    expect(() => findStay(t, "Lindau")).toThrow(/Munich, Salzburg/);
  });

  it("puts a planned route in as the page does: start, stays, end, ways and days", () => {
    const t: any = { stays: [], wishes: "my own line" };
    routeIntoTrip(t, {
      title: "Loop", summary: "", start: "Zurich", end: "Zurich", startDate: "2027-06-01", nights: 4,
      stays: [{ city: "Lindau", country: "Germany", nights: 2, travel: "car", why: "lake", dayTrips: [{ place: "Bregenz, Austria", why: "" }] }, { city: "Vaduz", country: "Liechtenstein", nights: 2, travel: "car", why: "castle" }],
      legs: [{ from: "Zurich", to: "Lindau", tooLong: false, via: [{ place: "Rhine Falls", why: "falls", lat: 47.67, lng: 8.61 }] }],
    }, { start: "Zurich", end: "Zurich", startDate: "2027-06-01", days: 5, mode: "car", maxHours: 4, description: "lakes", travelers: 3 });
    expect(t.stays.map((s: any) => `${s.city}/${s.nights}/${s.start}`)).toEqual(["Zurich/0/2027-06-01", "Lindau, Germany/2/2027-06-01", "Vaduz, Liechtenstein/2/2027-06-03", "Zurich/0/2027-06-05"]);
    expect(t.stays[1].dayTrips).toEqual([{ place: "Bregenz, Austria", mode: "car" }]);
    expect(t.marks["Rhine Falls"]).toBe("must");
    expect(t.how["Rhine Falls"]).toBe("way");
    expect(t.wishes).toBe("my own line\nlakes\nFrom the route plan: Lindau: lake; Vaduz: castle");
    expect(t.travelers).toBe(3);
    expect(t.itinerary.days).toHaveLength(5);
    expect(t.routePlan.form.rpDays).toBe("5");
  });

  it("undoes the chat's changes, one or several, back to how the trip was", async () => {
    writeCurrent({ ...trip(), saveName: "" });
    const a: any = front(); a.travelers = 3;
    await commit(a, "3 travelers", "c1");
    const b: any = front(); b.stays.splice(1, 1);
    await commit(b, "Took Munich out", "c1");
    expect(undoable().map((x) => x.label)).toEqual(["Took Munich out", "3 travelers"]);
    let r = await undo(1);
    expect(r.undone).toEqual(["Took Munich out"]);
    expect(front()!.stays).toHaveLength(4);
    expect(front()!.travelers).toBe(3);
    const c: any = front(); c.travelers = 4;
    await commit(c, "4 travelers", "c1");
    r = await undo(2);
    expect(r.undone).toEqual(["4 travelers", "3 travelers"]); // newest first
    expect(front()!.travelers).toBe(2);
    expect(r.byHand).toBe(false);
    await expect(undo(1)).rejects.toThrow(/nothing the chat changed/i);
  });

  it("days need dates: none without a first arrival", () => {
    expect(daysFor([{ city: "Lindau", start: "", nights: 2, hotel: "" }])).toEqual([]);
  });
});
