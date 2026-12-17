// Map data (server/maps/): tile numbers, the height map's tiles read out of PMTiles files by range and kept (also
// without the internet afterwards), an area saved for offline, and a big download that goes on where it stopped and is
// checked by its MD5. Against a small server of its own standing in for Mapterhorn; nothing leaves this computer.
// Ported from Archmarshal's tests/maps.test.ts (the same code is in server/maps/ here).
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll as after, beforeAll as before, describe, it } from "vitest";
import type { AddressInfo } from "node:net";

const base = fs.mkdtempSync(path.join(os.tmpdir(), "maps-test-"));
process.env.TRIP_PLANNER_DATA = path.join(base, "data");
const folder = path.join(base, "Maps");

// ---- A PMTiles file of our own: one root directory, uncompressed, tiles in tile-number order ---------------------------

function varints(nums: number[]) { const out: number[] = []; for (let n of nums) { while (n >= 128) { out.push((n % 128) | 0x80); n = Math.floor(n / 128); } out.push(n); } return out; }
function pmtiles(tiles: { id: number; bytes: Buffer }[], minZoom: number, maxZoom: number): Buffer {
  tiles.sort((a, b) => a.id - b.id);
  let offset = 0;
  const entries = tiles.map((t) => { const e = { id: t.id, offset, length: t.bytes.length }; offset += t.bytes.length; return e; });
  const dir = Buffer.from(varints([entries.length, ...entries.map((e, i) => e.id - (i ? entries[i - 1].id : 0)), ...entries.map(() => 1), ...entries.map((e) => e.length), ...entries.map((e, i) => (i ? 0 : e.offset + 1))]));
  const data = Buffer.concat(tiles.map((t) => t.bytes));
  const h = Buffer.alloc(127);
  h.write("PMTiles", 0); h[7] = 3;
  const nums = [127, dir.length, 127 + dir.length, 0, 127 + dir.length, 0, 127 + dir.length, data.length, tiles.length, tiles.length, tiles.length];
  nums.forEach((n, i) => h.writeBigUInt64LE(BigInt(n), 8 + i * 8));
  h[96] = 1; h[97] = 1; h[98] = 1; h[99] = 4; h[100] = minZoom; h[101] = maxZoom;
  return Buffer.concat([h, dir, data]);
}
const tile = (z: number, x: number, y: number) => Buffer.from(`RIFF tile ${z}/${x}/${y} `.repeat(20));

let server: http.Server, url = "", hits = 0;
const files = new Map<string, Buffer>();

before(async () => {
  const { tileId } = await import("../server/maps/pmtiles");
  // The planet to zoom 2, all tiles; a region "1-1-0" (the north-east quarter) at zoom 3, but not its tile 3/7/0.
  const planet: { id: number; bytes: Buffer }[] = [];
  for (let z = 0; z <= 2; z++) for (let x = 0; x < 2 ** z; x++) for (let y = 0; y < 2 ** z; y++) planet.push({ id: tileId(z, x, y), bytes: tile(z, x, y) });
  const region: { id: number; bytes: Buffer }[] = [];
  for (let x = 4; x < 8; x++) for (let y = 0; y < 4; y++) if (!(x === 7 && y === 0)) region.push({ id: tileId(3, x, y), bytes: tile(3, x, y) });
  files.set("/planet.pmtiles", pmtiles(planet, 0, 2));
  files.set("/1-1-0.pmtiles", pmtiles(region, 3, 3));
  files.set("/big.bin", crypto.randomBytes(3_000_000));
  server = http.createServer((req, res) => {
    hits++;
    if (req.url === "/download_urls.json") {
      const item = (name: string, min: number, max: number) => ({ name, url: `${url}/${name}`, size: files.get(`/${name}`)!.length, min_zoom: min, max_zoom: max, min_lon: -180, min_lat: -85, max_lon: 180, max_lat: 85, md5sum: "" });
      res.end(JSON.stringify({ version: "test", items: [item("planet.pmtiles", 0, 2), item("1-1-0.pmtiles", 3, 3)] }));
      return;
    }
    const f = files.get(req.url || "");
    if (!f) { res.writeHead(404); res.end(); return; }
    const r = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range || ""));
    if (!r) { res.writeHead(200, { "Content-Length": f.length }); res.end(f); return; }
    const start = Number(r[1]), end = r[2] ? Math.min(Number(r[2]), f.length - 1) : f.length - 1;
    if (start >= f.length) { res.writeHead(416, { "Content-Range": `bytes */${f.length}` }); res.end(); return; }
    res.writeHead(206, { "Content-Range": `bytes ${start}-${end}/${f.length}`, "Content-Length": end - start + 1 });
    res.end(f.subarray(start, end + 1));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.MAPS_TERRAIN_LIST = `${url}/download_urls.json`;
});
after(() => { server.close(); fs.rmSync(base, { recursive: true, force: true }); });

