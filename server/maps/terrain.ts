// The height map, from Mapterhorn (https://mapterhorn.com): 9.9 TB in full, so it isn't downloaded whole. A tile the map
// asks for (GET /api/maps/terrain/z/x/y.webp) is answered from the map data folder when it's there, and otherwise read
// out of Mapterhorn's files by range (pmtiles.ts), kept, and answered. Kept tiles stay: what was looked at once works
// without the internet. An area can be saved ahead of time (`saveArea`): its tiles to a zoom, got in long ranges.
//
// The tiles are Mapterhorn's own bytes (Terrarium-encoded WebP, 512 pixels), as tiles.mapterhorn.com serves them, so a
// map switches from that address to this one without any other change. Where Mapterhorn has no tile (past zoom 12
// outside the surveyed countries), the answer is 404, as there.
//
// On disk: terrain/tiles/z/x/y.webp, and an empty y.none where Mapterhorn has none. Mapterhorn's list of files
// (download_urls.json: the planet to zoom 12, and a file per surveyed region from zoom 13) is kept beside them, so the
// kept tiles are found by the same rules without the internet.
import fs from "node:fs";
import path from "node:path";
import { HEADERS, pace, roomFor, speedometer } from "./fetch";
export { roomFor };
import { RemoteArchive, readRange } from "./pmtiles";

// (A test points it at a server of its own.)
const LIST = process.env.MAPS_TERRAIN_LIST || "https://download.mapterhorn.com/download_urls.json";
interface Item { name: string; url: string; size: number; min_zoom: number; max_zoom: number; min_lon: number; min_lat: number; max_lon: number; max_lat: number }
interface List { version: string; items: Item[] }

/** The highest zoom any of Mapterhorn's files reaches. */
export const MAX_ZOOM = 18;

let list: { at: number; data: List; byName: Map<string, Item>; planet: Item | null } | null = null;
const archives = new Map<string, RemoteArchive>();

const listFile = (folder: string) => path.join(folder, "terrain", "download_urls.json");

