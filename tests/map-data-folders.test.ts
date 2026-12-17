// Map data (server/maps/): a folder per piece (the routes read from it; a maps.json of before keeps working), moving a
// piece's files to another folder through the queue, Java's version as `java -version` says it, and search (Photon)
// started, kept running, answered through /api/maps/search and stopped. A small program of its own stands in for Java
// and Photon; nothing leaves this computer.
// Ported from Archmarshal's tests/maps-folders.test.ts (the same code is in server/maps/ here).
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterAll as after, beforeAll as before, describe, it } from "vitest";
import type { MapsState } from "../shared/maps";
import { readTile, writeTile } from "../server/maps/mvt";

/** A street map file whose one tile (0/0/0) has a road of this name: which file is read shows in the tile served. */
function streetFile(file: string, name: string) {
  const varint = (n: number) => { const out: number[] = []; while (n >= 0x80) { out.push((n % 128) | 0x80); n = Math.floor(n / 128); } out.push(n); return out; };
  const tile = zlib.gzipSync(writeTile([{ name: "roads", extent: 4096, features: [{ type: 2, geometry: Uint8Array.from([9, 0, 0, 10, 20, 20]), props: { kind: "minor_road", kind_detail: "residential", name } }] }]));
  const root = Buffer.from([...varint(1), ...varint(0), ...varint(1), ...varint(tile.length), ...varint(1)]);
  const h = Buffer.alloc(127);
  h.write("PMTiles", 0); h[7] = 3;
  [127, root.length, 127 + root.length, 0, 127 + root.length, 0, 127 + root.length, tile.length].forEach((v, i) => h.writeBigUInt64LE(BigInt(v), 8 + i * 8));
  h[97] = 1; h[98] = 2; h[99] = 1;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.concat([h, root, tile]));
}

const base = fs.mkdtempSync(path.join(os.tmpdir(), "maps-folders-"));
const data = path.join(base, "data"), main = path.join(base, "Main"), other = path.join(base, "Other"), third = path.join(base, "Third");
process.env.TRIP_PLANNER_DATA = data;
fs.mkdirSync(data, { recursive: true });

// Photon's stand-in: answers /api and /reverse on the port it's given, says what it was started with, and ends
// itself when asked to search for "die".
const fake = path.join(base, "fake-photon.cjs");
fs.writeFileSync(fake, `
const http = require("http");
const a = process.argv.slice(2), arg = (n) => a[a.indexOf(n) + 1];
http.createServer((q, r) => {
  const u = new URL(q.url, "http://x");
  if (u.searchParams.get("q") === "die") process.exit(3);
  r.writeHead(200, { "content-type": "application/json" });
  r.end(JSON.stringify({ path: u.pathname, q: u.searchParams.get("q"), args: a, ip: arg("-listen-ip"), dir: arg("-data-dir") }));
}).listen(Number(arg("-listen-port")), arg("-listen-ip"));
`);
process.env.MAPS_PHOTON_TEST_CMD = JSON.stringify([process.execPath, fake]);

let M: typeof import("../server/maps/index");
let own: http.Server, at = "";
before(async () => {
  // A maps.json from before folders per piece: only the main folder, the street map and search downloaded.
  streetFile(path.join(main, "tiles", "planet.pmtiles"), "MAIN-TILES");
  fs.mkdirSync(path.join(main, "search", "photon_data"), { recursive: true });
  fs.writeFileSync(path.join(main, "search", "photon_data", "x.bin"), "db");
  fs.mkdirSync(path.join(main, "search", "photon"), { recursive: true });
  fs.writeFileSync(path.join(main, "search", "photon", "photon-1.3.0.jar"), "jar");
  fs.writeFileSync(path.join(data, "maps.json"), JSON.stringify({ folder: main, have: { tiles: { version: "20261201", bytes: 10, at: 1 }, search: { version: "20261201", bytes: 2, at: 1 } },
    // (The Java search runs with: the stand-in program needs none, but a computer without Java 21 would refuse to start it.)
    photon: { on: false, java: process.execPath, port: null, pid: null } }));
  M = await import("../server/maps/index");
  own = http.createServer(async (q, r) => {
    const u = new URL(q.url!, "http://x");
    const body = async () => { let s = ""; for await (const c of q) s += c; return s ? JSON.parse(s) : {}; };
    const json = (s: number, b: unknown) => { r.writeHead(s, { "content-type": "application/json" }); r.end(JSON.stringify(b)); };
    try { if (!(await M.handleMaps(q, r, u.pathname, u.searchParams, body, json))) json(404, {}); } catch (e) { if (!r.headersSent) json(500, { error: (e as Error).message }); else r.end(); }
  });
  await new Promise<void>((ok) => own.listen(0, "127.0.0.1", ok));
  at = `http://127.0.0.1:${(own.address() as AddressInfo).port}`;
});
after(async () => {
  await fetch(`${at}/api/maps/photon/stop`, { method: "POST" }).catch(() => {});
  own.closeAllConnections(); own.close();
  fs.rmSync(base, { recursive: true, force: true });
});

