// Settings → Map data (server/maps/): the street map's tiles turned from Protomaps' layout into OpenMapTiles' (which the
// map's styles read), read from a PMTiles file in the folder or from Archmarshal's copy by ranges; the switches; inside
// Archmarshal its map data used and nothing changed here; search through Photon on this computer when it runs (a small
// program of the test's own stands in for Java and Photon), the public one otherwise. Nothing leaves this computer.
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { MapsState, PlannerMaps } from "../shared/maps";
import { type Layer, readTile, writeTile } from "../server/maps/mvt";
import { toOpenMapTiles } from "../server/maps/streets";

const base = fs.mkdtempSync(path.join(os.tmpdir(), "map-data-"));
const data = path.join(base, "data"), main = path.join(base, "Main"), theirs = path.join(base, "Theirs");
process.env.TRIP_PLANNER_DATA = data;
fs.mkdirSync(data, { recursive: true });

// ---- A vector tile and a PMTiles file, made here ----------------------------------------------------------------------

/** A geometry's bytes (a point, a line), as a tile keeps them: they're only carried along. */
const POINT = Uint8Array.from([9, 50, 34]), LINE = Uint8Array.from([9, 0, 0, 10, 20, 20]), RING = Uint8Array.from([9, 0, 0, 26, 20, 0, 0, 20, 19, 0, 15]);
const feature = (type: number, props: Record<string, string | number | boolean>, id?: number) => ({ type, geometry: type === 1 ? POINT : type === 2 ? LINE : RING, props, ...(id !== undefined ? { id } : {}) });
/** A Protomaps tile of the kinds the planner's map reads, with the properties a real one has (seen in its planet build). */
const PROTOMAPS: Layer[] = [
  { name: "roads", extent: 4096, features: [
    feature(2, { kind: "highway", kind_detail: "motorway", is_bridge: true, ref: "E1", shield_text_1: "E1", network_1: "e-road", min_zoom: 4, oneway: "yes" }),
    feature(2, { kind: "major_road", kind_detail: "primary_link", is_link: true, name: "Harumi Street", "name:en": "Harumi Street" }),
    feature(2, { kind: "minor_road", kind_detail: "driveway" }),
    feature(2, { kind: "path", kind_detail: "pedestrian", name: "Shopping Street", is_tunnel: true }),
    feature(2, { kind: "rail", kind_detail: "subway" }),
    feature(2, { kind: "rail", kind_detail: "disused" }),
    feature(2, { kind: "aeroway", kind_detail: "runway" }),
  ] },
  { name: "water", extent: 4096, features: [feature(3, { kind: "ocean" }), feature(2, { kind: "river", name: "Kamo River" }), feature(1, { kind: "bay", name: "Tokyo Bay" })] },
  { name: "landuse", extent: 4096, features: [feature(3, { kind: "park" }), feature(3, { kind: "forest" }), feature(3, { kind: "pedestrian" }), feature(3, { kind: "university" })] },
  { name: "buildings", extent: 4096, features: [feature(3, { kind: "building", height: 35, min_height: 4 }), feature(3, { kind: "building" }), feature(1, { kind: "address", addr_housenumber: "2" })] },
  { name: "boundaries", extent: 4096, features: [feature(2, { kind: "country", kind_detail: 2, disputed: true }), feature(2, { kind: "region", kind_detail: 4 })] },
  { name: "places", extent: 4096, features: [
    feature(1, { kind: "locality", kind_detail: "city", name: "東京", "name:en": "Tokyo", population_rank: 17, min_zoom: 2, capital: "yes" }),
    feature(1, { kind: "neighbourhood", kind_detail: "neighbourhood", name: "Marunouchi 1", min_zoom: 13 }),
  ] },
  { name: "pois", extent: 4096, features: [
    feature(1, { kind: "museum", name: "Tokyo Station Gallery", min_zoom: 14 }, 1001),
    feature(1, { kind: "pub", name: "Haru Yoi", min_zoom: 16 }, 1002),
    feature(1, { kind: "peak", name: "Fuji-san", "name:en": "Mount Fuji", elevation: 3776, min_zoom: 8 }),
    feature(1, { kind: "traffic_signals" }),
    feature(1, { kind: "station", name: "Tokyo", min_zoom: 11 }),
  ] },
];

