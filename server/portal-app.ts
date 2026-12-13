// The planner as an app of a portal (see portal.ts): who it is and what it offers a portal's chat, in the portal's app
// protocol. A portal asks for the manifest, lets its chat's model call the tools, and draws the cards they return
// (cards are described as data; the portal draws them in its own look).
//   GET  /api/portal/manifest            the app, its tools, what it would like from the portal
//   POST /api/portal/tools/<name>        { args, context }: runs one; answers { text, card?, open? }, or for the slow
//                                        ones lines of progress and then the result
//   GET  /api/portal/import/<token>      a route accepted in the chat, as a trip file, for the page to import (once)
//   GET  /api/portal/trip-file?trip=     a saved trip as a trip file, to download
//   POST /api/portal/restart             restarts the planner (the portal's Restart button)
//   GET  /api/portal/live                what the chat last changed in the open trip (the page inside the portal asks)
//   POST /api/portal/undo                { id }: the page's Undo for a change the chat made
// Nothing here is needed when the planner runs on its own. The tools that work on the trip in front (show a place in
// the page, start a trip, plan and change its route, undo, answer from it) are in portal-tools.ts.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PACKAGED, PORT, ROOT, SAVES_DIR, VERSION, cleanName, errMsg } from "./config";
import { geocodeBatch } from "./geo/geocode";
import { portal } from "./portal";
import { moreTools } from "./portal-more";
import { liveTools } from "./portal-tools";
import { pageFile, pageFileDone, pageJobs, photosReported, voiceTools } from "./portal-voice";
import { blankTrip, commit, findSave, front, pickTrip, routeIntoTrip, savedNames, undo } from "./portal-trip";
import { newTripDefaults } from "./portal-settings";
import { itineraryIcs } from "../web/src/export/ics";
import { restart } from "./restart";
import { docName, findDoc } from "./routes/docs";
import { lastByChat, readCurrent } from "./routes/current";
import { readTrip, summary } from "./routes/money";
import { docText, info } from "./routes/trip-info";
import { tripCards } from "./routes/trips";
import { openRemote, saveSyncInfo } from "./sync/sync";
import { type RoutePlan, planRoute } from "./trip/route-plan";
import { type Req, type Res, readJson, sendJson } from "./util/http";

// ---- The protocol's shapes (only what's used here) ----
interface Chip { text: string; tone?: "ok" | "warn" }
type Action = { label: string; primary?: boolean } & ({ do: "open"; target?: unknown } | { do: "ask"; focus: { label: string; value: unknown } } | { do: "call"; tool: string; args?: Record<string, unknown>; confirm?: string } | { do: "download"; path: string });
interface Row { badge?: string; title: string; right?: string; lines?: string[]; chips?: Chip[]; actions?: Action[] }
export interface Card {
  kicker?: string; title: string; text?: string; chips?: Chip[]; stats?: { label: string; value: string; note?: string; tone?: "ok" | "warn" }[]; bars?: { label: string; value: number; text: string }[];
  map?: { points: { lat: number; lng: number; label?: string; kind?: "pin" | "start" | "dot"; n?: number }[]; lines?: { points: [number, number][]; dashed?: boolean; quiet?: boolean }[] };
  rows?: Row[]; rowsShown?: number; body?: string; note?: string; status?: Chip; actions?: Action[];
}
export interface Result { text: string; card?: Card; open?: unknown }
/** `view`: what the planner's page in the chat's window last said it shows (its `portal-view`); none when no page of
 *  the planner is there. */
export interface Context { chat?: string; focus?: { trip?: string }; model?: { kind: string; baseUrl: string; name: string; local: boolean }; byPerson?: boolean; view?: { title?: string; text?: string; items?: { id: string; label: string }[] } }
export interface Run { ctx: Context; status: (text: string) => void; signal: AbortSignal }
/** `saying`: said aloud in the portal's conversation mode while it runs, when the model said nothing first. */
export interface Tool { name: string; label: string; saying?: string; description: string; parameters: object; hidden?: boolean; slow?: boolean; run: (args: Record<string, unknown>, run: Run) => Promise<Result> }

const text = (v: unknown, max = 600) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (date: string, n: number) => iso(new Date(new Date(`${date}T00:00:00Z`).getTime() + n * 864e5));
const day = (d: string) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "");
const MODES = ["car", "train", "bus", "bike", "ferry", "flight"], MODE: Record<string, string> = { car: "by car", train: "by train", bus: "by bus", bike: "by bike", ferry: "by ferry", flight: "by plane" };
const withCountry = (name: string, country: string) => (country && !name.toLowerCase().includes(country.toLowerCase()) ? `${name}, ${country}` : name);
/** A request to this server's own API, where a route already does the work (and saves the way the page does). */
const own = async <T>(p: string, init: RequestInit = {}): Promise<T> => {
  const res = await fetch(`http://127.0.0.1:${PORT}${p}`, { ...init, headers: { "Content-Type": "application/json", ...(init.headers || {}) }, signal: AbortSignal.timeout(60000) });
  const data: any = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error || `That didn't work (${res.status}).`);
  return data as T;
};

/** The saved trip they mean: by its name, part of its name or towns, or a reference ("the other trip", "the one
 *  before", "my Japan trip": portal-trip.ts findSave); nothing said: the one the chat is about ("Ask about this trip"),
 *  else the one open in the planner (the trip in front). */
function findTrip(said: unknown, ctx: Context): string {
  const q = text(said, 80).replace(/^trip:/i, ""), chat = text(ctx.chat, 80);
  if (q) return findSave(q, chat);
  const focus = text(ctx.focus?.trip, 80) || text(front()?.saveName, 80);
  if (focus) return findSave(focus, chat);
  const all = tripCards();
  if (!all.length) throw new Error("There are no saved trips yet.");
  if (all.length === 1) return all[0].name;
  throw new Error(`No trip is open in the planner. The saved trips are: ${all.map((t) => `"${t.name}"`).join(", ")}. Ask the user which one.`);
}
const tripActions = (name: string): Action[] => [{ do: "ask", label: "Ask about this trip", focus: { label: name, value: { trip: name } } }, { do: "open", label: "Open in planner", target: { save: name } }];

// ---- A route ----

interface Ask { start: string; end: string; startDate: string; days: number; mode: string; maxHours: number; description: string; travelers: number }
/** Routes shown in a chat: by a key (for Accept), and the last one of each chat (for "change it"). */
const routes = new Map<string, { plan: RoutePlan; ask: Ask; card: Card; at: number }>(), lastOf = new Map<string, string>();
/** Accepted routes as trip files, waiting for the page to import them: handed out once. */
const imports = new Map<string, { file: string; body: string; at: number }>();
const tidy = () => { for (const m of [routes, imports]) for (const [k, v] of m) if (Date.now() - v.at > 6 * 3600_000) m.delete(k); };

/** The planner's own id for the model the portal's chat uses: it asks it itself, with the portal's keys. */
function modelId(m: Context["model"]): string {
  if (m?.kind === "ollama") return `local|ollama|${m.baseUrl}|${m.name}`;
  // (Claude Code on this computer: the planner runs it itself, under the CLI's own name for the model.)
  if ((m?.kind as string) === "claude-code") return m!.name || "default";
  if (m && ["gemini", "anthropic", "openai", "openrouter"].includes(m.kind)) return `api|${m.kind}|${m.name}`;
  // (Any other server that speaks the OpenAI API: reached by its address, when it's on this computer.)
  if (m?.kind === "openai-compatible" && m.local) return `local|openai|${m.baseUrl.replace(/\/v1$/, "")}|${m.name}`;
  throw new Error("The planner can't reach the chat's model itself. Pick a local model, or one from Gemini, Anthropic, OpenAI or OpenRouter.");
}