const get = async () => (await fetch(`${at}/api/maps`)).json() as Promise<MapsState>;
const send = async (method: string, p: string, b?: unknown) => { const r = await fetch(`${at}${p}`, { method, headers: { "content-type": "application/json" }, body: b === undefined ? undefined : JSON.stringify(b) }); return { status: r.status, body: await r.json() as MapsState & { error?: string } }; };
/** The name of the road in the street map's tile the planner serves now (its status when there's none). */
const tilesNow = async () => {
  const r = await fetch(`${at}/api/maps/streets/0/0/0.pbf`);
  if (r.status !== 200) return String(r.status);
  return String(readTile(new Uint8Array(await r.arrayBuffer())).find((l) => l.name === "transportation_name")?.features[0].props.name);
};
async function until<T>(what: () => Promise<T>, ok: (v: T) => boolean, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const v = await what(); if (ok(v)) return v; if (Date.now() > end) throw new Error(`Not in time: ${JSON.stringify(v).slice(-700)}`); await new Promise((r) => setTimeout(r, 200)); }
}

describe("a folder per piece", () => {
  it("a maps.json of before reads as all in the main folder", async () => {
    const s = await get();
    assert.equal(s.folder, main);
    assert.deepEqual(s.folders, { tiles: null, osm: null, search: null, terrain: null });
    for (const p of ["tiles", "osm", "search", "terrain"] as const) { assert.ok(s.disks[p], p); assert.ok(["ssd", "hdd", "unknown"].includes(s.disks[p].kind)); assert.ok(s.disks[p].free! > 0); }
    assert.equal(s.photon.state, "stopped", "Photon's jar is there: set up, not running");
    assert.equal(s.urls.search, null);
    assert.equal(await tilesNow(), "MAIN-TILES");
  });

  it("refuses what isn't a full path or a piece", async () => {
    assert.equal((await send("PUT", "/api/maps", { folders: { tiles: "relative/x" } })).status, 400);
    assert.equal((await send("PUT", "/api/maps", { folders: { nope: other } })).status, 400);
  });

  it("a piece set to another folder reads from there, and is downloaded again when it isn't there", async () => {
    const { body: s } = await send("PUT", "/api/maps", { folders: { osm: other } });
    assert.equal(s.folders.osm, other);
    assert.equal(s.folders.tiles, null, "a partial object leaves the others");
    streetFile(path.join(third, "tiles", "planet.pmtiles"), "THIRD-TILES");
    const t = (await send("PUT", "/api/maps", { folders: { tiles: third } })).body;
    assert.ok(t.pieces.find((p) => p.id === "tiles")!.have, "the street map is in that folder already: still there");
    assert.equal(await tilesNow(), "THIRD-TILES");
    const back = (await send("PUT", "/api/maps", { folders: { tiles: null, osm: null } })).body;
    assert.deepEqual([back.folders.tiles, back.folders.osm], [null, null]);
    assert.equal(await tilesNow(), "MAIN-TILES");
  });

  it("a piece set to an empty folder forgets what it had", async () => {
    const empty = path.join(base, "Empty");
    const s = (await send("PUT", "/api/maps", { folders: { tiles: empty } })).body;
    assert.equal(s.pieces.find((p) => p.id === "tiles")!.have, null);
    assert.equal((await fetch(`${at}/api/maps/streets/0/0/0.pbf`)).status, 404);
    // (Back, and it's there again: the files were never touched.)
    await send("PUT", "/api/maps", { folders: { tiles: null } });
    assert.equal(await tilesNow(), "MAIN-TILES");
  });
});