/** A PMTiles file (version 3) with one tile, 0/0/0, gzipped as Protomaps' are. */
function pmtiles(tile: Uint8Array): Buffer {
  const varint = (n: number) => { const out: number[] = []; while (n >= 0x80) { out.push((n % 128) | 0x80); n = Math.floor(n / 128); } out.push(n); return out; };
  const gz = zlib.gzipSync(tile);
  // One entry: tile id 0, a run of 1, its length, at offset 0 (written as offset + 1).
  const root = Buffer.from([...varint(1), ...varint(0), ...varint(1), ...varint(gz.length), ...varint(1)]);
  const h = Buffer.alloc(127);
  h.write("PMTiles", 0); h[7] = 3;
  const put = (at: number, v: number) => h.writeBigUInt64LE(BigInt(v), at);
  put(8, 127); put(16, root.length); put(24, 127 + root.length); put(32, 0); put(40, 127 + root.length); put(48, 0); put(56, 127 + root.length); put(64, gz.length);
  h[97] = 1; h[98] = 2; h[99] = 1; h[100] = 0; h[101] = 0;
  return Buffer.concat([h, root, gz]);
}
const TILE = writeTile(PROTOMAPS);

// ---- The planner's routes, and Archmarshal's, on servers of the test's own ---------------------------------------------

// Photon's stand-in: answers /api and /reverse on the port it's given, with what it was asked.
const fake = path.join(base, "fake-photon.cjs");
fs.writeFileSync(fake, `
const http = require("http");
const a = process.argv.slice(2), arg = (n) => a[a.indexOf(n) + 1];
http.createServer((q, r) => {
  const u = new URL(q.url, "http://x");
  r.writeHead(200, { "content-type": "application/json" });
  r.end(JSON.stringify({ features: [{ type: "Feature", geometry: { type: "Point", coordinates: [139.77, 35.68] }, properties: { name: "Here " + u.pathname + " " + (u.searchParams.get("q") || u.searchParams.get("lat")), countrycode: "JP", osm_key: "railway", osm_value: "station" } }] }));
}).listen(Number(arg("-listen-port")), arg("-listen-ip"));
`);
process.env.MAPS_PHOTON_TEST_CMD = JSON.stringify([process.execPath, fake]);

