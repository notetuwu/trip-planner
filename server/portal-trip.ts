// The trip in front, for a portal's chat that talks with the planner while its page is on screen (portal-app.ts): the
// open trip (the one every window of the planner shows, routes/current.ts) is changed here directly, saved the way the
// page saves, and the page inside the portal takes each change as it's written (web/src/core/portal-live.ts). Every
// change made this way is kept in a short history, so it can be taken back ("undo that", "undo the last three").
// Nothing here runs unless a portal's chat calls the planner's tools.
import fs from "node:fs";
import path from "node:path";
import { PORT, ROOT, SAVES_DIR, addDays, cleanName } from "./config";
import { locateTown } from "./geo/geocode";
import { waitForRoute } from "./geo/routing";
import { readCurrent, writeCurrent } from "./routes/current";
import type { RoutePlan } from "./trip/route-plan";
import { keepRescue } from "./util/versions";

/** The trip as the page keeps it (web/src/core/state.ts AppState); only what's changed here is looked at. */
export type Trip = Record<string, any> & { stays: Stay[]; saveName?: string };
export interface Stay { city: string; start: string; nights: number; hotel: string; travel?: string; manualStart?: boolean; dayTrips?: { place: string; mode?: string }[]; pin?: { lat: number; lng: number; label: string } }

const ISO = /^\d{4}-\d{2}-\d{2}$/;
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** "Lindau, Germany" → "lindau"; accents and case don't count. */
export const norm = (t: unknown) => String(t || "").split(",")[0].toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
export const town = (city: string) => String(city || "").split(",")[0].trim();
export const dayName = (d: string) => (ISO.test(d) ? new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }) : "");

// ---- Reading and writing the trip in front ----

/** The trip in front: the one open in the planner's windows (null when no window ever had one). */
export function front(): Trip | null {
  const s = readCurrent().state;
  return s && typeof s === "object" && Array.isArray(s.stays) ? structuredClone(s) : null;
}

export function savedNames(): string[] {
  try { return fs.readdirSync(SAVES_DIR).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)); } catch { return []; }
}
export function readSave(name: string): Trip | null {
  try { const t = JSON.parse(fs.readFileSync(path.join(SAVES_DIR, `${cleanName(name)}.json`), "utf8")); return t && Array.isArray(t.stays) ? t : null; } catch { return null; }
}

/** Into the trip's save, through the planner's own route (so it's stamped, logged under Changes and versioned the way
 *  the page's saves are). A save that can't be written now is written by the page when it next saves. */
async function intoSave(t: Trip) {
  if (!t.saveName) return;
  await fetch(`http://127.0.0.1:${PORT}/api/saves/${encodeURIComponent(t.saveName)}`, { method: "PUT", headers: { "Content-Type": "application/json", "X-Keep-Version": "1" }, body: JSON.stringify(t), signal: AbortSignal.timeout(20000) }).catch(() => null);
}

// ---- The history of what the chat changed ----

interface Entry { id: string; at: number; label: string; chat: string; before: Trip | null; after: string; made?: string }
const HISTORY = () => path.join(ROOT, "chat-changes.json");
const MAX = 40;
let history: Entry[] | null = null;
const loadHistory = (): Entry[] => {
  if (!history) { try { const h = JSON.parse(fs.readFileSync(HISTORY(), "utf8")); history = Array.isArray(h) ? h : []; } catch { history = []; } }
  return history!;
};
const keepHistory = () => { try { fs.mkdirSync(ROOT, { recursive: true }); fs.writeFileSync(HISTORY(), JSON.stringify(loadHistory().slice(-MAX))); } catch { /* kept in memory */ } };
/** What a change is compared by (who changed what, and when, doesn't count). */
const fingerprint = (t: Trip | null) => { if (!t) return ""; const { edits: _e, log: _l, routePlan: _r, ...rest } = t; return JSON.stringify(rest); };

/** Writes a change to the trip in front: kept in the history (to undo), shown in every window, written into its save.
 *  `made`: the save this change created (undoing it removes that save again); `was`: the trip as it was before, when
 *  drafts were shown meanwhile. Returns the change's id. */
