// The last of what a portal's chat does with the trip in front so the planner can be used by voice alone (portal-tools.ts
// and portal-more.ts have the rest): the packing list, the ideas & notes, the journal, the photos, and the models that
// can plan. Each change goes through the same commit, so the page shows it as it lands and trip_undo takes it back;
// what replaces or clears something written (a journal entry) is asked first. The page's own builders that need its
// window (the phone file, the map files) are asked of the page while it's open (pageFile). Nothing here runs unless a
// portal's chat calls the planner's tools.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { packingList } from "../shared/packing";
import { cloudModels } from "./ai/cloud-models";
import { findClaude } from "./ai/claude-bin";
import { OLLAMA_URL, detectLocalModels } from "./ai/local-models";
import { locateTown } from "./geo/geocode";
import { portal, portalClaude } from "./portal";
import type { Run, Tool } from "./portal-app";
import { dayLabel, daysOf, matchPlaces, recalled, remember, whichDay } from "./portal-days";
import { waitForRoute } from "./geo/routing";
import type { RouteMode } from "../shared/geo";
import { confirmFirst, target } from "./portal-tools";
import { type Trip, commit, dayName, findStay, hoursText, norm, overnight, pickTrip, plural, town, where } from "./portal-trip";
import { readSettings } from "./settings";

const text = (v: unknown, max = 600) => (typeof v === "string" ? v.trim().slice(0, max) : typeof v === "number" ? String(v) : "");
const bare = (v: unknown) => text(v, 120).replace(/^(stop|trip|day|item|idea|photo):/i, "").trim();
const has = (v: unknown) => v !== undefined && v !== null && v !== "";
const TRIP = { type: "string", description: "Which trip: its name, or \"the other trip\", \"the one before\", \"my Japan trip\". Leave out for the trip in front." };
const DAY = {
  day: { type: "integer", description: "The day's number, 1 is the first. Leave out (with date and stop) for the day shown in the planner or just talked about." },
  date: { type: "string", description: "Or the day's date, YYYY-MM-DD." },
  stop: { type: "string", description: "Or the town, for \"the second day in Lucerne\" (with nth)." },
  nth: { type: "integer", description: "With stop: which of its days, 1 is the first there, -1 the last." },
};
const dayArgs = (a: Record<string, unknown>) => ({ day: a.day, date: text(a.date, 10), stop: bare(a.stop), nth: a.nth });
/** Whether what was said names this ("the adapter" and "Plug adapter if needed: Japan A/B"). */
const names = (said: string, name: string) => {
  const q = norm(said).replace(/^(the|a|an|my|our) /, ""), n = norm(name);
  if (!q || !n) return false;
  if (n === q || n.includes(q) || q.includes(n)) return true;
  const words = q.split(" ").filter((w) => w.length > 2);
  return words.length > 0 && words.every((w) => n.split(" ").some((x) => x.startsWith(w) || w.startsWith(x) && x.length > 3));
};
const listSaid = (xs: string[]) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}` : xs[0] || "");

// ---- What only the page can make, made by the page while it's open ----

/** Files the page is asked to build (the phone file, the map files), by id; the page takes them with /api/portal/live. */
const jobs = new Map<string, { kind: string; trip: string; at: number; done: (r: { name?: string; body?: string; error?: string }) => void }>();
export const pageJobs = () => [...jobs.entries()].filter(([, j]) => Date.now() - j.at < 60_000).map(([id, j]) => ({ id, kind: j.kind, trip: j.trip }));
export function pageFileDone(id: string, r: { name?: string; body?: string; error?: string }) { const j = jobs.get(id); if (!j) return false; jobs.delete(id); j.done(r); return true; }
/** Asks the planner's page in the portal to build a file of the trip in front (`kind`: phone, kml, gpx); answers with its
 *  name and content, or why not (no page answered in time). */
export function pageFile(kind: string, trip: string, ms = 30_000): Promise<{ name: string; body: string }> {
  const id = `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { jobs.delete(id); reject(new Error("the planner's page didn't answer (it needs to be open in the window)")); }, ms);
    jobs.set(id, { kind, trip, at: Date.now(), done: (r) => { clearTimeout(timer); if (r.error || typeof r.body !== "string") reject(new Error(r.error || "the page couldn't make it")); else resolve({ name: text(r.name, 120) || `${trip}.${kind}`, body: r.body }); } });
  });
}

// ---- The photos, as the page has them (they're read from Drive or folders on this computer, in the page) ----