describe("moving a piece's files", { timeout: 30_000 }, () => {
  it("copies them to the other folder through the queue, then the piece reads from there", async () => {
    const r = await send("POST", "/api/maps/move", { place: "tiles", to: other });
    assert.equal(r.status, 200);
    const s = await until(get, (x) => x.folders.tiles === other && !x.job);
    assert.deepEqual(s.moves, []);
    assert.ok(fs.existsSync(path.join(other, "tiles", "planet.pmtiles")));
    assert.ok(!fs.existsSync(path.join(main, "tiles", "planet.pmtiles")), "the old files are gone");
    assert.equal(await tilesNow(), "MAIN-TILES");
  });

  it("a new main folder with move: true takes the pieces that follow it along", async () => {
    const newMain = path.join(base, "NewMain");
    // (Search moves along; the street map has a folder of its own and stays.)
    await send("PUT", "/api/maps", { folder: newMain, move: true });
    const s = await until(get, (x) => !x.job && x.moves.length === 0 && x.folders.search === null);
    assert.equal(s.folder, newMain);
    assert.ok(fs.existsSync(path.join(newMain, "search", "photon_data", "x.bin")));
    assert.ok(!fs.existsSync(path.join(main, "search")));
    assert.equal(s.folders.tiles, other);
    assert.ok(s.pieces.find((p) => p.id === "search")!.have, "search is still there");
  });
});

describe("Java", () => {
  it("reads the major version from what java -version says", async () => {
    const { javaMajor } = await import("../server/maps/photon");
    assert.equal(javaMajor('openjdk version "21.0.5" 2024-10-15 LTS'), 21);
    assert.equal(javaMajor('java version "1.8.0_402"'), 8);
    assert.equal(javaMajor('openjdk version "17" 2021-09-14'), 17);
    assert.equal(javaMajor('openjdk version "25-ea" 2025-09-16'), 25);
    assert.equal(javaMajor("nothing"), null);
  });
});

describe("search (Photon)", { timeout: 30_000 }, () => {
  it("starts on 127.0.0.1 with the folder that holds photon_data, and is answered through /api/maps/search", async () => {
    const r = await send("POST", "/api/maps/photon/start");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const s = await until(get, (x) => x.photon.state === "running");
    assert.equal(s.urls.search, "/api/maps/search");
    assert.ok(s.photon.port);
    const a = await (await fetch(`${at}/api/maps/search/api?q=Kyoto&limit=3`, { headers: { origin: "http://localhost:5173" } }));
    assert.equal(a.headers.get("access-control-allow-origin"), "http://localhost:5173");
    const said = await a.json() as { path: string; q: string; ip: string; dir: string; args: string[] };
    assert.deepEqual([said.path, said.q, said.ip], ["/api", "Kyoto", "127.0.0.1"]);
    assert.equal(said.args[0], "serve");
    assert.ok(fs.existsSync(path.join(said.dir, "photon_data")), "-data-dir is the folder holding photon_data");
    assert.equal((await (await fetch(`${at}/api/maps/search/reverse?lat=1&lon=2`)).json() as { path: string }).path, "/reverse");
  });

  it("a page of another site can't search", async () => {
    const r = await fetch(`${at}/api/maps/search/api?q=x`, { headers: { "sec-fetch-site": "cross-site", origin: "https://evil.example" } });
    assert.equal(r.status, 403);
  });

  it("is started again when it ends by itself", async () => {
    await fetch(`${at}/api/maps/search/api?q=die`).catch(() => {});
    await until(get, (x) => x.photon.state !== "running", 5000);
    const s = await until(get, (x) => x.photon.state === "running", 20_000);
    assert.ok(s.urls.search);
  });

  it("stops, and then isn't answered", async () => {
    const s = (await send("POST", "/api/maps/photon/stop")).body;
    assert.equal(s.photon.state, "stopped");
    assert.equal(s.urls.search, null);
    assert.equal((await fetch(`${at}/api/maps/search/api?q=x`)).status, 503);
  });

  it("removing it takes the jar, not the database", async () => {
    const s = (await send("DELETE", "/api/maps/photon")).body;
    assert.equal(s.photon.state, "none");
    assert.ok(fs.existsSync(path.join(s.folder!, "search", "photon_data")));
    assert.ok(!fs.existsSync(path.join(s.folder!, "search", "photon")));
  });
});
