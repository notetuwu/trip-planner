// What the place lookup finds for a name, with the real services: to see why a stop got the pin it did, or none.
// Run with `npm run test:live -- geo` and:
//   QUERIES   names to look up, separated by ";", each optionally with "@lat,lng" to search around a point
//             ("Rigi Kulm@47.05,8.31; Hofkirche, Lucerne@47.05,8.31; Hallstatt")
//   ROUTES    drives to time, separated by ";", each "lat,lng>lat,lng" ("47.58,9.93>47.42,10.99")
//   EATS      points to list places to eat around, separated by ";", each "lat,lng" ("47.798,13.046")
//   WARM      towns whose lists of real places to fetch into the cache, separated by ";" ("Lucerne, Switzerland;Verona, Italy")
//   CC        country codes to search in ("ch,at"), optional          OUT_FILE  where to write the result (outside the repo)
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { geoCached } from "../../server/ai/checked/planner";
import { waitForRoute } from "../../server/geo/routing";
import { eateries, rankNearby } from "../../server/trip/nearby";
import { eateriesAround, nearbyElements } from "../../server/trip/overpass";
import { NO_PREFS } from "../../server/trip/prefs";

const QUERIES = process.env.QUERIES || "", ROUTES = process.env.ROUTES || "", EATS = process.env.EATS || "", WARM = process.env.WARM || "", OUT = process.env.OUT_FILE || "";

describe.skipIf(!(QUERIES || ROUTES || EATS || WARM) || !OUT)("what a name is found as", () => {
  it("writes each lookup's result", async () => {
    const lines: string[] = [];
    for (const raw of QUERIES.split(";").map((s) => s.trim()).filter(Boolean)) {
      const [q, at] = raw.split("@");
      const near = at ? (at.split(",").map(Number) as [number, number]) : null;
      for (const kind of ["stop", "town"] as const) {
        const hit = await geoCached(q.trim(), process.env.CC || undefined, kind === "stop" ? near : null, kind).catch((e) => ({ error: String(e) }) as any);
        lines.push(`${kind} "${q.trim()}"${near && kind === "stop" ? ` near ${near.join(",")}` : ""} => ${hit ? (hit.error ? hit.error : `"${hit.name}" [${hit.kind}] ${hit.lat?.toFixed(4)},${hit.lng?.toFixed(4)} | ${String(hit.label || "").slice(0, 90)}`) : "-"}`);
      }
    }
    for (const raw of ROUTES.split(";").map((x) => x.trim()).filter(Boolean)) {
      const [a, b] = raw.split(">").map((x) => x.split(",").map(Number) as [number, number]);
      const r = await waitForRoute("car", a, b, 25000).catch(() => undefined);
      lines.push(`drive ${raw} => ${r ? `${(r.t / 3600).toFixed(2)} h, ${Math.round(r.d / 1000)} km` : String(r)}`);
    }
    for (const raw of EATS.split(";").map((x) => x.trim()).filter(Boolean)) {
      const [lat, lng] = raw.split(",").map(Number), t0 = Date.now();
      const found = await eateriesAround(lat, lng);
      lines.push(`eat ${raw} => ${found ? `${found.length} places in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${eateries(found, NO_PREFS).slice(0, 12).map((p) => `${p.name} (${[p.kind, ...p.extras].join(", ")}${p.hours ? "; hours" : ""})`).join(" | ")}` : "no answer"}`);
    }
    for (const town of WARM.split(";").map((x) => x.trim()).filter(Boolean)) {
      const t0 = Date.now();
      const found = await nearbyElements(town).catch((e) => String(e));
      lines.push(`warm ${town} => ${Array.isArray(found) ? `${found.length} places` : found} in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      // The sights as ranked for the planner ("*": well known, what the gap filler may take).
      if (Array.isArray(found)) lines.push(rankNearby(found, NO_PREFS).sights.map((p) => `  ${p.known ? "*" : " "} ${p.name} (${p.kind}${p.hours ? "; hours" : ""})`).join("\n"));
    }
    fs.writeFileSync(OUT, lines.join("\n"));
    expect(lines.length).toBeGreaterThan(0);
  }, 600_000);
});