/** Where places are, from the planner's own lookup (it answers what it knows and looks up the rest). */
async function locate(names: string[]): Promise<Map<string, { lat: number; lng: number }>> {
  const out = new Map<string, { lat: number; lng: number }>(), queries = [...new Set(names.filter(Boolean))].map((q) => ({ q, first: true }));
  for (let round = 0; round < 8 && queries.length; round++) {
    const r = geocodeBatch(queries) as { results: Record<string, { lat?: number; lng?: number } | null>; pending: number };
    for (const { q } of queries) { const hit = r.results[`${q.toLowerCase()}|`]; if (hit && typeof hit.lat === "number" && typeof hit.lng === "number") out.set(q, { lat: hit.lat, lng: hit.lng }); }
    if (!r.pending) break;
    await new Promise((done) => setTimeout(done, 1200));
  }
  return out;
}

function routeCard(key: string, plan: RoutePlan, ask: Ask, at: Map<string, { lat: number; lng: number }>, accepted = false): Card {
  const start = at.get(plan.start), end = at.get(plan.end || plan.start), spot = (p?: { lat?: number; lng?: number }): [number, number] | null => (typeof p?.lat === "number" && typeof p?.lng === "number" ? [p.lat, p.lng] : null);
  const line: [number, number][] = [], points: NonNullable<Card["map"]>["points"] = [], side: NonNullable<NonNullable<Card["map"]>["lines"]> = [];
  if (start) { line.push([start.lat, start.lng]); points.push({ ...start, kind: "start", label: `Start: ${plan.start}` }); }
  plan.stays.forEach((s, i) => {
    for (const v of plan.legs[i]?.via || []) { const p = spot(v); if (p) { line.push(p); points.push({ lat: p[0], lng: p[1], kind: "dot", label: `On the way: ${v.place}` }); } }
    const here = spot(s);
    if (!here) return;
    line.push(here); points.push({ lat: here[0], lng: here[1], kind: "pin", n: i + 1, label: s.city });
    for (const t of s.dayTrips || []) { const there = spot(t); if (there) { side.push({ points: [here, there], dashed: true, quiet: true }); points.push({ lat: there[0], lng: there[1], kind: "dot", label: `Day trip from ${s.city}: ${t.place}` }); } }
  });
  for (const v of plan.legs[plan.stays.length]?.via || []) { const p = spot(v); if (p) line.push(p); }
  if (end) line.push([end.lat, end.lng]);
  const long = plan.legs.filter((l) => l.tooLong).length;
  let date = plan.startDate;
  const rows: Row[] = [{ badge: "S", title: plan.start, lines: [`Start · ${day(plan.startDate)}`] }];
  plan.stays.forEach((s, i) => {
    const leg = plan.legs[i], from = date;
    date = addDays(date, s.nights);
    rows.push({
      badge: String(i + 1), title: withCountry(s.city, s.country),
      ...(leg?.tooLong ? { chips: [{ text: `over ${ask.maxHours} h`, tone: "warn" as const }] } : {}),
      lines: [
        leg && (leg.km || leg.via?.length) ? `${leg.km ? `${Math.round(leg.km)} km${leg.hours ? ` · ${leg.hours.toFixed(1)} h` : ""} ${MODE[s.travel] || ""}` : ""}${leg.via?.length ? ` · via ${leg.via.map((v) => v.place).join(", ")}` : ""}`.trim() : "",
        `${s.nights} night${s.nights === 1 ? "" : "s"} · from ${day(from)}`, s.why,
        ...(s.dayTrips || []).map((t) => `Day trip: ${t.place}${t.why ? ` · ${t.why}` : ""}`),
      ].filter(Boolean),
    });
  });
  rows.push({ badge: "E", title: plan.end || plan.start, lines: [`End · ${day(date)}`] });
  return {
    kicker: "Route", title: plan.title, text: plan.summary,
    chips: [{ text: `${day(plan.startDate)} – ${day(addDays(plan.startDate, plan.nights))}` }, { text: `${plan.nights} nights · ${plan.stays.length} stay${plan.stays.length === 1 ? "" : "s"}` },
      { text: `${ask.travelers} traveler${ask.travelers === 1 ? "" : "s"} · ${MODE[ask.mode] || ask.mode}` }, ...(long ? [{ text: `${long} travel day${long === 1 ? "" : "s"} over ${ask.maxHours} h`, tone: "warn" as const }] : [])],
    map: { points, lines: [...(line.length > 1 ? [{ points: line, dashed: true }] : []), ...side] }, rows, rowsShown: 30,
    ...(accepted ? { status: { text: "Accepted", tone: "ok" as const } } : { note: "Accepting opens it in the Trip planner, where the days get planned. Or ask for a change." }),
    actions: [{ do: "call", tool: "accept_route", args: { key }, label: accepted ? "Send to the planner again" : "Accept and open in planner", primary: !accepted }],
  };
}

/** The route as one of the planner's trip files: the start (no night there), the stays with their dates, the end; the
 *  stops on the way as must-sees for those travel days; what they asked for as the trip's wishes. As "Use this route". */
function tripFile(plan: RoutePlan, ask: Ask) {
  let date = plan.startDate;
  const stays: Record<string, unknown>[] = [{ city: plan.start, start: date, nights: 0, hotel: "" }];
  for (const s of plan.stays) {
    stays.push({ city: withCountry(s.city, s.country), start: date, nights: s.nights, hotel: "", travel: s.travel || ask.mode, ...(s.dayTrips?.length ? { dayTrips: s.dayTrips.map((t) => ({ place: t.place, mode: s.travel || ask.mode || "car" })) } : {}) });
    date = addDays(date, s.nights);
  }
  stays.push({ city: plan.end || plan.start, start: date, nights: 0, hotel: "", travel: plan.homeTravel || plan.stays.at(-1)?.travel || ask.mode });
  const via = plan.legs.flatMap((l) => l.via || []), why = plan.stays.filter((s) => s.why).map((s) => `${s.city}: ${s.why}`).join("; ");
  return {
    format: "trip-planner-trip", version: VERSION, exportedAt: new Date().toISOString(), lists: [],
    trip: {
      stays, travelers: ask.travelers, wishes: [ask.description, why && `From the route plan: ${why}`].filter(Boolean).join("\n"), lastRouteWhat: ask.description,
      customPlaces: via.map((v) => ({ title: v.place, note: v.why, lat: v.lat, lng: v.lng, custom: true, url: `https://www.google.com/maps/search/?api=1&query=${v.lat},${v.lng}` })),
      marks: Object.fromEntries(via.map((v) => [v.place, "must"])), how: Object.fromEntries(via.map((v) => [v.place, "way"])),
    },
  };
}

/** The route as a card with an Accept button: what plan_route does where no planner page is there to show it on (a chat
 *  in a window without the planner open, see portal-tools.ts), and what a change to that card's route does. */
