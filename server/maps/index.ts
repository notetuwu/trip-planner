// Settings → Map data (shared/maps.ts says what it is), ported from Archmarshal's (server/maps/ there) so both behave
// the same: the folder, the queue of downloads that runs in the background (one at a time: it's one hard drive), the
// speed limit and the night hours, search (Photon), and the routes the map reads from. What's the planner's own: the
// switches that say which pieces the planner uses (`use`), the street map served in the layout its map styles read
// (streets.ts), and inside Archmarshal Archmarshal's map data used instead of any of this (portal-maps.ts).
//
//   GET    /api/maps                         → PlannerMaps (MapsState, and the switches; inside Archmarshal its own)
//   PUT    /api/maps/use { tiles?, terrain?, search? }   the switches (also inside Archmarshal)
//   GET    /api/maps/streets/:z/:x/:y.pbf    a street map tile in OpenMapTiles' layout (streets.ts)
//   PUT    /api/maps { folder?, move?, folders?, rate?, night?, paused? } → MapsState
//          (folder: the main folder, with move: true the files there go along; folders: { tiles?, osm?, search?,
//          terrain? }, a folder of a piece's own, null for the main one: its files stay where they were)
//   POST   /api/maps/move { place, to }      move a piece's files to another folder (to: null, the main one), queued
//   DELETE /api/maps/move/:place             take that move out of the queue
//   POST   /api/maps/pieces/:piece           queue a piece (or its newer version)
//   DELETE /api/maps/pieces/:piece           take it out of the queue, and its partial file with it
//   DELETE /api/maps/pieces/:piece/files     delete the downloaded files
//   POST   /api/maps/areas { name, bounds, maxZoom }   save an area's height map for offline
//   DELETE /api/maps/areas/:id               forget the area (its tiles stay: other areas and the map use them too)
//   GET    /api/maps/place?q=                places by name with their bounds (Nominatim), to pick an area
//   GET    /api/maps/terrain/:z/:x/:y.webp   a height map tile (terrain.ts)
//   POST   /api/maps/photon { java? }        set up search (Photon): Java (found, or java: "portable" / "install"), its
//                                            jar, then started; without a fitting Java and none asked for, nothing
//   POST   /api/maps/photon/start, /stop     DELETE /api/maps/photon   (removes Photon and a portable Java, not the data)
//   GET    /api/maps/search/api?q=…, /api/maps/search/reverse?lat=…&lon=…   Photon's answers (photon.ts)
//
// Each piece may have a folder of its own (`folders`, null: the main `folder`): downloads, unpacking, the height map's
// tiles, deleting and the routes all use the piece's own. Moves, and setting up search, go ahead of downloads in the
// queue (a download under way stops for them and goes on afterwards), and don't wait for the night hours or a pause.
//
// Inside Archmarshal (the request came through it and it answers GET /api/maps) the changes are refused: the page shows
// Archmarshal's pieces, managed there. Kept in the planner's data folder, maps.json. A download under way when the server stops goes on from where it was when it starts again.
import { spawn } from "node:child_process";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { MAP_PIECES, MAP_PLACES, type MapArea, type MapHave, type MapJob, type MapPhoton, type MapPiece, type MapPlace, type MapsState } from "../../shared/maps";
import { CACHE_DIR, ROOT as DATA } from "../config";
import { portal } from "../portal";
import { type MapNow, type PlannerMaps, type MapUse } from "../../shared/maps";
import { portalMaps, portalStreets, portalTerrain } from "./portal-maps";
import { type Archive, FileArchive, RemoteArchive } from "./pmtiles";
import { streetTile } from "./streets";
import { haveInArea, keptCells, keptChanged } from "./kept";
import { kindOf, lookAt, spaceOf } from "./disks";
import { getUrl, HEADERS, roomFor } from "./fetch";
import { moveTree } from "./move";
import { findJava, getJar, installJava, jarIn, JAVA_NEEDED, type JavaFound, photonClear, photonDirs, photonError, photonNow, portableJava, startPhoton, stopPhoton } from "./photon";
import { newest, PIECES } from "./sources";
import { AREA_LIMIT, countTiles, gettingNow, gotLately, keptLately, MAX_ZOOM, saveArea, terrainTile, tileCame } from "./terrain";

type Queued = { piece: MapPiece } | { area: string } | { move: MapPlace; to: string | null } | { photon: "found" | "portable" | "install" };
interface Kept {
  folder: string | null;
  /** A folder of a piece's own (missing or null: `folder`). */
  folders: Partial<Record<MapPlace, string | null>>;
  /** Search (Photon): kept running while the planner runs (on); the Java it runs with, the port it had, and its
   *  process (to end one left behind when the planner was ended hard). */
  photon: { on: boolean; java: string | null; port: number | null; pid: number | null };
  rate: number; night: { on: boolean; from: number; to: number }; paused: boolean;
  queue: Queued[]; have: Partial<Record<MapPiece, MapHave>>;
  /** The version a partial file belongs to: a newer one throws it away. */
  parts: Partial<Record<MapPiece, string>>;
  areas: MapArea[];
  /** Height map tiles kept, counted as they come. */
  kept: { tiles: number; bytes: number };
  /** Which pieces the planner uses (where they're there): its own switches, also inside Archmarshal. */
  use: MapUse;
}
const FILE = path.join(DATA, "maps.json");
const fresh = (): Kept => ({ folder: null, folders: {}, photon: { on: false, java: null, port: null, pid: null }, rate: 0, night: { on: false, from: 1, to: 7 }, paused: false, queue: [], have: {}, parts: {}, areas: [], kept: { tiles: 0, bytes: 0 }, use: { tiles: true, terrain: true, search: true } });

// (Kept on globalThis, so a reload of this module while developing doesn't start a second queue.)
const me: { kept: Kept | null; job: MapJob | null; ctrl: AbortController | null; running: boolean; wake: (() => void) | null; java: (JavaFound & { at: number }) | null } =
  ((globalThis as any).__maps ||= { kept: null, job: null, ctrl: null, running: false, wake: null, java: null });