let M: typeof import("../server/maps/index");
let P: typeof import("../server/portal");
let planner: http.Server, at = "", archmarshal: http.Server, am = "";
const asked: string[] = [];
const serve = (s: http.Server) => new Promise<string>((ok) => s.listen(0, "127.0.0.1", () => ok(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));

beforeAll(async () => {
  fs.mkdirSync(path.join(main, "tiles"), { recursive: true });
  fs.writeFileSync(path.join(main, "tiles", "planet.pmtiles"), pmtiles(TILE));
  fs.mkdirSync(path.join(main, "search", "photon_data"), { recursive: true });
  fs.mkdirSync(path.join(main, "search", "photon"), { recursive: true });
  fs.writeFileSync(path.join(main, "search", "photon", "photon-1.3.0.jar"), "jar");
  fs.writeFileSync(path.join(data, "maps.json"), JSON.stringify({ folder: main, have: { tiles: { version: "20261216", bytes: 10, at: 1 }, search: { version: "20261201", bytes: 2, at: 1 } }, photon: { on: false, java: process.execPath, port: null, pid: null } }));
  fs.mkdirSync(theirs, { recursive: true });
  fs.writeFileSync(path.join(theirs, "planet.pmtiles"), pmtiles(TILE));

  M = await import("../server/maps/index");
  P = await import("../server/portal");
  planner = http.createServer(async (q, r) => {
    const u = new URL(q.url!, "http://x");
    const body = async () => { let s = ""; for await (const c of q) s += c; return s ? JSON.parse(s) : {}; };
    const json = (s: number, b: unknown) => { r.writeHead(s, { "content-type": "application/json" }); r.end(JSON.stringify(b)); };
    try { if (!(await P.withPortal(q, () => M.handleMaps(q, r, u.pathname, u.searchParams, body, json)))) json(404, {}); } catch (e) { if (!r.headersSent) json(500, { error: (e as Error).message }); else r.end(); }
  });
  at = await serve(planner);

  // Archmarshal: its share of the AI setup (so the planner knows it's inside it), its map data, and its files by ranges.
  archmarshal = http.createServer((q, r) => {
    const u = new URL(q.url!, "http://x");
    asked.push(u.pathname);
    const json = (b: unknown) => { r.writeHead(200, { "content-type": "application/json" }); r.end(JSON.stringify(b)); };
    if (u.pathname === "/api/share/ai") return json({ name: "Archmarshal", grants: {} });
    if (u.pathname === "/api/maps") return json({
      folder: theirs, free: 1, disk: 2, folders: { tiles: null, osm: null, search: null, terrain: null }, disks: Object.fromEntries(["tiles", "osm", "search", "terrain"].map((p) => [p, { free: 1, size: 2, kind: "ssd" }])) as MapsState["disks"], moves: [], rate: 0, night: { on: false, from: 1, to: 7 }, paused: false,
      pieces: [{ id: "tiles", about: 1, have: { version: "20261210", bytes: 1, at: 1 }, queued: false, partial: 0 }, { id: "osm", about: 1, have: null, queued: false, partial: 0 }, { id: "search", about: 1, have: null, queued: false, partial: 0 }],
      terrain: { tiles: 0, bytes: 0, areas: [] }, job: null, photon: { java: { found: null, version: null, portable: false }, state: "none", note: "", port: null },
      urls: { tiles: "/api/maps/files/tiles/planet.pmtiles", terrain: "/api/maps/terrain/{z}/{x}/{y}.webp", search: "/api/maps/search" },
    } satisfies MapsState);
    if (u.pathname === "/api/maps/files/tiles/planet.pmtiles") {
      const all = fs.readFileSync(path.join(theirs, "planet.pmtiles"));
      const [, a, b] = /bytes=(\d+)-(\d+)/.exec(String(q.headers.range)) || [];
      const from = Number(a), to = Math.min(Number(b), all.length - 1);
      r.writeHead(206, { "content-range": `bytes ${from}-${to}/${all.length}`, "content-length": to - from + 1 });
      return r.end(all.subarray(from, to + 1));
    }
    if (u.pathname === "/api/maps/terrain/3/4/5.webp") { r.writeHead(200, { "content-type": "image/webp" }); return r.end("THEIR-HEIGHTS"); }
    if (u.pathname.startsWith("/api/maps/search/")) return json({ features: [{ geometry: { coordinates: [1, 2] }, properties: { name: `Archmarshal's search ${u.pathname}` } }] });
    r.writeHead(404); r.end();
  });
  am = await serve(archmarshal);
});
afterAll(async () => {
  await fetch(`${at}/api/maps/photon/stop`, { method: "POST" }).catch(() => {});
  planner?.closeAllConnections(); planner?.close();
  archmarshal?.closeAllConnections(); archmarshal?.close();
  fs.rmSync(base, { recursive: true, force: true });
});

const inside = { "x-portal-url": "", "x-portal-token": "t" };
const req = async (method: string, p: string, b?: unknown, portal = false) => {
  const r = await fetch(`${at}${p}`, { method, headers: { "content-type": "application/json", ...(portal ? { ...inside, "x-portal-url": am } : {}) }, body: b === undefined ? undefined : JSON.stringify(b) });
  return { status: r.status, body: await r.json().catch(() => null) as PlannerMaps & { error?: string } };
};
const tile = async (portal = false) => {
  const r = await fetch(`${at}/api/maps/streets/0/0/0.pbf`, { headers: portal ? { ...inside, "x-portal-url": am } : {} });
  return { status: r.status, layers: r.status === 200 ? readTile(new Uint8Array(await r.arrayBuffer())) : [] };
};
const layer = (ls: Layer[], name: string) => ls.find((l) => l.name === name)?.features.map((f) => f.props) || [];
async function until<T>(what: () => Promise<T>, ok: (v: T) => boolean, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const v = await what(); if (ok(v)) return v; if (Date.now() > end) throw new Error(`Not in time: ${JSON.stringify(v).slice(-500)}`); await new Promise((r) => setTimeout(r, 200)); }
}

// ---- The tests ------------------------------------------------------------------------------------------------------------