const planTool: Tool = {
  name: "plan_route", label: "Planning a route", slow: true,
  description: "Plans the route of a trip: which towns to stay in and for how many nights, with day trips and stops on the way, checked against real driving times. The result is shown to the user as a card with a map and an Accept button.",
  parameters: {
    type: "object",
    properties: {
      start: { type: "string", description: "Town the trip starts in, with its country, e.g. \"Dresden, Germany\"." },
      end: { type: "string", description: "Town it ends in. Leave out for a round trip back to the start." },
      start_date: { type: "string", description: "First day, YYYY-MM-DD. If they only named a month, use its first day. Leave out only if they said nothing about when." },
      days: { type: "integer", description: "How many days the trip is. Default 7." },
      mode: { type: "string", enum: MODES, description: "How they travel between stays. Default car." },
      max_hours: { type: "number", description: "Most hours of travel on a travel day. Default 4." },
      description: { type: "string", description: "What kind of trip they want, in their words: region, sights, pace, kind of stays." },
      travelers: { type: "integer", description: "How many people travel." },
      change: { type: "string", description: "Only when changing the route already shown in this chat: what they want changed." },
    },
    required: ["start", "description"],
  },
  async run(args, { ctx, status, signal }) {
    tidy();
    const before = routes.get(lastOf.get(text(ctx.chat, 80)) || ""), old = text(args.change) ? before?.ask : undefined;
    const dated = /^\d{4}-\d{2}-\d{2}$/.test(text(args.start_date)) || !!old?.startDate;
    const ask: Ask = {
      start: text(args.start, 120) || old?.start || "", end: text(args.end, 120) || old?.end || "",
      startDate: /^\d{4}-\d{2}-\d{2}$/.test(text(args.start_date)) ? text(args.start_date) : old?.startDate || addDays(iso(new Date()), 30),
      days: Math.min(60, Math.max(1, Math.round(Number(args.days) || old?.days || 7))),
      mode: MODES.includes(text(args.mode)) ? text(args.mode) : old?.mode || "car",
      maxHours: Number(args.max_hours) > 0 ? Math.min(16, Number(args.max_hours)) : old?.maxHours || 4,
      description: text(args.description, 1500) || old?.description || "",
      travelers: Number(args.travelers) >= 1 ? Math.min(30, Math.round(Number(args.travelers))) : old?.travelers || 2,
    };
    if (!ask.start) throw new Error("A starting town is needed.");
    let last = "";
    const reply = await planRoute({
      ...ask, mode: ask.mode as never, stays: "", model: modelId(ctx.model), mustSee: [],
      conversation: old && before ? [{ route: before.plan.stays.map((s) => `${s.city} (${s.nights} night${s.nights === 1 ? "" : "s"})`).join(" → "), said: text(args.change, 800) }] : [],
    }, (ev) => { if (ev.type === "status") status(last = ev.text); else if (ev.type === "tokens") status(`${last || "Thinking…"} (${ev.n} tokens)`); }, signal);
    // (Their message was a question about the route rather than a change: answered, the route left as it is.)
    if ("answer" in reply) return { text: String((reply as { answer: unknown }).answer) };
    status("Placing it on the map…");
    const at = await locate([reply.start, reply.end || reply.start, ...reply.stays.filter((s) => typeof s.lat !== "number").map((s) => withCountry(s.city, s.country))]);
    for (const s of reply.stays) { const p = at.get(withCountry(s.city, s.country)); if (typeof s.lat !== "number" && p) Object.assign(s, p); }
    const key = crypto.randomUUID(), card = routeCard(key, reply, ask, at);
    routes.set(key, { plan: reply, ask, card, at: Date.now() });
    if (ctx.chat) lastOf.set(text(ctx.chat, 80), key);
    const legs = reply.legs.map((l) => `${l.from} → ${l.to}${l.km ? `: ${Math.round(l.km)} km, ${l.hours?.toFixed(1)} h` : ""}${l.tooLong ? " (longer than they wanted)" : ""}${l.via?.length ? `, stops on the way: ${l.via.map((v) => v.place).join(", ")}` : ""}`);
    return {
      card,
      text: [
        `Route planned: "${reply.title}". It is now shown to the user as a card with a map, every stay and an Accept button (accepting opens it in the Trip planner, where the days get planned). Don't list the stays again; say in a sentence or two what the route is like and that they can accept it or ask for changes. When they accept it in words or by voice ("yes", "take it"), call trip_accept_route with key "${key}" (and the trip's name if they gave one): that writes it into a new trip at once.`,
        reply.summary, `From ${reply.start} on ${reply.startDate}, ${reply.nights} nights, ending in ${reply.end || reply.start}.`,
        dated ? "" : `No start date was given, so ${reply.startDate} was assumed: say so, and that they can name another.`,
        `Stays: ${reply.stays.map((s) => `${withCountry(s.city, s.country)} (${s.nights} nights${s.dayTrips?.length ? `; day trips: ${s.dayTrips.map((t) => t.place).join(", ")}` : ""})`).join(" → ")}`,
        legs.length ? `Travel days: ${legs.join("; ")}` : "",
      ].filter(Boolean).join("\n"),
    };
  },
};

const acceptTool: Tool = {
  name: "accept_route", label: "Taking the route", saying: "Taking that route.",
  description: "Takes a route shown in the chat as a card (trip_plan_route without the planner open) when the user accepts it in words or by voice: it's written into a new trip in the planner at once (trip_undo takes it back), named as the user said or after the route. Only after the user's own yes.",
  parameters: { type: "object", properties: { key: { type: "string", description: "The key trip_plan_route gave with the route." }, name: { type: "string", description: "The new trip's name, if the user said one." } }, required: ["key"] },
  async run(args, { ctx }) {
    const r = routes.get(text(args.key, 60));
    if (!r) throw new Error("That route is from an earlier session of the planner. Ask for it again.");
    // Accepted by the model on the user's spoken yes (no hands for the card's button or the page's import question):
    // written into a new trip, the way trip_new_trip and trip_plan_route do it.
    if (!ctx.byPerson) {
      let name = cleanName(text(args.name, 80) || r.plan.title || "Trip") || "Trip";
      for (let n = 2; savedNames().some((x) => x.toLowerCase() === name.toLowerCase()); n++) name = `${cleanName(text(args.name, 80) || r.plan.title || "Trip").slice(0, 74)} ${n}`;
      const was = front(), t = { ...newTripDefaults(), ...blankTrip(name, was) };
      routeIntoTrip(t, r.plan, { ...r.ask, end: r.ask.end || r.ask.start });
      await commit(t, `Took the route "${r.plan.title}" as the new trip "${name}"`, text(ctx.chat, 80), name, was);
      const card: Card = { ...r.card, note: undefined, status: { text: `In the planner as "${name}"`, tone: "ok" }, actions: [{ do: "open", target: { live: 1, trip: name, view: "trip" }, label: "Open in planner" }] };
      return { card, open: { live: 1, trip: name, view: "trip" }, text: `The route is now the trip "${name}" in the planner (it's the trip in front; trip_undo takes it back). Its days are laid out, empty: offer to plan them (trip_plan_days). Say it in a sentence.` };
    }
    const token = crypto.randomUUID(), file = `${(r.plan.title || "Trip").replace(/[^\p{L}\p{N} _-]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "Trip"}.trip.json`;
    imports.set(token, { file, body: JSON.stringify(tripFile(r.plan, r.ask)), at: Date.now() });
    const card: Card = { ...r.card, note: undefined, status: { text: "Accepted", tone: "ok" }, actions: [{ do: "call", tool: "accept_route", args: { key: text(args.key, 60) }, label: "Send to the planner again" }] };
    return { text: `The user accepted the route "${r.plan.title}": it opens in the Trip planner, which asks before importing it.`, card, open: { import: token } };
  },
};

// ---- The saved trips ----

async function tripsCard(q = ""): Promise<{ card?: Card; said: string }> {
  const synced = saveSyncInfo().synced;
  const remote = await own<(ReturnType<typeof tripCards>[number] & { folder: string; fileId: string; by: string })[]>("/api/sync/remote").catch(() => []);
  const all = [...tripCards().map((t) => ({ t, remote: null as null | { folder: string; fileId: string; by: string } })), ...remote.map((t) => ({ t, remote: { folder: String(t.folder), fileId: String(t.fileId), by: String(t.by || "") } }))]
    .filter(({ t }) => !q || [t.name, t.title, t.start, ...t.cities].join(" ").toLowerCase().includes(q))
    .sort((a, b) => (b.t.start || "").localeCompare(a.t.start || ""));
  if (!all.length) return { said: q ? `No saved trip matches "${q}".` : "There are no saved trips yet." };
  const money = (n: number, cur: string) => `${Math.round(n)} ${cur}`;
  return {
    card: {
      kicker: "Your trips", title: `${all.length} trip${all.length === 1 ? "" : "s"}`,
      rows: all.map(({ t, remote: r }) => ({
        title: t.name, right: t.start ? `${day(t.start)} – ${day(t.end)}` : "no dates yet",
        chips: r ? [{ text: "in a sync folder, not on this computer" }] : synced.has(t.name) ? [{ text: "synced" }] : [],
        lines: [[t.cities.join(" → "), t.nights ? `${t.nights} nights` : "", `${t.travelers} traveler${t.travelers === 1 ? "" : "s"}`, t.days ? (t.cost ? `about ${money(t.cost, t.currency)}` : "planned") : "not planned yet"].filter(Boolean).join(" · ")],
        actions: r ? [{ do: "call", tool: "fetch_trip", args: { ...r, query: q }, label: "Fetch it to this computer" }] : tripActions(t.name),
      })),
    },
    said: `The user's trips (shown to them as a card where each can be opened in the Trip planner or picked to ask about; answer their question in a sentence or two rather than repeating the list):\n${all.map(({ t, remote: r }) =>
      `- "${t.name}"${r ? " (in a sync folder, not on this computer yet: the card can fetch it)" : synced.has(t.name) ? " (synced)" : ""}: ${t.cities.join(" → ") || "no stays yet"}; ${t.start ? `${t.start} to ${t.end}, ${t.nights} nights` : "no dates"}; ${t.travelers} traveler${t.travelers === 1 ? "" : "s"}; ${t.days ? `planned, ${t.days} days${t.cost ? `, about ${t.cost} ${t.currency} in all` : ""}` : "not planned yet"}`).join("\n")}`,
  };
}