function kept(): Kept {
  if (!me.kept) { try { me.kept = { ...fresh(), ...JSON.parse(fs.readFileSync(FILE, "utf8")) }; } catch { me.kept = fresh(); } }
  return me.kept!;
}
function save() {
  const k = kept();
  // (The tiles the map fetched lately join the count.)
  k.kept = { tiles: k.kept.tiles + keptLately.tiles, bytes: k.kept.bytes + keptLately.bytes };
  keptLately.tiles = 0; keptLately.bytes = 0;
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(FILE + ".tmp", JSON.stringify(k, null, 1));
  fs.renameSync(FILE + ".tmp", FILE);
}
// (On a timer an error would end the planner: a file that can't be written now is tried again.)
setInterval(() => { try { if (keptLately.tiles && me.kept) save(); } catch (e) { console.error("[maps]", (e as Error).message); } }, 60_000).unref();

const same = (a: Queued, b: Queued) => ("piece" in a && "piece" in b && a.piece === b.piece) || ("area" in a && "area" in b && a.area === b.area)
  || ("move" in a && "move" in b && a.move === b.move) || ("photon" in a && "photon" in b);
const isDownload = (q: Queued) => "piece" in q || "area" in q;

/** The folder a piece (or the height map) is kept in: its own, else the main one. */
function dirOf(place: MapPlace): string | null { const k = kept(); return k.folders[place] || k.folder; }
/** Whether a piece's data is in a folder (search: unpacked; the height map: any tile kept). */
function hasData(place: MapPlace, dir: string | null): boolean {
  if (!dir) return false;
  if (place === "search") return fs.existsSync(path.join(dir, "search", "photon_data"));
  if (place === "terrain") return fs.existsSync(path.join(dir, "terrain", "tiles"));
  return fs.existsSync(path.join(dir, PIECES[place].file));
}
const samePath = (a: string | null, b: string | null) => !!a && !!b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
/** A piece now reads from another folder, its files not moved along: what was there counts no longer (downloaded again
 *  there, or the height map's areas got again), unless that folder has it already. */
function forget(place: MapPlace, now: string | null) {
  const k = kept();
  if (place === "search") { k.photon.on = false; k.photon.java = null; void stopPhoton(); }
  if (hasData(place, now)) return;
  if (place === "terrain") {
    k.kept = { tiles: 0, bytes: 0 };
    for (const a of k.areas) { a.left = a.tiles || a.left; a.tiles = 0; a.bytes = 0; if (!k.queue.some((q) => same(q, { area: a.id }))) k.queue.push({ area: a.id }); }
  } else { delete k.have[place]; delete k.parts[place]; }
}
/** Puts a move or setting up search ahead of the downloads, and stops a download under way for it (it goes on later;
 *  not while it's being checked or unpacked, which would begin again). */
function queueFirst(q: Queued) {
  const k = kept();
  k.queue = k.queue.filter((x) => !same(x, q));
  const at = k.queue.findIndex(isDownload);
  k.queue.splice(at < 0 ? k.queue.length : at, 0, q);
  if (me.job && (me.job.piece || me.job.area) && !["checking", "unpacking"].includes(me.job.phase)) me.ctrl?.abort();
}
/** The job under way concerns this piece's files (a download, a move, an area of the height map, setting up search). */
const busyWith = (place: MapPlace) => !!me.job && me.job.phase !== "waiting" && me.job.phase !== "error" && (me.job.piece === place || me.job.move === place || (place === "terrain" && !!me.job.area) || (place === "search" && !!me.job.photon));
const mb = () => Math.max(0, kept().rate) * 1e6;

/** Inside the night hours (or none set). */
function mayRun(now = new Date()) {
  const n = kept().night;
  if (!n.on || n.from === n.to) return true;
  const h = now.getHours();
  return n.from < n.to ? h >= n.from && h < n.to : h >= n.from || h < n.to;
}
/** When the night hours begin next. */
function nextStart(now = new Date()) {
  const t = new Date(now); t.setMinutes(0, 0, 0); t.setHours(kept().night.from);
  if (t <= now) t.setDate(t.getDate() + 1);
  return t.getTime();
}

function diskOf(folder: string | null): { free: number | null; disk: number | null } { const s = spaceOf(folder); return { free: s.free, disk: s.size }; }

function photonState(): MapPhoton {
  const k = kept(), dir = dirOf("search"), now = photonNow();
  const java = me.java ? { found: me.java.found, version: me.java.version, portable: me.java.portable } : { found: null, version: null, portable: false };
  const settingUp = k.queue.some((q) => "photon" in q) || !!me.job?.photon;
  const state: MapPhoton["state"] = settingUp ? "setting-up" : now.state === "error" ? "error" : !dir || !jarIn(dir) ? "none" : now.state;
  return { java, state, note: state === "error" ? now.note : "", port: state === "running" ? now.port : null };
}

export function state(): MapsState {
  const k = kept();
  const photon = photonState();
  return {
    folder: k.folder, ...diskOf(k.folder),
    folders: Object.fromEntries(MAP_PLACES.map((p) => [p, k.folders[p] || null])) as MapsState["folders"],
    disks: Object.fromEntries(MAP_PLACES.map((p) => { const d = dirOf(p), s = spaceOf(d); return [p, { free: s.free, size: s.size, kind: d ? kindOf(d) : "unknown" }]; })) as MapsState["disks"],
    moves: k.queue.flatMap((q) => ("move" in q ? [{ place: q.move, to: q.to }] : [])),
    rate: k.rate, night: k.night, paused: k.paused,
    pieces: MAP_PIECES.map((id) => {
      const dir = dirOf(id), part = dir ? path.join(dir, PIECES[id].file) + ".part" : "";
      let partial = 0;
      try { if (part) partial = fs.statSync(part).size; } catch { /* none */ }
      return { id, about: PIECES[id].about, have: k.have[id] || null, queued: k.queue.some((q) => same(q, { piece: id })), partial };
    }),
    terrain: { tiles: k.kept.tiles + keptLately.tiles, bytes: k.kept.bytes + keptLately.bytes, areas: k.areas },
    job: me.job,
    photon,
    urls: { tiles: STREETS, terrain: "/api/maps/terrain/{z}/{x}/{y}.webp", search: photon.state === "running" ? "/api/maps/search" : null },
  };
}

