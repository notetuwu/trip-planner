// Bookings: fixed points in the prompt, and always on their day after planning.
import { describe, expect, it } from "vitest";
import { bookingsSection } from "../server/ai/prompt-sections";
import { ensureBookings } from "../server/ai/output";

const bookings = [
  { name: "teamLab Borderless", date: "2026-11-14", from: "10:30", to: "12:30", cost: 120, countCost: true },
  { name: "Kojima Productions Expo", date: "2026-11-14", cost: 40, countCost: false },
];

describe("bookings", () => {
  it("go into the prompt as fixed points", () => {
    const s = bookingsSection({ bookings, currency: "EUR" });
    expect(s).toContain("## Already booked");
    expect(s).toContain("- 2026-11-14 (Sat), 10:30-12:30: teamLab Borderless; cost 120 EUR");
    expect(s).toContain("any time that day: Kojima Productions Expo; cost 40 EUR (already paid: put 0 as its cost)");
    expect(bookingsSection({ bookings: [] })).toBe("");
  });
  it("end up on their day, at their time, with their cost", () => {
    const it2: any = { days: [{ date: "2026-11-14", items: [
      { time: "09:00", place: "Breakfast", cost: 10 },
      { time: "15:00", place: "teamLab Borderless (Azabudai Hills)", cost: 30, booking: "essential", bookAhead: "2 weeks" },
    ] }] };
    ensureBookings(it2, bookings);
    const items = it2.days[0].items;
    expect(items.map((x: any) => `${x.time} ${x.place}`)).toEqual(["09:00 Breakfast", "10:30 teamLab Borderless (Azabudai Hills)", " Kojima Productions Expo"]);
    expect(items[1]).toMatchObject({ cost: 120 });
    expect(items[1].booking).toBeUndefined();
    expect(items[1].description).toMatch(/^Already booked \(10:30-12:30\)/);
    expect(items[2].cost).toBe(0);
    expect(it2.days[0].estimatedCost).toBe(130);
  });
  it("a booked ride is the day's transfer to that town, at its time, not a second stop", () => {
    const ride = [{ name: "bullet train from north station to Lakeside", date: "2030-05-04", from: "12:18", lat: 45.0, lng: 7.0 }];
    const plan: any = { days: [{ date: "2030-05-04", items: [
      { time: "09:00", place: "Hotel check-out", description: "" },
      { time: "11:00", place: "Example → Lakeside (Shinkansen)", kind: "transfer", lat: 46.2, lng: 8.1, fixed: true, description: "Fast train." },
      { time: "15:30", place: "Hotel check-in (Lakeside)", description: "" },
    ] }] };
    ensureBookings(plan, ride);
    expect(plan.days[0].items.map((x: any) => `${x.time} ${x.place}`)).toEqual(["09:00 Hotel check-out", "12:18 Example → Lakeside (Shinkansen)", "15:30 Hotel check-in (Lakeside)"]);
    // (Where it arrives stays: the booking's own spot is the station it leaves from.)
    expect(plan.days[0].items[1]).toMatchObject({ lat: 46.2, lng: 8.1, description: expect.stringMatching(/^Already booked \(12:18\)/) });
  });
  it("a ride with both its places: said so in the prompt, found by where it arrives, added as a transfer when missing", () => {
    const ride = [{ name: "Tickets 7A/7B", ride: true, date: "2030-05-04", from: "12:18", to: "14:40", where: "North Station, Example", lat: 45.0, lng: 7.0, toWhere: "Lakeside, Lake County", toLat: 46.2, toLng: 8.1 }];
    const s = bookingsSection({ bookings: ride, currency: "EUR" });
    expect(s).toContain("leaves 12:18, arrives 14:40: Tickets 7A/7B (a booked ride from North Station, Example {location 45.0000,7.0000} to Lakeside, Lake County {location 46.2000,8.1000})");
    expect(s).toContain("A booked ride is that day's transfer itself");
    // The plan's transfer arrives at the booking's end (under another name): that is the ride.
    const plan: any = { days: [{ date: "2030-05-04", items: [
      { time: "11:00", place: "Example → Seeufer Bahnhof (train)", kind: "transfer", lat: 46.21, lng: 8.11, description: "" },
      { time: "16:00", place: "Lake walk", description: "" },
    ] }] };
    ensureBookings(plan, ride);
    expect(plan.days[0].items.map((x: any) => `${x.time} ${x.place}`)).toEqual(["12:18 Example → Seeufer Bahnhof (train)", "16:00 Lake walk"]);
    expect(plan.days[0].items[0]).toMatchObject({ lat: 46.2, lng: 8.1, fixed: true });
    // No transfer there at all: the ride goes in as one, pinned where it arrives.
    const bare: any = { days: [{ date: "2030-05-04", items: [{ time: "16:00", place: "Lake walk", description: "" }] }] };
    ensureBookings(bare, ride);
    expect(bare.days[0].items[0]).toMatchObject({ time: "12:18", place: "North Station → Lakeside", kind: "transfer", lat: 46.2, lng: 8.1 });
    // A ride that only says where it leaves isn't pinned there (that would draw the journey backwards).
    const half: any = { days: [{ date: "2030-05-04", items: [{ time: "16:00", place: "Lake walk", description: "" }] }] };
    ensureBookings(half, [{ name: "train somewhere", date: "2030-05-04", from: "12:18", where: "North Station", lat: 45.0, lng: 7.0 }]);
    expect(half.days[0].items[0]).toMatchObject({ place: "train somewhere", kind: "transfer" });
    expect(half.days[0].items[0]).not.toHaveProperty("lat");
  });
  it("aren't taken for another stop that only shares the town's name", () => {
    const castle = [{ name: "Example castle", date: "2030-05-01", until: "2030-05-31", lat: 45.1, lng: 7.6 }];
    const plan = (): any => ({ days: [
      { date: "2030-05-02", items: [{ time: "16:30", place: "Park Hotel, Example", description: "Check in." }] },
      { date: "2030-05-03", items: [{ time: "09:00", place: "城天守閣", lat: 45.1005, lng: 7.6005, description: "" }] },
    ] });
    const a = plan();
    ensureBookings(a, castle);
    // The hotel keeps its own place; the castle under its local name, at the booking's spot, is the booking.
    expect(a.days[0].items[0]).not.toHaveProperty("lat");
    expect(a.days[0].items[0].description).toBe("Check in.");
    expect(a.days[1].items).toHaveLength(1);
    expect(a.days[1].items[0]).toMatchObject({ place: "城天守閣", lat: 45.1, fixed: true, description: expect.stringMatching(/^Already booked/) });
    // In no stop at all: added on the first day it is valid.
    const b = plan(); delete b.days[1];  b.days.length = 1;
    ensureBookings(b, castle);
    expect(b.days[0].items.map((x: any) => x.place)).toEqual(["Park Hotel, Example", "Example castle"]);
  });
});