const listTool: Tool = {
  name: "list_trips", label: "Looking at your trips", saying: "Looking at your trips.",
  description: "Lists the trips saved in the Trip planner: towns, dates, nights, travelers and the plan's estimated cost. Shown to the user as a card where each trip can be opened or picked to ask about. Use it for which trips there are and when, and when they want to open one (give its name as the query).",
  parameters: { type: "object", properties: { query: { type: "string", description: "Only trips whose name, towns or year contain this. Leave out for all." } } },
  async run(args) { const r = await tripsCard(text(args.query, 80).toLowerCase()); return { text: r.said, ...(r.card ? { card: r.card } : {}) }; },
};
const fetchTool: Tool = {
  name: "fetch_trip", label: "Fetching the trip", hidden: true, description: "Fetches a trip that's in a sync folder to this computer (a button on the list of trips).", parameters: { type: "object", properties: {} },
  async run(args) {
    const { name } = await openRemote(text(args.folder, 200), text(args.fileId, 200));
    const r = await tripsCard(text(args.query, 80));
    return { text: `The trip "${name}" was fetched to this computer; it can be opened or asked about now.`, ...(r.card ? { card: r.card } : {}) };
  },
};

// ---- A trip's contents ----

const dayText = (d: ReturnType<typeof info>["days"][number], cur: string) => `Day ${d.n}, ${d.date}, ${d.city}: ${d.title}${d.cost ? ` (about ${d.cost} ${cur})` : ""}${d.notes ? `\n  Note: ${d.notes}` : ""}\n${d.items.map((x: any) =>
  `  ${x.time || "--:--"} ${x.place}${x.kind ? ` [${x.kind}]` : ""}${x.cost ? ` · ${x.cost} ${cur}` : ""}${x.who?.length ? ` · ${x.who.join(", ")}` : ""}${x.booking ? ` · booking ${x.booking}${x.bookAhead ? ` (${x.bookAhead})` : ""}${x.booked ? ", booked" : ""}` : ""}${x.description ? `\n      ${x.description}` : ""}${x.transport ? `\n      Getting there: ${x.transport}` : ""}`).join("\n")}`;

const detailsTool: Tool = {
  name: "details", label: "Reading the trip", saying: "Let me look at the trip.",
  description: "Reads a saved trip, to answer questions about it: where they stay and when, what's planned on each day (stops with times, costs, how to get there), the bookings and their confirmation files, what still has to be booked ahead, the packing list, their notes. Pick the part that answers the question; a single day by its number or date. For costs and who owes whom use money instead.",
  parameters: {
    type: "object",
    properties: {
      trip: { type: "string", description: "The trip's name or part of its name or towns, or \"the other trip\", \"the one before\", \"my Japan trip\". Leave out when the chat is about one trip already." },
      part: { type: "string", enum: ["overview", "day", "all_days", "bookings", "notes"], description: "overview: stays, dates, one line per day. day: one day in full. all_days: every day in full (long). bookings: bookings, their files, and what to book ahead. notes: wishes, notes, ideas, packing, tips." },
      day: { type: "string", description: "For part=day: the day's number (1 is the first) or its date YYYY-MM-DD." },
    },
    required: ["part"],
  },
  async run(args, { ctx }) {
    const found = readTrip(findTrip(args.trip, ctx))!, t = info(found.clean, found.trip), part = text(args.part, 20) || "overview", cur = t.currency;
    const head = `Trip "${t.name}"${t.title ? ` (${t.title})` : ""}: ${t.start || "no dates"}${t.end ? ` to ${t.end}` : ""}, ${t.travelers} traveler${t.travelers === 1 ? "" : "s"}${t.people.length ? ` (${t.people.join(", ")})` : ""}.`;
    let body: string;
    if (part === "day") {
      const said = text(args.day, 12), d = t.days.find((x) => x.date === said) || t.days[Number(said) - 1];
      if (!d) throw new Error(t.days.length ? `The trip has ${t.days.length} days (${t.days[0].date} to ${t.days.at(-1)!.date}); "${said}" isn't one of them.` : "This trip has no day-by-day plan yet.");
      body = dayText(d, cur);
    } else if (part === "all_days") {
      const full = t.days.map((d) => dayText(d, cur)).join("\n\n");
      body = t.days.length ? (full.length > 24_000 ? `${full.slice(0, 24_000)}\n(cut here: ask for single days for the rest)` : full) : "This trip has no day-by-day plan yet.";
    } else if (part === "bookings") {
      const ahead = t.days.flatMap((d) => d.items.filter((x: any) => x.booking === "essential" || x.booking === "recommended").map((x: any) => `- ${d.date} ${x.place}: booking ${x.booking}${x.bookAhead ? ` (${x.bookAhead})` : ""}${x.booked ? " · ticked as booked" : " · not ticked yet"}${x.website ? ` · ${x.website}` : ""}`));
      body = [
        t.bookings.length ? `Bookings already made:\n${t.bookings.map((b) => `- ${b.name}: ${b.date}${b.until ? ` to ${b.until}` : ""}${b.from ? `, ${b.from}${b.to ? `–${b.to}` : ""}` : ""}${b.where ? `, ${b.where}` : ""}${b.toWhere ? ` → ${b.toWhere}` : ""}${b.cost ? `, ${b.cost} ${cur}` : ""}${b.docs.length ? `; files: ${b.docs.join(", ")} (read one with read_document)` : ""}`).join("\n")}` : "No bookings have been entered.",
        ahead.length ? `To book ahead, from the plan:\n${ahead.join("\n")}` : "",
      ].filter(Boolean).join("\n\n");
    } else if (part === "notes") {
      body = [t.interests && `Interests: ${t.interests}`, t.wishes && `What they want to see: ${t.wishes}`, t.notes && `Notes: ${t.notes}`, t.ideas && `Ideas: ${t.ideas}`, t.pace && `Pace: ${t.pace}`,
        t.packing.own.length ? `Their own packing items: ${t.packing.own.join(", ")} (${t.packing.ticked} items ticked in all)` : "", t.tips.length ? `Tips from the plan:\n${t.tips.map((x: string) => `- ${x}`).join("\n")}` : ""].filter(Boolean).join("\n") || "Nothing has been noted for this trip.";
    } else {
      body = [t.summary, `Stays:\n${t.stays.map((s) => `- ${s.city}${s.start ? `, from ${s.start}` : ""}, ${s.nights} night${s.nights === 1 ? "" : "s"}${s.hotel ? `, at ${s.hotel}` : ""}${s.travel ? `, arriving by ${s.travel}` : ""}${s.dayTrips.length ? `; day trips: ${s.dayTrips.join(", ")}` : ""}`).join("\n")}`,
        t.days.length ? `Days:\n${t.days.map((d) => `- Day ${d.n}, ${d.date}, ${d.city}: ${d.title} (${d.items.length} stops${d.cost ? `, about ${d.cost} ${cur}` : ""})`).join("\n")}` : "No day-by-day plan yet.",
        `${t.bookings.length} booking${t.bookings.length === 1 ? "" : "s"} entered.`].filter(Boolean).join("\n\n");
    }
    return { text: `${head}\n\n${body}` };
  },
};