/** Mapterhorn's list of files: asked once a day, kept in the folder for when there's no internet. */
async function files(folder: string) {
  if (list && Date.now() - list.at < 86_400_000) return list;
  let data: List | null = null, fresh = false;
  try {
    const r = await fetch(LIST, { headers: HEADERS, signal: AbortSignal.timeout(20_000) });
    const got = r.ok ? await r.json() as List : null;
    // (Only files of the web's: a list that named an address of this computer or this network isn't Mapterhorn's.)
    if (got && Array.isArray(got.items)) { data = { ...got, items: got.items.filter((i) => typeof i?.name === "string" && (process.env.MAPS_TERRAIN_LIST || /^https:\/\/([\w-]+\.)*mapterhorn\.com\//.test(String(i.url)))) }; fs.mkdirSync(path.dirname(listFile(folder)), { recursive: true }); fs.writeFileSync(listFile(folder), JSON.stringify(data)); fresh = true; }
  } catch { /* offline: the kept list */ }
  if (!data) { try { data = JSON.parse(fs.readFileSync(listFile(folder), "utf8")); } catch { /* none kept */ } }
  if (!data) throw new Error("Mapterhorn can't be reached, and its list of files isn't kept here yet.");
  const byName = new Map(data.items.map((i) => [i.name.replace(/\.pmtiles$/, ""), i]));
  // (Try again in a minute when only the kept list could be read.)
  list = { at: fresh ? Date.now() : Date.now() - 86_340_000, data, byName, planet: byName.get("planet") || null };
  return list;
}

/** The file of Mapterhorn's that holds tile z/x/y: the planet's up to its zoom, else the region's it lies in. */
function fileFor(l: NonNullable<typeof list>, z: number, x: number, y: number): Item | null {
  if (l.planet && z >= l.planet.min_zoom && z <= l.planet.max_zoom) return l.planet;
  for (let zr = 0; zr <= z; zr++) {
    const it = l.byName.get(`${zr}-${x >> (z - zr)}-${y >> (z - zr)}`);
    if (it && z >= it.min_zoom && z <= it.max_zoom) return it;
  }
  return null;
}
const archive = (url: string) => { let a = archives.get(url); if (!a) { a = new RemoteArchive(url); archives.set(url, a); } return a; };

export const tilePath = (folder: string, z: number, x: number, y: number) => path.join(folder, "terrain", "tiles", String(z), String(x), `${y}.webp`);
const nonePath = (p: string) => p.replace(/\.webp$/, ".none");

/** What was kept since the server started (added to the count kept in maps.json by index.ts). */
export const keptLately = { tiles: 0, bytes: 0 };

function keep(file: string, bytes: Uint8Array | null) {
  if (bytes) { keptLately.tiles++; keptLately.bytes += bytes.length; }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const to = bytes ? file : nonePath(file), tmp = `${to}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, bytes || new Uint8Array(0));
  fs.renameSync(tmp, to);
}

const asked = new Map<string, Promise<Uint8Array | null>>();
/** Tiles the map asked for that aren't kept yet, being got from Mapterhorn now; and when each lately got one came, with
 *  its size (for the map's progress card: web/src/map/map-data-card.ts). */
export const gettingNow = () => asked.size;
const lately: [number, number][] = [];
export function gotLately(ms = 60_000): { tiles: number; bytes: number } {
  const since = Date.now() - ms;
  while (lately.length && lately[0][0] < since) lately.shift();
  return { tiles: lately.length, bytes: lately.reduce((n, [, b]) => n + b, 0) };
}
/** One more tile came (from Mapterhorn here, or through Archmarshal). */
export function tileCame(bytes: number) { lately.push([Date.now(), bytes]); if (lately.length > 5000) lately.shift(); }
/** Tile z/x/y's bytes (null: Mapterhorn has none there). From the folder when kept; else got and kept. */
export function terrainTile(folder: string, z: number, x: number, y: number): Promise<Uint8Array | null> {
  const file = tilePath(folder, z, x, y);
  if (fs.existsSync(file)) return fs.promises.readFile(file);
  if (fs.existsSync(nonePath(file))) return Promise.resolve(null);
  let p = asked.get(file);
  if (!p) {
    p = (async () => {
      const l = await files(folder);
      const it = fileFor(l, z, x, y);
      if (!it) return null;
      const at = await archive(it.url).locate(z, x, y);
      const bytes = at ? await readRange(it.url, at.offset, at.offset + at.length, AbortSignal.timeout(60_000)) : null;
      // (The map gets its tile also when the drive is full or gone: it just isn't kept.)
      try { roomFor(folder, bytes?.length || 0); keep(file, bytes); } catch (e) { console.error("[maps]", (e as Error).message); }
      tileCame(bytes?.length || 0);
      return bytes;
    })().finally(() => asked.delete(file));
    asked.set(file, p);
  }
  return p;
}

// ---- Areas saved for offline ------------------------------------------------------------------------------------------

/** The tiles of zoom z over the bounds [west, south, east, north]. */
export function tileRange(b: [number, number, number, number], z: number) {
  const n = 2 ** z, clampLat = (v: number) => Math.max(-85.0511, Math.min(85.0511, v));
  const tx = (lon: number) => Math.min(n - 1, Math.max(0, Math.floor(((lon + 180) / 360) * n)));
  const ty = (lat: number) => { const r = (clampLat(lat) * Math.PI) / 180; return Math.min(n - 1, Math.max(0, Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n))); };
  return { x0: tx(b[0]), x1: tx(b[2]), y0: ty(b[3]), y1: ty(b[1]) };
}

/** How many tiles an area has up to a zoom (before asking which of them Mapterhorn has). */
export function countTiles(b: [number, number, number, number], maxZoom: number): number {
  let n = 0;
  for (let z = 0; z <= maxZoom; z++) { const r = tileRange(b, z); n += (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1); }
  return n;
}
/** At most this many tiles in one area (a large country to zoom 16 is about this). */
export const AREA_LIMIT = 5_000_000;

export interface AreaProgress { phase: "looking" | "downloading"; done: number; total: number; rate: number; tiles: number; bytes: number; left: number }

/** Gets the tiles of an area that aren't kept yet. Each file's tiles are got in long ranges (tiles next to each other
 *  on the map are next to each other in the file), at the speed limit. Resolves with how many tiles and bytes the area
 *  has in all. */
export async function saveArea(folder: string, b: [number, number, number, number], maxZoom: number, opts: { signal: AbortSignal; limit: () => number; tell: (p: AreaProgress) => void }) {
  const l = await files(folder);
  // Looking: which tiles are wanted and where each one is.
  const want = new Map<string, { file: string; at: { offset: number; length: number } }[]>();
  let tiles = 0, bytes = 0, missing = 0, looked = 0;
  const all = countTiles(b, maxZoom);
  const nothing: string[] = [];
  for (let z = 0; z <= maxZoom; z++) {
    const r = tileRange(b, z);
    const jobs: Promise<void>[] = [];
    for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) {
      const file = tilePath(folder, z, x, y);
      if (++looked % 2000 === 0) await new Promise((ok) => setImmediate(ok));
      if (fs.existsSync(file)) { tiles++; bytes += fs.statSync(file).size; continue; }
      if (fs.existsSync(nonePath(file))) continue;
      const it = fileFor(l, z, x, y);
      if (!it) continue; // (The list itself says so: nothing to note for each tile.)
      jobs.push(archive(it.url).locate(z, x, y).then((at) => {
        if (!at) { nothing.push(file); return; }
        const list = want.get(it.url) || []; list.push({ file, at }); want.set(it.url, list);
        missing++; tiles++; bytes += at.length;
      }));
      if (jobs.length >= 64) { await Promise.all(jobs.splice(0)); opts.tell({ phase: "looking", done: looked, total: all, rate: 0, tiles, bytes, left: missing }); }
      if (opts.signal.aborted) throw new Error("Cancelled");
    }
    await Promise.all(jobs);
  }
  for (const [i, f] of nothing.entries()) { if (i % 50 === 49) await new Promise((ok) => setImmediate(ok)); if (opts.signal.aborted) throw new Error("Cancelled"); keep(f, null); }
  // Getting: per file, the tiles in the file's order, joined into ranges of up to 32 MB where the gaps are small.
  const total = [...want.values()].flat().reduce((n, t) => n + t.at.length, 0);
  roomFor(folder, total);
  let done = 0, left = missing;
  const speed = speedometer();
  for (const [url, list] of want) {
    list.sort((a, c) => a.at.offset - c.at.offset);
    for (let i = 0; i < list.length;) {
      let j = i + 1;
      while (j < list.length && list[j].at.offset - (list[j - 1].at.offset + list[j - 1].at.length) < 262_144 && list[j].at.offset + list[j].at.length - list[i].at.offset < 33_554_432) j++;
      const from = list[i].at.offset, to = list[j - 1].at.offset + list[j - 1].at.length;
      roomFor(folder, to - from);
      const got = await readRange(url, from, to, opts.signal);
      for (const t of list.slice(i, j)) keep(t.file, got.subarray(t.at.offset - from, t.at.offset - from + t.at.length));
      done += list.slice(i, j).reduce((n, t) => n + t.at.length, 0);
      left -= j - i;
      speed.add(to - from);
      await pace(to - from, opts.limit());
      opts.tell({ phase: "downloading", done, total, rate: speed.rate(), tiles, bytes, left });
      if (opts.signal.aborted) throw new Error("Cancelled");
      i = j;
    }
  }
  return { tiles, bytes };
}