/** Where the page gets the street map's tiles: always from the planner, which reads them from wherever they are. */
const STREETS = "/api/maps/streets/{z}/{x}/{y}.pbf";

/** The planner's own downloaded street map, while it's there whole. */
function ownStreets(): { archive: Archive; key: string } | null {
  // (A test, or a look at the street map without its 140 GB, points it at a PMTiles file on the web.)
  const test = process.env.MAPS_STREETS_URL;
  if (test) return { archive: (testArchive ||= new RemoteArchive(test)), key: test };
  // (Whole files only: a download under way is a .part beside it. As Archmarshal serves its file, one that's there is
  // used, also when it was downloaded before the folder was set back here.)
  const dir = dirOf("tiles"), k = kept();
  if (!dir) return null;
  const file = path.join(dir, PIECES.tiles.file);
  let at = 0;
  try { at = fs.statSync(file).mtimeMs; } catch { return null; }
  if (own?.file !== file) own = new FileArchive(file);
  return { archive: own, key: `${file}|${k.have.tiles?.version || at}` };
}
let own: FileArchive | null = null, testArchive: RemoteArchive | null = null;

/** The switches, and which pieces the planner uses right now: what's switched on and there (inside Archmarshal, there). */
export async function using(): Promise<{ use: MapUse; using: MapUse; managed: string | null }> {
  const k = kept(), p = portal(), theirs = p ? await portalMaps(p) : null;
  if (theirs) {
    return { use: k.use, managed: p!.name, using: {
      tiles: k.use.tiles && !!theirs.pieces.find((x) => x.id === "tiles")?.have,
      terrain: k.use.terrain && !!(theirs.folders?.terrain || theirs.folder),
      search: k.use.search && !!theirs.urls.search,
    } };
  }
  return { use: k.use, managed: null, using: { tiles: k.use.tiles && !!ownStreets(), terrain: k.use.terrain && !!dirOf("terrain"), search: k.use.search && photonNow().state === "running" } };
}

let throughPortal = 0;
/** What map data is doing right now, for the progress card on the map (web/src/map/map-data-card.ts): the download
 *  under way (its name: which piece, which area of the height map), and the height map's tiles the map is getting as
 *  it's looked at. Inside Archmarshal, Archmarshal's download. Light: asked every few seconds. */
export async function now(): Promise<MapNow> {
  const pt = portal(), theirs = pt ? await portalMaps(pt) : null;
  const s = theirs || (() => { const k = kept(); return { job: me.job, terrain: { areas: k.areas }, paused: k.paused, pieces: [] as MapsState["pieces"] }; })();
  const job = s.job;
  const area = job?.area ? s.terrain.areas.find((a) => a.id === job.area) : undefined;
  const queued = theirs ? theirs.pieces.filter((x) => x.queued).length + theirs.terrain.areas.filter((a) => a.left > 0).length : kept().queue.length;
  return {
    job, area: area ? { name: area.name, maxZoom: area.maxZoom, tiles: area.tiles, left: area.left } : null,
    queued, paused: s.paused, managed: theirs ? pt!.name : null,
    tiles: { getting: gettingNow() + throughPortal, ...gotLately(), recent: gotLately(5000).tiles },
  };
}

/** The state with the planner's own parts, as every route answers it. */
async function plannerState(): Promise<PlannerMaps> { return { ...state(), ...(await using()) }; }

/** Where geocoding asks Photon (server/geo/providers.ts): the planner's own when it runs, or Archmarshal's while the
 *  request came through it; null: the public one. */
export async function searchBase(): Promise<string | null> {
  const k = kept();
  if (!k.use.search) return null;
  const p = portal(), theirs = p ? await portalMaps(p) : null;
  if (theirs) return theirs.urls.search ? `${p!.url}${theirs.urls.search}` : null;
  const now = photonNow();
  return now.state === "running" && now.port ? `http://127.0.0.1:${now.port}` : null;
}

// ---- The queue --------------------------------------------------------------------------------------------------------

const sleep = (ms: number) => new Promise<void>((ok) => { const t = setTimeout(done, ms); function done() { clearTimeout(t); me.wake = null; ok(); } me.wake = done; });
/** Something changed (a piece queued, the limit, the hours): the queue looks again at once. */
function poke() { me.wake?.(); if (!me.running) void run(); }

