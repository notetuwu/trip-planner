// The planner's tools for a portal's chat that works on the trip in front (portal-trip.ts) while the planner's page is
// on screen: showing a place in it, starting a trip, planning its route, changing it, undoing, and answering from it.
// Each change is made at once, shown in the page as it's written, said plainly in the answer, and can be undone; what
// can't be taken back (deleting a trip, replacing days already planned) is asked first and waits for the user's next
// message. Where no planner page is there to show it (context.view is empty), a route is offered as a card as before.
import { PORT, SAVES_DIR, addDays, cleanName } from "./config";
import type { Context, Result, Run, Tool } from "./portal-app";
import { portal } from "./portal";
import {
  type RouteAsk, type Trip, blankTrip, bestSpot, commit, dayName, draft, draftIntoTrip, findSave, findStay, firstDate, front, hoursText, lastDate,
  legText, legsOf, norm, overnight, pickTrip, plannedDays, plural, readSave, routeIntoTrip, routeLine, savedNames, settle, totalNights, town, undo, undoable, where,
} from "./portal-trip";
import { summary } from "./routes/money";
import { type RoutePlan, planRoute } from "./trip/route-plan";
import { keepRescue } from "./util/versions";

const text = (v: unknown, max = 600) => (typeof v === "string" ? v.trim().slice(0, max) : typeof v === "number" ? String(v) : "");
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const MODES = ["car", "train", "bus", "bike", "ferry", "flight"];
const NUMBER = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const say = (n: number) => NUMBER[n] || String(n);
const nightsSaid = (n: number) => `${say(n)} night${n === 1 ? "" : "s"}`;

/** What the portal said its page in this window shows (null: no planner page there to show anything on). */
const onPage = (ctx: Context) => !!ctx.view;
/** An id from what's on screen ("stop:Lindau", "trip:Alps", "day:3") or what was said. */
const bare = (v: unknown) => text(v, 120).replace(/^(stop|trip|day):/i, "").trim();

/** Changes that can't be taken back wait for the user's own yes: the first call answers with a question and a code, and
 *  only a later call with that code (from the same chat, after the user had time to answer) goes ahead. */
const asked = new Map<string, { chat: string; what: string; at: number }>();
function confirmFirst(ctx: Context, what: string, code: unknown, question: string): string | null {
  const c = text(code, 20), hit = c ? asked.get(c) : undefined;
  if (hit && hit.what === what && hit.chat === text(ctx.chat, 80) && Date.now() - hit.at > 4000 && Date.now() - hit.at < 30 * 60_000) { asked.delete(c); return null; }
  const fresh = Math.random().toString(36).slice(2, 8);
  asked.set(fresh, { chat: text(ctx.chat, 80), what, at: Date.now() });
  return `Nothing has changed yet. Ask the user: "${question}" Wait for their answer in their own next message. Only if they say yes, call this tool again with the same arguments and confirm: "${fresh}". If they say no, leave it.`;
}

/** The trip in front in a line: "Alps: 14 days, 3 Apr – 16 Apr, 2 travelers, Zurich → Lindau (2 nights) → …". */
function tripLine(t: Trip) {
  const n = totalNights(t), a = firstDate(t), b = lastDate(t);
  return `"${t.saveName || "the unsaved trip"}": ${overnight(t).length ? `${plural(n + 1, "day")} (${plural(n, "night")}), ${a ? `${dayName(a)} – ${dayName(b)}, ` : ""}${plural(Number(t.travelers) || 1, "traveler")}; ${routeLine(t)}` : "no stops yet"}`;
}

/** Where the page should go: the trip, and what in it. */
const target = (t: Trip | null, more: Record<string, unknown> = {}) => ({ live: 1, ...(t?.saveName ? { trip: t.saveName } : {}), ...more });

/** Tells the portal what the planner is busy with (the ring by its name, the island), from the server. */
function activity(body: Record<string, unknown>) {
  const p = portal();
  if (!p) return;
  fetch(`${p.url}/api/share/activity`, { method: "POST", headers: { Authorization: `Bearer ${p.token}`, "Content-Type": "application/json" }, body: JSON.stringify({ id: "chat", ...body }), signal: AbortSignal.timeout(4000) }).catch(() => {});
}

/** The drives of the trip in words, for an answer: the longest, and the total. */
async function drivesText(t: Trip, ms = 15000) {
  const legs = await legsOf(t, ms), timed = legs.filter((l) => l.hours != null);
  if (!timed.length) return { legs, text: "" };
  const long = timed.reduce((a, b) => (b.hours! > a.hours! ? b : a)), all = timed.reduce((n, l) => n + l.hours!, 0);
  return { legs, text: `Longest travel day: ${legText(long)}. All travel days together: about ${hoursText(all)}${timed.length < legs.length ? ` (${legs.length - timed.length} not timed)` : ""}.` };
}

/** "two nights in Lindau, three in Salzburg and one in Vaduz". */
function staysSaid(t: Trip) {
  const parts = overnight(t).map((s, k) => `${k ? say(Number(s.nights)) : nightsSaid(Number(s.nights))} in ${town(s.city)}`);
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0] || "";
}

export interface Helpers {
  /** The planner's own id for the chat's model (portal-app.ts). */
  modelId: (m: Context["model"]) => string;
  /** The route as a card with Accept, as before: where there's no planner page to show it on. */
  routeCard: (args: Record<string, unknown>, run: Run) => Promise<Result>;
}

