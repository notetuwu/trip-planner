// The page's checks after a plan, run on the server for days planned by a portal's chat (portal-tools.ts plan_day,
// plan_days, change_day), so they get what days planned with the page's own button get: each stop that is a real
// OpenStreetMap place with listed hours checked against the day and time it's planned for (the same check the page
// asks /api/hours for: trip/hours.ts), stops that landed far from the day's town, places planned twice
// (web/src/itinerary/duplicates.ts) and missing meals or thin days (web/src/itinerary/gaps.ts). Then what the page does
// with the findings: a stop planned shortly before it opens moves to its opening time in code (the page's quickFixes),
// and what's left goes to the planner once as the page's fix request, unless the trip's "fix what the checks find" is
// off. The places come from the plan's own lookups (the `pois` the planner sends with a plan, kept in the trip's meta
// as the page keeps them). Nothing here runs unless a portal's chat calls the planner's tools.
import type { Itinerary, ItineraryItem, StreamEvent } from "../shared/types";
import { planGaps } from "../web/src/itinerary/gaps";
import { cleanStop, findDuplicates, isMeal } from "../web/src/itinerary/duplicates";
import { endMin, toMin } from "../web/src/export/ics";
import { addDays } from "./config";
import { locateTown } from "./geo/geocode";
import { type Day, requestOf, gutted } from "./portal-days";
import { type Trip, dayName, overnight, plural, where } from "./portal-trip";
import { planItinerary } from "./routes/itinerary";
import { checkHours } from "./trip/hours";

