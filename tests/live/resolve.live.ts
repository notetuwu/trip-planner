// Where the checked planner puts the stops of one day of a saved plan, with the real caches and services: to see why a
// pin went where it did. Run with `npm run test:live -- resolve` and:
//   TRIP_FILE  the saved trip (its stays and lists)      PLAN_FILE  an itinerary JSON (or a saved trip) to take the day from
//   DATE       the day (YYYY-MM-DD)                        OUT_FILE   where to write the result (outside the repo)
//   FRESH=1    forget the locations the stops already carry, so every one is looked up again
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import type { Place, TripRequest } from "../../shared/types";
import { prepareTrip, tripPlaces } from "../../server/routes/itinerary";
import { geoCached, prepareFrames } from "../../server/ai/checked/planner";
import { waitForRoute } from "../../server/geo/routing";
import { locateTown } from "../../server/geo/geocode";
import { searchPlaces } from "../../server/geo/search";
import { buildFrames } from "../../server/ai/checked/frames";
import { routeFor } from "../../shared/route";
import type { MustSeeRoute } from "../../shared/types";
import { dayTowns, resolveDays } from "../../server/ai/checked/resolve";
import type { Trip } from "../../server/ai/types";

const FILE = process.env.TRIP_FILE || "", PLAN = process.env.PLAN_FILE || "", DATE = process.env.DATE || "", OUT = process.env.OUT_FILE || "";

