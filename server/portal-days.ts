// The days of the trip in front, for a portal's chat (portal-tools.ts): which day they mean, the planner's own day
// planning for a day described in words or for the days still empty, and the small changes to a planned day that need
// no model (a stop added at a time, taken out, moved, swapped, made longer, another place for a meal, another way to
// get there). Days are planned the way the page's own Plan flow plans them: the trip as the page sends it, with the
// days to plan as a change to those days only (POST /api/itinerary's `edit`, routes/itinerary.ts planItinerary), with
// the trip's own planning model. Nothing here runs unless a portal's chat calls the planner's tools.
import type { AgreedStop, Itinerary, ItineraryItem, StreamEvent, TripRequest } from "../shared/types";
import { planKind, restoreAgreed } from "../shared/agreed";
import type { RouteMode } from "../shared/geo";
import { planGaps } from "../web/src/itinerary/gaps";
import { addDays } from "./config";
import { geocodeOne } from "./geo/geocode";
import { waitForRoute } from "./geo/routing";
import { type Trip, dayName, norm, overnight, town, where } from "./portal-trip";
import { planItinerary, validateTrip } from "./routes/itinerary";
import { keepPois } from "./portal-checks";

export type Day = Itinerary["days"][number];
const ISO = /^\d{4}-\d{2}-\d{2}$/;
export const daysOf = (t: Trip): Day[] => (Array.isArray(t.itinerary?.days) ? t.itinerary.days : []);
export const isPlanned = (d: Day | undefined) => !!d && Array.isArray(d.items) && d.items.length > 0;

// ---- What was talked about last, per chat ("this day", "that stop") ----

const recent = new Map<string, { day?: number; place?: string; at: number }>();
export function remember(chat: string, what: { day?: number; place?: string }) {
  const was = recent.get(chat), fresh = was && Date.now() - was.at < 3 * 3600_000 ? was : { at: 0 };
  recent.set(chat, { ...fresh, ...Object.fromEntries(Object.entries(what).filter(([, v]) => v !== undefined && v !== "")), at: Date.now() });
}
export const recalled = (chat: string) => { const r = recent.get(chat); return r && Date.now() - r.at < 3 * 3600_000 ? r : null; };

/** The day picked in the page, from what the page told the portal is on screen ("Day 3 (…) is picked on the map"). */
export const dayOnScreen = (view: { text?: string } | undefined) => { const m = /\bDay (\d+) \([^)]*\) is picked/.exec(String(view?.text || "")); return m ? Number(m[1]) : 0; };

/** Which day they mean (an index into the days): by its date, as the n-th day in a town ("the second day in Lucerne"),
 *  by its number, else the day picked in the page, else the day talked about last. */
export function whichDay(t: Trip, a: { day?: unknown; date?: unknown; stop?: unknown; nth?: unknown }, view: { text?: string } | undefined, chat: string): number {
  const days = daysOf(t), name = t.saveName || "the trip";
  if (!days.length) throw new Error(`"${name}" has no days yet: its route needs dates first (trip_plan_route, or a start date with trip_edit_trip).`);
  const date = String(a.date || "").trim();
  if (ISO.test(date)) {
    const i = days.findIndex((d) => d.date === date);
    if (i < 0) throw new Error(`"${name}" runs ${dayName(days[0].date)} – ${dayName(days.at(-1)!.date)}; ${dayName(date)} isn't one of its days.`);
    return i;
  }
  const stop = norm(String(a.stop || "").replace(/^stop:/i, ""));
  if (stop) {
    const mine = days.map((d, i) => ({ d, i })).filter(({ d }) => String(d.city).split(/\s*\/\s*/).some((c) => { const n = norm(c); return n === stop || n.startsWith(stop) || stop.startsWith(n); }));
    if (!mine.length) throw new Error(`No day of "${name}" is in ${String(a.stop)}. Its days are in: ${[...new Set(days.map((d) => town(d.city)))].join(", ")}.`);
    const nth = Math.round(Number(a.nth)) || 1, hit = nth < 0 ? mine.at(nth) : mine[nth - 1];
    if (!hit) throw new Error(`"${name}" has ${mine.length} day${mine.length === 1 ? "" : "s"} in ${town(mine[0].d.city)}; there is no day ${nth} there.`);
    return hit.i;
  }
  const n = Math.round(Number(String(a.day ?? "").replace(/^day:/i, ""))) || dayOnScreen(view) || recalled(chat)?.day || 0;
  if (!n) throw new Error("Say which day: its number, its date, or which day in which town (\"the second day in Lucerne\"); or show it first (trip_show place=day).");
  if (!days[n - 1]) throw new Error(`"${name}" has ${days.length} days; there is no day ${n}.`);
  return n - 1;
}

