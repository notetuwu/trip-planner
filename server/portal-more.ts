// More of the planner's tools for a portal's chat that works on the trip in front (portal-tools.ts has the rest): the
// trip's settings, its bookings, and the places they want to see. Each change is written through the same commit, so
// the page shows it as it lands and trip_undo takes it back; removing a booking is asked first. Nothing here runs
// unless a portal's chat calls the planner's tools.
import { PORT, cleanName } from "./config";
import type { Context, Tool } from "./portal-app";
import { applySettings, SETTING_PARAMS, settingsText } from "./portal-settings";
import { confirmFirst, target } from "./portal-tools";
import { modelArg } from "./portal-voice";
import { type Stay, type Trip, commit, findStay, norm, overnight, pickTrip, plural, savedNames, town, dayName } from "./portal-trip";
import { type Day, daysOf, matchPlaces, parseTime, clock, soundKey } from "./portal-days";

const text = (v: unknown, max = 600) => (typeof v === "string" ? v.trim().slice(0, max) : typeof v === "number" ? String(v) : "");
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const bare = (v: unknown) => text(v, 120).replace(/^(stop|trip|day|booking|place):/i, "").trim();
const has = (v: unknown) => v !== undefined && v !== null && v !== "";
const TRIP = { type: "string", description: "Which trip: its name, or \"the other trip\", \"the one before\", \"my Japan trip\". Leave out for the trip in front." };
/** Whether what they said names this ("the ferry" and "Ferry Lucerne – Vitznau", "Witsenau" and "Vitznau"). */
const names = (said: string, name: string) => {
  const q = norm(said).replace(/^(the|a|my|our) /, ""), n = norm(name);
  if (!q || !n) return false;
  if (n === q || n.includes(q) || q.includes(n)) return true;
  const words = q.split(" ").filter((w) => w.length > 3 && !["booking", "ticket", "tickets", "hotel", "stay"].includes(w));
  return words.length > 0 && words.every((w) => n.includes(w) || n.split(" ").some((x) => x.length > 3 && soundKey(x) === soundKey(w)));
};