async function run() {
  if (me.running) return;
  me.running = true;
  let fails = 0;
  try {
    for (;;) {
      const k = kept();
      // (A download needs its folder, no pause and the night hours; a move and setting up search go at once.)
      const folderFor = (q: Queued) => ("piece" in q ? dirOf(q.piece) : "area" in q ? dirOf("terrain") : null);
      const next = k.queue.find((q) => !isDownload(q) || (!k.paused && !!folderFor(q) && mayRun()));
      if (!next) {
        const later = !k.paused && k.queue.find((q) => isDownload(q) && !!folderFor(q));
        if (!later) { me.job = null; return; }
        const until = nextStart();
        me.job = { ...("piece" in later ? { piece: later.piece } : { area: (later as { area: string }).area }), phase: "waiting", done: 0, total: 0, rate: 0, note: "night", until };
        await sleep(Math.min(until - Date.now(), 600_000));
        continue;
      }
      const ctrl = new AbortController();
      me.ctrl = ctrl;
      // (Out of the night hours while it runs: stopped, to go on from there when they come again.)
      const watch = setInterval(() => { if (isDownload(next) && !mayRun()) ctrl.abort(); }, 30_000);
      try {
        if ("piece" in next) await getPiece(next.piece, folderFor(next)!, ctrl.signal);
        else if ("area" in next) await getArea(next.area, folderFor(next)!, ctrl.signal);
        else if ("move" in next) await doMove(next.move, next.to, ctrl.signal);
        else await setUpSearch(next.photon, ctrl.signal);
        k.queue = k.queue.filter((q) => !same(q, next));
        save();
        fails = 0;
      } catch (e) {
        if (ctrl.signal.aborted) continue;
        // (Setting up search isn't tried again by itself: Windows' question may have been answered no. It says why.)
        if ("photon" in next) {
          k.queue = k.queue.filter((q) => !same(q, next)); save();
          me.job = null; photonError((e as Error).message); console.error("[maps]", (e as Error).message);
          continue;
        }
        fails++;
        // (Damaged: the same file again would be as bad, and it's up to 140 GB. Tomorrow there may be another.)
        const wait = (e as { damaged?: true }).damaged ? 86_400_000 : Math.min(30 * 60_000, 30_000 * 2 ** Math.min(fails - 1, 6));
        me.job = { ...(me.job || { done: 0, total: 0 }), piece: "piece" in next ? next.piece : undefined, area: "area" in next ? next.area : undefined, move: "move" in next ? next.move : undefined, photon: undefined, phase: "error", rate: 0, note: (e as Error).message, until: Date.now() + wait };
        console.error("[maps]", (e as Error).message);
        await sleep(wait);
      } finally {
        clearInterval(watch);
        me.ctrl = null;
      }
    }
  } finally {
    me.running = false;
  }
}

async function getPiece(piece: MapPiece, folder: string, signal: AbortSignal) {
  const k = kept();
  me.job = { piece, phase: "looking", done: 0, total: 0, rate: 0, note: "" };
  const dest = path.join(folder, PIECES[piece].file);
  const src = await newest(piece, fs.existsSync(`${dest}.part`) ? k.parts[piece] : "");
  if (k.have[piece]?.version === src.version && (piece === "search" ? fs.existsSync(path.join(folder, "search", "photon_data")) : fs.existsSync(dest))) return;
  // (A partial file of an older version can't be added to.)
  if (k.parts[piece] && k.parts[piece] !== src.version) fs.rmSync(`${dest}.part`, { force: true });
  k.parts[piece] = src.version; save();
  let partial = 0;
  try { partial = fs.statSync(`${dest}.part`).size; } catch { /* none */ }
  // Room for it (and for search, for it unpacked beside it), with 10 GB to spare.
  const size = src.size || PIECES[piece].about;
  const need = size - partial + (piece === "search" ? size * 1.6 : 0);
  roomFor(folder, need);
  await getUrl(src.url, dest, {
    signal, limit: mb, size: src.size || undefined, md5: src.md5,
    tell: (g) => { me.job = { piece, phase: g.rate === 0 && g.done >= g.total && src.md5 ? "checking" : "downloading", done: g.done, total: g.total || size, rate: g.rate, note: "" }; },
  });
  let bytes = fs.statSync(dest).size;
  if (piece === "search") bytes = await unpackSearch(folder, dest, signal);
  k.have[piece] = { version: src.version, bytes, at: Date.now() };
  delete k.parts[piece];
  save();
}

/** Photon's database, unpacked beside its archive (Windows' own tar reads bzip2); the old one goes once the new is in. */
async function unpackSearch(folder: string, archive: string, signal: AbortSignal): Promise<number> {
  const dir = path.join(folder, "search"), into = path.join(dir, "new");
  me.job = { piece: "search", phase: "unpacking", done: 0, total: 0, rate: 0, note: "" };
  fs.rmSync(into, { recursive: true, force: true });
  fs.mkdirSync(into, { recursive: true });
  const tar = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
  await new Promise<void>((ok, fail) => {
    const p = spawn(tar, ["-xjf", archive, "-C", into], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    let err = "", full = "";
    const room = setInterval(() => { try { roomFor(folder, 0); } catch (e) { full = (e as Error).message; p.kill(); } }, 2000);
    p.stderr.on("data", (d) => { err += d; });
    signal.addEventListener("abort", () => p.kill(), { once: true });
    p.on("error", (e) => { clearInterval(room); fail(e); });
    p.on("close", (code) => (clearInterval(room), code === 0 ? ok() : fail(new Error(full || (signal.aborted ? "Cancelled" : `Unpacking the search database failed: ${err.trim().slice(-300) || `tar ended with ${code}`}`)))));
  });
  const got = path.join(into, "photon_data"), to = path.join(dir, "photon_data");
  if (!fs.existsSync(got)) throw new Error("The search database's archive didn't hold a photon_data folder.");
  fs.rmSync(to, { recursive: true, force: true });
  fs.renameSync(got, to);
  fs.rmSync(into, { recursive: true, force: true });
  fs.rmSync(archive, { force: true });
  return sizeOfDir(to);
}
function sizeOfDir(dir: string): number {
  let n = 0;
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, d.name); n += d.isDirectory() ? sizeOfDir(p) : fs.statSync(p).size; }
  return n;
}

async function getArea(id: string, folder: string, signal: AbortSignal) {
  const k = kept();
  const a = k.areas.find((x) => x.id === id);
  if (!a) return;
  me.job = { area: id, phase: "looking", done: 0, total: 0, rate: 0, note: "" };
  const got = await saveArea(folder, a.bounds, a.maxZoom, {
    signal, limit: mb,
    tell: (p) => { me.job = { area: id, phase: p.phase, done: p.done, total: p.total, rate: p.rate, note: "" }; Object.assign(a, { tiles: p.tiles, bytes: p.bytes, left: p.left }); },
  });
  Object.assign(a, { tiles: got.tiles, bytes: got.bytes, left: 0, at: Date.now() });
  save();
  keptChanged();
}

