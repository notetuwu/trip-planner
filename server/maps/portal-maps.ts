// Inside Archmarshal (a request that came through it, see server/portal.ts), its map data is the planner's: Archmarshal's
// Settings → Map data has the pieces, and serves them to the apps on this computer (its docs/apps.md, server/maps there).
// The planner asks GET <portal>/api/maps for what's there and where, and reads from it: the street map's file by ranges,
// the height map's tiles, and search through Archmarshal's Photon. Nothing is downloaded a second time here.
//
// An Archmarshal that doesn't answer /api/maps (an older one, or none running) leaves the planner with its own settings.
import type { MapsState } from "../../shared/maps";
import type { PortalAi } from "../portal";
import { RemoteArchive } from "./pmtiles";

const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;
const asked = new Map<string, { at: number; it: Promise<MapsState | null> }>();

/** An older Archmarshal's state lacks the folders per piece, their disks and search (Photon): filled in as "none". */
function whole(d: MapsState): MapsState {
  const places = ["tiles", "osm", "search", "terrain"] as const;
  const unknown = { free: null, size: null, kind: "unknown" as const };
  return {
    ...d,
    folders: { ...Object.fromEntries(places.map((p) => [p, null])), ...(d.folders || {}) } as MapsState["folders"],
    disks: { ...Object.fromEntries(places.map((p) => [p, unknown])), ...(d.disks || {}) } as MapsState["disks"],
    moves: Array.isArray(d.moves) ? d.moves : [],
    terrain: d.terrain || { tiles: 0, bytes: 0, areas: [] },
    photon: d.photon || { java: { found: null, version: null, portable: false }, state: "none", note: "", port: null },
    urls: { ...d.urls, search: d.urls.search ?? null },
  };
}

/** Archmarshal's map data as it stands, or null: it has none to give (kept a few seconds: a map asks for many tiles). */
export function portalMaps(p: PortalAi): Promise<MapsState | null> {
  if (!LOCAL.test(p.url)) return Promise.resolve(null);
  const hit = asked.get(p.url);
  if (hit && Date.now() - hit.at < 5000) return hit.it;
  const it = fetch(`${p.url}/api/maps`, { signal: AbortSignal.timeout(3000) })
    .then(async (r) => { const d = r.ok ? await r.json() as MapsState : null; return d && Array.isArray(d.pieces) && d.urls && typeof d.urls.tiles === "string" ? whole(d) : null; })
    .catch(() => null);
  if (asked.size > 10) asked.clear();
  asked.set(p.url, { at: Date.now(), it });
  return it;
}

/** An address of Archmarshal's for one of its routes: only a path on it, never another server. */
const at = (p: PortalAi, route: string) => (route.startsWith("/api/maps/") ? `${p.url}${route}` : null);

const archives = new Map<string, RemoteArchive>();
/** Archmarshal's street map (the PMTiles file it serves by ranges), while it's downloaded there. */
export async function portalStreets(p: PortalAi): Promise<{ archive: RemoteArchive; key: string } | null> {
  const s = await portalMaps(p);
  const have = s?.pieces.find((x) => x.id === "tiles")?.have;
  const url = s && have ? at(p, s.urls.tiles) : null;
  if (!url) return null;
  const key = `${url}|${have!.version}`;
  let a = archives.get(key);
  if (!a) { if (archives.size > 4) archives.clear(); a = new RemoteArchive(url); archives.set(key, a); }
  return { archive: a, key };
}

/** A tile of Archmarshal's height map (null: there's none there, as Mapterhorn has none); throws when it can't be read. */
export async function portalTerrain(p: PortalAi, z: number, x: number, y: number): Promise<Uint8Array | null> {
  const s = await portalMaps(p);
  const url = s ? at(p, s.urls.terrain.replace("{z}", String(z)).replace("{x}", String(x)).replace("{y}", String(y))) : null;
  if (!url) throw new Error("Archmarshal has no height map to give.");
  const r = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Archmarshal's height map answered ${r.status}.`);
  return new Uint8Array(await r.arrayBuffer());
}