describe("vector tiles", () => {
  it("are written back as they were read: layers, properties, ids and shapes", () => {
    const back = readTile(writeTile(PROTOMAPS));
    expect(back.map((l) => l.name)).toEqual(PROTOMAPS.map((l) => l.name));
    expect(back[0].features[0].props).toEqual(PROTOMAPS[0].features[0].props);
    expect([...back[0].features[0].geometry]).toEqual([...LINE]);
    expect(back.find((l) => l.name === "pois")!.features[0].id).toBe(1001);
    expect(back.find((l) => l.name === "places")!.features[0].props.population_rank).toBe(17);
  });
});

describe("Protomaps' layout turned into OpenMapTiles'", () => {
  const omt = toOpenMapTiles(PROTOMAPS, 14);
  it("roads: class, slip roads, bridges and tunnels, one-ways, names and numbers", () => {
    const t = layer(omt, "transportation");
    expect(t).toContainEqual(expect.objectContaining({ class: "motorway", brunnel: "bridge", oneway: 1 }));
    expect(t).toContainEqual(expect.objectContaining({ class: "primary", ramp: 1 }));
    expect(t).toContainEqual(expect.objectContaining({ class: "service", subclass: "driveway" }));
    expect(t).toContainEqual(expect.objectContaining({ class: "path", subclass: "pedestrian", brunnel: "tunnel" }));
    expect(t).toContainEqual(expect.objectContaining({ class: "transit", subclass: "subway" }));
    expect(t.some((p) => p.subclass === "disused")).toBe(false);
    expect(layer(omt, "aeroway")).toContainEqual({ class: "runway" });
    const names = layer(omt, "transportation_name");
    expect(names).toContainEqual(expect.objectContaining({ class: "motorway", ref: "E1", ref_length: 2, network: "road" }));
    expect(names).toContainEqual(expect.objectContaining({ name: "Harumi Street", name_en: "Harumi Street", "name:latin": "Harumi Street" }));
  });
  it("water, land, buildings and borders", () => {
    expect(layer(omt, "water")).toContainEqual(expect.objectContaining({ class: "ocean" }));
    expect(layer(omt, "waterway")).toContainEqual(expect.objectContaining({ class: "river", name: "Kamo River" }));
    expect(layer(omt, "water_name")).toContainEqual(expect.objectContaining({ class: "bay", name: "Tokyo Bay" }));
    expect(layer(omt, "park")).toContainEqual({ class: "park" });
    expect(layer(omt, "landcover")).toContainEqual({ class: "wood" });
    expect(layer(omt, "landuse")).toContainEqual({ class: "school" });
    expect(layer(omt, "transportation")).toContainEqual({ class: "path", subclass: "pedestrian" });
    // (One without a height of its own still stands, 5 m high, as in OpenMapTiles: the map in 3D raises every building.)
    expect(layer(omt, "building")).toEqual([{ render_height: 35, render_min_height: 4 }, { render_height: 5, render_min_height: 0 }]);
    expect(layer(omt, "boundary")).toEqual([{ admin_level: 2, maritime: 0, disputed: 1 }, { admin_level: 4, maritime: 0, disputed: 0 }]);
  });
  it("places: their class and rank, a name in its own script beside the Latin one, small ones only close up", () => {
    const places = layer(omt, "place");
    expect(places).toContainEqual(expect.objectContaining({ class: "city", name: "東京", "name:latin": "Tokyo", "name:nonlatin": "東京", name_en: "Tokyo", capital: 2, rank: 1 }));
    expect(places.some((p) => p.class === "neighbourhood")).toBe(true);
    expect(layer(toOpenMapTiles(PROTOMAPS, 10), "place").some((p) => p.class === "neighbourhood")).toBe(false);
  });
  it("places to go: OpenMapTiles' classes, their rank, peaks on their own, street furniture left out", () => {
    const pois = layer(omt, "poi");
    expect(pois).toContainEqual(expect.objectContaining({ class: "museum", subclass: "museum", rank: 11 }));
    expect(pois).toContainEqual(expect.objectContaining({ class: "railway", subclass: "station", rank: 1 }));
    expect(pois.some((p) => p.subclass === "traffic_signals")).toBe(false);
    // (A pub Protomaps shows from 15 on isn't in a tile of 14, as on its own maps; in the deepest tiles, it is.)
    expect(pois.some((p) => p.subclass === "pub")).toBe(false);
    expect(layer(toOpenMapTiles(PROTOMAPS, 15), "poi")).toContainEqual(expect.objectContaining({ class: "beer", subclass: "pub" }));
    expect(layer(omt, "mountain_peak")).toEqual([expect.objectContaining({ name: "Fuji-san", name_en: "Mount Fuji", ele: 3776, rank: 1 })]);
    expect(omt.find((l) => l.name === "poi")!.features.map((f) => f.id)).toContain(1001);
  });
});