interface Poi { name: string; lat: number; lng: number; hours?: string }
/** The names the page indexes its places by (web/src/geo/item-loc.ts normName). */
const normName = (s: string) => String(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s*\([^)]*\)/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const km = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => Math.hypot((b.lng - a.lng) * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180), b.lat - a.lat) * 111.2;
const has = (x: { lat?: unknown; lng?: unknown }) => typeof x.lat === "number" && typeof x.lng === "number";
const clock = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
/** "10:00" said aloud: "ten", "half past nine". */
const spoken = (t: string) => { const [h, m] = t.split(":").map(Number), H = ["twelve", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven"][h % 12]; return m === 0 ? H : m === 30 ? `half past ${H}` : t; };

/** The places a plan's lookups found (with their hours), kept with the trip as the page keeps them: from a planner's
 *  `pois` event. */
export function keepPois(t: Trip, ev: StreamEvent) {
  const places = (ev as { type: string; places?: Poi[] }).type === "pois" ? (ev as { places?: Poi[] }).places : null;
  if (!Array.isArray(places) || !places.length) return;
  const had: Poi[] = Array.isArray(t.meta?.pois) ? t.meta.pois : [];
  const seen = new Set(had.map((p) => `${normName(p.name)}|${p.lat.toFixed(4)}|${p.lng.toFixed(4)}`));
  const fresh = places.filter((p) => p && typeof p.name === "string" && has(p) && !seen.has(`${normName(p.name)}|${p.lat.toFixed(4)}|${p.lng.toFixed(4)}`));
  t.meta = { ...(t.meta || {}), pois: [...had, ...fresh] };
}

export interface Finding { day: number; at: number; place: string; time: string; kind: "hours" | "far" | "dup" | "opens-later"; text: string; opens?: string }
export interface Checked { findings: Finding[]; checked: number; unlisted: string[] }

/** Where a day is: its stay (and on a travel day, the one before), as places on the map. */
async function dayRefs(t: Trip, d: Day) {
  const sleeps = overnight(t), k = sleeps.findIndex((s) => s.start && d.date >= s.start && d.date < addDays(s.start, Number(s.nights)));
  const here = sleeps[k] || sleeps.find((s) => normName(s.city).startsWith(normName(String(d.city).split(/[,/]/)[0])));
  const list = [here, k > 0 && d.date === here?.start ? sleeps[k - 1] : undefined].filter(Boolean);
  const refs: { lat: number; lng: number; cc: string }[] = [];
  for (const s of list) {
    const p = await where(s!).catch(() => null), hit = await locateTown(String(s!.city)).catch(() => null);
    if (p) refs.push({ ...p, cc: hit?.cc || "" });
  }
  return refs;
}

/** What the checks find on the days `idx` (all days when none given). */
export async function checkDays(t: Trip, idx?: number[]): Promise<Checked> {
  const it = t.itinerary as Itinerary | null, out: Checked = { findings: [], checked: 0, unlisted: [] };
  if (!it?.days?.length) return out;
  const pois: Poi[] = Array.isArray(t.meta?.pois) ? t.meta.pois : [], byName = new Map<string, Poi[]>();
  for (const p of pois) { const k = normName(p.name); if (!byName.has(k)) byName.set(k, []); byName.get(k)!.push(p); }
  const days = idx ?? it.days.map((_, i) => i);
  for (const di of days) {
    const d = it.days[di];
    if (!d?.items?.length) continue;
    const refs = await dayRefs(t, d), cc = refs[0]?.cc || "";
    d.items.forEach((x: ItineraryItem, xi: number) => {
      if (x.kind === "transfer") return;
      // Far from the day: a stop looked up to a spot more than 80 km from everywhere the day goes.
      if ((x as any).fixed && has(x) && refs.length && refs.every((r) => km(x as never, r) > 80)) out.findings.push({ day: di, at: xi, place: x.place, time: x.time || "", kind: "far", text: `"${x.place}" at ${x.time || "?"}: the only place of that name is far from ${String(d.city).split(",")[0]}, the day's town. Replace it with a real place near the day's town.` });
      // The plan's place of that name, nearest the day; where the stop has a spot of its own, only that very place.
      const hits = byName.get(normName(x.place)) || [];
      const poi = hits.length ? hits.reduce((a, b) => (refs.length && Math.min(...refs.map((r) => km(b, r))) < Math.min(...refs.map((r) => km(a, r))) ? b : a)) : null;
      if (!poi?.hours || (has(x) && km(x as never, poi) > 0.3)) {
        if (!isMeal(x) && !/\bhotel\b|check[- ]?(in|out)|free time|stroll|walk/i.test(x.place)) out.unlisted.push(cleanStop(x.place));
        return;
      }
      const start = toMin(x.time || "");
      const r = checkHours({ hours: poi.hours, date: d.date, time: start == null ? "" : String(x.time).slice(0, 5), minutes: start == null ? 60 : endMin(d, xi, start) - start, cc, lat: poi.lat, lng: poi.lng });
      out.checked++;
      if (r.status === "opens-later") out.findings.push({ day: di, at: xi, place: x.place, time: x.time || "", kind: "opens-later", opens: r.opens, text: `"${cleanStop(x.place)}" at ${x.time || "?"}: ${r.text}. Move it to when it's open (or swap it), or replace it with a similar place that is open.` });
      else if (!["ok", "unknown", "closes-soon"].includes(r.status)) out.findings.push({ day: di, at: xi, place: x.place, time: x.time || "", kind: "hours", text: `"${cleanStop(x.place)}" at ${x.time || "?"}: ${r.text}. Move it to when it's open (or swap it), or replace it with a similar place that is open.` });
    });
  }
  // A place on two days, where one of them is among these days (the later day keeps it, as the page's Fix bar does).
  const ok = new Set((Array.isArray(t.okRepeats) ? t.okRepeats : []).map((r: { key: string }) => r.key));
  for (const { first, again } of findDuplicates(it, ok, overnight(t))) {
    if (!days.includes(first[0]) && !days.includes(again[0])) continue;
    const r = it.days[first[0]].items[first[1]], k = it.days[again[0]].items[again[1]];
    out.findings.push({ day: first[0], at: first[1], place: r.place, time: r.time || "", kind: "dup", text: `"${cleanStop(r.place)}" at ${r.time || "?"}: ${isMeal(r) ? "they already eat there" : "it is also planned"} on Day ${again[0] + 1} (${dayName(it.days[again[0]].date)}) ("${cleanStop(k.place)}"), which keeps it. Replace this one with a different real place they haven't been to near this day's stops, or drop it. Leave Day ${again[0] + 1} as it is.` });
  }
  return out;
}

/** The page's quickFixes: a stop planned shortly before it opens moves to its opening time, when that still leaves
 *  half an hour before the next stop. Returns what moved, in words ("the Glacier Garden opens at ten, so it moved"). */
function moveToOpening(it: Itinerary, found: Finding[]): string[] {
  const moved: string[] = [];
  for (const f of found.filter((x) => x.kind === "opens-later" && x.opens)) {
    const d = it.days[f.day], x = d.items[f.at], opens = toMin(f.opens!), start = toMin(x?.time || "");
    if (!x || opens == null || start == null || opens <= start || (x as any).group) continue;
    const next = toMin(d.items[f.at + 1]?.time || "");
    if (next != null && next - opens < 30) continue;
    x.time = clock(opens);
    moved.push(`${cleanStop(x.place)} opens at ${spoken(f.opens!)}, so it moved there`);
  }
  return moved;
}

/** After days were planned by the chat: the page's checks and fix round on the days `idx` (in place, before the one
 *  commit, so undo takes plan and fix back together). Answers with one or two sentences to say. */
/** `ask: false` (a day the user described: their stops are binding): what's left isn't sent to the planner, only said. */
export async function checkAndFix(t: Trip, idx: number[], status: (text: string) => void, signal: AbortSignal, opts: { ask?: boolean } = {}): Promise<{ said: string; fixed: number[] }> {
  const it = t.itinerary as Itinerary;
  status("Checking the days against the map and opening hours…");
  const first = await checkDays(t, idx);
  const moved = opts.ask === false ? [] : moveToOpening(it, first.findings);
  const left = moved.length ? (await checkDays(t, idx)).findings : first.findings;
  const gaps = planGaps(it, t.stays.filter((s) => s.start && Number(s.nights) > 0), String(t.pace || "")).filter((p) => idx.includes(p.day));
  const problems = [...left.map((f) => ({ day: f.day, text: f.text })), ...gaps];
  const unlisted = [...new Set(first.unlisted)];
  const parts: string[] = [];
  parts.push(first.checked ? `${plural(first.checked, "stop")} checked against their opening hours` : "No stop had opening hours to check against");
  if (moved.length) parts.push(moved.join("; "));
  let fixed: number[] = [];
  if (problems.length && opts.ask === false) parts.push(`the checks found ${plural(problems.length, "thing")} in the day as described, not changed since it's as they said: ${problems.map((p) => p.text.split(/\. (Move|Replace|Add)/)[0]).slice(0, 3).join("; ")} (offer to fix it with trip_change_day)`);
  else if (problems.length && t.autoFix === false) parts.push(`the checks found ${plural(problems.length, "problem")} (${problems.map((p) => p.text.split(":")[0]).slice(0, 3).join("; ")}), left as they are because the trip's "fix what the checks find" is off`);
  else if (problems.length) {
    status(`Fixing ${problems.length} thing${problems.length === 1 ? "" : "s"} the checks found…`);
    const req = requestOf(t, {}) as unknown as Record<string, unknown>;
    req.fix = { itinerary: structuredClone(it), problems };
    try {
      const result = await planItinerary(req as never, (ev: StreamEvent) => { if (ev.type === "status") status(ev.text); keepPois(t, ev); }, signal);
      const want = new Set(problems.map((p) => p.day));
      for (const fresh of result.itinerary.days || []) {
        const i = it.days.findIndex((d) => d.date === fresh.date);
        if (i < 0 || !want.has(i) || !Array.isArray(fresh.items) || gutted(it.days[i], fresh)) continue;
        it.days[i] = { ...fresh, date: it.days[i].date, ...(fresh.city ? {} : { city: it.days[i].city }) };
        fixed.push(i);
      }
      it.totalEstimatedCost = it.days.reduce((n, d) => n + (Number(d.estimatedCost) || 0), 0);
      const kinds = [left.some((f) => f.kind === "hours" || f.kind === "opens-later") ? "closed when planned" : "", left.some((f) => f.kind === "far") ? "far from the day's town" : "", left.some((f) => f.kind === "dup") ? "planned twice" : "", gaps.length ? "a missing meal or too little on a day" : ""].filter(Boolean);
      parts.push(fixed.length ? `${plural(problems.length, "problem")} (${kinds.join(", ")}) went to the planner, which fixed ${fixed.map((i) => `day ${i + 1}`).join(", ")}` : `${plural(problems.length, "problem")} (${kinds.join(", ")}) went to the planner, which didn't fix ${problems.length === 1 ? "it" : "them"}; the planner's Fix bar offers it again`);
    } catch (e) {
      if (signal.aborted) throw e;
      parts.push(`the fix for ${plural(problems.length, "problem")} couldn't run (${(e as Error).message.split("\n")[0].slice(0, 120)}); the planner's Fix bar offers it`);
      fixed = [];
    }
  } else parts.push("nothing closed, far off or planned twice");
  if (unlisted.length) parts.push(`no hours are listed for ${unlisted.slice(0, 3).join(", ")}${unlisted.length > 3 ? ` and ${unlisted.length - 3} more` : ""}`);
  return { said: `Checks: ${parts.join("; ")}.`, fixed };
}

/** What the checks find on one day, in words, for an answer ("is anything closed that day?"). */
export async function checksText(t: Trip, i: number) {
  const c = await checkDays(t, [i]), mine = c.findings.filter((f) => f.day === i);
  const unlisted = [...new Set(c.unlisted)];
  return [mine.length ? `The checks find: ${mine.map((f) => f.text.split(". Move")[0].split(". Replace")[0]).join("; ")}.` : c.checked ? `${plural(c.checked, "stop")} checked against their opening hours: all open when planned, nothing planned twice or far off.` : "No stop on it has opening hours listed to check.",
    unlisted.length ? `No hours are listed for ${unlisted.slice(0, 4).join(", ")}.` : ""].filter(Boolean).join(" ");
}