/** "Day 4, Thu 5 Jun, in Lucerne". */
export const dayLabel = (days: Day[], i: number) => `day ${i + 1}, ${dayName(days[i].date)}, in ${town(days[i].city)}`;

// ---- Times ----

export const minutes = (t: unknown) => { const m = /^(\d{1,2}):(\d{2})/.exec(String(t || "")); return m ? +m[1] * 60 + +m[2] : null; };
export const clock = (m: number) => `${String(Math.floor(((m % 1440) + 1440) % 1440 / 60)).padStart(2, "0")}:${String(((m % 60) + 60) % 60).padStart(2, "0")}`;
/** A time as said and written down: "15:00", "3pm", "3:30 pm", "15h", "noon". */
export function parseTime(v: unknown): number | null {
  const s = String(v ?? "").trim().toLowerCase();
  if (!s) return null;
  if (/^noon|midday$/.test(s)) return 720;
  const m = /^(\d{1,2})(?:[:.h](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.|h)?$/.exec(s);
  if (!m) return null;
  let h = +m[1];
  const min = m[2] ? +m[2] : 0;
  if (/^p/.test(m[3] || "") && h < 12) h += 12;
  if (/^a/.test(m[3] || "") && h === 12) h = 0;
  return h < 24 && min < 60 ? h * 60 + min : null;
}
/** How long a stop takes: its own length, else until the next one starts, else by its kind. */
export function lengthOf(items: ItineraryItem[], k: number) {
  const x = items[k];
  if (Number(x.durationMinutes) > 0) return Number(x.durationMinutes);
  const a = minutes(x.time), b = minutes(items[k + 1]?.time);
  if (a != null && b != null && b > a) return b - a;
  return x.kind === "meal" ? 60 : x.kind === "transfer" ? 30 : 90;
}
const byKind = (kind: ItineraryItem["kind"]) => (kind === "meal" ? 60 : kind === "transfer" ? 30 : 90);

// ---- Which stop of a day ----

/** A stop of a day: by its id from the screen ("item:3:2"), its number in the day, its time, or its name. */
export function findItem(d: Day, said: unknown): number {
  const raw = String(said ?? "").trim(), items = d.items || [];
  const id = /^item:\d+:(\d+)$/.exec(raw);
  if (id && items[+id[1] - 1]) return +id[1] - 1;
  if (/^\d{1,2}$/.test(raw) && items[+raw - 1]) return +raw - 1;
  const at = /^\d{1,2}[:.]\d{2}$/.test(raw) ? parseTime(raw) : null;
  if (at != null) { const k = items.findIndex((x) => minutes(x.time) === at); if (k >= 0) return k; }
  const q = norm(raw), key = soundKey(raw);
  if (q) {
    for (const test of [(p: string) => norm(p) === q, (p: string) => norm(p).includes(q) || q.includes(norm(p)), (p: string) => close(soundKey(p), key)]) {
      const k = items.findIndex((x) => test(x.place));
      if (k >= 0) return k;
    }
    // ("lunch", "the ferry", "the museum"): a meal by which one, else by the words of its name or description.
    const meal = mealWord(q);
    if (meal) { const k = items.findIndex((x) => (x.kind === "meal" || !!mealWord(`${x.place} ${x.description}`.toLowerCase())) && mealOf(x) === meal); if (k >= 0) return k; }
    const words = q.split(" ").filter((w) => w.length > 3 && !["that", "this", "stop", "place"].includes(w));
    const k = words.length ? items.findIndex((x) => words.some((w) => `${norm(x.place)} ${norm(x.description)} ${norm(x.transport)}`.includes(w))) : -1;
    if (k >= 0) return k;
  }
  throw new Error(`"${raw}" isn't on ${dayName(d.date)}. That day has: ${items.map((x, k) => `${k + 1}. ${x.time ? `${x.time} ` : ""}${x.place}`).join("; ") || "nothing yet"}.`);
}
const mealWord = (s: string) => (/breakfast/.test(s) ? "breakfast" : /lunch/.test(s) ? "lunch" : /dinner|supper/.test(s) ? "dinner" : "");
const mealOf = (x: ItineraryItem) => mealWord(`${x.place} ${x.description}`.toLowerCase()) || ((m) => (m == null ? "" : m < 660 ? "breakfast" : m < 990 ? "lunch" : "dinner"))(minutes(x.time));

// ---- Names heard by voice, matched to real places ----

/** A spelling for comparing names heard aloud: "Witsenau" and "Vitznau", "Rigikulm" and "Rigi Kulm" come out alike. */
export function soundKey(s: string) {
  let k = String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/ß/g, "ss").replace(/[^a-z]/g, "");
  for (const [a, b] of [["sch", "s"], ["ph", "f"], ["th", "t"], ["ck", "k"], ["tz", "z"], ["ts", "z"], ["dz", "z"], ["w", "v"], ["y", "i"], ["ie", "i"], ["ei", "ai"], ["ou", "u"], ["oe", "o"], ["ue", "u"], ["ae", "a"], ["c", "k"], ["q", "k"]] as const) k = k.split(a).join(b);
  return k.replace(/(.)\1+/g, "$1");
}
function distance(a: string, b: string) {
  const row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]; row[0] = i;
    for (let j = 1; j <= b.length; j++) { const was = row[j]; row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = was; }
  }
  return row[b.length];
}
const close = (a: string, b: string) => !!a && !!b && distance(a, b) <= Math.max(1, Math.floor(Math.min(a.length, b.length) / 5));