describe("the planner's own map data", () => {
  it("says what's there and what's used, and serves the street map from the folder", async () => {
    const { body: s } = await req("GET", "/api/maps");
    expect(s.managed).toBeNull();
    expect(s.folder).toBe(main);
    expect(s.use).toEqual({ tiles: true, terrain: true, search: true });
    expect(s.using).toEqual({ tiles: true, terrain: true, search: false });
    expect(s.urls.tiles).toBe("/api/maps/streets/{z}/{x}/{y}.pbf");
    const t = await tile();
    expect(t.status).toBe(200);
    expect(layer(t.layers, "transportation")).toContainEqual(expect.objectContaining({ class: "motorway" }));
  });
  it("each piece on its own switch", async () => {
    const off = await req("PUT", "/api/maps/use", { tiles: false });
    expect(off.body.using.tiles).toBe(false);
    expect(off.body.using.terrain).toBe(true);
    expect((await req("PUT", "/api/maps/use", { tiles: true })).body.using.tiles).toBe(true);
    // (Answered with the switches by every route, as the page reads them.)
    expect((await req("PUT", "/api/maps", { rate: 5 })).body.use).toEqual({ tiles: true, terrain: true, search: true });
  });
  it("a street map that isn't there: nothing to serve, so the map uses the public one", async () => {
    fs.renameSync(path.join(main, "tiles", "planet.pmtiles"), path.join(main, "tiles", "gone.pmtiles"));
    try {
      expect((await req("GET", "/api/maps/use")).body.using.tiles).toBe(false);
      expect((await tile()).status).toBe(404);
    } finally { fs.renameSync(path.join(main, "tiles", "gone.pmtiles"), path.join(main, "tiles", "planet.pmtiles")); }
  });
});

describe("search on this computer", () => {
  it("geocoding asks Photon here while it runs (no pace), and the public one again once it's stopped", { timeout: 30_000 }, async () => {
    const { photon, photonNear } = await import("../server/geo/providers");
    expect(await M.searchBase()).toBeNull();
    const started = await req("POST", "/api/maps/photon/start");
    expect(started.status).toBe(200);
    const s = await until(() => req("GET", "/api/maps"), (r) => r.body.photon.state === "running");
    expect(s.body.using.search).toBe(true);
    expect(s.body.urls.search).toBe("/api/maps/search");
    // (Every answer is the one here: the public server, paced, is never asked while it runs.)
    const hits = await Promise.all(Array.from({ length: 5 }, () => photon(new URLSearchParams({ q: "Tokyo Station" }))));
    expect(hits.map((h) => h[0].properties.name)).toEqual(Array(5).fill("Here /api Tokyo Station"));
    expect((await photonNear(new URLSearchParams({ lat: "35.68", lon: "139.77" })))[0].properties.name).toBe("Here /reverse 35.68");
    // Switched off: the public server (not reached in a test: asked, it fails here, which shows it was).
    await req("PUT", "/api/maps/use", { search: false });
    expect(await M.searchBase()).toBeNull();
    await req("PUT", "/api/maps/use", { search: true });
    await req("POST", "/api/maps/photon/stop");
    expect((await req("GET", "/api/maps")).body.photon.state).toBe("stopped");
    expect(await M.searchBase()).toBeNull();
  });
});