export interface PhotoSeen { key: string; name: string; t: string; lat?: number; lng?: number; near?: string; placed?: boolean; guessed?: boolean; video?: boolean; folder?: string }
const photosSeen = new Map<string, { at: number; photos: PhotoSeen[] }>();
export function photosReported(trip: string, list: unknown) {
  const photos = (Array.isArray(list) ? list : []).slice(0, 5000).flatMap((p: any): PhotoSeen[] => (p && typeof p.key === "string" && typeof p.name === "string" ? [{
    key: p.key.slice(0, 300), name: p.name.slice(0, 200), t: text(p.t, 30), ...(Number.isFinite(p.lat) && Number.isFinite(p.lng) ? { lat: +p.lat, lng: +p.lng } : {}),
    ...(p.near ? { near: text(p.near, 120) } : {}), ...(p.placed ? { placed: true } : {}), ...(p.guessed ? { guessed: true } : {}), ...(p.video ? { video: true } : {}), ...(p.folder ? { folder: text(p.folder, 120) } : {}),
  }] : []));
  photosSeen.set(trip, { at: Date.now(), photos });
}

// ---- The models that can plan, without starting anything ----

export interface ModelChoice { id: string; name: string; group: string; local: boolean; running: boolean }
const CLAUDE = [["default", "Claude (Claude Code's default)"], ["opus", "Claude Opus"], ["sonnet", "Claude Sonnet"], ["haiku", "Claude Haiku"]];
/** Ollama's models on this computer's disk (its manifests), read without asking or starting Ollama. */
function ollamaOnDisk(): string[] {
  const root = path.join(process.env.OLLAMA_MODELS || path.join(os.homedir(), ".ollama", "models"), "manifests", "registry.ollama.ai");
  const out: string[] = [];
  const dirs = (p: string) => { try { return fs.readdirSync(p, { withFileTypes: true }); } catch { return []; } };
  for (const ns of dirs(root)) if (ns.isDirectory()) for (const m of dirs(path.join(root, ns.name))) if (m.isDirectory()) for (const tag of dirs(path.join(root, ns.name, m.name))) if (tag.isFile()) out.push(`${ns.name === "library" ? "" : `${ns.name}/`}${m.name}:${tag.name}`);
  return out.sort();
}
/** Every model the planner offers for planning: Claude through Claude Code (when it's here), the providers with a key,
 *  the local servers that are running now, and Ollama's models on disk when Ollama isn't running. Never starts Ollama
 *  or Strata: a local server is only asked for its list when it already answers. */
export async function modelList(): Promise<{ models: ModelChoice[]; notes: string[] }> {
  const models: ModelChoice[] = [], notes: string[] = [];
  if (findClaude()) for (const [id, name] of (await portalClaude()) || CLAUDE) models.push({ id, name, group: "Claude through Claude Code", local: false, running: true });
  const cloud = await cloudModels().catch(() => ({ models: [], errors: {} }));
  for (const m of cloud.models) models.push({ id: m.id, name: m.name, group: { gemini: "Google Gemini", anthropic: "Anthropic API", openai: "OpenAI API", openrouter: "OpenRouter" }[m.provider] || m.provider, local: false, running: true });
  const running = await detectLocalModels().catch(() => []);
  for (const m of running) models.push({ id: m.id, name: m.name, group: m.server, local: true, running: true });
  const shared = portal()?.models ? portal() : null, ollama = shared?.ollamaUrl || OLLAMA_URL;
  if (!running.some((m) => m.id.startsWith("local|ollama|"))) for (const name of ollamaOnDisk()) models.push({ id: `local|ollama|${ollama}|${name}`, name, group: "Ollama (not running)", local: true, running: false });
  const strata = readSettings().strataModel;
  if (strata && !running.some((m) => m.server === "Strata")) notes.push(`Strata isn't running; it last ran ${strata}. It's started in the planner's Settings → Local models (it uses the graphics card), and its model can be picked once it runs.`);
  return { models, notes };
}
/** The model they named, from the list: by its id, its name, or part of it. Throws with the choices when it's not one. */
export async function resolveModel(said: string): Promise<ModelChoice | null> {
  const s = said.trim().toLowerCase();
  if (!s || ["chat", "same", "claude", "default", "opus", "sonnet", "haiku"].includes(s)) return null;
  const { models } = await modelList(), flat = (x: string) => x.toLowerCase().replace(/[^a-z0-9.]+/g, "");
  const hit = models.find((m) => m.id.toLowerCase() === s) || models.find((m) => m.name.toLowerCase() === s) || models.find((m) => flat(m.name) === flat(s));
  if (hit) return hit;
  const some = models.filter((m) => flat(m.name).includes(flat(s)) || flat(m.id).includes(flat(s)));
  if (some.length === 1) return some[0];
  throw new Error(`${some.length ? `More than one model matches "${said}"` : `No model the planner offers matches "${said}"`}: ${(some.length ? some : models).slice(0, 25).map((m) => `${m.name} (${m.group})`).join("; ") || "none found"}. Ask the user which one. Nothing was changed.`);
}

