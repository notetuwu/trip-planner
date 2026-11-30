// Geocoding with a disk cache and a queue in lanes (Nominatim and Photon, and Geoapify when a key is set, side by side); the page polls for results.
import type { GeoHit, GeoQuery, LatLng, ReverseHit } from "../../shared/types";
import { errMsg } from "../config";
import { diskCache } from "../util/disk-cache";
import { readSettings } from "../settings";
import { geoapify, geoapifyHit, nominatim, nominatimHit, photon, photonHit } from "./providers";

export type GeoEntry = GeoHit | ReverseHit | null;
export const geoCache = diskCache<GeoEntry | number>("geocode.json");
// Cache v2 added the Photon fallback: retry everything v1 couldn't find. v3 prefers a town's own point over the middle
// of its municipality: look up again what was answered with a boundary. v4 prefers the town over a region that has
// its name among others (bestHit): look up again regions that were found under another name.
if (geoCache.data.__v !== 4) {
  const v0 = geoCache.data.__v;
  for (const k of Object.keys(geoCache.data)) {
    const v = geoCache.data[k];
    const boundary = v && typeof v === "object" && (v as GeoHit).kind === "administrative";
    if (v === null || (v0 === 2 && boundary) || (boundary && !sameWord(String((v as GeoHit).name || ""), k.split("|")[0]))) delete geoCache.data[k];
  }
  geoCache.data.__v = 4;
}

/**
 * The best of Nominatim's answers: the first, except that a municipality's boundary gives way to the town of the same
 * name. A boundary's point is the middle of its area, which for a village like Hallstatt is up in the mountains,
 * kilometres from the village itself.
 */
export function bestHit(hits: any[], q = "") {
  let [first] = hits;
  if (!first) return undefined;
  const cat = (h: any) => h.category || h.class;
  // A region that only carries the name among its others gives way to the town itself: "Bolzano, Italy" is first the
  // province of South Tyrol (one of its names is Bolzano), whose middle is by Merano, 25 km from the city.
  const wanted = sameName(q.split(",")[0]);
  const named = (h: any) => [h.name, ...String(h.name || "").split(/\s+[-–\/]\s+/)].some((n) => sameName(String(n || "")) === wanted);
  if (wanted && first.place_rank != null && first.place_rank < 13 && !named(first)) {
    first = hits.find((h) => h.place_rank >= 13 && h.place_rank <= 20 && named(h)) || first;
  }
  if (cat(first) === "boundary") return hits.find((h) => cat(h) === "place" && h.name === first.name) || first;
  return first;
}

/** A name for comparing: lower case, without accents or punctuation. */
const sameName = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** The "near" point (rounded to ~10 km) is part of the key only when given, so older cache entries stay valid. */
export const geoKey = (q: string, cc?: string, near?: LatLng | null, stop = false) =>
  `${String(q).trim().toLowerCase()}|${cc || ""}${near ? `|${(+near[0]).toFixed(1)},${(+near[1]).toFixed(1)}` : ""}${stop ? "|s2" : ""}`;

/**
 * `near` keeps results around that point, e.g. the town an itinerary stop is in, so a "Gasthaus zur Post"
 * is found in the right village rather than anywhere in the country.
 */
export async function geocodeOne(q: string, cc?: string, near?: LatLng | null, stop = false): Promise<GeoHit | null> {
  // A service that fails (refusing requests, down) hands over to the next one. Found by none while one of them
  // failed, the place is unknown rather than not there: that is thrown, so nobody keeps it as "not found".
  let failed: unknown = null;
  const or = (e: unknown) => { failed = failed || e; return null; };
  const hit = (await byNominatim(q, cc, near, stop).catch(or)) || (await byPhoton(q, cc, near).catch(or)) || (geoapifyKey() ? await byGeoapify(q, cc, near).catch(or) : null);
  if (!hit && failed) throw failed;
  return hit;
}

/** Nominatim: exact towns (the place, not the middle of its municipality), and for stops their website and names. */
/**
 * The name cut before extras saved places often carry ("GREEN BOWL 北浜 | COFFEE & SALAD", "LAMP LAMP produced by
 * SAMPLEWORKS 渋谷PARCO", "Steak Sample (Main shop)"), for when the whole name isn't found. Shorter guesses (only the
 * Japanese part, only the first words) were tried and gave wrong places, so there's just this one.
 */