describe.skipIf(!FILE || !PLAN || !DATE || !OUT)("where one day's stops are", () => {
  it("writes each stop's place and how it was found", async () => {
    const raw = JSON.parse(fs.readFileSync(FILE, "utf8")), state = raw.state || raw;
    const marked = (m: string) => Object.keys(state.marks || {}).filter((t) => state.marks[t] === m);
    const trip = {
      stays: state.stays.map((s: any) => ({ city: s.city, start: s.start, nights: s.nights, hotel: s.hotel || "", travel: s.travel, dayTrips: s.dayTrips || [] })),
      dailyBudget: state.dailyBudget, budgetPer: state.budgetPer || "person", currency: state.currency, travelers: state.travelers, pace: state.pace,
      getAround: state.getAround, interests: state.interests, wishes: state.wishes, notes: state.notes, model: state.model, list: state.list || "", lists: state.lists || [],
      extraPlaces: [...(state.customPlaces || []).map(({ title, note, address, lat, lng }: any) => ({ title, note, address, lat, lng, picked: true })), ...(state.kept || []).filter((k: any) => typeof k.lat === "number").map(({ title, note, tags, comment, address, lat, lng }: any) => ({ title, note, tags, comment, address, lat, lng }))],
      research: false, bookings: [], mustSee: marked("must"), mustSeeWho: {}, skip: marked("skip"), people: state.people,
    } as unknown as TripRequest as Trip;
    // A stay put on the map by hand is exactly there, as the page sends it (the country from its town).
    for (const [i, s] of trip.stays.entries()) {
      const pin = state.stays[i]?.pin;
      if (typeof pin?.lat !== "number" || typeof pin?.lng !== "number") continue;
      const town = await locateTown(s.city).catch(() => null);
      Object.assign(s, { lat: pin.lat, lng: pin.lng, cc: town?.cc, country: town?.country });
    }
    const places: Place[] = await prepareTrip(trip, await tripPlaces(trip), null, () => {});
    // The must-sees' place on the route, as the page works it out (the stops on the way are towns of their day).
    const stayPts = trip.stays.map((s) => (typeof s.lat === "number" ? { city: s.city, start: s.start, nights: Number(s.nights), lat: s.lat, lng: s.lng!, travel: s.travel } : null));
    trip.mustSeeRoute = Object.fromEntries(trip.mustSee.map((t) => {
      const p = places.find((x) => x.title === t);
      const r: MustSeeRoute = p && typeof p.lat === "number" ? routeFor({ lat: p.lat, lng: p.lng! }, stayPts) : { onWay: false };
      return [t, { ...r, ...(state.how?.[t] ? { how: state.how[t] } : {}) }];
    }));
    const frames = buildFrames(trip, places);
    const route = async (a: any, b: any) => { const r = await waitForRoute("car", [a.lat, a.lng], [b.lat, b.lng], 25000).catch(() => undefined); return r ? { hours: r.t / 3600, km: Math.round(r.d / 1000) } : r; };
    const framed = await prepareFrames(frames, trip, route, geoCached);
    const plan = JSON.parse(fs.readFileSync(PLAN, "utf8"));
    const days = plan.days || plan.state?.itinerary?.days || plan.itinerary?.days || plan;
    const lines = [`saved places: ${places.length}; nearby lists: ${(trip.nearby || []).map((n) => `${n.city} (${n.sights.length}+${n.food.length})`).join(", ")}`, `must-sees: ${JSON.stringify(trip.mustSeeRoute)}`, ...framed.notes];
    // DATE=all: every day of the plan, with the frame each was planned in.
    for (const src of days.filter((d: any) => DATE === "all" || d.date === DATE)) {
      const day = structuredClone(src);
      if (process.env.FRESH) for (const x of day.items) { delete x.lat; delete x.lng; delete x.fixed; }
      const fi = frames.findIndex((f) => f.date === day.date);
      const towns = dayTowns(frames[fi], fi, frames, trip.stays);
      const { located, notes } = await resolveDays([day], { frames, stays: trip.stays, saved: places, nearby: trip.nearby || [], countries: [...new Set(trip.stays.map((s) => String(s.cc || "").toLowerCase()).filter(Boolean))].join(","), geo: geoCached });
      lines.push("", `## ${day.date} ${frames[fi].kind}; legs: ${frames[fi].legs.map((l) => `${l.from} → ${l.to} via [${l.stops.map((s) => s.name).join(", ")}]`).join("; ")}; day trips: ${(frames[fi].tripSpots || []).map((s) => `${s.name}${s.drive ? ` ${s.drive.hours.toFixed(2)} h` : ""}`).join(", ") || frames[fi].dayTrips.join(", ")}`, `towns: ${towns.map((t) => `${t.name} ${t.lat.toFixed(3)},${t.lng.toFixed(3)}`).join(" | ")}`);
      day.items.forEach((x: any, i: number) => { const s = located.get(`${day.date}#${i}`); lines.push(`${i} ${x.time || ""} ${x.place}${x.where ? ` {${x.where}}` : ""} [${String(x.transport || "").slice(0, 60)}] => ${s ? `${s.how}${s.guess ? " (guess)" : s.rough ? " (rough)" : ""} "${s.name}" ${s.lat.toFixed(4)},${s.lng.toFixed(4)}` : "-"}`); });
      lines.push(...notes);
      // SEARCH=1: for each stop that got no certain pin, what the page's "where is it?" search finds for it (the same
      // search, around the pin it has): a place that search finds and the planner didn't is one the planner should find.
      if (process.env.SEARCH) for (const [i, x] of day.items.entries()) {
        const s = located.get(`${day.date}#${i}`);
        if (s && !s.guess && !s.rough) continue;
        const cities = String(day.city || "").split("/").map((c: string) => c.trim()).filter(Boolean);
        const town = cities.length === 1 && !String(x.place).toLowerCase().includes(cities[0].toLowerCase()) ? cities[0] : "";
        for (const [label, q] of [["name", town ? `${x.place}, ${town}` : x.place], ["panel", x.where || ""]] as const) {
          if (!q) continue;
          const hits = await searchPlaces(q, s ? s.lat : NaN, s ? s.lng : NaN, "", false).catch(() => []);
          lines.push(`SEARCH ${i} ${label} "${q}" => ${hits.length} hit(s)${hits.slice(0, 3).map((h) => `; "${h.name}" (${h.kind || h.type || ""}) ${s ? `${(Math.hypot((h.lat - s.lat) * 111, (h.lng - s.lng) * 111 * Math.cos(s.lat * Math.PI / 180))).toFixed(1)} km from the pin` : ""}`).join("")}`);
        }
      }
    }
    fs.writeFileSync(OUT, lines.join("\n"));
    expect(lines.length).toBeGreaterThan(2);
  }, 600_000);
});