export function liveTools(h: Helpers): Tool[] {
  // ---- Showing a place ----
  const show: Tool = {
    name: "show", label: "Showing it in the planner", saying: "Showing it.",
    description: "Shows a place in the Trip planner's page: the list of trips, a trip, its itinerary (the days), the map, one day, or one stop. Use it for \"open my Japan trip\", \"show me day 3\", \"show Salzburg on the map\", \"go to my trips\". A trip named becomes the trip in front, which the other tools work on.",
    parameters: {
      type: "object",
      properties: {
        place: { type: "string", enum: ["trips", "trip", "itinerary", "map", "day", "stop"], description: "trips: the list of saved trips. trip: the trip's stops and settings. itinerary: its days. map: the map. day: one day (give day). stop: one stop on the map (give stop)." },
        trip: { type: "string", description: "Which trip, by name (or an id like trip:Alps from what's on screen). Leave out for the trip in front." },
        day: { type: "integer", description: "For place=day: the day's number, 1 is the first." },
        stop: { type: "string", description: "For place=stop: the stop's name, or its number in the route, or an id like stop:Lindau." },
      },
      required: ["place"],
    },
    async run(args, { ctx }) {
      const place = text(args.place, 20) || "trip";
      if (place === "trips") return { text: `Showing the list of trips in the planner (${plural(savedNames().length, "trip")}).`, open: { live: 1, view: "trips" } };
      const t = await pickTrip(bare(args.trip), ctx.chat);
      if (place === "day") {
        const days = Array.isArray(t.itinerary?.days) ? t.itinerary.days : [], n = Math.round(Number(bare(args.day)));
        if (!days.length) throw new Error(`"${t.saveName}" has no days yet: plan its route first (trip_plan_route).`);
        const d = days[n - 1];
        if (!d) throw new Error(`"${t.saveName}" has ${plural(days.length, "day")}; there is no day ${n}.`);
        return { text: `Showing day ${n} (${dayName(d.date)}, ${town(d.city)}${d.title ? `: ${d.title}` : ""}) in the planner, on the map and in the itinerary.`, open: target(t, { view: "day", day: n }) };
      }
      if (place === "stop") {
        const i = findStay(t, bare(args.stop)), s = t.stays[i];
        return { text: `Showing ${town(s.city)} on the map${Number(s.nights) ? ` (${nightsSaid(Number(s.nights))}${s.start ? ` from ${dayName(s.start)}` : ""})` : ""}.`, open: target(t, { view: "stop", stop: town(s.city) }) };
      }
      return { text: `Showing ${place === "trip" ? "the trip" : place === "map" ? "the map of the trip" : "the days of the trip"} in the planner: ${tripLine(t)}.`, open: target(t, { view: place }) };
    },
  };

  // ---- A new trip ----
  const newTrip: Tool = {
    name: "new_trip", label: "Starting a new trip", saying: "Starting a new trip.",
    description: "Creates a new, empty trip in the Trip planner and shows it there; it becomes the trip in front. Needs only its name: if the user didn't say one, call it without a name and it tells you what to ask. Its route is planned afterwards with trip_plan_route.",
    parameters: { type: "object", properties: { name: { type: "string", description: "The trip's name as the user said it, e.g. \"Alps in May\". Never make one up." } } },
    async run(args, { ctx }) {
      const name = cleanName(text(args.name, 80));
      if (!name) return { text: "Not created yet. Ask the user what to call the new trip (a short name, like \"Alps in May\"); nothing else is needed to start it. Then call trip_new_trip with that name." };
      const taken = savedNames().find((n) => n.toLowerCase() === name.toLowerCase());
      if (taken) return { text: `There's already a trip called "${taken}". Ask the user whether to open that one (trip_show) or to give the new one another name.` };
      const was = front();
      if (was && !was.saveName) keepRescue(SAVES_DIR, was, SAVES_DIR);
      await commit(blankTrip(name, was), `Started the new trip "${name}"`, text(ctx.chat, 80), name, was);
      return {
        text: `Created the trip "${name}"; it's open in the planner and is the trip in front now (empty so far). Tell the user in a sentence. To plan its route, trip_plan_route needs how many days (or the dates), where it starts and ends (or that it's a loop), who travels and how, and what kind of trip: ask for what they haven't said.`,
        open: target({ stays: [], saveName: name }, { view: "trip" }),
      };
    },
  };

  // ---- Planning a route ----
  /** What each chat said so far for the route it's asking about (asked over several turns), and the planner's own
   *  question that's open. */
  const routeTalk = new Map<string, { args: Record<string, unknown>; q?: string; at: number }>();

  const planRouteTool: Tool = {
    name: "plan_route", label: "Planning the route", saying: "Planning your route.", slow: true,
    description: "Plans the route of the trip in front (which towns to stay in and for how many nights, day trips, stops on the way, checked against real driving times) and writes it straight into the Trip planner, where it appears on the map and in the days as it's made: there's nothing for the user to accept. It needs, from the user: how many days or the dates, where it starts, where it ends or that it's a loop, how many travel, how they travel, and what kind of trip. Never fill those in yourself: pass only what the user said, and when something is missing the tool answers with what to ask (ask it, then call again with the answers; what was given before is remembered). Answers with a few sentences to say. To change a route that's planned use trip_edit_trip or trip_change_route instead.",
    parameters: {
      type: "object",
      properties: {
        trip: { type: "string", description: "Which trip, by name. Leave out for the trip in front." },
        days: { type: "integer", description: "How many days the trip is, as the user said it." },
        start_date: { type: "string", description: "First day, YYYY-MM-DD, if the user said when." },
        end_date: { type: "string", description: "Last day, YYYY-MM-DD, if the user gave dates instead of a number of days." },
        start: { type: "string", description: "Town the trip starts in, with its country, e.g. \"Zurich, Switzerland\"." },
        end: { type: "string", description: "Town it ends in, when it isn't a loop." },
        round_trip: { type: "boolean", description: "true when the user said it ends where it starts." },
        travelers: { type: "integer", description: "How many people travel." },
        mode: { type: "string", enum: MODES, description: "How they travel between stays." },
        max_hours: { type: "number", description: "Most hours of travel on a travel day, if they said. Default 4." },
        description: { type: "string", description: "What kind of trip they want, in their words: region, sights, pace, kind of stays. \"anything\" if they leave it open." },
        answer: { type: "string", description: "The user's answer to the question this tool asked last (the planner's own question about the route)." },
        confirm: { type: "string", description: "Only the code this tool gave, after the user said yes to replacing a trip whose days are planned." },
        change: { type: "string", description: "Only when this chat showed the route as a card (no planner open): what the user wants changed in that card's route." },
      },
    },
    async run(args, run) {
      const { ctx } = run, chat = text(ctx.chat, 80) || "-";
      // A route shown as a card in this chat (no planner page then) is changed the way it was before.
      if (text(args.change) && !onPage(ctx)) return h.routeCard(args, run);
      const was = routeTalk.get(chat), kept = was && Date.now() - was.at < 3600_000 ? was.args : {};
      // What was said before in this chat counts, with what's said now on top.
      const a: Record<string, unknown> = { ...kept, ...Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined && v !== null && v !== "")) };
      const t = front() && !text(a.trip) ? front() : text(a.trip) ? await pickTrip(bare(a.trip), chat) : null;
      if (!t) return { text: "There's no trip open in the planner. Ask the user what to call the new trip, create it with trip_new_trip, then plan its route." };
      // How long: days, or the dates.
      let days = Math.round(Number(a.days)) || 0;
      if (!days && ISO.test(text(a.start_date)) && ISO.test(text(a.end_date))) days = Math.round((Date.parse(text(a.end_date)) - Date.parse(text(a.start_date))) / 864e5) + 1;
      const start = text(a.start, 120), roundTrip = a.round_trip === true || a.round_trip === "true" || (!!start && norm(text(a.end)) === norm(start));
      const end = roundTrip ? "" : text(a.end, 120), travelers = Math.round(Number(a.travelers)) || 0, mode = MODES.includes(text(a.mode)) ? text(a.mode) : "", description = text(a.description, 1500);
      const missing = [
        !days || days < 1 ? "how many days the trip is (or the dates)" : "",
        !start ? "where it starts" : "",
        !end && !roundTrip ? `where it ends, or whether it's a loop back to ${start || "the start"}` : "",
        !travelers ? "how many people travel" : "",
        !mode ? "how they travel (car, train, bus, bike…)" : "",
        !description ? "what kind of trip they'd like (places, sights, pace), or that anything goes" : "",
      ].filter(Boolean);
      routeTalk.set(chat, { args: { ...a, confirm: undefined, answer: undefined }, q: was?.q, at: Date.now() });
      if (missing.length) {
        return { text: `Not planned yet: the route needs more from the user. Ask them, in one or two short questions, ${missing.length > 1 ? `${missing.slice(0, -1).join(", ")} and ${missing.at(-1)}` : missing[0]}. Don't assume any of it. Then call trip_plan_route again with their answers (what was given already is remembered).` };
      }
      if (days > 120) throw new Error("A route can be planned for up to 120 days. Ask the user for a shorter trip, or plan it in parts.");
      // Replacing days that are planned is asked first; a route without planned days is replaced (and can be undone).
      if (plannedDays(t)) {
        const q = confirmFirst(ctx, `route:${t.saveName}`, a.confirm, `"${t.saveName}" already has ${plural(plannedDays(t), "day")} planned. Replace them with a new route, or start a new trip for it?`);
        if (q) return { text: q };
      }
      const startDate = ISO.test(text(a.start_date)) ? text(a.start_date) : ISO.test(firstDate(t)) && firstDate(t) > new Date().toISOString().slice(0, 10) ? firstDate(t) : addDays(new Date().toISOString().slice(0, 10), 30);
      const dated = ISO.test(text(a.start_date));
      const ask: RouteAsk = { start, end: end || start, startDate, days, mode, maxHours: Number(a.max_hours) > 0 ? Math.min(16, Number(a.max_hours)) : 4, description: /^(anything|any|whatever|no preference)\.?$/i.test(description) ? "" : description, travelers: Math.min(30, travelers) };
      // No page to show it on: offered as a card to accept, as before.
      if (!onPage(ctx)) {
        routeTalk.delete(chat);
        return h.routeCard({ start: ask.start, end: ask.end === ask.start ? "" : ask.end, start_date: dated ? startDate : "", days, mode, max_hours: ask.maxHours, description: ask.description || "a varied, scenic trip", travelers }, run);
      }
      const clarified = was?.q && text(a.answer) ? [{ q: was.q, a: text(a.answer, 600) }] : [];
      const before = structuredClone(t), drafting = structuredClone(t);
      let towns: string[] = [], last = 0, said = "";
      activity({ label: "Planning your route", detail: `${plural(days, "day")} from ${town(start)}` });
      const reply = await planRoute({
        ...ask, end: ask.end, mode: ask.mode as never, stays: "", model: h.modelId(ctx.model), mustSee: [], clarified,
        interests: text(t.interests, 600), budget: Number(t.dailyBudget) || undefined, budgetPer: "person", currency: text(t.currency, 3) || undefined,
      }, (ev) => {
        if (ev.type === "status") { run.status(said = ev.text); activity({ label: "Planning your route", detail: ev.text }); }
        else if (ev.type === "tokens") run.status(`${said || "Thinking…"} (${ev.n} tokens)`);
        else if (ev.type === "reasoning") {
          // The towns as they're written: into the trip at once, so they appear on the map one by one.
          const m = ev.text.match(/Stays so far: (.+)$/);
          const now = m ? m[1].split(" → ").map((c) => c.trim()).filter(Boolean) : [];
          if (now.length > towns.length && Date.now() - last > 600) { towns = now; last = Date.now(); draftIntoTrip(drafting, start, end, startDate, days - 1, towns); draft(drafting); }
        }
      }, run.signal).catch((e) => { activity({ state: "clear" }); if (towns.length) draft(before); throw e; });
      if ("answer" in reply) {
        activity({ state: "clear" });
        if (towns.length) draft(before);
        const r = reply as { answer: string; ask?: { q: string; options: string[] } };
        if (r.ask) {
          routeTalk.set(chat, { args: { ...a, confirm: undefined, answer: undefined }, q: r.ask.q, at: Date.now() });
          return { text: `Not planned yet: the planner has a question first. Ask the user: "${r.ask.q}" (for example: ${r.ask.options.join("; ")}). Then call trip_plan_route again with their answer as answer.` };
        }
        return { text: r.answer || "The planner didn't plan a route. Ask the user to describe the trip a little more." };
      }
      const plan = reply as RoutePlan;
      routeIntoTrip(t, plan, ask);
      await commit(t, `Planned the route: ${plan.stays.map((s) => `${s.city} (${s.nights})`).join(", ")}`, chat, undefined, before);
      routeTalk.delete(chat);
      activity({ label: "Your route is ready", state: "done" });
      const timed = plan.legs.filter((l) => l.hours != null), long = timed.length ? timed.reduce((x, y) => (y.hours! > x.hours! ? y : x)) : null;
      const over = plan.legs.filter((l) => l.tooLong);
      return {
        open: target(t, { view: "trip" }),
        text: [
          `Planned and written into the trip "${t.saveName}" in the planner, where the user sees it now (no card, nothing to accept). Say it in two or three short sentences, e.g.: "${say(days)} days, ${say(plan.stays.length)} stop${plan.stays.length === 1 ? "" : "s"}: ${staysSaid(t)}."`,
          `"${plan.title}": ${plan.summary}`,
          `From ${town(plan.start)} on ${dayName(plan.startDate)}${dated ? "" : ` (no date was given, so it starts ${dayName(plan.startDate)}: say so, and that another can be named)`}, back${roundTrip ? "" : ` at the end in ${town(plan.end)}`} on ${dayName(lastDate(t))}.`,
          plan.stays.some((s) => s.dayTrips?.length) ? `Day trips: ${plan.stays.filter((s) => s.dayTrips?.length).map((s) => `${s.dayTrips!.map((d) => town(d.place)).join(", ")} from ${town(s.city)}`).join("; ")}.` : "",
          long ? `Longest travel day: ${long.from} to ${long.to}, ${hoursText(long.hours!)}${long.km ? ` (${long.km} km)` : ""}.` : "",
          over.length ? `${plural(over.length, "travel day")} longer than ${ask.maxHours} h: ${over.map((l) => `${l.from} to ${l.to}`).join(", ")}.` : "",
          `The days are laid out one per date in their towns, empty for now (the planner's own Plan button fills them). It can be undone with trip_undo, or changed with trip_edit_trip.`,
        ].filter(Boolean).join("\n"),
      };
    },
  };

  // ---- Changing the trip in front ----
  const editTool: Tool = {
    name: "edit_trip", label: "Changing the trip", saying: "Changing that.",
    description: "Changes the trip in front in the Trip planner straight away (the user sees it there at once, and it can be undone with trip_undo): take a stop out, add one (as a stay, a day trip or a stop on the way), change a stop's nights, move a stop, change the start date, the travelers, how they travel, the start or end town, or swap two days. Put everything the user asked for in one message into one call (one list of changes), so it's undone together. Answers with what changed and what that did to the rest (days, drives).",
    parameters: {
      type: "object",
      properties: {
        trip: { type: "string", description: "Which trip, by name. Leave out for the trip in front." },
        changes: {
          type: "array", description: "The changes, in the order the user said them.",
          items: {
            type: "object",
            properties: {
              do: { type: "string", enum: ["remove", "add", "nights", "move", "start_date", "travelers", "transport", "start", "end", "swap_days", "remove_day_trip"], description: "remove: take a stop out. add: add a place (give place; nights, and before or after a stop). nights: set a stop's nights. move: put a stop before or after another. start_date: move the whole trip to start on start_date. travelers: how many travel. transport: how they get to a stop (or everywhere, without stop). start/end: another town to start or end in. swap_days: swap what's planned on day and day_with. remove_day_trip: take a day trip (place) out." },
              stop: { type: "string", description: "The stop it's about: its name, its number in the route, or an id like stop:Munich." },
              place: { type: "string", description: "For add, start, end, remove_day_trip: the town or sight, with its country." },
              nights: { type: "integer", description: "For add and nights: how many nights." },
              as: { type: "string", enum: ["stay", "day_trip"], description: "For add: a stay of its own (default) or a day trip from a stop (give stop)." },
              before: { type: "string", description: "For add and move: the stop it goes before." },
              after: { type: "string", description: "For add and move: the stop it goes after." },
              start_date: { type: "string", description: "For start_date: YYYY-MM-DD." },
              travelers: { type: "integer", description: "For travelers." },
              mode: { type: "string", enum: MODES, description: "For transport, and optionally add." },
              day: { type: "integer", description: "For swap_days: one day's number." },
              day_with: { type: "integer", description: "For swap_days: the other day's number." },
            },
            required: ["do"],
          },
        },
      },
      required: ["changes"],
    },
    async run(args, { ctx }) {
      const list = Array.isArray(args.changes) ? args.changes.slice(0, 12) as Record<string, unknown>[] : [];
      if (!list.length) throw new Error("Give the changes as a list (changes), e.g. [{\"do\":\"remove\",\"stop\":\"Munich\"}].");
      const t = await pickTrip(bare(args.trip), ctx.chat), before = structuredClone(t);
      if (!overnight(t).length && list.some((c) => text(c.do) !== "add")) throw new Error(`"${t.saveName}" has no route yet: plan it with trip_plan_route first.`);
      const done: string[] = [], focus: string[] = [];
      for (const c of list) {
        const what = text(c.do, 20);
        if (what === "remove") {
          const i = findStay(t, bare(c.stop)), s = t.stays[i];
          if (!Number(s.nights)) throw new Error(`${town(s.city)} is where the trip ${i === 0 ? "starts" : "ends"}, not a stop: change it with do=${i === 0 ? "start" : "end"}. Nothing was changed.`);
          t.stays.splice(i, 1);
          done.push(`took ${town(s.city)} out (${nightsSaid(Number(s.nights))})`);
        } else if (what === "add") {
          const place = text(c.place, 120);
          if (!place) throw new Error("Say which place to add (place). Nothing was changed.");
          if (text(c.as) === "day_trip") {
            const i = findStay(t, bare(c.stop) || bare(c.after) || bare(c.before)), s = t.stays[i];
            (s.dayTrips ||= []).push({ place, mode: s.travel || "car" });
            done.push(`added a day trip to ${town(place)} from ${town(s.city)}`); focus.push(town(s.city));
            continue;
          }
          const nights = Math.max(1, Math.min(30, Math.round(Number(c.nights)) || 1)), mode = MODES.includes(text(c.mode)) ? text(c.mode) : "";
          let at: number;
          if (bare(c.before)) at = findStay(t, bare(c.before));
          else if (bare(c.after)) at = findStay(t, bare(c.after)) + 1;
          else at = await bestSpot(t, await where({ city: place, start: "", nights: 1, hotel: "" }));
          // (Never before the start.)
          if (at === 0 && !Number(t.stays[0]?.nights)) at = 1;
          const near = t.stays[Math.max(0, at - 1)];
          t.stays.splice(at, 0, { city: place, start: "", nights, hotel: "", travel: mode || t.stays[at]?.travel || near?.travel || "car" });
          const after = t.stays.slice(0, at).reverse().find((s) => String(s.city).trim()), next = t.stays.slice(at + 1).find((s) => String(s.city).trim());
          done.push(`added ${town(place)} (${nightsSaid(nights)}${c.nights ? "" : ", as none was said"}) ${next && Number(next.nights) ? `before ${town(next.city)}` : after ? `after ${town(after.city)}` : ""}`.trim());
          focus.push(town(place));
        } else if (what === "nights") {
          const i = findStay(t, bare(c.stop)), n = Math.round(Number(c.nights));
          if (!(n >= 1 && n <= 60)) throw new Error("Give the nights as a number from 1 (to take a stop out, use remove). Nothing was changed.");
          const was = Number(t.stays[i].nights);
          t.stays[i].nights = n;
          done.push(`${town(t.stays[i].city)} now has ${nightsSaid(n)} (was ${say(was)})`); focus.push(town(t.stays[i].city));
        } else if (what === "move") {
          const i = findStay(t, bare(c.stop)), [s] = t.stays.splice(i, 1);
          let at = bare(c.before) ? findStay(t, bare(c.before)) : bare(c.after) ? findStay(t, bare(c.after)) + 1 : -1;
          if (at < 0) throw new Error("Say where to move it: before or after which stop. Nothing was changed.");
          if (at === 0 && !Number(t.stays[0]?.nights)) at = 1;
          t.stays.splice(at, 0, s);
          done.push(`moved ${town(s.city)} ${bare(c.before) ? `before ${town(bare(c.before))}` : `after ${town(bare(c.after))}`}`); focus.push(town(s.city));
        } else if (what === "start_date") {
          const d = text(c.start_date, 10);
          if (!ISO.test(d)) throw new Error("Give the new start date as YYYY-MM-DD. Nothing was changed.");
          const first = t.stays.find((s) => String(s.city).trim()) || t.stays[0], was = first.start;
          first.start = d;
          for (const s of t.stays) delete s.manualStart;
          done.push(`the trip now starts ${dayName(d)}${was ? ` (was ${dayName(was)})` : ""}`);
        } else if (what === "travelers") {
          const n = Math.round(Number(c.travelers));
          if (!(n >= 1 && n <= 30)) throw new Error("Give the travelers as a number from 1 to 30. Nothing was changed.");
          done.push(`${plural(n, "traveler")} (was ${Number(t.travelers) || 1})`);
          t.travelers = n;
        } else if (what === "transport") {
          const mode = text(c.mode, 10);
          if (!MODES.includes(mode)) throw new Error(`Say how they travel: one of ${MODES.join(", ")}. Nothing was changed.`);
          if (bare(c.stop)) { const i = findStay(t, bare(c.stop)); t.stays[i].travel = mode; done.push(`to ${town(t.stays[i].city)} by ${mode}`); focus.push(town(t.stays[i].city)); }
          else { t.stays.forEach((s, i) => { if (i) s.travel = mode; }); done.push(`everywhere by ${mode}`); }
        } else if (what === "start" || what === "end") {
          const place = text(c.place, 120);
          if (!place) throw new Error(`Say which town to ${what} in (place). Nothing was changed.`);
          const list = t.stays.map((s, i) => ({ s, i })).filter(({ s }) => String(s.city).trim()), edge = what === "start" ? list[0] : list.at(-1);
          if (edge && !Number(edge.s.nights)) { const was = edge.s.city; edge.s.city = place; done.push(`it now ${what}s in ${town(place)} (was ${town(was)})`); }
          else if (what === "start") { t.stays.unshift({ city: place, start: firstDate(t), nights: 0, hotel: "" }); done.push(`it now starts in ${town(place)}`); }
          else { t.stays.push({ city: place, start: "", nights: 0, hotel: "", travel: t.stays.at(-1)?.travel || "car" }); done.push(`it now ends in ${town(place)}`); }
        } else if (what === "swap_days") {
          const days = Array.isArray(t.itinerary?.days) ? t.itinerary.days : [], x = Math.round(Number(c.day)) - 1, y = Math.round(Number(c.day_with)) - 1;
          if (!days[x] || !days[y] || x === y) throw new Error(`Give two different days between 1 and ${days.length} (day and day_with). Nothing was changed.`);
          if (norm(days[x].city) !== norm(days[y].city)) throw new Error(`Day ${x + 1} is in ${town(days[x].city)} and day ${y + 1} in ${town(days[y].city)}: swapping them means changing the route. Move the stop instead (do=move). Nothing was changed.`);
          const keep = ["date", "city"], a = days[x], b = days[y];
          days[x] = { ...b, ...Object.fromEntries(keep.map((k) => [k, a[k]])) }; days[y] = { ...a, ...Object.fromEntries(keep.map((k) => [k, b[k]])) };
          done.push(`swapped what's planned on day ${x + 1} and day ${y + 1}`);
        } else if (what === "remove_day_trip") {
          const q = norm(text(c.place, 120)), s = t.stays.find((x) => x.dayTrips?.some((d) => norm(d.place) === q || norm(d.place).includes(q)));
          if (!s) throw new Error(`There's no day trip to "${text(c.place, 80)}" in this trip. Nothing was changed.`);
          s.dayTrips = s.dayTrips!.filter((d) => !(norm(d.place) === q || norm(d.place).includes(q)));
          if (!s.dayTrips.length) delete s.dayTrips;
          done.push(`took the day trip to ${text(c.place, 80)} out`);
        } else throw new Error(`"${what}" isn't a change this tool makes. Nothing was changed.`);
      }
      const nightsWere = totalNights(before), firstWas = firstDate(before), endWas = lastDate(before);
      settle(t);
      const label = done.join("; ").replace(/^\w/, (x) => x.toUpperCase());
      await commit(t, label, text(ctx.chat, 80), undefined, before);
      const n = totalNights(t), drives = await drivesText(t);
      const days = n + 1, was = nightsWere + 1;
      return {
        open: target(t, focus.length ? { view: "stop", stop: focus.at(-1) } : { view: "trip" }),
        text: [
          `Done, in the planner (the user sees it now; trip_undo takes it back): ${label}.`,
          `The trip is now ${plural(days, "day")}${days !== was ? ` (was ${was})` : ""}, ${firstDate(t) ? `${dayName(firstDate(t))} – ${dayName(lastDate(t))}` : "no dates yet"}${lastDate(t) !== endWas && firstDate(t) === firstWas && endWas ? `: it now ends ${dayName(lastDate(t))} instead of ${dayName(endWas)}` : ""}. Stops: ${staysSaid(t) || "none"}.`,
          drives.text,
          plannedDays(t) ? "The days planned for the stops that stayed are kept; new stops have empty days." : "",
          "Say what changed in a sentence, and what it did to the trip's length if it changed.",
        ].filter(Boolean).join("\n"),
      };
    },
  };

  // ---- A change described in words, planned again by the route's model ----
  const replanTool: Tool = {
    name: "change_route", label: "Planning the change", saying: "Changing the route.", slow: true,
    description: "Plans the route of the trip in front again for a change described in words that isn't a simple edit (\"less driving\", \"more lakes\", \"go the other way round\", \"make the first part slower\"), keeping everything else as it is, and writes it into the planner at once (undo with trip_undo). For taking out, adding or moving stops, nights, dates, travelers or transport use trip_edit_trip instead.",
    parameters: { type: "object", properties: { trip: { type: "string", description: "Which trip, by name. Leave out for the trip in front." }, request: { type: "string", description: "What the user wants changed, in their words." }, confirm: { type: "string", description: "Only the code this tool gave, after the user said yes." } }, required: ["request"] },
    async run(args, run) {
      const { ctx } = run, request = text(args.request, 800);
      if (!request) throw new Error("Say what to change (request).");
      const t = await pickTrip(bare(args.trip), ctx.chat), before = structuredClone(t), sleeps = overnight(t);
      if (!sleeps.length) throw new Error(`"${t.saveName}" has no route yet: plan it with trip_plan_route.`);
      const named = t.stays.filter((s) => String(s.city).trim()), start = named[0], end = named.at(-1)!;
      const startCity = Number(start.nights) ? town(start.city) : start.city, endCity = Number(end.nights) ? startCity : end.city;
      const modes = sleeps.map((s) => s.travel || "car"), mode = modes.sort((x, y) => modes.filter((m) => m === y).length - modes.filter((m) => m === x).length)[0] || "car";
      const ask: RouteAsk = { start: startCity, end: endCity, startDate: firstDate(t) || addDays(new Date().toISOString().slice(0, 10), 30), days: totalNights(t) + 1, mode, maxHours: Number(t.routePlan?.form?.rpHours) || 4, description: text(t.lastRouteWhat, 1500), travelers: Number(t.travelers) || 2 };
      const reply = await planRoute({
        ...ask, mode: mode as never, stays: "", model: h.modelId(ctx.model), mustSee: [],
        conversation: [{ route: routeLine(t), said: request }],
      }, (ev) => { if (ev.type === "status") { run.status(ev.text); activity({ label: "Changing the route", detail: ev.text }); } }, run.signal).finally(() => activity({ state: "clear" }));
      if ("answer" in reply) { const r = reply as unknown as { answer: string; ask?: { q: string } }; return { text: `Nothing was changed: the planner answered instead. ${r.answer || ""} ${r.ask ? `It asks: "${r.ask.q}"` : ""}`.trim() }; }
      const plan = reply as RoutePlan, old = Array.isArray(t.itinerary?.days) ? t.itinerary.days : [], meta = t.meta;
      routeIntoTrip(t, plan, ask);
      // The days planned for the towns that are still there stay as they were.
      if (old.length) { t.itinerary = { ...(before.itinerary || {}), days: old, ...(plan.title ? { destination: plan.title } : {}) }; t.meta = meta; settle(t); }
      await commit(t, `Changed the route: ${request}`, text(ctx.chat, 80), undefined, before);
      const drives = await drivesText(t);
      return {
        open: target(t, { view: "trip" }),
        text: [`Changed in the planner (the user sees it now; trip_undo takes it back). Before: ${routeLine(before)}. Now: ${routeLine(t)}.`, `${plural(totalNights(t) + 1, "day")}: ${staysSaid(t)}.`, drives.text, "Say in a sentence or two what changed."].filter(Boolean).join("\n"),
      };
    },
  };

  // ---- Undo ----
  const undoTool: Tool = {
    name: "undo", label: "Undoing it", saying: "Undoing that.",
    description: "Takes back changes the chat made to trips in the Trip planner (\"undo that\", \"go back to how it was\", \"undo the last three changes\"): the trip goes back to how it was before them, in the planner at once. Says what was undone.",
    parameters: { type: "object", properties: { steps: { type: "integer", description: "How many of the last changes to undo. Default 1." } } },
    async run(args) {
      const r = await undo(Math.round(Number(args.steps)) || 1);
      const left = undoable().length;
      return {
        ...(r.trip ? { open: target(r.trip, { view: "trip" }) } : {}),
        text: [`Undone in the planner: ${r.undone.join("; then ")}.`, r.trip ? `The trip in front is back to ${tripLine(r.trip)}.` : "", r.byHand ? "Changes made by hand in the planner after that were undone with it: tell the user." : "", left ? "Earlier changes can be undone too (don't count them out to the user)." : "Nothing more the chat changed is left to undo.", "Say in a sentence what's back."].filter(Boolean).join("\n"),
      };
    },
  };

  // ---- Answers from the trip ----
  const aboutTool: Tool = {
    name: "about", label: "Looking at the trip", saying: "Let me look.",
    description: "Answers a question about the trip in front from what's in it, in a sentence or two: the drive or travel on a day (\"how long is the drive on day 3?\"), the nights in all, what's planned at a stop (\"what's planned for Salzburg?\"), one day, what it costs so far, or an overview. For bookings, notes and full day plans use trip_details.",
    parameters: {
      type: "object",
      properties: {
        trip: { type: "string", description: "Which trip, by name. Leave out for the trip in front." },
        question: { type: "string", enum: ["drive", "nights", "stop", "day", "cost", "overview"], description: "drive: the travel on a day (give day) or all of it. nights: how long, nights per stop. stop: one stop (give stop). day: one day (give day). cost: estimated and spent. overview: the trip in short." },
        day: { type: "integer", description: "The day's number, 1 is the first." },
        stop: { type: "string", description: "The stop's name or number, or an id like stop:Salzburg." },
      },
      required: ["question"],
    },
    async run(args, { ctx }) {
      const t = await pickTrip(bare(args.trip), ctx.chat), q = text(args.question, 20) || "overview", name = t.saveName || "the trip";
      const days: any[] = Array.isArray(t.itinerary?.days) ? t.itinerary.days : [];
      const dayAt = (n: number) => { const date = firstDate(t) ? addDays(firstDate(t), n - 1) : ""; return { date, d: days.find((x) => x.date === date) || days[n - 1] }; };
      if (q === "drive") {
        const n = Math.round(Number(bare(args.day))) || 0, legs = await legsOf(t, 25000);
        if (!n) {
          const timed = legs.filter((l) => l.hours != null), all = timed.reduce((s, l) => s + l.hours!, 0);
          return { text: `${plural(legs.length, "travel day")} in "${name}"${timed.length ? `, about ${hoursText(all)} of travel in all` : ""}. ${legs.map((l) => `${dayName(l.date)}: ${legText(l)}`).join("; ")}.` };
        }
        const { date, d } = dayAt(n), total = totalNights(t) + 1;
        if (n < 1 || n > total) throw new Error(`"${name}" has ${plural(total, "day")}; there is no day ${n}.`);
        const today = legs.filter((l) => l.date === date);
        if (!today.length) {
          const s = overnight(t).find((x) => x.start <= date && date < addDays(x.start, Number(x.nights)));
          return { text: `Day ${n} (${dayName(date)}) has no drive between stops: it's a day in ${town(s?.city || d?.city || "town")}${s?.dayTrips?.length ? `, with a day trip possible to ${s.dayTrips.map((x) => town(x.place)).join(" or ")}` : ""}.` };
        }
        return { text: `Day ${n} (${dayName(date)}): ${today.map((l) => (l.hours != null ? `${l.from} to ${l.to} is about ${hoursText(l.hours)}${l.km ? ` (${l.km} km)` : ""}${l.mode !== "car" ? ` by ${l.mode}` : " by car"}` : `${l.from} to ${l.to}${l.mode ? ` by ${l.mode}` : ""} (the time isn't known)`)).join("; then ")}.` };
      }
      if (q === "nights") return { text: `"${name}" is ${plural(totalNights(t) + 1, "day")}, ${plural(totalNights(t), "night")}${firstDate(t) ? ` (${dayName(firstDate(t))} – ${dayName(lastDate(t))})` : ""}: ${staysSaid(t) || "no stops yet"}.` };
      if (q === "stop") {
        const i = findStay(t, bare(args.stop)), s = t.stays[i], mine = days.filter((d) => norm(d.city) === norm(s.city));
        const planned = mine.flatMap((d) => (Array.isArray(d.items) ? d.items : []).map((x: any) => `${x.time ? `${x.time} ` : ""}${x.place}`)).slice(0, 10);
        return { text: `${town(s.city)}: ${Number(s.nights) ? `${nightsSaid(Number(s.nights))}${s.start ? ` from ${dayName(s.start)}` : ""}` : i === 0 ? "where the trip starts" : "where the trip ends"}${s.hotel ? `, staying at ${s.hotel}` : ""}${s.travel ? `, arriving by ${s.travel}` : ""}.${s.dayTrips?.length ? ` Day trips: ${s.dayTrips.map((x) => town(x.place)).join(", ")}.` : ""} ${planned.length ? `Planned there: ${planned.join("; ")}.` : mine.length ? "Nothing is planned on its days yet." : ""}`.trim() };
      }
      if (q === "day") {
        const n = Math.round(Number(bare(args.day))) || 1, { date, d } = dayAt(n);
        if (!d) throw new Error(`"${name}" has no day ${n}${days.length ? ` (it has ${days.length})` : " planned yet"}.`);
        const items = (Array.isArray(d.items) ? d.items : []).slice(0, 10).map((x: any) => `${x.time ? `${x.time} ` : ""}${x.place}`);
        return { text: `Day ${n}, ${dayName(d.date || date)}, in ${town(d.city)}${d.title ? `: ${d.title}` : ""}. ${items.length ? `${items.join("; ")}${d.items.length > 10 ? ` and ${d.items.length - 10} more` : ""}.` : "Nothing is planned on it yet."}` };
      }
      if (q === "cost") {
        const m = await summary(name, t), cur = m.currency;
        return { text: `${m.plan && plannedDays(t) ? `The plan estimates about ${Math.round(m.plan.total)} ${cur} for ${plural(m.plan.days.length, "day")}${m.plan.budget ? ` against a budget of ${Math.round(m.plan.budget)} ${cur}` : ""}.` : "There's no estimate yet: no days are planned."} ${m.spent.count ? `Spent so far: ${Math.round(m.spent.total)} ${cur} in ${plural(m.spent.count, "expense")}.` : "Nothing has been spent yet (no expenses entered)."} For more, trip_money.` };
      }
      const drives = await drivesText(t, 10000);
      return { text: `${tripLine(t)}.${plannedDays(t) ? ` ${plural(plannedDays(t), "day")} planned.` : ""} ${drives.text}`.trim() };
    },
  };

  // ---- Deleting a trip: asked first, always ----
  const deleteTool: Tool = {
    name: "delete_trip", label: "Deleting the trip", saying: "Let me check first.",
    description: "Deletes a saved trip from the Trip planner. Always asks first: the first call answers with the question to ask the user; only after they said yes in their own message, call again with the code it gave.",
    parameters: { type: "object", properties: { trip: { type: "string", description: "The trip's name." }, confirm: { type: "string", description: "Only the code this tool gave, after the user said yes." } }, required: ["trip"] },
    async run(args, { ctx }) {
      const name = findSave(bare(args.trip));
      const t = readSave(name);
      const q = confirmFirst(ctx, `delete:${name}`, args.confirm, `Delete the trip "${name}"${t && overnight(t).length ? ` (${routeLine(t)})` : ""} for good?`);
      if (q) return { text: q };
      const res = await fetch(`http://127.0.0.1:${PORT}/api/saves/${encodeURIComponent(name)}`, { method: "DELETE", signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`The trip couldn't be deleted (${res.status}).`);
      // The trip in front was this one: the next most recent comes to the front, or an empty one.
      if (front()?.saveName === name) {
        const other = savedNames().map((n) => ({ n, t: readSave(n) })).find((x) => x.t);
        await commit(other ? { ...other.t!, saveName: other.n } : blankTrip("", null), `Deleted "${name}"`, text(ctx.chat, 80), undefined, null);
      }
      return { text: `Deleted the trip "${name}". (Its last version is kept on this computer, in the trip's history.) Say so in a sentence.`, open: { live: 1, view: "trips" } };
    },
  };

  return [show, newTrip, planRouteTool, editTool, replanTool, undoTool, aboutTool, deleteTool];
}