/** The places the trip knows by name: its stays and day trips, places picked or kept, stops planned, places found near
 *  its stays by the last plan. */
function knownPlaces(t: Trip): { name: string; lat?: number; lng?: number }[] {
  const out: { name: string; lat?: number; lng?: number }[] = [];
  for (const s of t.stays) { if (s.city) out.push({ name: town(s.city) }); for (const d of s.dayTrips || []) out.push({ name: town(d.place) }); }
  for (const p of [...(Array.isArray(t.customPlaces) ? t.customPlaces : []), ...(Array.isArray(t.kept) ? t.kept : [])]) if (p?.title) out.push({ name: p.title, lat: p.lat, lng: p.lng });
  for (const d of daysOf(t)) for (const x of d.items || []) if (x.place) out.push({ name: x.place, lat: x.lat, lng: x.lng });
  for (const p of Array.isArray(t.meta?.pois) ? t.meta.pois : []) if (p?.name) out.push({ name: p.name, lat: p.lat, lng: p.lng });
  return out;
}

export interface Matched { heard: string; name: string; how: "as said" | "known" | "sounds like" | "found nearby" | "not found"; lat?: number; lng?: number }

/** Each name as heard, matched to a real place near the day's stay: one the trip knows (as said, or sounding alike),
 *  else one found nearby on the map whose name sounds like it. A name nothing matches is kept as said. */
export async function matchPlaces(t: Trip, d: Day | undefined, heard: string[]): Promise<Matched[]> {
  const known = knownPlaces(t), stay = overnight(t).find((s) => d && s.start <= d.date && d.date <= addDays(s.start, Number(s.nights))) || overnight(t)[0];
  let near: { lat: number; lng: number } | null | undefined;
  const out: Matched[] = [];
  for (const h of heard) {
    const q = norm(h), key = soundKey(h);
    if (!q) continue;
    const same = known.find((p) => norm(p.name) === q);
    if (same) { out.push({ heard: h, name: same.name, how: "known", lat: same.lat, lng: same.lng }); continue; }
    const alike = known.find((p) => close(soundKey(p.name), key));
    if (alike) { out.push({ heard: h, name: alike.name, how: "sounds like", lat: alike.lat, lng: alike.lng }); continue; }
    if (near === undefined) near = stay ? await where(stay) : null;
    let found: Matched | null = null;
    // (As heard, then with the sounds a voice mixes up written the other way: W and V.)
    for (const q2 of [...new Set([h, h.replace(/w/gi, (c) => (c === "W" ? "V" : "v")), h.replace(/v/gi, (c) => (c === "V" ? "W" : "w"))])]) {
      const hit = await geocodeOne(q2, undefined, near ? [near.lat, near.lng] : null, true).catch(() => null);
      const nm = String(hit?.name || hit?.label || "").split(",")[0].trim();
      if (hit && nm && (norm(nm) === q || close(soundKey(nm), key) || soundKey(nm).includes(key) || key.includes(soundKey(nm)))) { found = { heard: h, name: nm, how: norm(nm) === q ? "found nearby" : "sounds like", lat: hit.lat, lng: hit.lng }; break; }
    }
    out.push(found || { heard: h, name: h, how: "not found" });
  }
  return out;
}