export function voiceTools(h: { call: (name: string, args: Record<string, unknown>, run: Run) => ReturnType<Tool["run"]> }): Tool[] {
  // ---- The packing list ----
  const packingTool: Tool = {
    name: "packing", label: "Looking at the packing list", saying: "One moment.",
    description: "The packing list of the trip in front, as the planner's Packing list window has it: the items it suggests from the trip (by category: Documents & money, Electronics, Clothes, Toiletries & health) and the travelers' own items, each ticked as packed or not. list: all of it, or one category (\"what's in Clothes?\"). left: what isn't packed yet (\"what's left to pack?\"). add: their own items. remove: one of their own items. tick / untick: items as packed or not (\"I've packed the passport and the charger\"), or a whole category. Ticks and items are for the whole group: the page keeps no list per person. Written into the planner at once (trip_undo takes it back).",
    parameters: {
      type: "object",
      properties: {
        trip: TRIP,
        action: { type: "string", enum: ["list", "left", "add", "remove", "tick", "untick"] },
        items: { type: "array", items: { type: "string" }, description: "The items, as said (\"passport\", \"phone charger\")." },
        category: { type: "string", description: "For list, left, tick and untick: a category (\"clothes\"), instead of or with items." },
      },
      required: ["action"],
    },
    async run(args, { ctx }) {
      const chat = text(ctx.chat, 80), t = await pickTrip(bare(args.trip), chat), before = structuredClone(t), action = text(args.action, 10) || "list";
      const locs = new Map<unknown, { cc?: string; country?: string; lat?: number } | null>();
      for (const s of t.stays.filter((x) => String(x.city || "").trim())) locs.set(s, await locateTown(String(s.city)).catch(() => null) as never);
      const groups = packingList((t.itinerary?.days ? t.itinerary : { days: [] }) as never, t.stays, (s) => locs.get(s) || null);
      const packed: Record<string, boolean> = t.packed && typeof t.packed === "object" ? t.packed : {}, extra: string[] = Array.isArray(t.packingExtra) ? t.packingExtra : [];
      const all = [...groups.map((g) => ({ title: g.title, items: g.items.map((i) => i.text) })), { title: "Your own", items: extra }];
      const cat = text(args.category, 60), inCat = cat ? all.filter((g) => names(cat, g.title)) : all;
      if (cat && !inCat.length) throw new Error(`The packing list's categories are ${all.map((g) => g.title).join(", ")}; "${cat}" isn't one. Nothing was changed.`);
      const said = (Array.isArray(args.items) ? args.items : []).map((x) => text(x, 80)).filter(Boolean).slice(0, 30);
      const done = (x: string) => !!packed[x];
      if (action === "list" || action === "left") {
        const rows = inCat.map((g) => ({ ...g, items: g.items.filter((x) => action === "list" || !done(x)) })).filter((g) => g.items.length);
        const count = all.flatMap((g) => g.items), ticked = count.filter(done).length;
        return {
          open: target(t, { view: "packing" }),
          text: [`Packing list of "${t.saveName || "the trip"}": ${ticked} of ${count.length} packed.`,
            rows.length ? rows.map((g) => `${g.title}: ${g.items.map((x) => (action === "list" ? `${x}${done(x) ? " (packed)" : ""}` : x)).join("; ")}`).join("\n") : action === "left" ? "Everything is packed." : "Nothing in it.",
            "Answer in a sentence or two (read out what's left if they asked)."].join("\n"),
        };
      }
      let label: string;
      if (action === "add") {
        if (!said.length) throw new Error("Say which items to add (items). Nothing was changed.");
        const fresh = said.filter((x) => !all.some((g) => g.items.some((y) => y.toLowerCase() === x.toLowerCase())));
        if (!fresh.length) throw new Error(`${listSaid(said)} ${said.length === 1 ? "is" : "are"} on the list already. Nothing was changed.`);
        t.packingExtra = [...extra, ...fresh];
        label = `Packing list: added ${listSaid(fresh)}`;
      } else if (action === "remove") {
        const gone = said.map((x) => extra.find((y) => names(x, y)));
        if (!said.length || gone.some((x) => !x)) throw new Error(`Only their own items can be taken off (${extra.join(", ") || "they have none"}); the suggested ones can be ticked instead. Nothing was changed.`);
        t.packingExtra = extra.filter((y) => !gone.includes(y));
        if (!t.packingExtra.length) delete t.packingExtra;
        for (const x of gone) delete packed[x!];
        label = `Packing list: took ${listSaid(gone as string[])} off`;
      } else if (action === "tick" || action === "untick") {
        const pool = inCat.flatMap((g) => g.items);
        const hit = said.length ? said.map((x) => pool.find((y) => names(x, y))) : cat ? pool : [];
        if (!hit.length) throw new Error("Say which items (items) or which category (category). Nothing was changed.");
        const missing = said.filter((_, k) => !hit[k]);
        if (missing.length) throw new Error(`Not on the packing list: ${listSaid(missing)}. It has: ${pool.join("; ")}. To add one, use add. Nothing was changed.`);
        for (const x of hit) { if (action === "tick") packed[x!] = true; else delete packed[x!]; }
        t.packed = packed;
        label = `Packing list: ${listSaid(hit as string[])} ${action === "tick" ? "packed" : "not packed"}`;
      } else throw new Error('action is "list", "left", "add", "remove", "tick" or "untick".');
      await commit(t, label, chat, undefined, before);
      const count = [...groups.flatMap((g) => g.items.map((i) => i.text)), ...(t.packingExtra || [])];
      return { open: target(t, { view: "packing" }), text: `Done, in the planner (the user sees it; trip_undo takes it back): ${label}. ${count.filter((x) => t.packed?.[x]).length} of ${count.length} packed now. Say it in a sentence.` };
    },
  };

  // ---- Ideas & notes ----
  const ideaLines = (t: Trip) => String(t.ideas || "").split("\n").map((l) => l.trim()).filter(Boolean);
  const findIdea = (lines: string[], said: string) => {
    const raw = said.replace(/^idea:/i, "").trim();
    if (/^\d+$/.test(raw) && lines[+raw - 1]) return +raw - 1;
    const k = lines.findIndex((l) => names(raw, l));
    if (k < 0) throw new Error(`No idea matches "${said}". The ideas are: ${lines.map((l, i) => `${i + 1}. ${l}`).join("; ") || "none yet"}. Nothing was changed.`);
    return k;
  };
  const ideasTool: Tool = {
    name: "ideas", label: "Looking at the ideas", saying: "One moment.",
    description: "The trip's Ideas & notes (the travelers' brainstorm under the trip's form: places someone recommended, things to decide, what to book), one idea a line. list: read them. add: write one or more down (\"note that Ken recommends Ichiran\"). remove: take one out (by its number or what it says). to_stop: put an idea on a day as a stop, through the day editing (trip_edit_day), at a time or where it fits best; the idea stays in the list unless remove_idea. Written into the planner at once (trip_undo takes it back).",
    parameters: {
      type: "object",
      properties: {
        trip: TRIP,
        action: { type: "string", enum: ["list", "add", "remove", "to_stop"] },
        idea: { type: "string", description: "For add: what to write. For remove and to_stop: which idea, by its number or what it says." },
        place: { type: "string", description: "For to_stop: the place to add, when the idea says more than its name (\"Ichiran Shibuya\")." },
        time: { type: "string", description: "For to_stop: HH:MM, if they said a time; leave out for where it fits best." },
        remove_idea: { type: "boolean", description: "For to_stop: true to take the idea out of the list once it's on the day." },
        ...DAY,
      },
      required: ["action"],
    },
    async run(args, run) {
      const { ctx } = run, chat = text(ctx.chat, 80), t = await pickTrip(bare(args.trip), chat), before = structuredClone(t), action = text(args.action, 10) || "list";
      const lines = ideaLines(t);
      if (action === "list") return { open: target(t, { view: "ideas" }), text: lines.length ? `Ideas & notes of "${t.saveName || "the trip"}":\n${lines.map((l, i) => `${i + 1}. ${l}`).join("\n")}\nAnswer in a sentence or two.` : `"${t.saveName || "The trip"}" has no ideas noted yet.` };
      const said = text(args.idea, 600);
      if (action === "add") {
        if (!said) throw new Error("Say what to note (idea). Nothing was changed.");
        t.ideas = [String(t.ideas || "").trim(), said].filter(Boolean).join("\n");
        await commit(t, `Ideas & notes: noted "${said}"`, chat, undefined, before);
        return { open: target(t, { view: "ideas" }), text: `Done, in the planner (trip_undo takes it back): noted "${said}" in Ideas & notes (${plural(lines.length + 1, "idea")} now). Say it in a sentence.` };
      }
      if (!said) throw new Error("Say which idea (idea: its number or what it says). Nothing was changed.");
      const k = findIdea(lines, said), idea = lines[k];
      if (action === "remove") {
        t.ideas = lines.filter((_, i) => i !== k).join("\n");
        await commit(t, `Ideas & notes: took "${idea}" out`, chat, undefined, before);
        return { open: target(t, { view: "ideas" }), text: `Done, in the planner (trip_undo takes it back): took "${idea}" out of Ideas & notes. Say it in a sentence.` };
      }
      if (action === "to_stop") {
        const place = text(args.place, 120) || idea.replace(/https?:\/\/\S+/g, "").split(/\s[-–—:(]\s?|\s*\(/)[0].trim().slice(0, 120);
        const r = await h.call("edit_day", { trip: args.trip, day: args.day, date: args.date, stop: args.stop, nth: args.nth, changes: [{ do: "add", place, ...(has(args.time) ? { time: text(args.time, 10) } : {}), note: idea }] }, run);
        if (args.remove_idea === true) {
          const now = await pickTrip("", chat), was = structuredClone(now), left = ideaLines(now).filter((l) => l !== idea);
          now.ideas = left.join("\n");
          await commit(now, `Ideas & notes: took "${idea}" out (it's on the day now)`, chat, undefined, was);
          return { ...r, text: `${r.text}\nThe idea "${idea}" was taken out of Ideas & notes too (two changes: trip_undo with steps 2 takes both back).` };
        }
        return { ...r, text: `${r.text}\nThe idea "${idea}" stays in Ideas & notes (say if it should go: trip_ideas remove).` };
      }
      throw new Error('action is "list", "add", "remove" or "to_stop".');
    },
  };

  // ---- The journal ----
  const journalTool: Tool = {
    name: "journal", label: "Looking at the journal", saying: "One moment.",
    description: "The trip's Journal: what they really did each day, a few loose lines per day (the planner's Journal window). read: one day's entry (the day shown or talked about, or one named), or all of them. write: the entry for a day as they say it (\"for today: we skipped the museum and had a long lunch by the lake\"); with append it's added to what's there, otherwise a day that has an entry is asked about first, as it would be replaced. clear: empty a day's entry (asked first). Written into the planner at once (trip_undo takes it back). Working a day out from its entry (\"how the day really went\") is done in the planner's Journal window.",
    parameters: {
      type: "object",
      properties: {
        trip: TRIP,
        action: { type: "string", enum: ["read", "write", "clear"] },
        all: { type: "boolean", description: "For read: every day's entry." },
        text: { type: "string", description: "For write: the entry, in their words." },
        append: { type: "boolean", description: "For write: add to the day's entry instead of replacing it." },
        confirm: { type: "string", description: "Only the code this tool gave, after the user said yes to replacing or clearing an entry." },
        ...DAY,
      },
      required: ["action"],
    },
    async run(args, { ctx }) {
      const chat = text(ctx.chat, 80), t = await pickTrip(bare(args.trip), chat), before = structuredClone(t), action = text(args.action, 10) || "read";
      const journal: Record<string, { text: string; at: number; done?: string[] }> = t.journal && typeof t.journal === "object" ? t.journal : {};
      const days = daysOf(t);
      if (action === "read" && args.all === true) {
        const written = days.map((d, i) => ({ d, i, e: journal[d.date] })).filter((x) => x.e?.text?.trim());
        return { open: target(t, { view: "journal" }), text: written.length ? `Journal of "${t.saveName || "the trip"}":\n${written.map(({ d, i, e }) => `Day ${i + 1}, ${dayName(d.date)}, ${town(d.city)}: ${e!.text.trim()}${e!.done?.length ? ` (ticked as done: ${e!.done.join(", ")})` : ""}`).join("\n")}\nAnswer in a sentence or two.` : "Nothing is written in the journal yet." };
      }
      const i = whichDay(t, dayArgs(args), ctx.view, chat), d = days[i], label = dayLabel(days, i), e = journal[d.date];
      remember(chat, { day: i + 1 });
      if (action === "read") return { open: target(t, { view: "journal", day: i + 1 }), text: e?.text?.trim() ? `The journal for ${label}: ${e.text.trim()}${e.done?.length ? ` (ticked as done: ${e.done.join(", ")})` : ""}${t.actual?.[d.date] ? " (the day as it really went has been worked out from it)" : ""}` : `Nothing is written in the journal for ${label}.` };
      let label2: string;
      if (action === "write") {
        const said = text(args.text, 4000);
        if (!said) throw new Error("Say what to write (text). Nothing was changed.");
        const append = args.append === true && !!e?.text?.trim();
        if (e?.text?.trim() && !append) {
          const q = confirmFirst(ctx, `journal:${t.saveName}:${d.date}`, args.confirm, `${label.replace(/^d/, "D")} already has a journal entry ("${e.text.trim().slice(0, 120)}${e.text.trim().length > 120 ? "…" : ""}"). Replace it, or add to it?`);
          if (q) return { text: `${q} (To add to it instead, call again with append: true.)` };
        }
        journal[d.date] = { ...(e || {}), text: append ? `${e!.text.trim()}\n${said}` : said, at: Date.now() };
        label2 = `Journal, ${label}: ${append ? "added" : "wrote"} "${said.slice(0, 80)}${said.length > 80 ? "…" : ""}"`;
      } else if (action === "clear") {
        if (!e?.text?.trim()) throw new Error(`Nothing is written in the journal for ${label}. Nothing was changed.`);
        const q = confirmFirst(ctx, `journal-clear:${t.saveName}:${d.date}`, args.confirm, `Clear the journal entry for ${label} ("${e.text.trim().slice(0, 80)}")?`);
        if (q) return { text: q };
        if (e.done?.length) journal[d.date] = { ...e, text: "", at: Date.now() }; else delete journal[d.date];
        label2 = `Journal, ${label}: cleared`;
      } else throw new Error('action is "read", "write" or "clear".');
      t.journal = Object.keys(journal).length ? journal : undefined;
      if (!t.journal) delete t.journal;
      await commit(t, label2, chat, undefined, before);
      return { open: target(t, { view: "journal", day: i + 1 }), text: `Done, in the planner (the user sees it; trip_undo takes it back): ${label2}. Say it in a sentence.` };
    },
  };

  // ---- Photos ----
  const photosTool: Tool = {
    name: "photos", label: "Looking at the photos", saying: "Let me look at the photos.",
    description: "The trip's photos and videos as the planner's page has them (from its Photos window: Google Drive folders or folders on this computer): list which there are on a day (by when they were taken) or near a place, how many in all, and put one on the map at a place (\"the photo from 10:32 was at the Chapel Bridge\") or mark it as one that can't be placed. Photos are never added by voice: folders are added in the Photos window. The page reads the photos: when it hasn't yet, this opens the Photos window; ask again a moment later.",
    parameters: {
      type: "object",
      properties: {
        trip: TRIP,
        action: { type: "string", enum: ["list", "place", "skip"] },
        place: { type: "string", description: "For list: only those near this place or town. For place: where the photo was taken, as heard." },
        photo: { type: "string", description: "For place and skip: which photo, by its file name, its time (\"10:32\") or its number in the last list." },
        ...DAY,
      },
      required: ["action"],
    },
    async run(args, { ctx }) {
      const chat = text(ctx.chat, 80), t = await pickTrip(bare(args.trip), chat), before = structuredClone(t), action = text(args.action, 10) || "list", name = t.saveName || "";
      const seen = photosSeen.get(name);
      if (!seen) return { open: target(t, { view: "photos" }), text: `The planner's page hasn't read this trip's photos yet${ctx.view ? ": the Photos window is opening, which reads them. Ask again in a moment." : " (the planner isn't open in this window: show the trip first with trip_show)."}${Array.isArray(t.photoFolders) && t.photoFolders.length ? ` The trip has ${plural(t.photoFolders.length, "photo folder")}.` : " The trip has no photo folders: they're added in the Photos window, by hand."}` };
      const days = daysOf(t), all = seen.photos;
      let list = all;
      const pickedDay = has(args.day) || has(args.date) || has(args.stop) ? whichDay(t, dayArgs(args), ctx.view, chat) : -1;
      if (pickedDay >= 0) list = list.filter((p) => p.t.slice(0, 10) === days[pickedDay].date);
      const at = has(args.place) && action === "list" ? await matchPlaces(t, pickedDay >= 0 ? days[pickedDay] : undefined, [text(args.place, 120)]) : [];
      if (at[0]) {
        const p0 = at[0], km = (p: PhotoSeen) => (p.lat != null && p0.lat != null ? Math.hypot((p.lng! - p0.lng!) * Math.cos(p0.lat * Math.PI / 180), p.lat - p0.lat) * 111.2 : Infinity);
        list = list.filter((p) => (p.near && names(p0.name, p.near)) || km(p) < 1.5);
      }
      const line = (p: PhotoSeen, k: number) => `${k + 1}. ${p.name}${p.video ? " (video)" : ""}, ${p.t ? `${dayName(p.t.slice(0, 10))} ${p.t.slice(11, 16)}` : "no time"}${p.near ? `, near ${p.near}${p.guessed ? " (by the plan)" : ""}` : p.lat != null ? ", on the map" : ", no spot"}`;
      if (action === "list") {
        const where = [pickedDay >= 0 ? dayLabel(days, pickedDay) : "", at[0] ? `near ${at[0].name}` : ""].filter(Boolean).join(", ");
        return { open: target(t, { view: "photos" }), text: `${plural(list.length, "photo")}${where ? ` from ${where}` : ""} (of ${all.length} in all, as the page read them):\n${list.slice(0, 40).map(line).join("\n")}${list.length > 40 ? `\n…and ${list.length - 40} more` : ""}\nAnswer in a sentence: how many, and when or where.` };
      }
      const said = text(args.photo, 120);
      if (!said) throw new Error("Say which photo (photo: its name, its time or its number). Nothing was changed.");
      const pool = list.length ? list : all, byTime = /^\d{1,2}:\d{2}$/.test(said) ? pool.filter((p) => p.t.slice(11, 16) === said.padStart(5, "0")) : [];
      const hits = /^\d+$/.test(said) && pool[+said - 1] ? [pool[+said - 1]] : byTime.length ? byTime : pool.filter((p) => p.name.toLowerCase().includes(said.toLowerCase()));
      if (hits.length !== 1) throw new Error(`${hits.length ? `More than one photo matches "${said}"` : `No photo matches "${said}"`}: ${(hits.length ? hits : pool).slice(0, 15).map(line).join("; ")}. Ask the user which. Nothing was changed.`);
      const p = hits[0], spots: Record<string, unknown> = t.photoSpots && typeof t.photoSpots === "object" ? t.photoSpots : (t.photoSpots = {});
      let label: string;
      if (action === "skip") { spots[p.key] = { skip: true }; label = `Photos: ${p.name} marked as one that can't be placed`; }
      else if (action === "place") {
        const heard = text(args.place, 120);
        if (!heard) throw new Error("Say where it was taken (place). Nothing was changed.");
        const day = days.find((d) => d.date === p.t.slice(0, 10)), [m] = await matchPlaces(t, day, [heard]);
        if (m?.lat == null) throw new Error(`"${heard}" couldn't be found on the map. Nothing was changed.`);
        spots[p.key] = { lat: m.lat, lng: m.lng };
        label = `Photos: ${p.name} placed at ${m.name}${m.name !== heard ? ` ("${heard}")` : ""}`;
      } else throw new Error('action is "list", "place" or "skip".');
      await commit(t, label, chat, undefined, before);
      return { open: target(t, { view: "photos" }), text: `Done, in the planner (trip_undo takes it back): ${label}. Say it in a sentence.` };
    },
  };

  // ---- The models ----
  const modelsTool: Tool = {
    name: "models", label: "Looking at the models", saying: "Looking at the models.",
    description: "Lists every model the planner can plan with (Claude through Claude Code, the providers with a key, the local models that are running, and Ollama's models on this computer while Ollama isn't running), and which one plans the trip in front's days and routes. Nothing is started to find them. To pick one: trip_settings with model (or route_model) set to its name as listed.",
    parameters: { type: "object", properties: { trip: TRIP } },
    async run(args, { ctx }) {
      const t = await pickTrip(bare(args.trip), text(ctx.chat, 80)).catch(() => null), { models, notes } = await modelList();
      const groups = [...new Set(models.map((m) => m.group))];
      const now = (id: unknown) => models.find((m) => m.id === id)?.name || (id ? String(id).split("|").at(-1) : "");
      return {
        text: [t ? `"${t.saveName || "The trip"}" is planned with ${now(t.model) || "Claude Code's default"}${t.routeModel ? `, routes with ${now(t.routeModel)}` : ""}.` : "",
          models.length ? `Models the planner can plan with:\n${groups.map((g) => `${g}: ${models.filter((m) => m.group === g).map((m) => m.name).join(", ")}`).join("\n")}` : "The planner has no model to plan with: Claude Code isn't on this computer, no provider has a key, and no local model server is running.",
          models.some((m) => !m.running) ? "The ones under \"not running\" are local: planning with one starts its server, which uses the graphics card; say so if the user picks one." : "",
          ...notes, "Say in a sentence or two which there are (the groups, not every name unless asked)."].filter(Boolean).join("\n"),
      };
    },
  };

  // ---- How long from one place to another, looked up ----
  const WAYS: Record<string, { mode: RouteMode; said: string }> = { car: { mode: "car", said: "by car" }, transit: { mode: "transit", said: "by public transport (bus, tram, metro)" }, train: { mode: "train", said: "by train" }, ferry: { mode: "ferry", said: "by boat" }, lift: { mode: "lift", said: "by cable car or funicular" }, foot: { mode: "foot", said: "on foot" }, bike: { mode: "bike", said: "by bike" } };
  const travelTool: Tool = {
    name: "travel_time", label: "Looking up the way", saying: "Let me look that up.",
    description: "How long it really takes from one place to another, and how far: both places are looked up on the map (names as heard are matched to real places near the trip) and the way is asked of the planner's routing (roads, paths, and public transport, trains, boats and cable cars where the timetables know them). Use it for EVERY question about how long it takes or how far it is between two places (\"how long from the hotel to the Rigi?\", \"how far is it to Vitznau by boat?\"); never answer those from memory or estimate. Either place may be left out for the stop or place shown or talked about last (\"how long from here to there?\"). way: car, transit, train, ferry, lift, foot or bike; left out: the trip's way of getting around (on foot when it's close). Says exactly what was matched, and when there's no route or a place isn't found, says that instead of guessing.",
    parameters: {
      type: "object",
      properties: {
        trip: TRIP,
        from: { type: "string", description: "Where from, as heard. Leave out for the place on screen or talked about last." },
        to: { type: "string", description: "Where to, as heard. Leave out for the place on screen or talked about last." },
        way: { type: "string", enum: Object.keys(WAYS), description: "How they'd go. Leave out for the trip's own way of getting around." },
        ...DAY,
      },
    },
    async run(args, { ctx }) {
      const chat = text(ctx.chat, 80), t = await pickTrip(bare(args.trip), chat), days = daysOf(t);
      const di = days.length && (has(args.day) || has(args.date) || has(args.stop)) ? whichDay(t, dayArgs(args), ctx.view, chat) : -1, d = di >= 0 ? days[di] : undefined;
      const last = recalled(chat)?.place || "";
      const fromSaid = text(args.from, 120) || last, toSaid = text(args.to, 120) || (text(args.from) ? last : "");
      if (!fromSaid || !toSaid || norm(fromSaid) === norm(toSaid)) throw new Error("Say both places (from and to); only one of them can be left out, for the place talked about last.");
      /** A place as heard: a stop of the trip by its town, else matched near the trip, else nothing. */
      const find = async (said: string) => {
        try { const s = t.stays[findStay(t, said)], p = await where(s); if (p) return { name: town(s.city), ...p }; } catch { /* not a stop */ }
        const [m] = await matchPlaces(t, d, [said]);
        return m && m.lat != null && m.lng != null ? { name: m.name, lat: m.lat, lng: m.lng } : null;
      };
      const [a, b] = [await find(fromSaid), await find(toSaid)];
      const lost = [!a ? fromSaid : "", !b ? toSaid : ""].filter(Boolean);
      if (lost.length) return { text: `${listSaid(lost.map((x) => `"${x}"`))} couldn't be found on the map, so there's no looked-up way. Say exactly that, and ask for a fuller name (with the town); don't estimate.` };
      const km = Math.hypot((b!.lng - a!.lng) * Math.cos(((a!.lat + b!.lat) / 2) * Math.PI / 180), b!.lat - a!.lat) * 111.2;
      const around = text(t.getAround, 10), car = around === "car" || (around === "mixed" && km > 15) || (!around && overnight(t).some((s) => s.travel === "car"));
      const way = WAYS[text(args.way, 10)] || (km < 1.5 ? WAYS.foot : car ? WAYS.car : WAYS.transit);
      const r = await waitForRoute(way.mode, [a!.lat, a!.lng], [b!.lat, b!.lng], 25000).catch(() => undefined);
      remember(chat, { place: b!.name });
      const matched = `${a!.name}${norm(a!.name) !== norm(fromSaid) ? ` ("${fromSaid}")` : ""} to ${b!.name}${norm(b!.name) !== norm(toSaid) ? ` ("${toSaid}")` : ""}`;
      if (!r) return { text: `${matched}: the routing found no way ${way.said} between them${r === undefined ? " in time" : ""}. Say exactly that (no estimate), and offer another way (car, transit, train, ferry, foot).` };
      const rides = (r.rides || []).map((x: any) => [x.mode, x.name || x.line].filter(Boolean).join(" ")).filter(Boolean);
      return { text: `${matched}: ${hoursText(r.t / 3600)} ${way.said}, ${(r.d / 1000).toFixed(r.d < 10000 ? 1 : 0)} km${rides.length ? ` (${rides.join(", then ")})` : ""}, as the routing has it (not for a particular departure time). Say it in one sentence, with the names as matched.` };
    },
  };

  return [packingTool, ideasTool, journalTool, photosTool, modelsTool, travelTool];
}

/** For the settings tool: a model named as listed ("Gemini 2.5 Flash", "qwen3:8b") as its id, and what to say about it. */
export async function modelArg(args: Record<string, unknown>): Promise<string> {
  let note = "";
  for (const k of ["model", "route_model"]) {
    if (!has(args[k])) continue;
    const m = await resolveModel(text(args[k], 200));
    if (!m) continue;
    args[k] = m.id;
    if (!m.running) note += ` ${m.name} is a local model that isn't running: planning with it starts ${m.group.replace(/ \(not running\)$/, "")}, which uses the graphics card (say so).`;
  }
  return note.trim();
}