/** A piece's files to another folder (to: null, the main one); the piece reads from there once they're all in. */
async function doMove(place: MapPlace, to: string | null, signal: AbortSignal) {
  const k = kept();
  const from = dirOf(place), dest = to || k.folder;
  me.job = { move: place, phase: "moving", done: 0, total: 0, rate: 0, note: "" };
  if (!dest) throw new Error("Choose a folder for map data first.");
  const wasOn = place === "search" && k.photon.on;
  if (from && !samePath(from, dest)) {
    if (place === "search") await stopPhoton();
    await moveTree(path.join(from, place), path.join(dest, place), signal, (g) => { me.job = { move: place, phase: "moving", done: g.done, total: g.total, rate: g.rate, note: "" }; });
  }
  if (to) k.folders[place] = to; else delete k.folders[place];
  save();
  // (Search runs from the new folder; a portable Java went along, so it's looked for there.)
  if (place === "search") { k.photon.java = null; if (wasOn) void runPhoton(); }
}

/** Setting up search: Java (one here that fits, a portable one, or installed with winget), then Photon's jar, then
 *  Photon started. */
async function setUpSearch(how: "found" | "portable" | "install", signal: AbortSignal) {
  const k = kept(), dir = dirOf("search");
  if (!dir || !hasData("search", dir)) throw new Error("Download search first.");
  photonClear();
  let java = (await refreshJava(dir)).found;
  if (!java && how === "portable") {
    me.job = { photon: "java", phase: "downloading", done: 0, total: 0, rate: 0, note: "" };
    await portableJava(dir, signal, (g) => { me.job = { photon: "java", phase: g.rate === 0 && g.done >= g.total ? "checking" : "downloading", done: g.done, total: g.total, rate: g.rate, note: "" }; });
    me.job = { photon: "java", phase: "unpacking", done: 0, total: 0, rate: 0, note: "" };
    java = (await refreshJava(dir)).found;
    if (!java) throw new Error("The portable Java doesn't run. Try Install Java.");
  }
  if (!java && how === "install") {
    me.job = { photon: "java", phase: "installing", done: 0, total: 0, rate: 0, note: "" };
    const said = await installJava(signal);
    java = (await refreshJava(dir)).found;
    if (!java) throw new Error(`Java wasn't installed. ${said}`.trim());
  }
  if (!java) throw new Error(`Search needs Java ${JAVA_NEEDED} or newer, and none was found.`);
  me.job = { photon: "jar", phase: "looking", done: 0, total: 0, rate: 0, note: "" };
  await getJar(dir, signal, (g) => { me.job = { photon: "jar", phase: g.rate === 0 && g.done >= g.total ? "checking" : "downloading", done: g.done, total: g.total, rate: g.rate, note: "" }; });
  k.photon.java = java; k.photon.on = true;
  save();
  me.job = null;
  await runPhoton();
}

async function refreshJava(dir: string | null): Promise<JavaFound> {
  const found = await findJava(dir);
  me.java = { ...found, at: Date.now() };
  return found;
}

/** Starts search (Photon) with what was set up, kept running from then on. */
async function runPhoton() {
  const k = kept(), dir = dirOf("search");
  if (!dir) return;
  const jar = jarIn(dir);
  if (!jar) { photonError("Photon isn't downloaded. Set up search again."); k.photon.on = false; save(); return; }
  let java = k.photon.java && fs.existsSync(k.photon.java) ? k.photon.java : null;
  if (!java) java = (await refreshJava(dir)).found;
  if (!java) { photonError(`No Java ${JAVA_NEEDED} or newer was found. Set up search again.`); return; }
  k.photon.java = java;
  await startPhoton({ java, jar, folder: dir, port: k.photon.port, leftover: k.photon.pid, onStarted: (port, pid) => { k.photon.port = port; k.photon.pid = pid; try { save(); } catch { /* next time */ } } });
}

/** Starts the queue when the server starts (what was under way goes on), and search if it was running (it's ended with
 *  the planner, so it's kept running "with the planner"). */
export function startMaps() {
  const k = kept();
  if (k.queue.length) void run();
  if (k.photon.on) void runPhoton().catch((e) => photonError((e as Error).message));
}

// ---- Routes -----------------------------------------------------------------------------------------------------------

type Json = (status: number, body: unknown) => void;
const isPiece = (s: string): s is MapPiece => (MAP_PIECES as string[]).includes(s);

const OWN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
/** Another page of this computer may read the map data: it's public data. */
function allow(req: IncomingMessage, res: ServerResponse) {
  const o = req.headers.origin;
  if (o && OWN.test(o)) { res.setHeader("Access-Control-Allow-Origin", o); res.setHeader("Vary", "Origin"); res.setHeader("Access-Control-Expose-Headers", "Content-Length, Content-Range, ETag"); }
}