describe("tile numbers", () => {
  it("are those of the PMTiles spec", async () => {
    const { tileId } = await import("../server/maps/pmtiles");
    assert.deepEqual([tileId(0, 0, 0), tileId(1, 0, 0), tileId(1, 0, 1), tileId(1, 1, 1), tileId(1, 1, 0)], [0, 1, 2, 3, 4]);
    assert.equal(tileId(2, 0, 0), 5);
    // (Every tile of a zoom has its own number, and they fill the zoom's span exactly.)
    const ids = new Set<number>();
    for (let x = 0; x < 8; x++) for (let y = 0; y < 8; y++) ids.add(tileId(3, x, y));
    assert.equal(ids.size, 64);
    assert.equal(Math.min(...ids), 21); assert.equal(Math.max(...ids), 84);
  });
});

describe("the height map", () => {
  it("gets a tile from the planet's file, keeps it, and answers it again without the server", async () => {
    const { terrainTile, tilePath } = await import("../server/maps/terrain");
    const b = await terrainTile(folder, 2, 1, 3);
    assert.equal(Buffer.from(b!).toString(), tile(2, 1, 3).toString());
    assert.ok(fs.existsSync(tilePath(folder, 2, 1, 3)));
    const before = hits;
    assert.equal(Buffer.from((await terrainTile(folder, 2, 1, 3))!).toString(), tile(2, 1, 3).toString());
    assert.equal(hits, before, "a kept tile is answered from the folder");
  });

  it("gets a region's tile from the region's file, and says none where there is none", async () => {
    const { terrainTile, tilePath } = await import("../server/maps/terrain");
    assert.equal(Buffer.from((await terrainTile(folder, 3, 5, 2))!).toString(), tile(3, 5, 2).toString());
    assert.equal(await terrainTile(folder, 3, 7, 0), null, "a hole in the region's file");
    assert.ok(fs.existsSync(tilePath(folder, 3, 7, 0).replace(/\.webp$/, ".none")));
    assert.equal(await terrainTile(folder, 3, 0, 0), null, "outside every region");
  });

  it("saves an area: every tile there is up to its zoom, in long ranges", async () => {
    const { saveArea, tilePath } = await import("../server/maps/terrain");
    const before = hits;
    // The north-east quarter, a little inside.
    const got = await saveArea(folder, [5, 5, 175, 80], 3, { signal: new AbortController().signal, limit: () => 0, tell: () => {} });
    for (let x = 4; x < 8; x++) for (let y = 0; y < 4; y++) assert.equal(fs.existsSync(tilePath(folder, 3, x, y)), !(x === 7 && y === 0), `3/${x}/${y}`);
    assert.ok(fs.existsSync(tilePath(folder, 1, 1, 0)));
    assert.equal(got.tiles, 1 + 1 + 4 + 15);
    // (One range per file, not one request per tile.)
    assert.ok(hits - before <= 4, `${hits - before} requests`);
  });
});

describe("a big download", () => {
  it("goes on from a partial file and is checked by its MD5", async () => {
    const { getUrl } = await import("../server/maps/fetch");
    const big = files.get("/big.bin")!, dest = path.join(base, "dl", "big.bin");
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(`${dest}.part`, big.subarray(0, 1_000_000));
    let first = -1;
    await getUrl(`${url}/big.bin`, dest, { signal: new AbortController().signal, limit: () => 0, md5: crypto.createHash("md5").update(big).digest("hex"), tell: (g) => { if (first < 0) first = g.done; } });
    assert.ok(fs.readFileSync(dest).equals(big));
    assert.ok(!fs.existsSync(`${dest}.part`));
    assert.ok(first >= 1_000_000, "it began where the partial file ended");
  });

  it("throws a damaged file away", async () => {
    const { getUrl } = await import("../server/maps/fetch");
    const dest = path.join(base, "dl", "bad.bin");
    await assert.rejects(getUrl(`${url}/big.bin`, dest, { signal: new AbortController().signal, limit: () => 0, md5: "0".repeat(32), tell: () => {} }), /damaged/);
    assert.ok(!fs.existsSync(`${dest}.part`) && !fs.existsSync(dest));
  });
});