export async function commit(next: Trip, label: string, chat = "", made?: string, was?: Trip | null): Promise<string> {
  const before = was === undefined ? front() : was, id = `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  loadHistory().push({ id, at: Date.now(), label, chat, before, after: fingerprint(next), ...(made ? { made } : {}) });
  history = loadHistory().slice(-MAX);
  keepHistory();
  writeCurrent(next, { label, undo: id });
  await intoSave(next);
  return id;
}

/** A step on the way (a route as it's being planned): shown in the windows, not kept as a change of its own. */
export function draft(next: Trip) { writeCurrent(next, { label: "", undo: "" }); }

/** The changes that can be undone, newest first. */
export const undoable = () => [...loadHistory()].reverse().map((e) => ({ id: e.id, label: e.label, at: e.at }));

/** Takes back the last `steps` changes the chat made (or up to and including the change `id`): the trip goes back to
 *  how it was before the first of them. Says what was undone, and whether changes made by hand since went with it. */
export async function undo(steps = 1, id = ""): Promise<{ undone: string[]; byHand: boolean; trip: Trip | null }> {
  const all = loadHistory();
  if (!all.length) throw new Error("There is nothing the chat changed that could be undone (changes made by hand are undone in the planner itself: Changes, or Ctrl+Z where it offers it).");
  let n = Math.max(1, Math.min(all.length, Math.round(steps) || 1));
  if (id) { const k = all.findIndex((e) => e.id === id); if (k < 0) throw new Error("That change can't be undone any more."); n = all.length - k; }
  const taken = all.splice(all.length - n, n), first = taken[0], now = front();
  const byHand = fingerprint(now) !== taken.at(-1)!.after;
  history = all;
  keepHistory();
  const back = first.before;
  if (back) {
    // (A trip made by one of these changes goes again: it was new and empty, and its version is kept.)
    for (const e of taken) if (e.made && e.made !== back.saveName) await fetch(`http://127.0.0.1:${PORT}/api/saves/${encodeURIComponent(e.made)}`, { method: "DELETE", signal: AbortSignal.timeout(20000) }).catch(() => null);
    writeCurrent(back, { label: `Undone: ${taken.map((e) => e.label).reverse().join("; ")}`, undo: "" });
    await intoSave(back);
  }
  return { undone: taken.map((e) => e.label).reverse(), byHand, trip: back };
}

// ---- Which trip ----

/** The trips that were in front, newest first (kept across restarts): for "the one before", "the last one I opened". */
const RECENT = () => path.join(ROOT, "chat-recent.json");
let recent: string[] | null = null;
export function recentTrips(): string[] {
  if (!recent) { try { const r = JSON.parse(fs.readFileSync(RECENT(), "utf8")); recent = Array.isArray(r) ? r.filter((x) => typeof x === "string") : []; } catch { recent = []; } }
  const saved = new Set(savedNames());
  return recent!.filter((n) => saved.has(n));
}
/** Notes the trip that's in front now (opened in the page, or by the chat). */
export function noteFront(name = front()?.saveName) {
  if (!name) return;
  const r = recentTrips();
  if (r[0] === name) return;
  recent = [name, ...r.filter((n) => n !== name)].slice(0, 12);
  try { fs.mkdirSync(ROOT, { recursive: true }); fs.writeFileSync(RECENT(), JSON.stringify(recent)); } catch { /* kept in memory */ }
}
/** The trip each chat talked about last (named, or picked by a reference). */
const talked = new Map<string, string>();

/** The trip a tool means: the one named (by its name, or part of it or its towns), or a reference ("the other trip",
 *  "the one before", "my Japan trip"), else the one in front. Another one named is brought to the front first (the
 *  one there stays in its save; unsaved, a copy is kept). */
export async function pickTrip(said: unknown, chat = ""): Promise<Trip> {
  const q = typeof said === "string" ? said.trim().slice(0, 80) : "";
  const now = front();
  noteFront(now?.saveName);
  if (!q || THIS.test(clean(q))) {
    if (!now) throw new Error("No trip is open in the planner. Ask the user which trip to open (trip_list_trips lists them), or start one with trip_new_trip.");
    return now;
  }
  const name = findSave(q, chat);
  if (now?.saveName === name) return now;
  return await bringToFront(name);
}