const documentTool: Tool = {
  name: "read_document", label: "Reading a kept file", saying: "Reading that file.",
  description: "Reads one of the files kept with a trip's bookings (a confirmation as PDF, an email, a text file) as text, to answer from it: a reservation number, a check-in time, an address. The file names come from details with part=bookings.",
  parameters: { type: "object", properties: { trip: { type: "string", description: "The trip's name or part of its name or towns, or \"the other trip\", \"the one before\", \"my Japan trip\". Leave out when the chat is about one trip already." }, file: { type: "string", description: "The file's name, as details lists it." } }, required: ["file"] },
  async run(args, { ctx }) {
    const found = readTrip(findTrip(args.trip, ctx))!, file = docName(args.file);
    // Only files the trip's bookings name: the docs folder on this computer is shared by every trip that isn't synced.
    if (!file || !(Array.isArray(found.trip.bookings) ? found.trip.bookings : []).some((b: any) => Array.isArray(b?.docs) && b.docs.includes(file))) throw new Error("That file isn't kept with this trip. The names are in details with part=bookings.");
    const data = await findDoc(found.clean, file);
    if (!data) throw new Error("That file isn't in this trip's docs folder (anymore).");
    return { text: `The file "${file}" kept with "${found.clean}" (answer from it; don't paste it):\n\n${docText(file, data).slice(0, 14_000)}` };
  },
};

// ---- Money ----

type Money = Awaited<ReturnType<typeof summary>>;
const cash = (n: number, cur: string) => { try { return new Intl.NumberFormat("en-GB", { style: "currency", currency: cur, maximumFractionDigits: Math.abs(n) >= 1000 ? 0 : 2 }).format(n); } catch { return `${n} ${cur}`; } };

function moneyCard(m: Money): Card {
  const over = m.plan && m.plan.budget > 0 && m.plan.total > m.plan.budget, who = Object.keys(m.balances);
  return {
    kicker: "Money", title: m.name, text: [m.start ? `${day(m.start)} – ${day(m.end)}` : "", `${m.travelers} traveler${m.travelers === 1 ? "" : "s"}${m.people.length ? `: ${m.people.join(", ")}` : ""}`, `in ${m.currency}`].filter(Boolean).join(" · "),
    stats: [
      { label: "Plan's estimate", value: m.plan ? cash(m.plan.total, m.currency) : "no plan yet", ...(m.plan && m.plan.budget > 0 ? { note: `${cash(Math.abs(m.plan.total - m.plan.budget), m.currency)} ${over ? "over" : "under"} the budget of ${cash(m.plan.budget, m.currency)}`, ...(over ? { tone: "warn" as const } : {}) } : {}) },
      { label: "Really spent", value: cash(m.spent.total, m.currency), note: m.spent.count ? `${m.spent.count} expense${m.spent.count === 1 ? "" : "s"}${m.spent.unrated ? `, ${m.spent.unrated} more without a rate` : ""}` : "nothing entered yet" },
      { label: "To settle up", value: m.settle.length ? m.settle.map((p) => `${p.from} → ${p.to} ${cash(p.amount, m.currency)}`).join(", ") : who.length ? "all even" : "no names yet", ...(who.length ? { note: who.map((n) => `${n}: share ${cash(m.spent.share[n] || 0, m.currency)}`).join(" · ") } : m.travelers > 1 ? { note: "Name the travelers in the planner to see who owes whom." } : {}) },
    ],
    bars: m.spent.byKind.map((k) => ({ label: k.label, value: k.amount, text: cash(k.amount, m.currency) })),
    rows: m.expenses.map((e) => ({ title: e.what, right: cash(e.amount, e.currency), lines: [[day(e.date), e.paidBy ? `paid by ${e.paidBy}` : "", e.split?.length ? `for ${e.split.join(", ")}` : "", e.kind === "settle" ? "paying back" : "", e.currency !== m.currency && e.inTrip != null ? `= ${cash(e.inTrip, m.currency)}` : ""].filter(Boolean).join(" · ")] })),
    rowsShown: 6,
    actions: [...(m.expenses.length ? [{ do: "download" as const, path: `/api/saves/${encodeURIComponent(m.name)}/expenses.csv`, label: "Expenses as CSV" }] : []), { do: "open", target: { save: m.name }, label: "Open the trip" }],
  };
}
function moneyText(m: Money) {
  const who = Object.keys(m.balances), amount = (n: number) => `${n} ${m.currency}`;
  return [
    `Money of the trip "${m.name}" (${m.start || "no dates"}${m.end ? ` to ${m.end}` : ""}; ${m.travelers} traveler${m.travelers === 1 ? "" : "s"}${m.people.length ? `: ${m.people.join(", ")}` : ""}), in ${m.currency}. It is shown to the user as a card with every number below, so answer what they asked in a sentence or two and don't repeat the table.`,
    m.plan ? `The plan estimates ${amount(m.plan.total)} for ${m.plan.days.length} days${m.plan.budget ? `, against a budget of ${amount(m.plan.budget)} (${amount(m.plan.budgetPerDay)} a day for everyone)` : ""}.` : "There is no day-by-day plan yet, so no estimate.",
    m.spent.count ? `Really spent so far: ${amount(m.spent.total)} in ${m.spent.count} expenses (${m.spent.byKind.map((k) => `${k.label} ${k.amount}`).join(", ")}).${m.spent.unrated ? ` ${m.spent.unrated} more couldn't be converted.` : ""}` : "No expenses have been entered yet.",
    Object.keys(m.spent.share).length ? `Each one's share: ${Object.entries(m.spent.share).map(([n, v]) => `${n} ${v}`).join(", ")}.` : "",
    who.length ? `Balances (above 0: gets money back): ${who.map((n) => `${n} ${m.balances[n]}`).join(", ")}. ${m.settle.length ? `To settle up: ${m.settle.map((p) => `${p.from} pays ${p.to} ${p.amount}`).join("; ")}.` : "Nobody owes anybody."}` : "",
    m.expenses.length ? `Expenses, newest first (id | date | what | amount | paid by | kind):\n${m.expenses.slice(0, 60).map((e) => `${e.id} | ${e.date} | ${e.what} | ${e.amount} ${e.currency} | ${e.paidBy || "-"} | ${e.kind || "-"}`).join("\n")}${m.expenses.length > 60 ? `\n(and ${m.expenses.length - 60} older ones)` : ""}` : "",
  ].filter(Boolean).join("\n");
}
const moneyOf = (name: string) => { const f = readTrip(name)!; return summary(f.clean, f.trip); };

const moneyTool: Tool = {
  name: "money", label: "Looking at the trip's money", saying: "Looking at the money.",
  description: "A saved trip's finances: the plan's estimated cost against the budget, what was really spent (by kind), each traveler's share, who owes whom, and every expense with its id. Shown to the user as a card. Use it for any question about a trip's costs, spending, budget or debts (never work such numbers out yourself), and before changing an expense (to get its id).",
  parameters: { type: "object", properties: { trip: { type: "string", description: "The trip's name or part of its name or towns, or \"the other trip\", \"the one before\", \"my Japan trip\". Leave out when the chat is about one trip already." } } },
  async run(args, { ctx }) { const m = await moneyOf(findTrip(args.trip, ctx)); return { card: moneyCard(m), text: moneyText(m) }; },
};