/** "Witsenau is Vitznau; Rigikulm is Rigi Kulm" for the answer. */
export const matchedText = (m: Matched[]) => {
  const renamed = m.filter((x) => x.how === "sounds like" || (x.name !== x.heard && x.how !== "not found"));
  const lost = m.filter((x) => x.how === "not found");
  return [renamed.length ? `Names matched to real places: ${renamed.map((x) => `"${x.heard}" is ${x.name}`).join("; ")} (say them this way).` : "", lost.length ? `Not found on the map, kept as said (the planner places them): ${lost.map((x) => x.heard).join(", ")}.` : ""].filter(Boolean).join(" ");
};

// ---- Planning days with the planner's own planner ----

const FIELDS = ["dailyBudget", "currency", "travelers", "pace", "fitness", "dayStart", "breakfast", "getAround", "placeMix", "mealsWhere", "model", "interests", "wishes", "notes"] as const;
/** What a new trip starts with in the page (core/prefs.ts), for a trip that never had them. */
const DEFAULTS: Record<string, unknown> = { dailyBudget: 100, currency: "EUR", travelers: 1, pace: "balanced (3-5 stops per day)", fitness: "average", model: "default", interests: "", wishes: "", notes: "" };

/** The trip as the page sends it to be planned (web/src/generate/request.ts tripRequest), from the trip as it's kept. */
export function requestOf(t: Trip, change: Pick<TripRequest, "edit">): TripRequest {
  const marks: Record<string, string> = t.marks && typeof t.marks === "object" ? t.marks : {};
  const marked = (m: string) => Object.keys(marks).filter((k) => marks[k] === m);
  const lists: string[] = Array.isArray(t.lists) ? t.lists : t.list ? [t.list] : [];
  const suggest = lists.filter((n) => t.listSuggest?.[n] !== false);
  // (How they travel between stays: as each says, or by car throughout when they drive everywhere; trip/leg-default.ts.)
  const chosen = t.stays.slice(1).map((s) => s.travel).filter(Boolean), driving = t.getAround !== "transit" && chosen.length > 0 && chosen.every((m) => m === "car");
  const groupSize = Math.max(1, Number(t.travelers) || 1), who: Record<string, number> = t.who || {};
  const custom = (Array.isArray(t.customPlaces) ? t.customPlaces : []).map(({ title, note, address, lat, lng }: any) => ({ title, note, address, lat, lng, picked: true }));
  const kept = (Array.isArray(t.kept) ? t.kept : []).filter((p: any) => marks[p.title] === "must" && !custom.some((c: any) => c.title === p.title)).map(({ title, note, tags, comment, address, lat, lng }: any) => ({ title, note, tags, comment, address, lat, lng }));
  return {
    ...Object.fromEntries(FIELDS.map((f) => [f, t[f] ?? DEFAULTS[f] ?? ""])) as Pick<TripRequest, (typeof FIELDS)[number]>,
    dailyBudget: Number(t.dailyBudget) > 0 ? Number(t.dailyBudget) : 100,
    travelers: groupSize,
    budgetPer: "person",
    list: suggest[0] || "", lists: suggest,
    extraPlaces: [...custom, ...kept],
    stays: t.stays.filter((s) => String(s.city || "").trim()).map((s: any, i) => ({
      city: s.city, start: s.start, nights: Number(s.nights) || 0, hotel: s.hotel || "",
      ...(s.pin && Number.isFinite(s.pin.lat) ? { lat: s.pin.lat, lng: s.pin.lng } : {}),
      travel: s.travel || (i && driving ? "car" : ""), dayTrips: (s.dayTrips || []).filter((d: any) => d.place).map((d: any) => ({ place: d.place, mode: d.mode || "", people: d.people })),
    })),
    ...(Array.isArray(t.people) && t.people.length ? { people: t.people } : {}),
    // (A change to some days: no research round, as the page does for changes.)
    research: false,
    bookings: (Array.isArray(t.bookings) ? t.bookings : []).filter((b: any) => String(b.name || "").trim() && b.date),
    mustSee: marked("must"),
    mustSeeWho: Object.fromEntries(marked("must").filter((k) => Math.min(who[k] || groupSize, groupSize) < groupSize).map((k) => [k, Math.min(who[k] || groupSize, groupSize)])),
    skip: marked("skip"),
    ...change,
  } as TripRequest;
}