describe("inside Archmarshal", () => {
  it("shows Archmarshal's map data, managed there, and changes nothing here", async () => {
    const { body: s } = await req("GET", "/api/maps", undefined, true);
    expect(s.managed).toBe("Archmarshal");
    expect(s.folder).toBe(theirs);
    expect(s.using).toEqual({ tiles: true, terrain: true, search: true });
    const put = await req("PUT", "/api/maps", { rate: 25 }, true);
    expect(put.status).toBe(409);
    expect(put.body.error).toMatch(/Archmarshal → Settings → Map data/);
    expect((await req("POST", "/api/maps/pieces/osm", {}, true)).status).toBe(409);
    expect((await req("GET", "/api/maps")).body.rate).toBe(5);
    // (The planner's own switches still apply there.)
    expect((await req("PUT", "/api/maps/use", { terrain: false }, true)).status).toBe(200);
    await req("PUT", "/api/maps/use", { terrain: true });
  });
  it("reads the street map from Archmarshal's file by ranges, and the heights from its height map", async () => {
    asked.length = 0;
    const t = await tile(true);
    expect(t.status).toBe(200);
    expect(asked).toContain("/api/maps/files/tiles/planet.pmtiles");
    expect(layer(t.layers, "transportation")).toContainEqual(expect.objectContaining({ class: "motorway" }));
    const h = await fetch(`${at}/api/maps/terrain/3/4/5.webp`, { headers: { ...inside, "x-portal-url": am } });
    expect(await h.text()).toBe("THEIR-HEIGHTS");
  });
  it("searches through Archmarshal's Photon", async () => {
    const seen = vi.fn();
    await P.withPortal({ headers: { ...inside, "x-portal-url": am } } as never, async () => { seen(await M.searchBase()); });
    expect(seen).toHaveBeenCalledWith(`${am}/api/maps/search`);
  });
  it("an Archmarshal without map data leaves the planner with its own", async () => {
    const other = http.createServer((q, r) => {
      if (q.url === "/api/share/ai") { r.writeHead(200, { "content-type": "application/json" }); return r.end(JSON.stringify({ name: "Old portal", grants: {} })); }
      r.writeHead(404); r.end();
    });
    const url = await serve(other);
    try {
      const r = await fetch(`${at}/api/maps`, { headers: { ...inside, "x-portal-url": url } });
      const s = await r.json() as PlannerMaps;
      expect(s.managed).toBeNull();
      expect(s.folder).toBe(main);
    } finally { other.closeAllConnections(); other.close(); }
  });
});

describe("an older Archmarshal", () => {
  it("whose map data has no folders per piece or search is filled in, not left half", async () => {
    const old = http.createServer((q, r) => {
      const json = (b: unknown) => { r.writeHead(200, { "content-type": "application/json" }); r.end(JSON.stringify(b)); };
      if (q.url === "/api/share/ai") return json({ name: "Archmarshal", grants: {} });
      if (q.url === "/api/maps") return json({ folder: theirs, free: 1, disk: 2, rate: 0, night: { on: false, from: 1, to: 7 }, paused: false, pieces: [{ id: "tiles", about: 1, have: null, queued: false, partial: 0 }], terrain: { tiles: 0, bytes: 0, areas: [] }, job: null, urls: { tiles: "/api/maps/files/tiles/planet.pmtiles", terrain: "/api/maps/terrain/{z}/{x}/{y}.webp" } });
      r.writeHead(404); r.end();
    });
    const url = await serve(old);
    try {
      const s = await (await fetch(`${at}/api/maps`, { headers: { ...inside, "x-portal-url": url } })).json() as PlannerMaps;
      expect(s.managed).toBe("Archmarshal");
      expect(s.photon.state).toBe("none");
      expect(s.urls.search).toBeNull();
      expect(s.folders.search).toBeNull();
      expect(s.disks.tiles.kind).toBe("unknown");
      expect(s.using.search).toBe(false);
    } finally { old.closeAllConnections(); old.close(); }
  });
});

describe("the progress card's route", () => {
  it("says what's downloading (nothing here), the height map's tiles, and inside Archmarshal its downloads", async () => {
    const mine = await (await fetch(`${at}/api/maps/now`)).json() as import("../shared/maps").MapNow;
    expect(mine).toMatchObject({ job: null, area: null, managed: null, tiles: { getting: 0 } });
    expect(typeof mine.tiles.recent).toBe("number");
    const theirs = await (await fetch(`${at}/api/maps/now`, { headers: { ...inside, "x-portal-url": am } })).json() as import("../shared/maps").MapNow;
    expect(theirs.managed).toBe("Archmarshal");
  });
});