const KINDS = ["food", "sights", "transport", "stay", "shopping", "other"];
/** Expense changes offered, by the code a spoken yes applies them with. */
const offers = new Map<string, { chat: string; at: number; args: Record<string, unknown> }>();
const changeTool: Tool = {
  name: "change_expense", label: "Preparing a change", saying: "Getting that change ready.",
  description: "Adds, changes or removes one expense of a saved trip. The change is first OFFERED: the user sees it as a card and it happens when they press Apply, or when they say yes (by voice or in words) and you call this again with the code it gave as confirm. To change or remove an expense, first get its id with money. Use one call per expense.",
  parameters: {
    type: "object",
    properties: {
      trip: { type: "string", description: "The trip's name or part of its name or towns, or \"the other trip\", \"the one before\", \"my Japan trip\". Leave out when the chat is about one trip already." },
      action: { type: "string", enum: ["add", "update", "remove"] },
      expense_id: { type: "string", description: "For update and remove: the expense's id from money." },
      what: { type: "string", description: "What it was, e.g. \"Dinner at Ichiran\"." },
      amount: { type: "number", description: "As paid, in `currency`." },
      currency: { type: "string", description: "Three letters, e.g. EUR or JPY. Default: the trip's currency." },
      date: { type: "string", description: "YYYY-MM-DD. Default for a new one: today." },
      paid_by: { type: "string", description: "Who paid, by the traveler's name as the trip has it." },
      kind: { type: "string", enum: KINDS },
      for: { type: "array", items: { type: "string" }, description: "Who it was for, by name. Leave out for everyone." },
      confirm: { type: "string", description: "Only the code the offer gave, after the user said yes in their own next message: applies it." },
    },
    required: ["action"],
  },
  async run(args, run) {
    const { ctx } = run;
    // Said yes to an offer (no hands on the card): applied as its Apply button would.
    const code = text(args.confirm, 20), offer = code ? offers.get(code) : undefined;
    if (offer && offer.chat === text(ctx.chat, 80) && Date.now() - offer.at > 4000 && Date.now() - offer.at < 30 * 60_000) { offers.delete(code); return applyTool.run(offer.args, run); }
    const name = findTrip(args.trip, ctx), m = await moneyOf(name), action = text(args.action), id = text(args.expense_id, 60), was = m.expenses.find((e) => e.id === id);
    if (!["add", "update", "remove"].includes(action)) throw new Error('action is "add", "update" or "remove".');
    if (action !== "add" && !was) throw new Error(`There is no expense with the id "${id}" in "${name}". Get the ids with money.`);
    const person = (v: unknown) => { const n = text(v, 30); if (!n) return undefined; const hit = m.people.find((p) => p.toLowerCase() === n.toLowerCase()); if (!hit) throw new Error(`"${n}" isn't one of the trip's travelers (${m.people.join(", ") || "they have no names yet: add them in the Trip planner"}).`); return hit; };
    const fields: Record<string, unknown> = {};
    if (text(args.what, 120)) fields.what = text(args.what, 120);
    if (Number(args.amount) > 0) fields.amount = Number(args.amount);
    if (/^[A-Za-z]{3}$/.test(text(args.currency))) fields.currency = text(args.currency).toUpperCase();
    if (/^\d{4}-\d{2}-\d{2}$/.test(text(args.date))) fields.date = text(args.date);
    if (text(args.paid_by)) fields.paidBy = person(args.paid_by);
    if (KINDS.includes(text(args.kind))) fields.kind = text(args.kind);
    if (Array.isArray(args.for) && args.for.length) fields.split = args.for.map(person).filter(Boolean);
    const line = (e: Record<string, unknown>) => `${e.what} · ${e.amount} ${e.currency} · ${e.date}${e.paidBy ? ` · paid by ${e.paidBy}` : ""}${Array.isArray(e.split) && e.split.length ? ` · for ${e.split.join(", ")}` : ""}`;
    let title: string, lines: string[];
    if (action === "add") {
      const e: Record<string, unknown> = { currency: m.currency, date: iso(new Date()), kind: "other", ...(m.people.length === 1 ? { paidBy: m.people[0] } : {}), ...fields };
      if (!e.what || !(Number(e.amount) > 0)) throw new Error("A new expense needs what it was and an amount.");
      Object.assign(fields, e);
      title = `Add an expense to "${name}"`; lines = [line(e)];
    } else if (action === "update") {
      if (!Object.keys(fields).length) throw new Error("Say what should change (what, amount, currency, date, paid_by, kind or for).");
      title = `Change an expense in "${name}"`; lines = [`Now: ${line(was as never)}`, `After: ${line({ ...was, ...fields })}`];
    } else { title = `Remove an expense from "${name}"`; lines = [line(was as never)]; }
    const op = { op: action, ...(action === "add" ? {} : { id }), ...(action === "remove" ? {} : { expense: fields }) };
    const fresh = Math.random().toString(36).slice(2, 8);
    offers.set(fresh, { chat: text(ctx.chat, 80), at: Date.now(), args: { trip: name, op, title, lines } });
    return {
      card: { kicker: "Change", title, rows: lines.map((l) => ({ title: l })), note: "Nothing has changed yet.",
        actions: [{ do: "call", tool: "dismiss_change", args: { title, lines }, label: "Not now" }, { do: "call", tool: "apply_expense", args: { trip: name, op, title, lines }, label: "Apply", primary: true }] },
      text: `Offered to the user as a card: ${title}: ${lines.join(" → ")}. Nothing has changed yet; it happens when they press Apply on the card, or when they say yes: then call trip_change_expense again with confirm: "${fresh}" (only after their own yes). Ask them in one short sentence.`,
    };
  },
};
const settled = (args: Record<string, unknown>, status: Chip): Card => ({ kicker: "Change", title: text(args.title, 200) || "Change", rows: (Array.isArray(args.lines) ? args.lines : []).map((l) => ({ title: text(l, 300) })), status });
const applyTool: Tool = {
  name: "apply_expense", label: "Applying the change", hidden: true, description: "Applies a change to an expense that was offered in the chat (the Apply button on its card).", parameters: { type: "object", properties: {} },
  async run(args) {
    const name = cleanName(text(args.trip, 120));
    // Saved through the planner's own route, so it's written the way the page saves and an open window takes it.
    const r = await own<{ money: Money }>(`/api/saves/${encodeURIComponent(name)}/expenses`, { method: "POST", body: JSON.stringify(args.op || {}) });
    return { card: settled(args, { text: "Applied", tone: "ok" }), text: `Applied: ${text(args.title, 200)}. The trip "${name}" now has ${r.money.spent.count} expenses, ${r.money.spent.total} ${r.money.currency} spent in all.` };
  },
};
const dismissTool: Tool = {
  name: "dismiss_change", label: "Leaving it", hidden: true, description: "Turns down a change offered in the chat (the Not now button on its card).", parameters: { type: "object", properties: {} },
  async run(args) { return { card: settled(args, { text: "Not applied" }), text: `The user turned the change down (${text(args.title, 200)}): nothing was changed.` }; },
};

/** Where files saved by voice go: the Downloads folder of this computer (where a download would land), else the
 *  planner's own data folder. */
export function exportDir() {
  const downloads = path.join(os.homedir(), "Downloads");
  try { if (fs.statSync(downloads).isDirectory()) return downloads; } catch { /* none */ }
  const own = path.join(ROOT, "exports");
  fs.mkdirSync(own, { recursive: true });
  return own;
}
/** A file name that isn't taken in `dir` yet ("Alps expenses.csv", "Alps expenses (2).csv"). */
const freeName = (dir: string, base: string, ext: string) => { let n = 1, f = `${base}${ext}`; while (fs.existsSync(path.join(dir, f))) f = `${base} (${++n})${ext}`; return f; };