/** A day of four or more stops that came back with under half of them (a broken answer; the page doesn't take it). */
export const gutted = (old: Day, fresh: Day) => old.items.length >= 4 && (fresh.items?.length || 0) < old.items.length / 2;

/** Plans the days `idx` of the trip (in place) for `request` with the trip's planning model, the way the page's change
 *  to some days does; `agreed`: stops the travelers named, kept exactly (put back if the planner left one out). Only
 *  those days change. Returns the indexes of the days that were written. */
export async function planDays(t: Trip, idx: number[], request: string, agreed: AgreedStop[], status: (text: string) => void, signal: AbortSignal): Promise<number[]> {
  const it = t.itinerary as Itinerary, days = it.days;
  const req = requestOf(t, { edit: { itinerary: structuredClone(it), days: idx, request, ...(agreed.length ? { agreed } : {}) } });
  const problem = validateTrip(req as never);
  if (problem) throw new Error(`The planner can't plan days for this trip yet: ${problem}`);
  // (The places the planner looked up, with their hours: kept with the trip as the page keeps them, for the checks.)
  const result = await planItinerary(req as never, (ev: StreamEvent) => { if (ev.type === "status") status(ev.text); keepPois(t, ev); }, signal);
  const done: number[] = [];
  for (const fresh of result.itinerary.days || []) {
    const i = days.findIndex((d) => d.date === fresh.date);
    if (i < 0 || !idx.includes(i) || !Array.isArray(fresh.items)) continue;
    const mine = agreed.filter((a) => a.date === fresh.date);
    if (mine.length) restoreAgreed(fresh, mine);
    if (gutted(days[i], fresh)) continue;
    days[i] = { ...fresh, date: days[i].date, ...(fresh.city ? {} : { city: days[i].city }) };
    done.push(i);
  }
  it.totalEstimatedCost = days.reduce((n, d) => n + (Number(d.estimatedCost) || 0), 0);
  if (result.reasoning) t.meta = { ...(t.meta || {}), reasoning: `${t.meta?.reasoning || ""}\n\n**Planned from the chat (${done.map((i) => days[i].date).join(", ")}):**\n\n${result.reasoning}`.trim() };
  return done;
}

/** A day's stops in words, for an answer: "09:00 Breakfast at … (1 h); 10:15 Ferry to Vitznau, by boat; …". */
export function dayText(d: Day, max = 14) {
  const items = (d.items || []).slice(0, max).map((x, k) => {
    const len = Number(x.durationMinutes) > 0 ? Number(x.durationMinutes) : null;
    return `${x.time ? `${x.time} ` : ""}${x.place}${len ? ` (${len >= 60 ? `${Math.floor(len / 60)} h${len % 60 ? ` ${len % 60} min` : ""}` : `${len} min`})` : ""}${x.transport && k ? `, getting there: ${String(x.transport).slice(0, 80)}` : ""}${x.cost ? `, ${x.cost} ${x.costPer === "group" ? "for the group" : "each"}` : ""}`;
  });
  return items.length ? `${items.join("; ")}${(d.items || []).length > max ? `; and ${(d.items || []).length - max} more` : ""}.` : "Nothing is planned on it yet.";
}

// ---- Small changes to a planned day, without a model ----

/** Puts a stop in at a time, in time order; what follows moves later as far as the new stop overlaps it. */
export function insertAt(d: Day, item: ItineraryItem, at: number, length: number) {
  item.time = clock(at);
  if (!(Number(item.durationMinutes) > 0)) item.durationMinutes = length;
  const items = d.items;
  let k = items.findIndex((x) => (minutes(x.time) ?? -1) > at);
  if (k < 0) k = items.length;
  items.splice(k, 0, item);
  const next = items[k + 1], start = minutes(next?.time);
  const pushed = start != null && at + length > start ? at + length - start : 0;
  if (pushed) for (const x of items.slice(k + 1)) { const m = minutes(x.time); if (m != null) x.time = clock(m + pushed); }
  freshLeg(items[k + 1]);
  return { k, pushed };
}
/** The way to a stop was planned from the one before it: after the one before changed, a way they set by hand goes,
 *  and a way that names the old stop isn't kept either. */