export function nameVariants(q: string): string[] {
  const [name, ...rest] = q.split(",");
  const where = rest.length ? `,${rest.join(",")}` : "";
  const cut = name.replace(/\s*(\||｜|\s[-–—]\s|\(|（|\bproduced by\b|・).*$/i, "").trim();
  return cut && cut !== name.trim() ? [`${cut}${where}`] : [];
}

/** A found place's name shares a real word with the name looked up (so a cut-down name doesn't land on a stranger). */
export function sameWord(found: string, wanted: string) {
  const words = (wanted.split(",")[0].toLowerCase().match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々]{2,}|[\p{L}\p{N}]{4,}/gu) || []);
  const f = found.toLowerCase();
  return words.some((w) => f.includes(w));
}

async function byNominatim(q: string, cc?: string, near?: LatLng | null, stop = false): Promise<GeoHit | null> {
  const ask = async (text: string) => {
    const params = new URLSearchParams({ q: text, format: "jsonv2", limit: "3", addressdetails: "1", "accept-language": "en" });
    if (stop) { params.set("extratags", "1"); params.set("namedetails", "1"); } // its website and all its names
    if (cc) params.set("countrycodes", cc);
    if (near) {
      const [lat, lng] = near, d = 0.6; // roughly 50-65 km around the point
      params.set("viewbox", `${lng - d},${lat + d},${lng + d},${lat - d}`);
      params.set("bounded", "1");
    }
    return bestHit(await nominatim("search", params), text);
  };
  // The name as given, then other ways of writing it (see nameVariants). A shorter form only counts when it finds an
  // actual place (a shop, sight, park…), not a district or town that happens to share a word of the name.
  const first = await ask(q);
  if (first) return nominatimHit(first);
  for (const text of nameVariants(q)) {
    const hit = await ask(text);
    if (hit && !["place", "boundary", "highway"].includes(hit.category || hit.class) && sameWord(String(hit.name || hit.display_name || ""), text)) return nominatimHit(hit);
  }
  return null;
}

/** Photon: better at fuzzy shop and sight names; also tried with the name cut before " - ", " | " or "(" (e.g.
 *  "Store - Shibuya Main Store"). */