const clean = (q: string) => q.toLowerCase().replace(/^trip:/, "").replace(/[.?!,"']+/g, " ").replace(/\s+/g, " ").trim();
const THIS = /^(this|it|this one|this trip|the current( one| trip)?|the open (one|trip)|the one (in front|on screen|that's open|open))$/;
const OTHER = /^(the )?other( one| trip)?$/;
const BEFORE = /^(the )?(one before|trip before|previous( one| trip)?|last (one|trip)( i| we)? (opened|had open|looked at|was in|worked on)|(one|trip)( i| we)? (opened|had open|looked at) (last|before)|last opened( one| trip)?)$/;
const NEXT = /^(my |our |the )?(next|upcoming|coming)( one| trip)?$/;
const LAST_TALKED = /^(that|that one|that trip|the same( one| trip)?|the one (we|i) (talked|spoke) about)$/;
const ISO_D = /^\d{4}-\d{2}-\d{2}$/;

/** The saved trip `q` names or refers to, for `chat`; asks (throws with the names) when it could be more than one. */
export function findSave(q: string, chat = ""): string {
  const all = savedNames();
  if (!all.length) throw new Error("There are no saved trips yet. Start one with trip_new_trip.");
  const want = clean(q), here = front()?.saveName || "", list = (names: string[]) => names.map((n) => `"${n}"`).join(", ");
  const ask = (what: string, names: string[]) => new Error(`${what}: it could be ${list(names)}. Ask the user which one (by its name).`);
  const done = (name: string) => { if (chat) talked.set(chat, name); return name; };
  const exact = all.find((n) => n.toLowerCase() === want || n.toLowerCase() === q.trim().toLowerCase().replace(/^trip:/, ""));
  if (exact) return done(exact);
  if (THIS.test(want)) { if (here) return done(here); throw ask("No trip is open in the planner", all); }
  if (LAST_TALKED.test(want)) { const t = talked.get(chat) || here; if (t && all.includes(t)) return done(t); throw ask(`It isn't clear which trip "${q}" is`, all); }
  if (OTHER.test(want)) {
    const others = all.filter((n) => n !== here);
    if (others.length === 1) return done(others[0]);
    const was = talked.get(chat);
    if (was && was !== here && others.includes(was)) return done(was);
    if (!others.length) throw new Error(`There is no other trip: "${here}" is the only one saved.`);
    throw ask(`"${q}" could be more than one trip`, others);
  }
  if (BEFORE.test(want)) {
    const before = recentTrips().filter((n) => n !== here);
    if (before.length) return done(before[0]);
    throw ask(`It isn't known which trip was open before${here ? ` "${here}"` : ""}`, all.filter((n) => n !== here));
  }
  if (NEXT.test(want)) {
    const today = new Date().toISOString().slice(0, 10);
    const coming = all.map((n) => ({ n, d: readSave(n)?.stays?.find((s) => ISO_D.test(s.start || ""))?.start || "" })).filter((x) => x.d >= today).sort((a, b) => a.d.localeCompare(b.d));
    if (coming.length) return done(coming[0].n);
    throw ask("None of the trips starts after today", all);
  }
  // "my Japan trip", "our trip to Lucerne", "the Alps one": what's left after the words around a name.
  const core = want.replace(/^(my|our|the)\s+/, "").replace(/^trip (to|through|in|around)\s+/, "").replace(/\s+(trip|one|holiday|vacation)$/, "").replace(/'s$/, "").trim();
  const hits = core ? all.filter((n) => { const t = readSave(n); return [n, t?.itinerary?.destination, ...(t?.stays || []).map((s) => s.city)].join(" ").toLowerCase().includes(core); }) : [];
  if (hits.length === 1) return done(hits[0]);
  // Several match: the one in front, then the one talked about, counts first.
  if (hits.includes(here) && /^(this|that|the)\b/.test(want)) return done(here);
  throw new Error(`${hits.length ? `More than one trip matches "${q}"` : `No trip matches "${q}"`}. The saved trips are: ${list(hits.length ? hits : all)}. Ask the user which one, or use the exact name.`);
}

/** Makes a saved trip the one in front: its save as it is now. The trip that was in front stays in its save (written
 *  there first) or, without one, is kept as a copy (Your trips → Recover). */
export async function bringToFront(name: string): Promise<Trip> {
  const now = front(), t = readSave(name);
  if (!t) throw new Error(`There is no saved trip called "${name}".`);
  if (now && !now.saveName) keepRescue(SAVES_DIR, now, SAVES_DIR);
  const next = { ...t, saveName: name };
  writeCurrent(next, { label: `Opened "${name}"`, undo: "" });
  noteFront(name);
  return structuredClone(next);
}

// ---- The trip's stays ----

/** The stays with nights: the places they sleep (the start and the end of a planned route have none). */
export const overnight = (t: Trip) => t.stays.filter((s) => String(s.city || "").trim() && Number(s.nights) > 0);
export const totalNights = (t: Trip) => overnight(t).reduce((n, s) => n + (Number(s.nights) || 0), 0);
export const firstDate = (t: Trip) => t.stays.find((s) => ISO.test(s.start || ""))?.start || "";
export const lastDate = (t: Trip) => { const o = overnight(t).filter((s) => ISO.test(s.start)); const l = o.at(-1); return l ? addDays(l.start, Number(l.nights)) : ""; };

/** Each stay's arrival follows the one before (unless set by hand), as the page's stays do (trip/stays.ts chainDates). */
export function chain(stays: Stay[]) {
  for (let i = 1; i < stays.length; i++) {
    const prev = stays[i - 1];
    if (prev.start && !stays[i].manualStart) stays[i].start = addDays(prev.start, Number(prev.nights) || 0);
  }
}

/** The overnight stay they mean: by its place in the route ("2", "stop:Lindau"), its name or part of it. */
export function findStay(t: Trip, said: unknown): number {
  const raw = String(said ?? "").trim().replace(/^stop:/i, "");
  const list = t.stays.map((s, i) => ({ s, i })).filter(({ s }) => String(s.city || "").trim());
  const sleeps = list.filter(({ s }) => Number(s.nights) > 0);
  if (/^\d+$/.test(raw)) { const k = Number(raw) - 1; if (sleeps[k]) return sleeps[k].i; }
  const q = norm(raw);
  if (!q) throw new Error("Say which stop (its name).");
  for (const test of [(c: string) => c === q, (c: string) => c.startsWith(q) || q.startsWith(c), (c: string) => c.includes(q)]) {
    const hits = list.filter(({ s }) => test(norm(s.city)));
    // (The start and the end are often the same town: the one they sleep in counts first.)
    const sleeping = hits.filter(({ s }) => Number(s.nights) > 0);
    if (sleeping.length === 1) return sleeping[0].i;
    if (hits.length === 1) return hits[0].i;
    if (hits.length > 1) return (sleeping[0] || hits[0]).i;
  }
  throw new Error(`"${raw}" isn't a stop of this trip. Its stops are: ${list.map(({ s }) => town(s.city)).join(", ") || "none yet"}.`);
}

/** The route in one line: "Lindau (2 nights) → Vaduz (1 night)". */
export const routeLine = (t: Trip) => overnight(t).map((s) => `${town(s.city)} (${plural(Number(s.nights), "night")}${s.dayTrips?.length ? `; day trips: ${s.dayTrips.map((d) => town(d.place)).join(", ")}` : ""})`).join(" → ");

// ---- The days ----

interface Day { date: string; city: string; title: string; estimatedCost: number; items: any[]; [k: string]: unknown }

/** The days the stays cover (as the page's "Start an empty plan" makes them, itinerary/manual.ts), each with what the
 *  plan had for that town before: the k-th day in a town gets the k-th day it had there, so a change to the route keeps
 *  what was planned for the stays it didn't touch. Empty days for new stays. */
export function daysFor(stays: Stay[], old: Day[] = []): Day[] {
  const list = stays.filter((s) => s.city?.trim() && Number(s.nights) > 0 && ISO.test(s.start || ""));
  if (!list.length) return [];
  const had = new Map<string, Day[]>();
  for (const d of old) { const k = norm(d.city); if (!had.has(k)) had.set(k, []); had.get(k)!.push(d); }
  const used = new Map<string, number>(), days: Day[] = [];
  // (Setting off from somewhere else: the first day is a travel day too.)
  const from = stays.find((s) => s.city?.trim()), away = !!from && !Number(from.nights) && norm(from.city) !== norm(list[0].city);
  const take = (city: string, date: string, fresh: Day): Day => {
    const k = norm(city), n = used.get(k) || 0, was = had.get(k)?.[n];
    used.set(k, n + 1);
    return was ? { ...was, date } : fresh;
  };
  for (const s of list) for (let n = 0; n < Number(s.nights); n++) {
    const date = addDays(s.start, n);
    if (!days.some((d) => d.date === date)) days.push(take(s.city, date, { date, city: s.city, title: n === 0 && (days.length || away) ? `To ${town(s.city)}` : "", estimatedCost: 0, items: [] }));
  }
  const last = list[list.length - 1], out = addDays(last.start, Number(last.nights));
  if (!days.some((d) => d.date === out)) {
    const was = old.at(-1);
    days.push(was && norm(was.city) === norm(last.city) && /depart/i.test(String(was.title)) ? { ...was, date: out } : { date: out, city: last.city, title: "Departure", estimatedCost: 0, items: [] });
  }
  return days.sort((a, b) => a.date.localeCompare(b.date));
}

/** The days planned with something in them (an empty day made from the stays doesn't count). */
export const plannedDays = (t: Trip) => (Array.isArray(t.itinerary?.days) ? t.itinerary.days : []).filter((d: Day) => Array.isArray(d.items) && d.items.length).length;

/** After the stays changed: their dates follow one another again, and the days follow the stays. */
export function settle(t: Trip) {
  chain(t.stays);
  const old: Day[] = Array.isArray(t.itinerary?.days) ? t.itinerary.days : [];
  const days = daysFor(t.stays, old);
  if (!days.length) return;
  t.itinerary = { summary: "", destination: town(overnight(t)[0]?.city || ""), totalEstimatedCost: 0, ...(t.itinerary || {}), days };
  t.itinerary.totalEstimatedCost = days.reduce((n, d) => n + (Number(d.estimatedCost) || 0), 0);
}

// ---- A planned route into the trip ----

export interface RouteAsk { start: string; end: string; startDate: string; days: number; mode: string; maxHours: number; description: string; travelers: number }
const withCountry = (name: string, country: string) => (country && !name.toLowerCase().includes(country.toLowerCase()) ? `${name}, ${country}` : name);

/** The route as the trip's stays, the way the page's "Use this route" puts it in (trip/route-planner.ts): the start (no
 *  night there), the stays with their dates, the end; sights on the way as must-sees for those travel days; what they
 *  asked for as the trip's wishes; and the days, one per date, in their towns. The route and the request stay with the
 *  trip, so "Plan a route" in the page shows them and can carry on. */
export function routeIntoTrip(t: Trip, plan: RoutePlan, ask: RouteAsk) {
  const lastTravel = plan.homeTravel || plan.stays.at(-1)?.travel || ask.mode || "car";
  t.stays = [
    { city: plan.start, start: plan.startDate, nights: 0, hotel: "" },
    ...plan.stays.map((s): Stay => ({
      city: withCountry(s.city, s.country), start: "", nights: s.nights, hotel: "", travel: s.travel || ask.mode,
      ...(s.dayTrips?.length ? { dayTrips: s.dayTrips.map((d) => ({ place: d.place, mode: s.travel || ask.mode || "car" })) } : {}),
    })),
    { city: plan.end || plan.start, start: "", nights: 0, hotel: "", travel: lastTravel },
  ];
  t.travelers = ask.travelers;
  const why = plan.stays.filter((s) => s.why).map((s) => `${s.city}: ${s.why}`).join("; ");
  const fromRoute = [ask.description, why && `From the route plan: ${why}`].filter(Boolean).join("\n");
  const own = String(t.wishes || "").split("\n").filter((l) => !l.startsWith("From the route plan:") && l !== t.lastRouteWhat).join("\n").trim();
  if (fromRoute) { t.wishes = [own, fromRoute].filter(Boolean).join("\n"); t.lastRouteWhat = ask.description; }
  t.customPlaces = Array.isArray(t.customPlaces) ? t.customPlaces : [];
  t.marks = t.marks && typeof t.marks === "object" ? t.marks : {};
  t.how = t.how && typeof t.how === "object" ? t.how : {};
  for (const v of plan.legs.flatMap((l) => l.via || [])) {
    if (!t.customPlaces.some((p: { title?: string }) => p.title === v.place)) t.customPlaces.push({ title: v.place, note: v.why, lat: v.lat, lng: v.lng, custom: true, url: `https://www.google.com/maps/search/?api=1&query=${v.lat},${v.lng}` });
    t.marks[v.place] = "must"; t.how[v.place] = "way";
  }
  // A new route: the days of the one before don't carry over (a change to the route goes through settle instead).
  t.itinerary = null; t.meta = null;
  settle(t);
  // (What the page calls the trip, over its days.)
  if (t.itinerary && plan.title) t.itinerary.destination = plan.title;
  const line = plan.stays.map((s) => `${s.city} (${plural(s.nights, "night")})`).join(" → ");
  t.routePlan = {
    plan, chat: [{ route: line, title: plan.title }],
    form: { rpStart: ask.start, rpEnd: ask.end, rpDate: ask.startDate, rpDays: String(ask.days), rpHours: String(ask.maxHours), rpSurprise: "", rpMode: ask.mode, rpWhat: ask.description, rpStays: "" },
  };
}

/** A route still being planned (the towns written so far): in the trip at once, so it appears on the map town by town;
 *  the nights spread evenly until the plan says. */
export function draftIntoTrip(t: Trip, start: string, end: string, startDate: string, nights: number, towns: string[]) {
  const per = Math.max(1, Math.floor(nights / Math.max(1, towns.length)));
  t.stays = [{ city: start, start: startDate, nights: 0, hotel: "" }, ...towns.map((c) => ({ city: c, start: "", nights: per, hotel: "" })), { city: end || start, start: "", nights: 0, hotel: "" }];
  chain(t.stays);
  t.itinerary = null;
}

// ---- Where things are, and the drives between them ----

const LATLNG = (s: Stay) => (s.pin && typeof s.pin.lat === "number" ? { lat: s.pin.lat, lng: s.pin.lng } : null);
export async function where(s: Stay): Promise<{ lat: number; lng: number } | null> {
  const pin = LATLNG(s);
  if (pin) return pin;
  try { const hit = await locateTown(String(s.city)); return hit ? { lat: hit.lat, lng: hit.lng } : null; } catch { return null; }
}

export interface Leg { from: string; to: string; mode: string; date: string; km?: number; hours?: number }
const ROAD = new Set(["car", "bus", "bike", ""]);

/** The travel between the stays, each with the date it's travelled; by road where they drive, ride or cycle (as far as
 *  the roads are found within `ms`). */
export async function legsOf(t: Trip, ms = 20000): Promise<Leg[]> {
  const stops = t.stays.filter((s) => String(s.city || "").trim()), t0 = Date.now(), legs: Leg[] = [];
  for (let k = 1; k < stops.length; k++) {
    const a = stops[k - 1], b = stops[k], mode = String(b.travel || "");
    if (norm(a.city) === norm(b.city)) continue;
    const leg: Leg = { from: town(a.city), to: town(b.city), mode: mode || "car", date: b.start || "" };
    if (ROAD.has(mode) && Date.now() - t0 < ms) {
      const [p, q] = await Promise.all([where(a), where(b)]);
      if (p && q) {
        const r = await waitForRoute("car", [p.lat, p.lng], [q.lat, q.lng], Math.max(2000, ms - (Date.now() - t0))).catch(() => undefined);
        if (r) { leg.km = Math.round(r.d / 1000); leg.hours = Math.round(((mode === "bike" ? r.d / 1000 / 18 : r.t / 3600) * (mode === "bus" ? 1.2 : 1)) * 10) / 10; }
      }
    }
    legs.push(leg);
  }
  return legs;
}
export const hoursText = (h: number) => { const m = Math.round(h * 60); return m < 60 ? `${m} minutes` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`; };
export const legText = (l: Leg) => `${l.from} to ${l.to}${l.hours != null ? `: ${hoursText(l.hours)}${l.km ? `, ${l.km} km` : ""}${l.mode !== "car" ? ` by ${l.mode}` : ""}` : l.mode && l.mode !== "car" ? ` by ${l.mode}` : ""}`;

/** Where a new stop fits best between the stays (the least way added), when they didn't say: its index in `stays`. */
export async function bestSpot(t: Trip, at: { lat: number; lng: number } | null): Promise<number> {
  const idx = t.stays.map((s, i) => ({ s, i })).filter(({ s }) => String(s.city || "").trim());
  const lastSleep = [...idx].reverse().find(({ s }) => Number(s.nights) > 0)?.i ?? idx.length - 1;
  if (!at || idx.length < 2) return lastSleep + 1;
  const pts = await Promise.all(idx.map(({ s }) => where(s)));
  const km = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => Math.hypot((b.lng - a.lng) * Math.cos(((a.lat + b.lat) / 2) * Math.PI / 180), b.lat - a.lat) * 111.2;
  let best = lastSleep + 1, cost = Infinity;
  for (let k = 1; k < idx.length; k++) {
    const p = pts[k - 1], q = pts[k];
    if (!p || !q) continue;
    const extra = km(p, at) + km(at, q) - km(p, q);
    if (extra < cost) { cost = extra; best = idx[k].i; }
  }
  return best;
}

/** A trip that's new: empty, under its name, with what the trip in front was planned with (its models). */
export function blankTrip(name: string, was: Trip | null): Trip {
  return { stays: [{ city: "", start: "", nights: 3, hotel: "" }], listChosen: true, marks: {}, who: {}, customPlaces: [], itinerary: null, meta: null, ...(was?.model ? { model: was.model } : {}), ...(was?.routeModel ? { routeModel: was.routeModel } : {}), saveName: name };
}
