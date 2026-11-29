// The lines at a station, and a line with all its stops, for the map's place panel: clicking a station (a train or
// metro station, a tram or bus stop, a ferry terminal, a lift's station) lists the lines calling there; clicking one
// shows its whole way. A station's lines come from the map's downloaded line areas where the station lies in one
// (at once, nothing asked); anywhere else, and for a line's whole way, from OpenStreetMap through Overpass, asked as
// someone looks (two small queries), so it works without setting anything up. The public Overpass servers are often
// busy: both are asked at once and the first good answer counts; when neither answers, the panel says so. What they
// answered is kept on disk for a month (lines change rarely), so a station or a line is asked once, not after every
// start. (Flights aren't in OpenStreetMap: an airport lists the trains and buses that stop at it.)
import { USER_AGENT } from "../config";
import { OVERPASS } from "../trip/overpass";
import { diskCache } from "../util/disk-cache";
import { linesNear } from "./transit-lines";

export type RouteKind = "bus" | "tram" | "metro" | "train" | "boat" | "lift";
/** OpenStreetMap's route types as the map's kinds of line. */
const KIND: Record<string, RouteKind> = {
  bus: "bus", trolleybus: "bus", coach: "bus", tram: "tram", light_rail: "tram", subway: "metro", monorail: "metro",
  train: "train", railway: "train", ferry: "boat", funicular: "lift", aerialway: "lift",
};

/** A line at a station: both its directions as one (their route ids), with what says which line it is. */
export interface StationLine { ids: number[]; kind: RouteKind; ref: string; name: string; from: string; to: string; colour?: string; network?: string; operator?: string }
export interface LineStop { name: string; lat: number; lng: number; /** Kilometres from the first stop, as the crow flies from stop to stop. */ km: number }
/** One direction of a line with all its stops in order, and what OpenStreetMap says about it. */
export interface LineDetails {
  id: number; kind: RouteKind; ref: string; name: string; from: string; to: string; colour?: string;
  operator?: string; network?: string; /** "every 10 min" */ interval?: string; /** "45 min" end to end */ duration?: string;
  hours?: string; website?: string; wheelchair?: boolean;
  stops: LineStop[];
}

