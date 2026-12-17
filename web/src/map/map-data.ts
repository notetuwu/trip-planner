// The map data on this computer (Settings → Map data, server/maps/): which of it the map uses, and the sources that
// says. Each piece on its own switch, each falling back to the public servers when it's switched off, isn't there, or
// can't be read: the street map (the planner's server serves it in OpenMapTiles' layout, so every drawing of the map
// reads it as it reads OpenFreeMap's), the height map (Mapterhorn's tiles, kept on the drive), and search (only the
// server uses that). Inside Archmarshal it's Archmarshal's map data, through the planner's server all the same.
//
// The phone file (export/offline-map.ts) never uses any of this: it must work without this computer.
import type { MapUse } from "../../../shared/maps";
import { api, apiUrl } from "../core/dom";

const OFF: MapUse = { tiles: false, terrain: false, search: false };
let now: MapUse = OFF, asked: Promise<MapUse> | null = null;
const listeners = new Set<() => void>();

/** An address the map's renderer can fetch: a full one (it doesn't take a path), through whatever serves the page. */
const full = (path: string) => (/^https?:/.test(apiUrl(path)) ? apiUrl(path) : `${location.origin}${path}`);

/** What the map uses, asked once (again after `mapDataChanged`). Nothing, when the server can't say. */
export function loadMapData(): Promise<MapUse> {
  return (asked ||= api<{ using: MapUse }>("/api/maps/use").then((r) => (now = { ...OFF, ...r.using }), () => (now = OFF)));
}
/** What's in use, as last asked (before that: nothing). */
export const mapDataNow = () => now;

/** Settings changed a switch, or a piece came or went: asked again, and each map that drew with it drawn anew. */
export function mapDataChanged() {
  asked = null; broken = 0;
  void loadMapData().then(() => listeners.forEach((fn) => fn()));
}
export function onMapDataChange(fn: () => void) { listeners.add(fn); return () => listeners.delete(fn); }

/** The downloaded street map is used. */
export const localStreets = () => now.tiles;

let broken = 0;
/** A tile of the downloaded street map couldn't be read. A few of them: it's taken as unreadable until it's asked
 *  again (Settings, or the next start), and every map draws with the public one meanwhile. Says whether it gave up. */
export function streetsBroken(): boolean {
  if (!now.tiles || ++broken < 3) return false;
  now = { ...now, tiles: false };
  listeners.forEach((fn) => fn());
  return true;
}

/** The credit for the street map drawn from the downloaded data. */
export const STREETS_CREDIT = '<a href="https://protomaps.com" target="_blank">Protomaps</a> &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>';
const PUBLIC_PLACES = { type: "vector", url: "https://tiles.openfreemap.org/planet" };

/** The vector source of the map's data (OpenMapTiles' layout): the downloaded street map, else OpenFreeMap's. */
export function placesSource(): Record<string, unknown> {
  return now.tiles ? { type: "vector", tiles: [full("/api/maps/streets/{z}/{x}/{y}.pbf")], minzoom: 0, maxzoom: 15, attribution: STREETS_CREDIT } : { ...PUBLIC_PLACES };
}

/** The land's heights (Terrarium-encoded, Mapterhorn's): from the map data, else Mapterhorn's own server. */
export const heightsTiles = () => (now.terrain ? full("/api/maps/terrain/{z}/{x}/{y}.webp") : "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp");

/** Where OpenFreeMap's style, letters and symbols come from: through the planner's server while the downloaded street
 *  map is used (it keeps them, so the map draws without the internet once they were fetched), else OpenFreeMap itself. */
const ofm = (url: string) => (now.tiles ? url.replace(/^https:\/\/tiles\.openfreemap\.org\//, full("/api/maps/ofm/")) : url);
/** The letters for a style of our own. */
export const glyphsUrl = () => ofm("https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf");

/** OpenFreeMap's "Bright" drawing, with its data from the downloaded street map when that's used. As an address when
 *  it isn't, for MapLibre to fetch. */
export async function brightStyle(url: string): Promise<string | object> {
  if (!now.tiles) return url;
  const key = `${url}|${placesSource().tiles}`;
  if (kept?.key === key) return structuredClone(kept.style);
  const style = await fetch(ofm(url)).then((r) => (r.ok ? r.json() : Promise.reject(new Error(`The map's style can't be read (${r.status}).`)))) as { sources: Record<string, unknown>; glyphs?: string; sprite?: string; layers: { source?: string }[] };
  for (const [id, s] of Object.entries(style.sources)) {
    const type = (s as { type?: string }).type;
    if (type === "vector") style.sources[id] = placesSource();
    // (The shaded relief far out is a picture of OpenFreeMap's: left out, the map stays whole without the internet.)
    else if (type === "raster") { delete style.sources[id]; style.layers = style.layers.filter((l) => l.source !== id); }
  }
  if (style.glyphs) style.glyphs = ofm(style.glyphs);
  if (typeof style.sprite === "string") style.sprite = ofm(style.sprite);
  kept = { key, style };
  return structuredClone(style);
}
/** The drawing as last made from the downloaded street map (the flat map made it before the 3D view opens). */
let kept: { key: string; style: object } | null = null;

/** The same, at once: the address when the street map isn't used, the drawing made before when it is, else null (it
 *  has to be fetched: `brightStyle`). The map in 3D sets its drawing as it opens: later, what it does right after
 *  opening would find none. */
export function brightStyleNow(url: string): string | object | null {
  if (!now.tiles) return url;
  return kept?.key === `${url}|${placesSource().tiles}` ? structuredClone(kept.style) : null;
}
