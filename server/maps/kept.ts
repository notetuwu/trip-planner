// What of the height map is kept on the drive (terrain/tiles/z/x/y.webp, terrain.ts), for Settings → Map data and the
// map: where it is and how fine (`keptCells`, drawn on the map by web/src/map/kept-layer.ts), and how much of an area
// to be saved is there already (`haveInArea`: saving it only gets the rest). Read from the folder's listings, not
// tile by tile: an area saved at full detail can be millions of files.
import fs from "node:fs";
import path from "node:path";
import { countTiles, tileRange } from "./terrain";

/** Kept tiles finer than this are shown as cells of this zoom (about 1.5 to 2.5 km), with their finest zoom. */
const CELL = 14;
/** Coarser than this, kept tiles aren't shown (they cover whole regions at a detail of hundreds of metres). */
const FROM = 10;
/** At most this many cells are answered (a big country saved at full detail): the finest first. */
const MOST = 60_000;

export interface KeptCell { z: number; x: number; y: number; finest: number; tiles: number }
export interface Kept { cells: KeptCell[]; tiles: number; more: boolean }

const tilesDir = (folder: string) => path.join(folder, "terrain", "tiles");
const names = async (dir: string) => { try { return await fs.promises.readdir(dir); } catch { return []; } };

const cache = new Map<string, { at: number; it: Promise<Kept> }>();
/** Where height map tiles are kept in a folder, as cells (a tile of zoom 10 to 14 as itself, finer ones in the cell of
 *  zoom 14 they lie in), each with the finest zoom kept there. Looked at again after a minute. */
export function keptCells(folder: string): Promise<Kept> {
  const hit = cache.get(folder);
  if (hit && Date.now() - hit.at < 60_000) return hit.it;
  const it = (async (): Promise<Kept> => {
    const cells = new Map<string, KeptCell>();
    let tiles = 0, seen = 0;
    for (const zName of await names(tilesDir(folder))) {
      const z = Number(zName);
      if (!Number.isInteger(z) || z < FROM) continue;
      const cz = Math.min(z, CELL), shift = z - cz;
      for (const xName of await names(path.join(tilesDir(folder), zName))) {
        const x = Number(xName);
        if (!Number.isInteger(x)) continue;
        for (const f of await names(path.join(tilesDir(folder), zName, xName))) {
          // (A tile Mapterhorn has none of, `.none`, isn't height data.)
          const m = /^(\d+)\.webp$/.exec(f);
          if (!m) continue;
          tiles++;
          const cx = x >> shift, cy = Number(m[1]) >> shift, key = `${cz}/${cx}/${cy}`;
          const c = cells.get(key);
          if (c) { c.tiles++; c.finest = Math.max(c.finest, z); } else cells.set(key, { z: cz, x: cx, y: cy, finest: z, tiles: 1 });
        }
        if (++seen % 200 === 0) await new Promise((ok) => setImmediate(ok));
      }
    }
    const all = [...cells.values()].sort((a, b) => b.finest - a.finest);
    return { cells: all.slice(0, MOST), tiles, more: all.length > MOST };
  })();
  cache.set(folder, { at: Date.now(), it });
  if (cache.size > 4) cache.delete(cache.keys().next().value!);
  return it;
}
/** Something was kept or saved: the next look reads the folder again. */
export function keptChanged() { cache.clear(); }

/** Of an area's height map tiles up to a zoom, how many are on the drive already (`.none` too: Mapterhorn has nothing
 *  there, so there's nothing to get either). Saving the area gets only the rest. */
export async function haveInArea(folder: string, b: [number, number, number, number], maxZoom: number): Promise<{ total: number; have: number }> {
  let have = 0;
  for (let z = 0; z <= maxZoom; z++) {
    const r = tileRange(b, z);
    for (let x = r.x0; x <= r.x1; x++) {
      for (const f of await names(path.join(tilesDir(folder), String(z), String(x)))) {
        const m = /^(\d+)\.(webp|none)$/.exec(f);
        if (m && Number(m[1]) >= r.y0 && Number(m[1]) <= r.y1) have++;
      }
      if (x % 200 === 199) await new Promise((ok) => setImmediate(ok));
    }
  }
  return { total: countTiles(b, maxZoom), have };
}