const KEEP = 30 * 864e5;
const km = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], (a[1] - b[1]) * Math.cos((a[0] * Math.PI) / 180)) * 111.2;
const colourOf = (c: unknown) => { const s = String(c || "").trim(); return /^#[0-9a-f]{3,8}$/i.test(s) ? s : /^[a-z]{3,20}$/i.test(s) ? s.toLowerCase() : ""; };

/** Both servers at once, the first good answer. */
async function overpass(q: string, ms = 30000): Promise<any[]> {
  const ask = async (url: string) => {
    const res = await fetch(url, { method: "POST", body: new URLSearchParams({ data: q }), headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(ms) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = (await res.json()) as any;
    if (!Array.isArray(json.elements)) throw new Error("no answer");
    return json.elements as any[];
  };
  try { return await Promise.any(OVERPASS.map(ask)); }
  catch (e) { throw new Error(`OpenStreetMap's servers for transport lines are busy right now (${String(((e as AggregateError).errors?.[0] as Error)?.message || "no answer")}).`); }
}

/** What was answered, by what was asked: on disk, the oldest dropped past 600. Two asking the same at once share one
 *  question. */
const kept = diskCache<{ at: number; value: unknown }>("station-lines.json");
const asking = new Map<string, Promise<unknown>>();
async function keep<T>(key: string, get: () => Promise<T>): Promise<T> {
  const k = kept.data[key];
  if (k && Date.now() - k.at < KEEP) return k.value as T;
  const running = asking.get(key);
  if (running) return running as Promise<T>;
  const ask = get().then((value) => {
    kept.data[key] = { at: Date.now(), value };
    const keys = Object.keys(kept.data);
    if (keys.length > 600) for (const old of keys.sort((a, b) => kept.data[a].at - kept.data[b].at).slice(0, keys.length - 600)) delete kept.data[old];
    kept.save();
    return value;
  }).finally(() => asking.delete(key));
  asking.set(key, ask);
  return ask;
}

/** A downloaded line's label ("5 · Kriens – Luzern", "RB 2 · Zwickau => Plauen => Adorf", "S41", "Yamanote Line") as
 *  a line's number, name and ends (the first and the last place its name goes through). */
export function fromLabel(n: string): { ref: string; name: string; from: string; to: string } {
  const [head, ...rest] = n.split(" · "), tail = rest.join(" · ").trim();
  const ref = tail || /^[\p{L}\p{N}.\-/]{1,6}$/u.test(head.trim()) ? head.trim() : "";
  const name = tail || (ref ? "" : n.trim()), ends = name.split(/\s+(?:–|=>|→|<=>)\s+/);
  return { ref, name, ...(ends.length >= 2 ? { from: ends[0].trim(), to: ends[ends.length - 1].trim() } : { from: "", to: "" }) };
}

/** How far around a station its stops and platforms are looked for (metres), by what it is. */
export function reach(kind: string): number {
  return /aerodrome|airport/.test(kind) ? 700 : /bus_stop|tram_stop|platform|stop_position/.test(kind) ? 70 : /bus_station|ferry/.test(kind) ? 200 : 260;
}

const num = (ref: string) => { const m = ref.match(/\d+/); return m ? +m[0] : Infinity; };
const ORDER: RouteKind[] = ["train", "metro", "tram", "bus", "boat", "lift"];

/** The lines calling at the stops and platforms within `metres` of a point: each line once (its directions together),
 *  trains first, by number. */
export async function linesAt(lat: number, lng: number, metres: number): Promise<StationLine[]> {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new Error("Not a place on the map.");
  const r = Math.max(30, Math.min(900, Math.round(metres))), at = `${lat.toFixed(5)},${lng.toFixed(5)}`;
  const sorted = (lines: StationLine[]) => lines.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || num(a.ref) - num(b.ref) || a.ref.localeCompare(b.ref) || a.to.localeCompare(b.to)).slice(0, 120);
  // Downloaded already (Layers → Transport lines, or the trip's areas in the background): from there, at once. (Not
  // when it knows of no line there: a stop the download left out is still asked for.)
  const local = linesNear(lat, lng, r);
  if (local?.length) return sorted(local.filter((l) => l.r?.length).map((l) => ({ ids: l.r!, kind: l.k, ...fromLabel(l.n), ...(l.c ? { colour: l.c } : {}) })));
  return keep(`at|${at}|${r}`, async () => {
    // (Each kind of stop by its own tag: asked by a pattern over the tags' names, the servers go through every tag
    // of everything around, which is the slowest way to ask them.)
    const near = `(around:${r},${at})`;
    const q = `[out:json][timeout:25];
      (node${near}["public_transport"]; way${near}["public_transport"];
       node${near}["railway"~"^(station|halt|tram_stop|stop)$"]; node${near}["highway"="bus_stop"];
       node${near}["amenity"~"^(bus_station|ferry_terminal)$"]; node${near}["aerialway"="station"];)->.s;
      (rel(bn.s)["type"="route"]; rel(bw.s)["type"="route"];);
      out tags 400;`;
    const lines = new Map<string, StationLine>();
    for (const e of await overpass(q)) {
      const t = e.tags || {}, kind = KIND[String(t.route || "")];
      if (e.type !== "relation" || !kind) continue;
      const ref = String(t.ref || "").trim(), from = String(t.from || "").trim(), to = String(t.to || "").trim();
      // (Its two directions are one line: the same number between the same two ends.)
      const key = `${kind}|${ref || t.name || e.id}|${[from, to].sort().join("|")}`;
      const have = lines.get(key);
      if (have) { have.ids.push(e.id); continue; }
      const colour = colourOf(t.colour || t.color);
      lines.set(key, {
        ids: [e.id], kind, ref, name: String(t.name || "").trim(), from, to,
        ...(colour ? { colour } : {}), ...(t.network ? { network: String(t.network) } : {}), ...(t.operator ? { operator: String(t.operator) } : {}),
      });
    }
    return sorted([...lines.values()]);
  });
}

/** "every 10 min", "45 min", "1 h 20" from OpenStreetMap's "10", "00:45", "01:20:00". */
function minutes(v: unknown): number {
  const s = String(v || "").trim();
  if (/^\d+$/.test(s)) return +s;
  const m = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  return m ? +m[1] * 60 + +m[2] : 0;
}
const span = (min: number) => (min >= 60 ? `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60}` : ""}` : `${min} min`);

/** One direction of a line: its stops in order (a stop's halt and its platform are one stop), with what's known of it. */
export function lineDetails(id: number): Promise<LineDetails> {
  if (!Number.isInteger(id) || id <= 0) throw new Error("No such line.");
  return keep(`line|${id}`, async () => {
    const els = await overpass(`[out:json][timeout:40]; rel(id:${id}); out body; node(r); out qt; way(r); out center tags qt;`, 45000);
    const route = els.find((e) => e.type === "relation" && e.id === id);
    if (!route) throw new Error("OpenStreetMap doesn't have this line (any more).");
    const node = new Map<number, any>(els.filter((e) => e.type === "node").map((e) => [e.id, e]));
    const way = new Map<number, any>(els.filter((e) => e.type === "way").map((e) => [e.id, e]));
    const stops: LineStop[] = [];
    for (const m of route.members || []) {
      if (!/stop|platform/.test(String(m.role || ""))) continue;
      const el = m.type === "node" ? node.get(m.ref) : m.type === "way" ? way.get(m.ref) : null;
      const lat = el?.lat ?? el?.center?.lat, lng = el?.lon ?? el?.center?.lon;
      if (typeof lat !== "number" || typeof lng !== "number") continue;
      const name = String(el.tags?.name || el.tags?.["name:en"] || el.tags?.ref || "").trim(), prev = stops[stops.length - 1];
      if (prev && ((name && prev.name === name) || km([prev.lat, prev.lng], [lat, lng]) < 0.04)) { if (!prev.name) prev.name = name; continue; }
      stops.push({ name, lat: +lat.toFixed(5), lng: +lng.toFixed(5), km: prev ? +(prev.km + km([prev.lat, prev.lng], [lat, lng])).toFixed(1) : 0 });
    }
    const t = route.tags || {}, colour = colourOf(t.colour || t.color), every = minutes(t.interval), long = minutes(t.duration);
    const site = String(t.website || t["contact:website"] || t.url || "").split(";")[0].trim();
    return {
      id, kind: KIND[String(t.route || "")] || "bus", ref: String(t.ref || "").trim(), name: String(t.name || "").trim(),
      from: String(t.from || stops[0]?.name || "").trim(), to: String(t.to || stops.at(-1)?.name || "").trim(),
      ...(colour ? { colour } : {}), ...(t.operator ? { operator: String(t.operator) } : {}), ...(t.network ? { network: String(t.network) } : {}),
      ...(every ? { interval: `every ${span(every)}` } : {}), ...(long ? { duration: span(long) } : {}),
      ...(t.opening_hours ? { hours: String(t.opening_hours) } : {}), ...(/^https?:\/\//.test(site) ? { website: site } : {}),
      ...(t.wheelchair === "yes" ? { wheelchair: true } : {}),
      stops,
    };
  });
}