/** The files only the page builds (from what its window has: the itinerary as drawn, the routes on its map). */
const PAGE_FILES: Record<string, { title: string; line: string; ext: string; type: string }> = {
  phone: { title: "Phone file", line: "The whole plan in one file that works offline on a phone", ext: ".html", type: "phone" },
  kml: { title: "Map file (KML)", line: "For Google My Maps, Google Earth and Organic Maps", ext: ".kml", type: "kml" },
  gpx: { title: "Map file (GPX)", line: "For Garmin, OsmAnd, Komoot and Organic Maps", ext: ".gpx", type: "gpx" },
};
const exportTool: Tool = {
  name: "export", label: "Getting the files ready", saying: "Getting the files ready.",
  description: "A saved trip's files: its expenses as a spreadsheet (CSV), its days as a calendar file (for Google, Apple or Outlook calendars), the whole trip as a trip file another Trip planner can import, and, made by the planner's page while it's open, the phone file (the whole plan in one file that works offline) and the map files (KML, GPX). Shown as a card with download buttons. When the user can't click (by voice, or they ask to save them), set save: the files are saved straight into the Downloads folder of this computer and the answer says where (the phone and map files are always saved, as there's no button for them). The printout can't be made without a click: it goes through the browser's print dialog (offer the phone file instead, which prints cleanly).",
  parameters: { type: "object", properties: { trip: { type: "string", description: "The trip's name or part of it, or \"the other trip\", \"the one before\", \"my Japan trip\". Leave out when the chat is about one trip already." }, save: { type: "boolean", description: "true: save the files into the Downloads folder now (by voice, or when they ask to save them)." }, files: { type: "array", items: { type: "string", enum: ["expenses", "calendar", "trip", "phone", "kml", "gpx", "printout"] }, description: "Which files; leave out for expenses, calendar and trip file (the phone and map files only when asked for)." } } },
  async run(args, { ctx }) {
    const name = findTrip(args.trip, ctx), m = await moneyOf(name), at = encodeURIComponent(name), days = readTrip(name)?.trip?.itinerary?.days?.length || 0;
    const asked = Array.isArray(args.files) ? args.files.map((f) => text(f, 20)) : [];
    const want = (f: string) => !asked.length || asked.includes(f);
    if (asked.length === 1 && asked[0] === "printout") return { text: "The printout can't be made without a click: the planner makes it through the browser's print dialog (Export → Print / PDF in the itinerary), which needs someone at the screen. Offer the phone file instead (trip_export with files [\"phone\"]): it's the whole plan in one file, and prints cleanly from a browser." };
    const files = [
      ...(m.expenses.length && want("expenses") ? [{ title: "Expenses (CSV)", line: `${m.expenses.length} expenses, for Excel or Sheets`, path: `/api/saves/${at}/expenses.csv`, base: `${name} expenses`, ext: ".csv" }] : []),
      ...(days && want("calendar") ? [{ title: "Calendar (.ics)", line: `${days} days with their stops, for any calendar`, path: `/api/portal/calendar?trip=${at}`, base: `${name} calendar`, ext: ".ics" }] : []),
      ...(want("trip") ? [{ title: "Trip file", line: "The whole trip, to import into another Trip planner", path: `/api/portal/trip-file?trip=${at}`, base: name, ext: ".trip.json" }] : []),
    ];
    const fromPage = asked.filter((f) => PAGE_FILES[f]);
    if (!files.length && !fromPage.length) throw new Error(`"${name}" has none of those files yet (no expenses${days ? "" : ", no planned days"}).`);
    const saved: { title: string; file: string }[] = [], dir = () => exportDir(), notMade: string[] = [];
    if (fromPage.length) {
      if (!days) throw new Error(`"${name}" has no planned days, so there's no phone or map file to make. Nothing was saved.`);
      if (!ctx.view) notMade.push(`${fromPage.map((f) => PAGE_FILES[f].title).join(" and ")}: made by the planner's page, which isn't open in this window (show the trip with trip_show, then ask again)`);
      else {
        // The page makes them from the trip in front: this one, brought there first.
        if (front()?.saveName !== name) await pickTrip(name, text(ctx.chat, 80));
        for (const f of fromPage) {
          try {
            const got = await pageFile(PAGE_FILES[f].type, name);
            const file = freeName(dir(), name.replace(/[<>:"/\\|?*]+/g, "_") + (f === "phone" ? " phone" : ""), PAGE_FILES[f].ext);
            fs.writeFileSync(path.join(dir(), file), got.body);
            saved.push({ title: PAGE_FILES[f].title, file });
          } catch (e) { notMade.push(`${PAGE_FILES[f].title}: ${errMsg(e)}`); }
        }
      }
    }
    if (args.save === true || (fromPage.length && !files.length)) {
      for (const f of args.save === true ? files : []) {
        const res = await fetch(`http://127.0.0.1:${PORT}${f.path}`, { signal: AbortSignal.timeout(20000) });
        if (!res.ok) throw new Error(`The ${f.title} couldn't be made (${res.status}).`);
        const file = freeName(dir(), f.base.replace(/[<>:"/\\|?*]+/g, "_"), f.ext);
        fs.writeFileSync(path.join(dir(), file), Buffer.from(await res.arrayBuffer()));
        saved.push({ title: f.title, file });
      }
      return {
        card: { kicker: "Files", title: name, rows: saved.map(({ title, file }) => ({ title, lines: [`Saved as ${file}`], chips: [{ text: "saved", tone: "ok" as const }] })), ...(notMade.length ? { text: `Not made: ${notMade.join("; ")}` } : {}), note: `In ${dir()}`, actions: [{ do: "open", target: { save: name }, label: "Open the trip" }] },
        text: [saved.length ? `Saved into ${dir()} on this computer: ${saved.map((x) => x.file).join(", ")}.` : "Nothing was saved.", notMade.length ? `Not made: ${notMade.join("; ")}.` : "", "Say so in a sentence (the folder by its name, e.g. \"your Downloads folder\")."].filter(Boolean).join(" "),
      };
    }
    return {
      card: { kicker: "Files", title: name, rows: files.map((f) => ({ title: f.title, lines: [f.line], actions: [{ do: "download" as const, path: f.path, label: "Download" }] })), actions: [{ do: "open", target: { save: name }, label: "Open the trip" }] },
      text: `Download buttons for "${name}" are shown to the user as a card (${files.map((f) => f.title).join(", ")}). Say so in one sentence, and that by voice you can save them into their Downloads folder instead (trip_export with save).${saved.length ? ` Saved into ${dir()} already: ${saved.map((x) => x.file).join(", ")}.` : ""}${notMade.length ? ` Not made: ${notMade.join("; ")}.` : ""}`,
    };
  },
};

// (The route as a card is plan_route's own way where there's no page; a change to such a card's route goes through it.)
const LIVE = liveTools({ modelId, routeCard: (args, run) => planTool.run(args, run) });
const callTool = (name: string, args: Record<string, unknown>, run: Run) => TOOLS.find((t) => t.name === name)!.run(args, run);
export const TOOLS: Tool[] = [...LIVE, ...moreTools({ modelId }), ...voiceTools({ call: callTool }), acceptTool, listTool, fetchTool, detailsTool, documentTool, moneyTool, changeTool, applyTool, dismissTool, exportTool];

/** How this copy was started, so a portal can offer to start the planner when it isn't running: the command and its
 *  folder. Not with hot reload (npm run dev), nor with a port or data folder of its own, which a plain command wouldn't
 *  carry. Never told to a phone. */
function launch(): { cwd: string; command: string } | undefined {
  if (process.env.TRIP_PLANNER_DATA || PORT !== (PACKAGED ? 47615 : 5173)) return undefined;
  if (PACKAGED) return { cwd: path.dirname(process.execPath), command: `"${process.execPath}" --no-window` };
  const entry = path.resolve(process.argv[1] || "");
  return /[\\/]dist[\\/]server[\\/]main\.js$/.test(entry) ? { cwd: process.cwd(), command: `"${process.execPath}" "${entry}"` } : undefined;
}

const MANIFEST = {
  protocol: 1, id: "trip", name: "Trip planner", version: VERSION, icon: "map", page: "/", restart: true,
  description: "Plans trips day by day on a map: routes, stays, costs and bookings.",
  guide: "For anything about travel. Everything works on the trip in front (the one open in the planner) unless another is named, and changes are made in the planner at once, never offered as cards: trip_show shows a place in the planner (the trips, a trip, a day, the map, a stop); trip_new_trip starts a trip (it needs a name; offer briefly to set it up: travelers and names, budget and currency, pace, interests); trip_settings reads or changes the trip's settings (budget, currency, travelers and their names, pace, fitness, when days start, breakfast, getting around, sights or hidden gems, meals, interests, notes, the planning model, the checks, the car, its name); trip_plan_route plans its route (it needs the days or dates, start, end or loop, travelers, transport and what kind of trip: it says what to ask; never assume them); trip_edit_trip changes stops, nights, dates, travelers or transport, all the user said in one call; trip_change_route re-plans for a change in words; the days are planned here too, with the planner's own day planner: trip_plan_day plans a day exactly as the user describes it (their stops, order, meals and transport kept; names heard aloud matched to real places), trip_plan_days plans the days still empty and leaves planned ones alone, trip_change_day changes a planned day by an instruction that needs judgement, and trip_edit_day makes small exact changes at once (a stop added at a time or where it fits best, taken out, moved, swapped, longer, another place or way, a later start, a cost); trip_bookings lists, adds, changes and removes bookings (hotels, rides, tickets, with times, prices and confirmation numbers) and ticks what's booked in Book ahead (removing asks first); trip_places adds, marks (must-see, skip) and removes the places they want to see, which day and route planning take in; trip_undo takes changes back; trip_about answers about the drives, nights, a stop, what a day holds (with times) or the cost in a sentence; trip_delete_trip and replacing a day's plan ask first. \"This day\" and \"that stop\" may be left out: the day shown in the planner and the place talked about last are used. trip_list_trips lists their saved trips and lets them open one. trip_details reads one trip to answer questions about it (stays, a day's plan, bookings, what to book ahead, notes); trip_read_document reads a booking confirmation kept with it. trip_money answers anything about a trip's costs, spending, budget and who owes whom. trip_change_expense offers to add, change or remove an expense (applied on Apply, or on the user's spoken yes). trip_export offers a trip's files (expenses, calendar, trip file) to download, or by voice saves them into the Downloads folder (save). A route shown as a card (no planner open) is taken on the user's spoken yes with trip_accept_route. By voice alone: trip_show also opens and closes the page's windows (bookings, book_ahead, packing, ideas, places, costs, journal, photos, preview, review, events, balance, reasoning, key, changes, route_planner, chat, recover; close); trip_packing reads, adds, ticks and says what's left to pack; trip_ideas reads, notes, removes and puts an idea on a day; trip_journal reads and writes what they really did each day; trip_photos lists the photos of a day or place and places one; trip_travel_time answers every \"how long / how far from A to B\" with a real lookup (never answer those from memory); trip_models lists the models that can plan (trip_settings sets one); trip_about with question=day also says what the opening-hours checks find. Days planned or changed by the chat are checked like the page's own plans and fixed once; the result says what was checked and changed. A trip may be named by a reference (\"the other trip\", \"the one before\", \"my Japan trip\"): when that could be more than one, ask with the names the tool gives. trip_export also saves the phone file and map files (made by the open page); the printout needs a click.",
  examples: ["Plan a 7-day road trip through the Alps from Munich: lakes and old towns, not too much driving.", "Which trips do I have saved, and what's the next one?"],
  wants: ["models", "gmail", "drive", "cloud"],
  tools: TOOLS.map(({ name, label, saying, description, parameters, hidden }) => ({ name, label, description, parameters, ...(saying ? { saying } : {}), ...(hidden ? { hidden: true } : {}) })),
};

export async function handlePortalApp(req: Req, res: Res, pathname: string, query: URLSearchParams) {
  if (req.method === "GET" && pathname === "/api/portal/manifest") return sendJson(res, 200, (req as Req & { lan?: boolean }).lan ? MANIFEST : { ...MANIFEST, launch: launch() });

  // The portal's Restart button (restart.ts). Only for a portal that was recognised (it answered with this app's
  // token): another page on this computer can't restart the planner.
  if (req.method === "POST" && pathname === "/api/portal/restart") {
    if (!portal()) return sendJson(res, 403, { error: "Only the portal the planner is added to can restart it." });
    try { return sendJson(res, 200, { ok: true, ...(await restart()) }); } catch (e) { return sendJson(res, 409, { error: errMsg(e) }); }
  }

  // The page inside the portal asks this every moment: whether the open trip was changed by the chat since it last
  // looked (so it takes that copy at once, and says what changed with an Undo; see web/src/core/portal-live.ts).
  if (req.method === "GET" && pathname === "/api/portal/live") return sendJson(res, 200, { at: readCurrent().at, chat: lastByChat, jobs: pageJobs() });
  // What the page made when asked (the phone file, a map file: portal-voice.ts pageFile), and the photos it has read.
  if (req.method === "POST" && pathname === "/api/portal/page-file") {
    const body = await readJson(req);
    return sendJson(res, pageFileDone(text(body?.id, 40), { name: text(body?.name, 160), body: typeof body?.body === "string" ? body.body : undefined, error: text(body?.error, 300) || undefined }) ? 200 : 404, {});
  }
  if (req.method === "POST" && pathname === "/api/portal/photos") {
    const body = await readJson(req);
    if (text(body?.trip, 120)) photosReported(text(body.trip, 120), body.photos);
    return sendJson(res, 200, {});
  }
  if (req.method === "POST" && pathname === "/api/portal/undo") {
    const body = await readJson(req);
    try { const r = await undo(1, text(body?.id, 40)); return sendJson(res, 200, { undone: r.undone }); } catch (e) { return sendJson(res, 409, { error: errMsg(e) }); }
  }

  const imp = pathname.match(/^\/api\/portal\/import\/([\w-]+)$/);
  if (imp && req.method === "GET") {
    const hit = imports.get(imp[1]);
    imports.delete(imp[1]);
    return sendJson(res, hit ? 200 : 404, hit ? { file: hit.file, body: hit.body } : { error: "Already imported." });
  }

  // A saved trip's days as a calendar file, as the page's own calendar button makes it (web/src/export/ics.ts).
  if (req.method === "GET" && pathname === "/api/portal/calendar") {
    const found = readTrip(cleanName(query.get("trip")));
    if (!found?.trip?.itinerary?.days?.length) return sendJson(res, 404, { error: "That trip has no planned days." });
    res.writeHead(200, { "Content-Type": "text/calendar; charset=utf-8", "Content-Disposition": `attachment; filename="${found.clean.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "")}.ics"; filename*=UTF-8''${encodeURIComponent(`${found.clean}.ics`)}` });
    return res.end(itineraryIcs(found.trip.itinerary));
  }

  // A saved trip as a trip file, without what's only this computer's (its sync, its chat, the prompt it was planned with).
  if (req.method === "GET" && pathname === "/api/portal/trip-file") {
    const clean = cleanName(query.get("trip"));
    let trip: any;
    try { trip = JSON.parse(fs.readFileSync(path.join(SAVES_DIR, `${clean}.json`), "utf8")); } catch { return sendJson(res, 404, { error: "No such trip." }); }
    const { sync: _sync, chat: _chat, chatSummary: _s, chatSummarized: _n, saveName: _name, edits: _e, log: _l, meta, ...rest } = trip;
    const lean = meta ? (({ prompt: _p, thinking: _t, ...m }) => m)(meta) : null;
    res.writeHead(200, { "Content-Type": "application/json", "Content-Disposition": `attachment; filename="${clean.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "")}.trip.json"; filename*=UTF-8''${encodeURIComponent(`${clean}.trip.json`)}` });
    return res.end(JSON.stringify({ format: "trip-planner-trip", version: VERSION, exportedAt: new Date().toISOString(), trip: { ...rest, meta: lean }, lists: [] }, null, 1));
  }

  const call = pathname.match(/^\/api\/portal\/tools\/([a-z_]+)$/);
  if (call && req.method === "POST") {
    const tool = TOOLS.find((t) => t.name === call[1]);
    if (!tool) return sendJson(res, 404, { error: `There is no tool called ${call[1]}.` });
    const body = await readJson(req), args = body?.args && typeof body.args === "object" ? body.args : {}, ctx: Context = body?.context && typeof body.context === "object" ? body.context : {};
    const cancel = new AbortController();
    let finished = false;
    res.on("close", () => { if (!finished) cancel.abort(new Error("Cancelled")); });
    if (!tool.slow) {
      try { sendJson(res, 200, await tool.run(args, { ctx, status: () => {}, signal: cancel.signal })); } catch (e) { sendJson(res, 400, { error: errMsg(e) }); }
      finished = true;
      return;
    }
    // A slow one says how it's getting on, a line at a time, then its result.
    res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache" });
    const send = (line: object) => { try { res.write(`${JSON.stringify(line)}\n`); } catch { /* the portal went away */ } };
    try { send({ type: "result", ...(await tool.run(args, { ctx, status: (t) => send({ type: "status", text: t }), signal: cancel.signal })) }); }
    catch (e) { send({ type: "error", error: errMsg(e) }); }
    finished = true;
    return res.end();
  }
  sendJson(res, 404, { error: "Not found" });
}
