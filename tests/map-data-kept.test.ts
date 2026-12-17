// What of the height map is kept on the drive (server/maps/kept.ts): where, and how fine, for the map; and how much of
// an area is there already before it's saved (it only gets the rest: nothing is downloaded twice).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { haveInArea, keptCells } from "../server/maps/kept";
import { tilePath, tileRange } from "../server/maps/terrain";

const folder = fs.mkdtempSync(path.join(os.tmpdir(), "kept-"));
const put = (z: number, x: number, y: number, none = false) => {
  const f = tilePath(folder, z, x, y).replace(/\.webp$/, none ? ".none" : ".webp");
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, none ? "" : "tile");
};
afterAll(() => fs.rmSync(folder, { recursive: true, force: true }));

// An area around a small town, and the tiles of it kept so far: a few browsed at zoom 12 and 16, and Mapterhorn's
// "nothing here" for one tile at 16.
const town: [number, number, number, number] = [12.15, 50.6, 12.19, 50.61];
const r12 = tileRange(town, 12), r16 = tileRange(town, 16);
put(12, r12.x0, r12.y0);
put(16, r16.x0, r16.y0); put(16, r16.x0 + 1, r16.y0); put(16, r16.x1, r16.y1, true);
// (Far off, browsed coarsely: shown at its own zoom.)
put(10, 3, 3);
put(8, 1, 1);

describe("the height map kept", () => {
  it("as cells: tiles finer than 14 in the cell of 14 they lie in, with the finest zoom there; the coarsest left out", async () => {
    const k = await keptCells(folder);
    expect(k.tiles).toBe(4);
    expect(k.cells).toContainEqual({ z: 14, x: r16.x0 >> 2, y: r16.y0 >> 2, finest: 16, tiles: (r16.x0 >> 2) === ((r16.x0 + 1) >> 2) ? 2 : 1 });
    expect(k.cells).toContainEqual({ z: 12, x: r12.x0, y: r12.y0, finest: 12, tiles: 1 });
    expect(k.cells).toContainEqual({ z: 10, x: 3, y: 3, finest: 10, tiles: 1 });
    expect(k.cells.some((c) => c.z === 8)).toBe(false);
    expect(k.cells[0].finest).toBe(16);
  });
  it("in an area: what's there already, a tile with nothing at Mapterhorn counted as there", async () => {
    const h = await haveInArea(folder, town, 16);
    // (Zoom 12's one, 16's two, and the "none": the tile far off isn't in the area.)
    expect(h.have).toBe(4);
    expect(h.total).toBeGreaterThan(h.have);
    expect((await haveInArea(folder, town, 11)).have).toBe(0);
  });
});