async function byPhoton(q: string, cc?: string, near?: LatLng | null): Promise<GeoHit | null> {
  const ccs = (cc || "").split(",").filter(Boolean);
  const km = (f: any) => {
    if (!near) return 0;
    const [lng, lat] = f.geometry.coordinates, r = Math.PI / 180;
    return Math.hypot((lng - near[1]) * Math.cos(lat * r), lat - near[0]) * 111;
  };
  // "…, Austria": only answers in that country (Photon happily finds an "Alpine Centre" in Australia otherwise).
  const named = countryCode(q.split(",").at(-1) || "");
  for (const name of new Set([q, q.replace(/\s+[-–|(].*$/, "")])) {
    const pp = new URLSearchParams({ q: name, limit: "5", lang: "en" });
    if (near) { pp.set("lat", String(near[0])); pp.set("lon", String(near[1])); }
    const f = (await photon(pp))
      .find((f) => {
        const fc = (f.properties.countrycode || "").toLowerCase();
        return (!ccs.length || ccs.includes(fc)) && (!named || !fc || fc === named) && km(f) < 60;
      });
    if (f) return photonHit(f);
  }
  return null;
}

/** Geoapify: fast and good with shop and sight names; only used with a (free) key. */
const geoapifyKey = () => readSettings().geoapifyKey || process.env.GEOAPIFY_API_KEY || "";
async function byGeoapify(q: string, cc?: string, near?: LatLng | null): Promise<GeoHit | null> {
  const key = geoapifyKey();
  const ccs = (cc || "").split(",").filter(Boolean);
  const named = countryCode(q.split(",").at(-1) || "");
  const km = (f: any) => {
    if (!near) return 0;
    const [lng, lat] = f.geometry.coordinates, r = Math.PI / 180;
    return Math.hypot((lng - near[1]) * Math.cos(lat * r), lat - near[0]) * 111;
  };
  for (const name of new Set([q, q.replace(/\s+[-–|(].*$/, "")])) {
    const pp = new URLSearchParams({ text: name, limit: "5", lang: "en" });
    const countries = named ? [named] : ccs;
    if (countries.length) pp.set("filter", `countrycode:${countries.join(",")}`);
    if (near) pp.set("bias", `proximity:${near[1]},${near[0]}`);
    const f = (await geoapify(pp, key)).find((f) => (f.properties?.rank?.confidence ?? 1) >= 0.4 && km(f) < 60);
    if (f) return geoapifyHit(f);
  }
  return null;
}

let countries: Map<string, string> | null = null;
/** The ISO code of a country named in English ("Austria" → "at"), or "" if it isn't a country's name. */
export function countryCode(name: string) {
  if (!countries) {
    countries = new Map();
    const names = new Intl.DisplayNames(["en"], { type: "region" });
    for (let a = 65; a <= 90; a++) for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      try { const n = names.of(code); if (n && n !== code) countries.set(n.toLowerCase(), code.toLowerCase()); } catch { /* not a region */ }
    }
  }
  return countries.get(name.trim().toLowerCase()) || "";
}

/**
 * Two lanes that work side by side, each at its service's pace: Nominatim (one a second) and Photon (faster). A job
 * starts in the lane that answers it best (stays and stops: Nominatim, for exact towns and stops' websites; saved
 * places: Photon, which is quick and good with shop and sight names) and moves to the other lane if not found there,
 * instead of holding up its lane while it waits.
 */
type Lane = "nominatim" | "photon" | "geoapify";
interface GeoJob { q: string; cc?: string; near: LatLng | null; key: string; first: boolean; stop: boolean; lane: Lane; tried: Lane[]; errored?: boolean; answered?: boolean }
const geoQueue: GeoJob[] = [];
/** How many lookups each lane has under way at once (the services' own pace, in providers.ts, still spaces the requests). */
const WORKERS: Record<Lane, number> = { nominatim: 1, photon: 2, geoapify: 3 };
const GAP: Record<Lane, number> = { nominatim: 1100, photon: 300, geoapify: 220 };
const workers: Record<Lane, number> = { nominatim: 0, photon: 0, geoapify: 0 };
/** Being looked up right now (out of the queue meanwhile, so the page asking again doesn't queue it twice). */
const inFlight = new Set<string>();
/** A service that keeps failing (down, or unreachable from here) is left out for a while: its jobs go to the others. */
const failures: Record<Lane, number> = { nominatim: 0, photon: 0, geoapify: 0 };
const downUntil: Record<Lane, number> = { nominatim: 0, photon: 0, geoapify: 0 };
const isDown = (l: Lane) => Date.now() < downUntil[l];
const usable = (l: Lane) => !isDown(l) && (l !== "geoapify" || !!geoapifyKey());
/** Where a job is tried, in order: towns and stops start with Nominatim (exact towns, websites), saved places with the fast ones. */
const order = (j: { first: boolean; stop: boolean }): Lane[] => (j.first || j.stop ? ["nominatim", "photon", "geoapify"] : ["geoapify", "photon", "nominatim"]);
/** The next lane a job hasn't been to, that's answering. */
const nextLane = (j: { first: boolean; stop: boolean; tried: Lane[] }): Lane | undefined => order(j).find((l) => !j.tried.includes(l) && usable(l));
export const startLane = (j: { first: boolean; stop: boolean }): Lane => {
  const lanes = order(j).filter(usable);
  // Saved places: the shorter wait of the fast services, so a long list is shared out between them.
  if (!j.first && !j.stop) {
    const wait = (l: Lane) => (geoQueue.filter((x) => x.lane === l).length + 1) * GAP[l];
    const fast = lanes.filter((l) => l !== "nominatim");
    if (fast.length) return fast.reduce((a, b) => (wait(b) < wait(a) ? b : a));
  }
  return lanes[0] || order(j)[0];
};

/** What the lookups did lately, for the panel over the map ("what's it doing?"). */
export interface GeoEvent { at: number; q: string; lane: Lane; result: "found" | "none" | "error" | "moved"; name?: string; error?: string; ms: number }
const events: GeoEvent[] = [];
const logEvent = (e: GeoEvent) => { events.push(e); if (events.length > 80) events.splice(0, events.length - 80); };
/** The lookups right now: what each lane is on, what's waiting, which service is left out, and what happened lately. */
export function geocodeStatus() {
  return {
    queued: geoQueue.length,
    waiting: geoQueue.slice(0, 8).map((j) => ({ q: j.q, lane: j.lane })),
    now: [...current].map((j) => ({ lane: j.lane, q: j.q, since: j.since })),
    down: (["nominatim", "photon", "geoapify"] as Lane[]).filter(isDown).map((lane) => ({ lane, until: downUntil[lane] })),
    events: events.slice(-40).reverse(),
  };
}
const current = new Set<{ lane: Lane; q: string; since: number }>();

/** Starts the lane's workers (up to WORKERS[lane]); each takes jobs of its lane until there are none. */
function runLane(lane: Lane) {
  while (workers[lane] < WORKERS[lane] && geoQueue.some((j) => j.lane === lane)) { workers[lane]++; work(lane).finally(() => { workers[lane]--; }); }
}

async function work(lane: Lane) {
  for (let i; (i = geoQueue.findIndex((j) => j.lane === lane)) >= 0;) {
    const job = geoQueue.splice(i, 1)[0];
    // This service is left out for now: the job goes straight to another one (that hasn't had it yet).
    if (!usable(lane)) {
      const next = nextLane(job);
      if (next) { job.lane = next; geoQueue.push(job); runLane(next); continue; }
      // Every lane had its go (or the others are down too): keep what's known, try again another time otherwise.
      if (job.answered) { geoCache.data[job.key] = null; geoCache.save(); }
      continue;
    }
    inFlight.add(job.key);
    const now = { lane, q: job.q, since: Date.now() };
    current.add(now);
    const t0 = Date.now();
    let hit: GeoHit | null = null, failed = "";
    try { hit = lane === "nominatim" ? await byNominatim(job.q, job.cc, job.near, job.stop) : lane === "photon" ? await byPhoton(job.q, job.cc, job.near) : await byGeoapify(job.q, job.cc, job.near); }
    catch (e) { failed = errMsg(e); }
    current.delete(now);
    inFlight.delete(job.key);
    job.tried.push(lane);
    if (failed) {
      job.errored = true;
      // Three failures in a row: the service is down or unreachable from here; leave it out for 10 minutes.
      if (++failures[lane] >= 3 && !isDown(lane)) {
        downUntil[lane] = Date.now() + 10 * 60e3;
        console.error(`Geocode: ${lane} keeps failing (${failed}); leaving it out for 10 minutes.`);
      } else if (failures[lane] < 3) console.error(`Geocode (${lane}) failed:`, job.q, failed);
    } else { failures[lane] = 0; job.answered = true; }
    const next = hit ? undefined : nextLane(job);
    const moving = !!next;
    logEvent({ at: Date.now(), q: job.q, lane, ms: Date.now() - t0, result: failed ? "error" : hit ? "found" : moving ? "moved" : "none", ...(hit ? { name: hit.label || hit.name } : {}), ...(failed ? { error: failed } : {}) });
    if (next) {
      // Not found here (or failed): the next lane tries it, keeping its place among the others there.
      job.lane = next;
      const at = geoQueue.findIndex((j) => j.lane === job.lane && !j.first && job.first);
      geoQueue.splice(at < 0 ? geoQueue.length : at, 0, job);
      runLane(next);
      continue;
    }
    // Remember the answer, including "not found" when a service did answer; only when every try failed is nothing kept,
    // so it's tried again later (instead of coming back on every check forever).
    if (hit || job.answered) { geoCache.data[job.key] = hit; geoCache.save(); }
  }
}

/** Answers what's cached right away and queues the rest; the page asks again for those. */
export function geocodeBatch(queries: GeoQuery[]) {
  const results: Record<string, unknown> = {};
  let pending = 0;
  for (const { q, cc, near: n, first, stop } of queries.slice(0, 1000)) {
    const near = Array.isArray(n) && n.length === 2 && n.every(isFinite) ? (n.map(Number) as LatLng) : null;
    if (!q || !String(q).trim()) continue;
    const key = geoKey(q, cc, near, !!stop);
    if (key in geoCache.data) { results[key] = geoCache.data[key]; continue; }
    pending++;
    if (inFlight.has(key)) continue;
    const queued = geoQueue.findIndex((x) => x.key === key);
    const job: GeoJob = { q: String(q).trim(), cc, near, key, first: !!first, stop: !!stop, lane: startLane({ first: !!first, stop: !!stop }), tried: [] };
    // Stays and itinerary stops jump ahead of the (often long) saved-places backlog, but stay in the order they
    // were asked for among themselves (a day's town must be found before the stops searched around it).
    if (first && !geoQueue[queued]?.first) {
      if (queued >= 0) { job.lane = geoQueue[queued].tried.length ? geoQueue[queued].lane : job.lane; job.tried = geoQueue[queued].tried; geoQueue.splice(queued, 1); }
      const at = geoQueue.findIndex((x) => !x.first);
      geoQueue.splice(at < 0 ? geoQueue.length : at, 0, job);
    } else if (queued < 0) geoQueue.push(job);
  }
  runLane("nominatim"); runLane("photon"); runLane("geoapify");
  return { results, pending, queued: geoQueue.length };
}

/** A town's location, looked up now if it isn't cached (used before fetching places around it). */
export async function locateTown(q: string, cc?: string): Promise<GeoHit | null> {
  const key = geoKey(q, cc);
  if (!(key in geoCache.data)) { geoCache.data[key] = await geocodeOne(q, cc); geoCache.save(); }
  return geoCache.data[key] as GeoHit | null;
}