export async function handleMaps(req: IncomingMessage, res: ServerResponse, p: string, query: URLSearchParams, body: () => Promise<any>, json: Json): Promise<boolean> {
  const m = req.method || "GET";
  const k = kept();
  // (Asking for a tile downloads it to the drive. A page of another site could ask for millions by naming them as
  // pictures, which a browser fetches without an Origin: it says where they're from, though.)
  if (req.headers["sec-fetch-site"] === "cross-site" && !OWN.test(req.headers.origin || "")) return json(403, { error: "Not for you." }), true;
  if (m === "OPTIONS" && (p.startsWith("/api/maps/terrain/") || p.startsWith("/api/maps/files/") || p.startsWith("/api/maps/search/"))) {
    allow(req, res); res.setHeader("Access-Control-Allow-Headers", "Range, If-Match, If-None-Match"); res.setHeader("Access-Control-Allow-Methods", "GET, HEAD"); res.writeHead(204); res.end(); return true;
  }
  let r: RegExpExecArray | null;
  if ((r = /^\/api\/maps\/terrain\/(\d{1,2})\/(\d+)\/(\d+)\.webp$/.exec(p)) && (m === "GET" || m === "HEAD")) {
    allow(req, res);
    const [z, x, y] = [Number(r[1]), Number(r[2]), Number(r[3])];
    if (z > MAX_ZOOM || x >= 2 ** z || y >= 2 ** z) { res.writeHead(404); res.end(); return true; }
    // From Archmarshal's height map inside it, else the planner's own; when neither has it or can be read, Mapterhorn's
    // own tile (what the map asks for without map data): the map never goes flat for it.
    let b: Uint8Array | null | undefined;
    const { using: on } = await using();
    if (on.terrain) {
      const pt = portal();
      // (Through Archmarshal: counted here, for the map's progress card. Here: terrain.ts counts what it gets.)
      if (pt) throughPortal++;
      try { b = pt ? await portalTerrain(pt, z, x, y) : await terrainTile(dirOf("terrain")!, z, x, y); if (pt) tileCame(b?.length || 0); }
      catch (e) { console.error("[maps]", (e as Error).message); }
      finally { if (pt) throughPortal--; }
    }
    if (b === undefined) {
      try {
        const got = await fetch(`https://tiles.mapterhorn.com/${z}/${x}/${y}.webp`, { headers: HEADERS, signal: AbortSignal.timeout(20_000) });
        b = got.ok ? new Uint8Array(await got.arrayBuffer()) : got.status === 404 ? null : undefined;
      } catch { /* offline */ }
    }
    if (b === undefined) { res.writeHead(503, { "Content-Type": "text/plain" }); res.end("The height map can't be reached."); return true; }
    if (!b) { res.writeHead(404, { "Cache-Control": "public, max-age=86400" }); res.end(); return true; }
    res.writeHead(200, { "Content-Type": "image/webp", "Content-Length": b.length, "Cache-Control": "public, max-age=604800" });
    res.end(m === "HEAD" ? undefined : b);
    return true;
  }
  // The drawing's style, letters and symbols (OpenFreeMap's), kept on this drive once fetched: with the downloaded street
  // map the map then draws without the internet. Fetched again now and then; the kept copy while that fails.
  if ((r = /^\/api\/maps\/ofm\/((?:styles\/bright)|(?:fonts\/[\w %,.-]+\/\d+-\d+\.pbf)|(?:sprites\/[\w-]+\/ofm(?:@2x)?\.(?:json|png)))$/.exec(decodeURIComponent(p))) && m === "GET") {
    if (r[1].split("/").some((x) => x.trim() === "..")) return json(404, { error: "No such file." }), true;
    const rel = r[1], file = path.join(CACHE_DIR, "openfreemap", ...rel.split("/")) + (rel.startsWith("styles/") ? ".json" : "");
    let b: Buffer | null = null;
    const age = (() => { try { return Date.now() - fs.statSync(file).mtimeMs; } catch { return Infinity; } })();
    if (age > (rel.startsWith("styles/") ? 86_400_000 : 30 * 86_400_000)) {
      try {
        const got = await fetch(`https://tiles.openfreemap.org/${rel.split("/").map(encodeURIComponent).join("/")}`, { headers: HEADERS, signal: AbortSignal.timeout(20_000) });
        if (got.ok) { b = Buffer.from(await got.arrayBuffer()); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, b); }
      } catch { /* offline: the kept copy */ }
    }
    if (!b) { try { b = fs.readFileSync(file); } catch { /* none kept */ } }
    if (!b) return json(502, { error: "OpenFreeMap can't be reached, and this isn't kept here yet." }), true;
    const type = rel.endsWith(".png") ? "image/png" : rel.endsWith(".pbf") ? "application/x-protobuf" : "application/json";
    res.writeHead(200, { "Content-Type": type, "Content-Length": b.length, "Cache-Control": "public, max-age=3600" });
    res.end(b);
    return true;
  }
  // What of the height map is kept, for the map (web/src/map/kept-layer.ts); and how much of an area is kept already,
  // before it's saved. Inside Archmarshal: Archmarshal's height map, read from its folder on this computer.
  if ((p === "/api/maps/terrain/kept" || p === "/api/maps/terrain/have") && m === "GET") {
    const pt = portal(), theirs = pt ? await portalMaps(pt) : null;
    const dir = theirs ? theirs.folders.terrain || theirs.folder : dirOf("terrain");
    const areas = (theirs ? theirs.terrain.areas : k.areas).map((a) => ({ name: a.name, bounds: a.bounds, maxZoom: a.maxZoom, left: a.left }));
    if (p.endsWith("/kept")) {
      if (!dir || !fs.existsSync(dir)) return json(200, { cells: [], tiles: 0, more: false, areas, managed: theirs ? pt!.name : null }), true;
      return json(200, { ...(await keptCells(dir)), areas, managed: theirs ? pt!.name : null }), true;
    }
    const b = (query.get("bounds") || "").split(",").map(Number), z = Number(query.get("maxZoom"));
    if (b.length !== 4 || b.some((n) => !Number.isFinite(n)) || b[0] >= b[2] || b[1] >= b[3] || !Number.isInteger(z) || z < 0 || z > MAX_ZOOM) return json(400, { error: "Those aren't an area's bounds." }), true;
    const bounds = b as [number, number, number, number];
    if (countTiles(bounds, z) > AREA_LIMIT) return json(200, { total: countTiles(bounds, z), have: null }), true;
    return json(200, dir ? await haveInArea(dir, bounds, z) : { total: countTiles(bounds, z), have: 0 }), true;
  }
  if ((r = /^\/api\/maps\/streets\/(\d{1,2})\/(\d+)\/(\d+)\.pbf$/.exec(p)) && (m === "GET" || m === "HEAD")) {
    const [z, x, y] = [Number(r[1]), Number(r[2]), Number(r[3])];
    if (z > 15 || x >= 2 ** z || y >= 2 ** z) { res.writeHead(404); res.end(); return true; }
    const pt = portal(), theirs = pt ? await portalStreets(pt) : null;
    const source = theirs || (pt && (await portalMaps(pt)) ? null : ownStreets());
    if (!source) return json(404, { error: "The street map isn't downloaded (Settings → Map data)." }), true;
    try {
      const b = await streetTile(source.archive, source.key, z, x, y);
      if (!b) { res.writeHead(204, { "Cache-Control": "public, max-age=3600" }); res.end(); return true; }
      res.writeHead(200, { "Content-Type": "application/x-protobuf", "Content-Encoding": "gzip", "Content-Length": b.length, "Cache-Control": "public, max-age=300" });
      res.end(m === "HEAD" ? undefined : b);
    } catch (e) {
      console.error("[maps]", (e as Error).message);
      json(502, { error: `The street map can't be read: ${(e as Error).message}` });
    }
    return true;
  }
  // Search: Photon's answers, from the copy running on this computer.
  if ((r = /^\/api\/maps\/search\/(api|reverse)$/.exec(p)) && m === "GET") {
    allow(req, res);
    const port = photonNow().state === "running" ? photonNow().port : null;
    if (!port) return json(503, { error: "Search isn't running (Settings → Map data)." }), true;
    const q = query.toString();
    if (q.length > 2000) return json(400, { error: "That search is too long." }), true;
    try {
      const got = await fetch(`http://127.0.0.1:${port}/${r[1]}${q ? `?${q}` : ""}`, { signal: AbortSignal.timeout(20_000) });
      const bytes = Buffer.from(await got.arrayBuffer());
      res.writeHead(got.status, { "Content-Type": got.headers.get("content-type") || "application/json", "Content-Length": bytes.length, "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" });
      res.end(bytes);
    } catch (e) { json(502, { error: `Search didn't answer. ${(e as Error).message}` }); }
    return true;
  }
  if (p === "/api/maps" && m === "GET") {
    const u = await using();
    // Inside Archmarshal: its map data, shown as it is there (and changed there).
    const pt = portal(), theirs = pt ? await portalMaps(pt) : null;
    if (theirs) return json(200, { ...theirs, ...u } satisfies PlannerMaps), true;
    // (What kind of disk each folder is on, and Java for search once it's downloaded, asked now and then.)
    await lookAt(MAP_PLACES.map(dirOf));
    if (k.have.search && (!me.java || Date.now() - me.java.at > 300_000)) await refreshJava(dirOf("search"));
    return json(200, { ...state(), ...u } satisfies PlannerMaps), true;
  }
  if (p === "/api/maps/use" && m === "PUT") {
    const b = await body();
    for (const key of ["tiles", "terrain", "search"] as const) if (typeof b?.[key] === "boolean") k.use[key] = b[key];
    save();
    return json(200, await using()), true;
  }
  if (p === "/api/maps/use" && m === "GET") return json(200, await using()), true;
  if (p === "/api/maps/now" && m === "GET") return json(200, await now()), true;
  // (Inside Archmarshal nothing of the planner's own map data is changed: it's managed there.)
  if (m !== "GET" && portal() && await portalMaps(portal()!)) return json(409, { error: `Map data is managed in ${portal()!.name} → Settings → Map data while the planner is open inside it.` }), true;
  if (p === "/api/maps" && m === "PUT") {
    const b = await body();
    const full = (v: unknown) => (typeof v === "string" && path.isAbsolute(v.trim()) ? path.resolve(v.trim()) : null);
    if (typeof b.folder === "string") {
      const f = full(b.folder);
      if (!f) return json(400, { error: "That isn't a full path." }), true;
      fs.mkdirSync(f, { recursive: true });
      const old = k.folder;
      if (!samePath(old, f)) {
        for (const place of MAP_PLACES) {
          if (k.folders[place]) continue;
          // (Moved along: the piece stays where it is until its files are all in the new folder.)
          if (b.move === true && old && hasData(place, old) && !busyWith(place)) { k.folders[place] = old; queueFirst({ move: place, to: null }); }
          else { if (busyWith(place)) me.ctrl?.abort(); forget(place, f); }
        }
      }
      k.folder = f;
    }
    if (b.folders && typeof b.folders === "object") {
      const bad = Object.entries(b.folders).find(([place, v]) => !(MAP_PLACES as string[]).includes(place) || (v !== null && !full(v)));
      if (bad) return json(400, { error: `That isn't a full path: ${bad[0]}.` }), true;
      for (const [place, v] of Object.entries(b.folders) as [MapPlace, string | null][]) {
        const f = v === null ? null : full(v);
        if (f) fs.mkdirSync(f, { recursive: true });
        const before = dirOf(place), after = f || k.folder;
        if (f) k.folders[place] = f; else delete k.folders[place];
        if (!samePath(before, after)) { if (busyWith(place)) me.ctrl?.abort(); k.queue = k.queue.filter((q) => !same(q, { move: place, to: null })); forget(place, after); }
      }
    }
    if (typeof b.rate === "number" && b.rate >= 0 && b.rate <= 10_000) k.rate = b.rate;
    if (b.night && typeof b.night === "object") {
      const h = (v: unknown, d: number) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 23 ? (v as number) : d);
      k.night = { on: !!b.night.on, from: h(b.night.from, k.night.from), to: h(b.night.to, k.night.to) };
    }
    if (typeof b.paused === "boolean") { k.paused = b.paused; if (b.paused) me.ctrl?.abort(); }
    save(); poke();
    return json(200, await plannerState()), true;
  }
  if ((r = /^\/api\/maps\/pieces\/(\w+)(\/files)?$/.exec(p)) && isPiece(r[1])) {
    const piece = r[1];
    const dir = dirOf(piece);
    if (m === "POST" && !r[2]) {
      if (!dir) return json(400, { error: "Choose a folder for map data first." }), true;
      if (!k.queue.some((q) => same(q, { piece }))) k.queue.push({ piece });
      save(); poke();
      return json(200, await plannerState()), true;
    }
    if (m === "DELETE" && !r[2]) {
      const first = k.queue[0];
      k.queue = k.queue.filter((q) => !same(q, { piece }));
      if (first && same(first, { piece })) { me.ctrl?.abort(); me.job = null; }
      if (dir) fs.rmSync(path.join(dir, PIECES[piece].file) + ".part", { force: true });
      delete k.parts[piece];
      save(); poke();
      return json(200, await plannerState()), true;
    }
    if (m === "DELETE" && r[2]) {
      if (busyWith(piece)) return json(409, { error: "It's downloading: stop it first." }), true;
      if (dir) {
        if (piece === "search") { k.photon.on = false; await stopPhoton(); }
        fs.rmSync(path.join(dir, PIECES[piece].file), { force: true });
        if (piece === "search") fs.rmSync(path.join(dir, "search", "photon_data"), { recursive: true, force: true });
      }
      delete k.have[piece];
      save();
      return json(200, await plannerState()), true;
    }
  }
  if (p === "/api/maps/areas" && m === "POST") {
    const b = await body();
    const bounds = Array.isArray(b.bounds) && b.bounds.length === 4 && b.bounds.every((n: unknown) => typeof n === "number" && Number.isFinite(n)) ? b.bounds as [number, number, number, number] : null;
    if (!bounds || bounds[0] < -180 || bounds[2] > 180 || bounds[1] < -90 || bounds[3] > 90 || bounds[0] >= bounds[2] || bounds[1] >= bounds[3]) return json(400, { error: "Those aren't an area's bounds." }), true;
    const maxZoom = Number.isInteger(b.maxZoom) ? Math.max(0, Math.min(MAX_ZOOM, b.maxZoom)) : MAX_ZOOM;
    if (!dirOf("terrain")) return json(400, { error: "Choose a folder for map data first." }), true;
    const n = countTiles(bounds, maxZoom);
    if (n > AREA_LIMIT) return json(400, { error: `That's ${Math.round(n / 1e6)} million tiles: too big for one area. Pick a smaller area or a lower detail.` }), true;
    const area: MapArea = { id: Math.random().toString(36).slice(2, 10), name: String(b.name || "Area").slice(0, 120), bounds, maxZoom, tiles: 0, bytes: 0, left: n, at: Date.now() };
    k.areas.push(area);
    k.queue.push({ area: area.id });
    save(); poke();
    return json(200, await plannerState()), true;
  }
  if ((r = /^\/api\/maps\/areas\/(\w+)$/.exec(p)) && m === "DELETE") {
    const id = r[1];
    const first = k.queue[0];
    k.queue = k.queue.filter((q) => !same(q, { area: id }));
    if (first && same(first, { area: id })) { me.ctrl?.abort(); me.job = null; }
    k.areas = k.areas.filter((a) => a.id !== id);
    save(); poke();
    return json(200, await plannerState()), true;
  }
  if (p === "/api/maps/move" && m === "POST") {
    const b = await body();
    const place = b.place as MapPlace;
    if (!(MAP_PLACES as string[]).includes(place)) return json(400, { error: "There's no such piece." }), true;
    const to = b.to === null ? null : typeof b.to === "string" && path.isAbsolute(b.to.trim()) ? path.resolve(b.to.trim()) : undefined;
    if (to === undefined) return json(400, { error: "That isn't a full path." }), true;
    if (!(to || k.folder)) return json(400, { error: "Choose a folder for map data first." }), true;
    if (busyWith(place) && !me.job?.move) return json(409, { error: "It's downloading: stop it first." }), true;
    if (to) fs.mkdirSync(to, { recursive: true });
    queueFirst({ move: place, to });
    save(); poke();
    return json(200, await plannerState()), true;
  }
  if ((r = /^\/api\/maps\/move\/(\w+)$/.exec(p)) && m === "DELETE") {
    const place = r[1] as MapPlace;
    if (me.job?.move === place) { me.ctrl?.abort(); me.job = null; }
    k.queue = k.queue.filter((q) => !same(q, { move: place, to: null }));
    save(); poke();
    return json(200, await plannerState()), true;
  }
  if (p === "/api/maps/photon" && m === "POST") {
    const b = await body();
    const dir = dirOf("search");
    if (!dir || !hasData("search", dir)) return json(400, { error: "Download search first." }), true;
    const how = b.java === "portable" || b.java === "install" ? b.java : "found";
    // (Without a fitting Java and no way chosen, nothing starts: the page offers Portable Java and Install Java.)
    if (how === "found" && !(await refreshJava(dir)).found) return json(200, await plannerState()), true;
    photonClear();
    queueFirst({ photon: how });
    save(); poke();
    return json(200, await plannerState()), true;
  }
  if (p === "/api/maps/photon" && m === "DELETE") {
    const dir = dirOf("search");
    if (me.job?.photon) { me.ctrl?.abort(); me.job = null; }
    k.queue = k.queue.filter((q) => !("photon" in q));
    k.photon = { on: false, java: null, port: null, pid: null };
    await stopPhoton(); photonClear();
    if (dir) { const d = photonDirs(dir); fs.rmSync(d.jar, { recursive: true, force: true }); fs.rmSync(d.java, { recursive: true, force: true }); }
    me.java = null;
    save(); poke();
    return json(200, await plannerState()), true;
  }
  if ((r = /^\/api\/maps\/photon\/(start|stop)$/.exec(p)) && m === "POST") {
    if (r[1] === "stop") { k.photon.on = false; await stopPhoton(); photonClear(); }
    else {
      const dir = dirOf("search");
      if (!dir || !jarIn(dir)) return json(400, { error: "Set up search first." }), true;
      k.photon.on = true; photonClear();
      await runPhoton();
    }
    save();
    return json(200, await plannerState()), true;
  }
  if (p === "/api/maps/place" && m === "GET") {
    const q = (query.get("q") || "").trim().slice(0, 200);
    if (!q) return json(200, { places: [] }), true;
    const u = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&q=${encodeURIComponent(q)}`;
    const got = await fetch(u, { headers: HEADERS, signal: AbortSignal.timeout(15_000) }).then((x) => (x.ok ? x.json() : Promise.reject(new Error(`Nominatim answered ${x.status}.`))));
    const places = (got as any[]).map((x) => {
      const [s, n, w, e] = (x.boundingbox as string[]).map(Number);
      const bounds: [number, number, number, number] = [w, s, e, n];
      return { name: x.display_name as string, kind: x.type as string, bounds, tiles: [14, 15, 16, 17, 18].map((z) => countTiles(bounds, z)) };
    });
    return json(200, { places }), true;
  }
  return false;
}
