// Where the pieces of map data downloaded whole come from, and how the newest version of each is found (checked
// 2026-12-16). Each answers with the file to get: its address, its size and its MD5 when the source publishes them.
import type { MapPiece } from "../../shared/maps";
import { HEADERS } from "./fetch";

export interface Source { url: string; version: string; size: number | null; md5?: string }

/** Where each piece goes in the map data folder, and roughly how big it is (the real size is asked before it starts). */
export const PIECES: Record<MapPiece, { file: string; about: number }> = {
  // Protomaps' basemap: OpenStreetMap as vector tiles, the whole planet to zoom 15, built daily.
  tiles: { file: "tiles/planet.pmtiles", about: 140e9 },
  // OpenStreetMap's raw data, weekly: what routing and timetables are made from, later.
  osm: { file: "osm/planet.osm.pbf", about: 96e9 },
  // Photon's ready-made search database (for Photon 1.x), unpacked to search/photon_data (about 95 GB).
  search: { file: "search/photon-db.tar.bz2", about: 64e9 },
};

const get = async (url: string, init?: RequestInit) => {
  const r = await fetch(url, { ...init, headers: HEADERS, signal: AbortSignal.timeout(30_000) });
  return r;
};
const text = async (url: string) => { const r = await get(url, { redirect: "follow" }); if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}.`); return r.text(); };
const head = async (url: string) => { const r = await get(url, { method: "HEAD", redirect: "follow" }); if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}.`); return r; };

/** The newest version of a piece; or `begun`, the one a partial file is of, while the source still has it. (The street map
 *  is built anew every day: a download that takes days, or only runs at night, would begin again each time.) */
export async function newest(piece: MapPiece, begun = ""): Promise<Source> {
  if (piece === "tiles") {
    // A list of the builds kept (the last week's), newest last; the MD5 is in base64.
    const builds = JSON.parse(await text("https://build-metadata.protomaps.dev/builds.json")) as { key: string; size: number; md5sum?: string }[];
    const all = builds.filter((x) => /^\d{8}\.pmtiles$/.test(x.key)).sort((a, c) => a.key.localeCompare(c.key));
    const b = all.find((x) => x.key === `${begun}.pmtiles`) || all.at(-1);
    if (!b) throw new Error("Protomaps lists no builds right now.");
    return { url: `https://build.protomaps.com/${b.key}`, version: b.key.slice(0, 8), size: b.size, md5: b.md5sum ? Buffer.from(b.md5sum, "base64").toString("hex") : undefined };
  }
  if (piece === "osm") {
    // "latest" points at the week's dated file: that one is got, so it can't change halfway.
    if (/^20\d{6}$/.test(begun)) {
      const url = `https://planet.openstreetmap.org/pbf/planet-${begun.slice(2)}.osm.pbf`;
      const h = await get(url, { method: "HEAD", redirect: "follow" });
      // (Only when it says it's gone is another begun: a server that's busy is asked again later.)
      if (h.ok) return { url, version: begun, size: Number(h.headers.get("content-length")) || null, md5: /^[0-9a-f]{32}/i.exec(await text(`${url}.md5`))?.[0] };
      if (h.status !== 404 && h.status !== 410) throw new Error(`planet.openstreetmap.org answered ${h.status}.`);
    }
    const r = await get("https://planet.openstreetmap.org/pbf/planet-latest.osm.pbf", { method: "HEAD", redirect: "manual" });
    const to = r.headers.get("location");
    if (!to) throw new Error(`planet.openstreetmap.org answered ${r.status}.`);
    const url = new URL(to, "https://planet.openstreetmap.org/pbf/").href;
    const name = /planet-(\d{6})\.osm\.pbf/.exec(url)?.[1];
    if (!name) throw new Error("planet.openstreetmap.org pointed somewhere unexpected.");
    const md5 = /^[0-9a-f]{32}/i.exec(await text(`${url}.md5`))?.[0];
    const size = Number((await head(url)).headers.get("content-length")) || null;
    return { url, version: `20${name}`, size, md5 };
  }
  const url = "https://download1.graphhopper.com/public/photon-db-planet-1.0-latest.tar.bz2";
  const h = await head(url);
  const md5 = /^[0-9a-f]{32}/i.exec(await text(`${url}.md5`).catch(() => ""))?.[0];
  const when = new Date(h.headers.get("last-modified") || Date.now());
  return { url, version: when.toISOString().slice(0, 10).replace(/-/g, ""), size: Number(h.headers.get("content-length")) || null, md5 };
}
