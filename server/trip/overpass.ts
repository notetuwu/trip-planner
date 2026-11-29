// Raw OpenStreetMap places around a point, from the public Overpass servers, cached on disk for 30 days.
import { USER_AGENT, sleep } from "../config";
import { locateTown } from "../geo/geocode";
import { diskCache } from "../util/disk-cache";
import { WANT_KINDS } from "./prefs";

export interface OsmElement {
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

const nearbyCache = diskCache<{ at: number; elements: OsmElement[]; partial?: boolean }>("nearby.json");
// Volunteer-run servers, most reliable first. A city can take 30 s, and the main one allows only two
// parallel queries per visitor (so callers fetch at most 2 towns at a time).
export const OVERPASS = [
  "https://overpass-api.de/api/interpreter",
  "https://overpass.private.coffee/api/interpreter",
];
/** The server that answered last is asked first (when the main one is overloaded, every query would otherwise wait for it). */
let lastGood = 0;

/** A town's places, in two requests: its sights and food by their tags (light, every server answers it), and
 *  whatever else has an encyclopedia article (a scan some servers give up on when busy). `partial`: the second didn't
 *  come, so the list lacks the famous places that aren't tagged as sights (a cathedral, a bridge, a square). */
async function overpassAround(lat: number, lng: number, scale = 1): Promise<{ elements: OsmElement[]; partial: boolean }> {
  // Sights and food are capped separately, so a big city's hundreds of restaurants can't crowd out its sights.
  const wide = Math.round(7000 * scale), near = Math.round(2500 * scale);
  const tagged = `[out:json][timeout:55];
    nwr(around:${near},${lat},${lng})["amenity"~"^(restaurant|cafe|biergarten|ice_cream|fast_food|bar|pub)$"]["name"]->.food;
    (nwr(around:${wide},${lat},${lng})["tourism"~"^(attraction|museum|viewpoint|gallery|zoo|theme_park|aquarium)$"]["name"];
     nwr(around:${wide},${lat},${lng})["historic"~"^(castle|monument|ruins|fort|palace|church|city_gate|archaeological_site)$"]["name"];)->.sights;
    .sights out center tags 400;
    .food out center tags 300;`;
  // (Filtered by kind in code, nearby.ts: a filter on the keys here is what the busy servers time out on.)
  const famous = `[out:json][timeout:55];
    nwr(around:${wide},${lat},${lng})["wikipedia"]["name"];
    out center tags 800;`;
  const first = await query(tagged);
  // Too heavy for the servers (a capital): the same, in a smaller circle, is better than nothing.
  if (first === "timeout") return scale === 1 ? overpassAround(lat, lng, 0.6) : { elements: [], partial: true };
  // (One round, the server that just answered first: a town isn't held up for minutes by the part it can do without.)
  const second = await query(famous, true, true, 45000).catch(() => "timeout" as const);
  // The famous first: where a place is in both answers, the first copy is the one kept.
  return second === "timeout" ? { elements: first, partial: true } : { elements: [...second, ...first], partial: false };
}

/** Asks the servers, two rounds over all of them (busy servers often answer a little later). "timeout" when the
 *  query was too heavy for them; throws when none answered. An empty answer counts as a failure (`allowEmpty` not). */
async function query(q: string, allowEmpty = false, quick = false, timeoutMs = quick ? 25000 : 50000): Promise<OsmElement[] | "timeout"> {
  let lastErr: unknown, timedOut = false;
  for (let round = 0; round < (quick ? 1 : 2); round++) {
    if (round) await sleep(10000);
    const order = [lastGood, ...OVERPASS.map((_, i) => i).filter((i) => i !== lastGood)];
    for (const i of order) {
      const url = OVERPASS[i];
      try {
        const res = await fetch(url, {
          method: "POST", body: new URLSearchParams({ data: q }), headers: { "User-Agent": USER_AGENT }, signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as { elements?: OsmElement[]; remark?: string };
        // A query the server gave up on comes back as a normal answer with a remark and nothing in it: not a list of
        // places (a big city would otherwise be "empty" for 30 days).
        if (body.remark && /timed out|runtime error|too busy|rate_limited/i.test(body.remark)) { timedOut = true; throw new Error(body.remark); }
        if (!body.elements?.length && !allowEmpty) throw new Error("empty answer");
        lastGood = i;
        return body.elements || [];
      } catch (e) { lastErr = e; }
    }
    if (timedOut) return "timeout";
  }
  throw lastErr;
}

/** Places of the kinds the travelers asked for, around a point: a wider circle than the sights (a lighthouse is
 *  rarely in town), and the rare kinds wider still. Each element is marked with the kind it was found for. */
async function wishedAround(lat: number, lng: number, kinds: string[]): Promise<{ elements: OsmElement[]; complete: boolean }> {
  const sets = kinds.filter((k) => WANT_KINDS[k]).map((k) => {
    const { filters, rare } = WANT_KINDS[k], r = rare ? 40000 : 20000;
    return `(${filters.map((f) => `nwr(around:${r},${lat},${lng})${f}["name"];`).join("")})->.k_${k}; .k_${k} out center tags 60;`;
  });
  if (!sets.length) return { elements: [], complete: true };
  // One request per kind: the answer doesn't say which filter matched, so each kind's places are read apart.
  const out: OsmElement[] = [];
  let complete = true;
  for (const [i, set] of sets.entries()) {
    const r = await query(`[out:json][timeout:40];${set}`, true);
    if (r === "timeout") { complete = false; continue; }
    for (const e of r) out.push({ ...e, tags: { ...(e.tags || {}), __want: kinds.filter((k) => WANT_KINDS[k])[i] } });
  }
  return { elements: out, complete };
}

const eateryCache = diskCache<{ at: number; elements: OsmElement[] }>("eateries.json");
const eating = new Map<string, Promise<OsmElement[] | null>>();

/** Restaurants, cafés and inns within about a kilometre of a point (cached 30 days per half-kilometre square); null
 *  when the servers didn't answer. An empty list is an answer too (a summit has none). */
export async function eateriesAround(lat: number, lng: number): Promise<OsmElement[] | null> {
  const cLat = Math.round(lat * 200) / 200, cLng = Math.round(lng * 200) / 200, key = `${cLat.toFixed(3)},${cLng.toFixed(3)}`;
  const hit = eateryCache.data[key];
  if (hit && Date.now() - hit.at < 30 * 864e5) return hit.elements;
  if (!eating.has(key)) {
    const q = `[out:json][timeout:20];nwr(around:1100,${cLat},${cLng})["amenity"~"^(restaurant|cafe|biergarten|pub|fast_food)$"]["name"];out center tags 120;`;
    eating.set(key, query(q, true, true).then((r) => {
      if (r === "timeout") return null;
      const elements = r.map(({ lat, lon, center, tags }) => ({ lat, lon, center, tags }));
      eateryCache.data[key] = { at: Date.now(), elements };
      eateryCache.saveNow();
      return elements;
    }).catch(() => null).finally(() => eating.delete(key)));
  }
  return eating.get(key)!;
}

/** Fetched only once even when the background warm-up and a generation ask at the same time. */
const inflight = new Map<string, Promise<OsmElement[]>>();

export async function nearbyElements(city: string, cc?: string, onStatus: (s: string) => void = () => {}): Promise<OsmElement[] | null> {
  const town = await locateTown(city, cc);
  if (!town) return null;
  // "+2": lists fetched with the wider set of famous sights (older cached ones, "+" and without, lack some).
  const base = `${town.lat.toFixed(3)},${town.lng.toFixed(3)}`, key = `${base}+2`;
  const hit = nearbyCache.data[key];
  // (An empty list kept from before this check was a failed query, not an empty town: fetched again.)
  // (A list that came without the famous places is good for a day; then it's asked for again.)
  if (hit && hit.elements.length && Date.now() - hit.at < (hit.partial ? 1 : 30) * 864e5) return hit.elements;
  onStatus(`Finding real places around ${city}…`);
  if (!inflight.has(key)) {
    inflight.set(key, overpassAround(town.lat, town.lng).then((got) => {
      const elements = got.elements.map(({ lat, lon, center, tags }) => ({ lat, lon, center, tags }));
      nearbyCache.data[key] = { at: Date.now(), elements, ...(got.partial ? { partial: true } : {}) };
      nearbyCache.saveNow();
      return elements;
    }).finally(() => inflight.delete(key)));
  }
  // A list fetched before (older than 30 days, or without the famous sights) stands in when the servers are slow or
  // down; the new one is fetched on and used next time.
  const old = (hit?.elements.length ? hit : null) || nearbyCache.data[`${base}+`] || nearbyCache.data[base];
  if (!old?.elements.length) return inflight.get(key)!;
  return Promise.race([inflight.get(key)!.catch(() => old.elements), sleep(30000).then(() => old.elements)]);
}

const wishedCache = diskCache<{ at: number; elements: OsmElement[] }>("wished.json");

/** The places of the kinds asked for around a town (cached 30 days by town and kinds); null when the town isn't found. */
export async function wishedElements(city: string, cc: string | undefined, kinds: string[], onStatus: (s: string) => void = () => {}): Promise<OsmElement[] | null> {
  const town = await locateTown(city, cc);
  if (!town) return null;
  const key = `${town.lat.toFixed(3)},${town.lng.toFixed(3)}|${[...kinds].sort().join(",")}`;
  const hit = wishedCache.data[key];
  if (hit && Date.now() - hit.at < 30 * 864e5) return hit.elements;
  onStatus(`Looking for what you asked to see around ${city}…`);
  const found = await wishedAround(town.lat, town.lng, kinds);
  const elements = found.elements.map(({ lat, lon, center, tags }) => ({ lat, lon, center, tags }));
  // (A kind the servers gave up on isn't "none there" for 30 days: asked again next time.)
  if (found.complete) { wishedCache.data[key] = { at: Date.now(), elements }; wishedCache.saveNow(); }
  return elements;
}

/** Runs fn over items, at most `limit` at a time. */
export async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; results[i] = await fn(items[i]); }
  }));
  return results;
}