export function moreTools(h: { modelId: (m: Context["model"]) => string }): Tool[] {
  // ---- The trip's settings ----
  const settingsTool: Tool = {
    name: "settings", label: "Setting up the trip", saying: "Setting that.",
    description: "Reads or changes the settings of the trip in front, as in the planner's trip form, straight away (trip_undo takes it back): the budget a day per person and the currency, how many travel and their names, the pace, fitness, when days start, breakfast, how they get around in towns, famous sights or hidden gems, where they eat, their interests, what they want to see, notes for the planner, the model the days or routes are planned with (any model trip_models lists), whether what the checks find is fixed after a plan, their car, and the trip's name. Put everything the user said in one call. Called with nothing to change, it answers with the settings as they are (\"what's our budget?\"). The next planning of days or a route uses them; days already planned stay as they are. Dates, stops and how they travel between stops: trip_edit_trip.",
    parameters: { type: "object", properties: { trip: TRIP, ...SETTING_PARAMS, rename: { type: "string", description: "A new name for the trip, as the user said it." } } },
    async run(args, { ctx }) {
      const chat = text(ctx.chat, 80), t = await pickTrip(bare(args.trip), chat), before = structuredClone(t);
      // (A model named as trip_models lists it: its id, and whether it's a local one that would have to be started.)
      const local = await modelArg(args);
      const done = applySettings(t, args, () => h.modelId(ctx.model));
      let made: string | undefined, old = "";
      const to = cleanName(text(args.rename, 80));
      if (to && to !== t.saveName) {
        if (t.sync) throw new Error("This trip is shared through a sync folder: rename it in the planner (Your trips → Rename), so the other copies follow. Nothing was changed.");
        const taken = savedNames().find((n) => n.toLowerCase() === to.toLowerCase() && n !== t.saveName);
        if (taken) throw new Error(`There's already a trip called "${taken}". Ask the user for another name. Nothing was changed.`);
        old = t.saveName || ""; t.saveName = made = to;
        done.push(`renamed to "${to}"${old ? ` (was "${old}")` : ""}`);
      }
      const name = t.saveName || "the trip";
      if (!done.length) return { text: `The settings of "${name}": ${settingsText(t)}. Answer what the user asked from this in a sentence.` };
      const label = `Settings: ${done.join("; ")}`;
      await commit(t, label, chat, made, before);
      // (Renamed: the old save goes, as the page's Rename does; undo brings it back under its old name.)
      if (made && old) await fetch(`http://127.0.0.1:${PORT}/api/saves/${encodeURIComponent(old)}`, { method: "DELETE", signal: AbortSignal.timeout(20000) }).catch(() => null);
      return {
        open: target(t, { view: "trip" }),
        text: [`Done, in the planner (the user sees it; trip_undo takes it back): ${done.join("; ")}.`, `The trip's settings now: ${settingsText(t)}.`, local,
          daysOf(t).some((d) => d.items?.length) ? "Days already planned stay as they are: these settings are used for the days planned from now on (trip_plan_days, trip_change_day)." : "", "Say what changed in a sentence."].filter(Boolean).join("\n"),
      };
    },
  };

  // ---- Bookings ----
  /** The "Book ahead" ticks of the page (web/src/itinerary/book-ahead.ts): its stays, the rides between them, and the
   *  stops of the plan worth booking, each by the key the page keeps its tick under. */
  const aheadRows = (t: Trip) => {
    const rows: { key: string; label: string; match: string }[] = [];
    for (const s of t.stays.filter((x) => x.city && x.start && Number(x.nights) > 0)) rows.push({ key: `hotel|${s.start}|${s.city}`, label: `the stay in ${town(s.city)}${s.hotel ? ` (${s.hotel})` : ""}, ${dayName(s.start)}`, match: `hotel stay ${s.city} ${s.hotel}` });
    t.stays.forEach((s, i) => { const p = t.stays[i - 1]; if (p?.city && s.city && s.start && s.travel && !["car", "bike"].includes(s.travel)) rows.push({ key: `travel|${s.start}|${p.city}>${s.city}`, label: `the ${s.travel} from ${town(p.city)} to ${town(s.city)}, ${dayName(s.start)}`, match: `${s.travel} ${p.city} ${s.city}` }); });
    daysOf(t).forEach((d, i) => (d.items || []).filter((x) => x.booking === "essential" || x.booking === "recommended").forEach((x) => rows.push({ key: `${d.date}|${x.place}`, label: `${x.place} on day ${i + 1} (${dayName(d.date)}; booking ${x.booking})`, match: `${x.place} ${x.transport || ""}` })));
    return rows;
  };
  const bookingLine = (b: any, k: number, cur: string) => `${k + 1}. ${b.name}: ${dayName(b.date) || b.date}${b.until ? ` to ${dayName(b.until)}` : ""}${b.from ? `, ${b.from}${b.to ? `–${b.to}` : ""}` : ""}${b.where ? `, ${b.ride ? "from " : "at "}${b.where}` : ""}${b.toWhere ? ` to ${b.toWhere}` : ""}${b.cost != null ? `, ${b.cost} ${cur}${b.countCost ? " (to pay)" : " (paid)"}` : ""}${b.docs?.length ? `; files: ${b.docs.join(", ")}` : ""}`;
  const findBooking = (list: any[], said: string) => {
    const raw = said.replace(/^booking:/i, "");
    if (/^\d+$/.test(raw) && list[+raw - 1]) return +raw - 1;
    const k = list.findIndex((b) => names(raw, b.name) || names(raw, `${b.where || ""} ${b.toWhere || ""}`));
    if (k < 0) throw new Error(`No booking matches "${said}". The bookings are: ${list.map((b, i) => `${i + 1}. ${b.name}`).join("; ") || "none yet"}. Nothing was changed.`);
    return k;
  };
  const withRef = (name: string, ref: string) => (ref ? `${name.replace(/\s*\(ref [^)]*\)\s*$/i, "")} (ref ${ref})` : name);

  const bookingsTool: Tool = {
    name: "bookings", label: "Looking at the bookings", saying: "One moment.",
    description: "The bookings of the trip in front, as the planner's Bookings and Book ahead keep them, read or changed straight away (trip_undo takes a change back). list: what's booked (\"what have I booked?\"), the hotels, and what's still to book ahead. add: a booking made (a hotel for a stop, a ride such as a train, ferry or flight, or a ticket or table), with its date, times, place, price and confirmation number (\"add the hotel in Lucerne, booked, 420 francs, confirmation ABC123, check-in the first\": kind stay, stop Lucerne, name the hotel's name if said, cost 420, confirmation ABC123, date). update: change one (give booking and what changes). remove: take one out; always asks first. booked / not_booked: tick something in Book ahead as booked or not (\"mark the ferry as booked\", \"the hotel in Salzburg is booked\"). The planner plans the days around bookings and puts each on its day. \"That booking\" may be left out after one was talked about: name it as said.",
    parameters: {
      type: "object",
      properties: {
        trip: TRIP,
        action: { type: "string", enum: ["list", "add", "update", "remove", "booked", "not_booked"] },
        booking: { type: "string", description: "For update, remove, booked and not_booked: which one, by its name or part of it (\"the ferry\", \"hotel in Lucerne\") or its number from list." },
        kind: { type: "string", enum: ["stay", "ride", "ticket"], description: "For add: stay (a hotel or flat for a stop), ride (a train, ferry, bus or flight), ticket (a museum slot, a concert, a tour, a table)." },
        name: { type: "string", description: "What it is: the hotel's name, \"Ferry Lucerne to Vitznau\", \"Rigi day pass\"." },
        stop: { type: "string", description: "For kind stay: the stop (town) it's for." },
        date: { type: "string", description: "YYYY-MM-DD: the day it's for (a stay: check-in; default the stop's first day)." },
        until: { type: "string", description: "For a ticket valid on several days: the last day, YYYY-MM-DD." },
        from: { type: "string", description: "HH:MM: when it starts, leaves, or check-in." },
        to: { type: "string", description: "HH:MM: when it ends or arrives." },
        where: { type: "string", description: "Where it is (a ride: where it leaves), an address or place." },
        to_where: { type: "string", description: "For a ride: where it arrives." },
        cost: { type: "number", description: "What it costs for the whole group, in the trip's currency." },
        paid: { type: "boolean", description: "false when it's booked but not paid yet (then it counts in that day's budget). Default: paid." },
        confirmation: { type: "string", description: "The confirmation or reservation number, as said." },
        confirm: { type: "string", description: "Only the code this tool gave, after the user said yes to removing." },
      },
      required: ["action"],
    },
    async run(args, { ctx }) {
      const chat = text(ctx.chat, 80), t = await pickTrip(bare(args.trip), chat), before = structuredClone(t), action = text(args.action, 20) || "list", cur = text(t.currency, 3) || "EUR";
      const list: any[] = Array.isArray(t.bookings) ? t.bookings : (t.bookings = []);
      const booked: Record<string, boolean> = t.booked && typeof t.booked === "object" ? t.booked : (t.booked = {});
      const time = (v: unknown, what: string) => { if (!has(v)) return undefined; const m = parseTime(v); if (m == null) throw new Error(`Give ${what} as HH:MM. Nothing was changed.`); return clock(m); };
      const date = (v: unknown, what: string) => { if (!has(v)) return undefined; const d = text(v, 10); if (!ISO.test(d)) throw new Error(`Give ${what} as YYYY-MM-DD. Nothing was changed.`); return d; };
      if (action === "list") {
        const rows = aheadRows(t), open = rows.filter((r) => !booked[r.key]), ticked = rows.filter((r) => booked[r.key]);
        return {
          open: target(t, { view: "trip" }),
          text: [`Bookings of "${t.saveName || "the trip"}":`, list.length ? list.map((b, k) => bookingLine(b, k, cur)).join("\n") : "No bookings entered yet.",
            overnight(t).some((s) => s.hotel) ? `Hotels: ${overnight(t).filter((s) => s.hotel).map((s) => `${town(s.city)}: ${s.hotel}`).join("; ")}.` : "No hotels entered for the stops.",
            ticked.length ? `Ticked as booked in Book ahead: ${ticked.map((r) => r.label).join("; ")}.` : "",
            open.length ? `Still to book (Book ahead): ${open.slice(0, 15).map((r) => r.label).join("; ")}${open.length > 15 ? `, and ${open.length - 15} more` : ""}.` : "Nothing is left to book ahead.",
            "Answer in a sentence or two; the files kept with a booking are read with trip_read_document."].filter(Boolean).join("\n"),
        };
      }
      let label: string;
      if (action === "booked" || action === "not_booked") {
        const said = text(args.booking || args.name, 120);
        if (!said) throw new Error("Say what was booked (booking). Nothing was changed.");
        const rows = aheadRows(t), hit = rows.find((r) => names(said, r.label)) || rows.find((r) => names(said, r.match));
        if (!hit) throw new Error(`Nothing in Book ahead matches "${said}". It has: ${rows.map((r) => r.label).join("; ") || "nothing"}. To enter a booking of its own, use action add. Nothing was changed.`);
        booked[hit.key] = action === "booked";
        if (action === "not_booked") delete booked[hit.key];
        label = `Ticked ${hit.label} as ${action === "booked" ? "booked" : "not booked"}`;
      } else if (action === "add") {
        const kind = text(args.kind, 10) || "ticket", ref = text(args.confirmation, 40), cost = has(args.cost) ? Number(args.cost) : undefined;
        if (cost != null && !(cost >= 0)) throw new Error("Give the cost as a number. Nothing was changed.");
        const b: Record<string, unknown> = {};
        if (kind === "stay") {
          if (!has(args.stop)) throw new Error("Say which stop the stay is for (stop). Nothing was changed.");
          const s: Stay = t.stays[findStay(t, bare(args.stop))], hotel = text(args.name, 120);
          if (hotel) s.hotel = hotel;
          if (s.start) booked[`hotel|${s.start}|${s.city}`] = true;
          Object.assign(b, { name: withRef(`Check-in: ${hotel || `stay in ${town(s.city)}`}`, ref), date: date(args.date, "the check-in date") || s.start, where: text(args.where, 200) || (hotel ? `${hotel}, ${town(s.city)}` : town(s.city)) });
        } else {
          const name = text(args.name, 120);
          if (!name) throw new Error("Say what it is (name). Nothing was changed.");
          Object.assign(b, { name: withRef(name, ref), date: date(args.date, "the date"), ...(kind === "ride" ? { ride: true } : {}), ...(has(args.where) ? { where: text(args.where, 200) } : {}), ...(has(args.to_where) ? { toWhere: text(args.to_where, 200) } : {}), ...(has(args.until) ? { until: date(args.until, "the last day") } : {}) });
          if (!b.date) throw new Error("Say which day it's for (date). Nothing was changed.");
          // (A ride between two stops: its tick in Book ahead too.)
          if (kind === "ride") { const r = aheadRows(t).find((x) => x.key.startsWith(`travel|${b.date}|`) && (!has(args.to_where) || names(text(args.to_where), x.match))); if (r) booked[r.key] = true; }
        }
        const from = time(args.from, "when it starts"), to = time(args.to, "when it ends");
        Object.assign(b, from ? { from } : {}, to ? { to } : {}, cost != null ? { cost, countCost: args.paid === false } : {});
        list.push(b);
        label = `Added the booking ${b.name}, ${dayName(String(b.date))}${from ? ` ${from}` : ""}${cost != null ? `, ${cost} ${cur}${args.paid === false ? " to pay" : " paid"}` : ""}`;
      } else if (action === "update") {
        const k = findBooking(list, text(args.booking || args.name, 120)), b = list[k], was = bookingLine(b, k, cur);
        if (has(args.name) && has(args.booking)) b.name = text(args.name, 120);
        if (has(args.confirmation)) b.name = withRef(b.name, text(args.confirmation, 40));
        for (const [f, v] of [["date", date(args.date, "the date")], ["until", date(args.until, "the last day")], ["from", time(args.from, "when it starts")], ["to", time(args.to, "when it ends")]] as const) if (v) b[f] = v;
        if (has(args.where)) b.where = text(args.where, 200);
        if (has(args.to_where)) b.toWhere = text(args.to_where, 200);
        if (has(args.cost)) { const c = Number(args.cost); if (!(c >= 0)) throw new Error("Give the cost as a number. Nothing was changed."); b.cost = c; }
        if (typeof args.paid === "boolean") b.countCost = !args.paid;
        if (bookingLine(b, k, cur) === was) throw new Error("Say what should change (date, from, to, where, to_where, cost, paid, confirmation, or name with booking). Nothing was changed.");
        label = `Changed the booking ${b.name}: now ${bookingLine(b, k, cur).replace(/^\d+\. /, "")}`;
      } else if (action === "remove") {
        const k = findBooking(list, text(args.booking || args.name, 120)), b = list[k];
        const q = confirmFirst(ctx, `booking:${t.saveName}:${b.name}:${b.date}`, args.confirm, `Remove the booking "${b.name}" (${dayName(b.date) || b.date}) from the trip?`);
        if (q) return { text: q };
        list.splice(k, 1);
        label = `Removed the booking ${b.name} (${dayName(b.date) || b.date})`;
      } else throw new Error('action is "list", "add", "update", "remove", "booked" or "not_booked".');
      await commit(t, label, chat, undefined, before);
      return { open: target(t, { view: "trip" }), text: `Done, in the planner (the user sees it; trip_undo takes it back): ${label}. ${plural(list.length, "booking")} in all. The planner plans the days around bookings: days already planned don't move by themselves (trip_change_day for that one). Say it in a sentence.` };
    },
  };

  // ---- Places they want to see ----
  const placesTool: Tool = {
    name: "places", label: "Changing the places", saying: "Noting that.",
    description: "The places the user wants to see on the trip in front (the planner's must-sees and picked places), read or changed straight away (trip_undo takes it back); the planner's day planning (trip_plan_days, trip_plan_day, trip_change_day) and route planning take them in: a must-see is always planned, a skipped place never. list: the must-sees, picked and skipped places. add: a place they want to see, in a town or for the whole trip (\"we want to see the Chapel Bridge in Lucerne\"); must-see unless they said maybe. must: mark a place as a must-see. skip: never plan it (\"we don't want to go to the zoo\"). unmark: neither. remove: take a place they added out of the trip's places. Names heard aloud are matched to real places.",
    parameters: {
      type: "object",
      properties: {
        trip: TRIP,
        action: { type: "string", enum: ["list", "add", "must", "skip", "unmark", "remove"] },
        place: { type: "string", description: "The place, as heard." },
        town: { type: "string", description: "The stop (town) it's in or near, if they said; leave out for the whole trip." },
        note: { type: "string", description: "What they said about it." },
        must: { type: "boolean", description: "For add: false when they said maybe or if there's time. Default true." },
        on_the_way: { type: "boolean", description: "true when they want it as a stop on the way between two stops." },
      },
      required: ["action"],
    },
    async run(args, { ctx }) {
      const chat = text(ctx.chat, 80), t = await pickTrip(bare(args.trip), chat), before = structuredClone(t), action = text(args.action, 10) || "list";
      const marks: Record<string, string> = t.marks && typeof t.marks === "object" ? t.marks : (t.marks = {});
      const custom: any[] = Array.isArray(t.customPlaces) ? t.customPlaces : (t.customPlaces = []);
      const kept: any[] = Array.isArray(t.kept) ? t.kept : [];
      const mine = () => [...custom, ...kept.filter((k) => !custom.some((c) => c.title === k.title))];
      if (action === "list") {
        const musts = Object.keys(marks).filter((k) => marks[k] === "must"), skips = Object.keys(marks).filter((k) => marks[k] === "skip"), picked = mine().filter((p) => marks[p.title] !== "must" && marks[p.title] !== "skip");
        return { open: target(t, { view: "map" }), text: [`Places of "${t.saveName || "the trip"}":`, `Must-sees: ${musts.join(", ") || "none"}.`, picked.length ? `Picked (planned if they fit): ${picked.map((p) => p.title).join(", ")}.` : "", skips.length ? `Never planned: ${skips.join(", ")}.` : "", "Answer in a sentence."].filter(Boolean).join("\n") };
      }
      const said = text(args.place, 120);
      if (!said) throw new Error("Say which place (place). Nothing was changed.");
      const known = [...mine().map((p) => p.title), ...Object.keys(marks), ...daysOf(t).flatMap((d) => (d.items || []).map((x) => x.place))];
      const same = known.find((n) => norm(n) === norm(said)) || known.find((n) => names(said, n));
      let label: string;
      /** The place into the trip's own places (as one picked on the map), found near the town they said. */
      const addPlace = async () => {
        if (same && mine().some((p) => p.title === same)) return same;
        const s = has(args.town) ? t.stays[findStay(t, bare(args.town))] : undefined;
        const near = (s ? { date: s.start || "", city: s.city, items: [] } : daysOf(t)[0]) as Day | undefined;
        const [m] = await matchPlaces(t, near, [same || said]), title = m?.name || same || said;
        const at = daysOf(t).flatMap((d) => d.items || []).find((x) => x.place === title && Number.isFinite(x.lat));
        const lat = m?.lat ?? at?.lat, lng = m?.lng ?? at?.lng;
        custom.push({ title, ...(text(args.note, 300) ? { note: text(args.note, 300) } : {}), ...(s ? { address: town(s.city) } : {}), ...(lat != null ? { lat, lng, url: `https://www.google.com/maps/search/?api=1&query=${lat},${lng}` } : {}), custom: true });
        return title;
      };
      if (action === "add" || action === "must") {
        const title = await addPlace(), must = action === "must" || args.must !== false;
        if (must) marks[title] = "must"; else if (marks[title] === "must") delete marks[title];
        if (args.on_the_way === true) (t.how ||= {})[title] = "way";
        label = `${must ? "Must-see" : "Added as a place to see if it fits"}: ${title}${has(args.town) ? ` (${town(text(args.town, 80))})` : ""}${args.on_the_way === true ? ", on the way" : ""}${title !== said ? ` ("${said}" is ${title})` : ""}`;
      } else if (action === "skip" || action === "unmark") {
        const title = same || said;
        if (action === "skip") marks[title] = "skip"; else if (!marks[title]) throw new Error(`"${said}" isn't marked. Nothing was changed.`); else delete marks[title];
        label = action === "skip" ? `Never plan ${title}` : `${title} is no longer marked`;
      } else if (action === "remove") {
        if (!same || !mine().some((p) => p.title === same)) throw new Error(`"${said}" isn't one of the trip's own places (${mine().map((p) => p.title).join(", ") || "none yet"}). To keep the planner away from it, use skip. Nothing was changed.`);
        t.customPlaces = custom.filter((p) => p.title !== same); if (Array.isArray(t.kept)) t.kept = kept.filter((p) => p.title !== same);
        delete marks[same]; if (t.how) delete t.how[same]; if (t.who) delete t.who[same];
        label = `Took ${same} out of the places to see`;
      } else throw new Error('action is "list", "add", "must", "skip", "unmark" or "remove".');
      await commit(t, label, chat, undefined, before);
      return { open: target(t, { view: "map" }), text: `Done, in the planner (the user sees it; trip_undo takes it back): ${label}. Days planned from now on take it into account; days already planned don't change by themselves (trip_change_day to fit it into one, or trip_plan_days for the empty ones). Say it in a sentence.` };
    },
  };

  return [settingsTool, bookingsTool, placesTool];
}