export function freshLeg(x: ItineraryItem | undefined, from = "") {
  if (!x) return;
  delete x.leg; delete x.transportWas;
  if (from && x.transport && norm(x.transport).includes(norm(from))) x.transport = "";
}
/** Moves everything from stop `k` on by `by` minutes. */
export function shiftFrom(d: Day, k: number, by: number) { for (const x of d.items.slice(k)) { const m = minutes(x.time); if (m != null) x.time = clock(m + by); } }
export const costOf = (x: ItineraryItem, travelers: number) => (Number(x.cost) || 0) * (x.costPer === "group" ? 1 : Math.max(1, travelers));
export function newItem(place: string, kind: unknown, note: string, how: string, at?: Matched): ItineraryItem {
  return { time: "", place, description: note, fromList: false, ...(planKind(kind) ? { kind: planKind(kind) } : {}), ...(how ? { transport: how } : {}), ...(at?.lat != null ? { lat: at.lat, lng: at.lng, fixed: true } : {}) };
}
export const lengthFor = (kind: unknown) => byKind(planKind(kind));

const spot = (x: ItineraryItem | undefined): [number, number] | null => (x && Number.isFinite(x.lat) && Number.isFinite(x.lng) ? [x.lat!, x.lng!] : null);
const kmBetween = (a: [number, number], b: [number, number]) => Math.hypot((b[1] - a[1]) * Math.cos(((a[0] + b[0]) / 2) * Math.PI / 180), b[0] - a[0]) * 111.2;

/** The way to each of these stops from the one before, after a small change made the old one wrong: looked up on the map (on foot
 *  when it's close, else by car when they drive, else by public transport), where both stops have a spot and the
 *  lookup answers in time. A way that can't be worked out stays as the change left it. Returns what
 *  was worked out, as "to Vitznau: on foot, 12 min". */
export async function relink(d: Day, stops: ItineraryItem[], getAround: string, ms = 8000): Promise<string[]> {
  const out: string[] = [], t0 = Date.now();
  for (const x of new Set(stops)) {
    const k = d.items.indexOf(x);
    if (k < 1 || x.leg) continue;
    const a = spot(d.items[k - 1]), b = spot(x);
    if (!a || !b) continue;
    const km = kmBetween(a, b), mode: RouteMode = km < 1.5 ? "foot" : getAround === "car" || getAround === "mixed" && km > 15 ? "car" : "transit";
    const r = await waitForRoute(mode, a, b, Math.max(1500, ms - (Date.now() - t0))).catch(() => undefined);
    if (!r) continue;
    const mins = Math.max(1, Math.round(r.t / 60)), how = mode === "foot" ? "On foot" : mode === "car" ? "By car" : "By public transport";
    x.transport = `${how}, ${mins} min (${(r.d / 1000).toFixed(1)} km)`;
    out.push(`to ${x.place}: ${how.toLowerCase()}, ${mins} min`);
  }
  return out;
}

/** The page's fix round after a plan, for what needs no map or opening-hours lookups in the page: the days just
 *  planned that came back without a lunch or dinner or with too little on a full day (web/src/itinerary/gaps.ts, the
 *  same check) go back to the planner once as a fix (the request the page's fix round sends), only those days. A trip
 *  whose "fix what the checks find" is off is left as it is. Returns the days fixed. */
export async function fixGaps(t: Trip, idx: number[], status: (text: string) => void, signal: AbortSignal): Promise<{ fixed: number[]; found: number }> {
  if (t.autoFix === false) return { fixed: [], found: 0 };
  const it = t.itinerary as Itinerary, stays = t.stays.filter((s) => s.start && Number(s.nights) > 0);
  const problems = planGaps(it, stays, String(t.pace || "")).filter((p) => idx.includes(p.day));
  if (!problems.length) return { fixed: [], found: 0 };
  status(`Fixing ${problems.length} thing${problems.length === 1 ? "" : "s"} the checks found…`);
  const req = requestOf(t, {}) as TripRequest & { fix: unknown };
  req.fix = { itinerary: structuredClone(it), problems };
  const result = await planItinerary(req as never, (ev: StreamEvent) => { if (ev.type === "status") status(ev.text); }, signal);
  const want = new Set(problems.map((p) => p.day)), fixed: number[] = [];
  for (const fresh of result.itinerary.days || []) {
    const i = it.days.findIndex((d) => d.date === fresh.date);
    if (i < 0 || !want.has(i) || !Array.isArray(fresh.items) || gutted(it.days[i], fresh)) continue;
    it.days[i] = { ...fresh, date: it.days[i].date, ...(fresh.city ? {} : { city: it.days[i].city }) };
    fixed.push(i);
  }
  it.totalEstimatedCost = it.days.reduce((n, d) => n + (Number(d.estimatedCost) || 0), 0);
  return { fixed, found: problems.length };
}
