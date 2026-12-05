// The map in 3D: the satellite pictures, or the flat map's own drawing, laid over the land's heights (free elevation
// tiles, no key), the map tilted, so hills, valleys and mountains stand up. On the flat map the buildings stand up
// too (its data says how high they are); on the satellite pictures they stay flat (no free source has them in 3D
// worldwide). It's a second map (MapLibre, which can tilt; Leaflet can't) laid over the flat one, which stays underneath and in
// step: whatever is drawn on the flat map (pins, routes, saved places, search results, photos) is copied onto this
// one, a click here is handed to the flat map, and its popups show here. An option of either map, like Google
// Maps': a 3D / 2D button in the corner (the choice is kept in this browser) and, in 3D, a compass over it whose arrow
// points the way the view looks (north at the top) and turns the map back north.
// It opens showing what the flat map showed, as large, and only then tilts; going back it flattens first. The point
// it looks at lies on the ground: put there by this file, not by the map (see `ground` below).
import * as L from "leaflet";
import "maplibre-gl/dist/maplibre-gl.css";
import { Map as GlMap, LngLat, MercatorCoordinate, Popup, addProtocol } from "maplibre-gl";
import { session } from "../core/state";
import { SAT_CLOSE, closeTile, esriNames, esriTile } from "./satellite";
import { FLAT_STYLE, restyle } from "./english-map";
import { BORDER_LAYERS, BORDER_SOURCE, borderLayers } from "./borders";
import { blankOn, elevationOn, englishOn, onBlankChange, onElevationChange, onEnglishChange, onPoisChange, poisOn } from "./poi-setting";
import type { MapPoi } from "./poi-layer";

const KEY = "trip-planner-sat-3d";
/** Heights of the land: Mapterhorn's (free, no key). Countries' own laser surveys where they're open (all of Japan at
 *  1 to 10 m, Germany, Austria, Switzerland and much of Europe at 1 m or finer), else a world-wide 30 m one. Its
 *  512-pixel tiles go to level 16 where it has a survey, to level 12 elsewhere: past that, the map keeps using the
 *  last level there is (a tile it doesn't have is answered "not found"). */
const HEIGHTS = "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp";
const HEIGHTS_CREDIT = 'heights: <a href="https://mapterhorn.com/attribution" target="_blank">Mapterhorn</a>';
const PLACES_CREDIT = '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> &copy; <a href="https://www.openmaptiles.org/" target="_blank">OpenMapTiles</a>, data &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>';
/** The pictures further out (below zoom SAT_CLOSE): EOX's Sentinel-2 cloudless of 2025 (free, no key), the whole world
 *  from a year of cloud-free passes, in one even colour. Esri's there are pieced together from photos of different
 *  seasons and light: a valley in one tint and the next in another (blue-green, olive, hazy, late snow), plain to see
 *  in a tilted view. Sentinel's 10 m are too coarse closer in, where the countries' and Esri's sharper photos take
 *  over, as before. (Its licence: free to use, not commercially, crediting it as below.) */
const FAR = (z: number, x: number, y: number) => `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2025_3857/default/g/${z}/${y}/${x}.jpg`;
const FAR_CREDIT = '<a href="https://s2maps.eu" target="_blank">Sentinel-2 cloudless 2025</a> by EOX (modified Copernicus Sentinel data 2025, <a href="https://creativecommons.org/licenses/by-nc-sa/4.0/" target="_blank">CC BY-NC-SA</a>)';
const CREDITS = {
  satellite: `Imagery &copy; <a href="https://www.esri.com" target="_blank">Esri</a>, Maxar, Earthstar Geographics, ${FAR_CREDIT}, ${HEIGHTS_CREDIT}`,
  flat: `${PLACES_CREDIT}, ${HEIGHTS_CREDIT}`,
};
/** The flat map's own layer of place markers, off while a 3D view shows (poi-layer.ts). */
const pausePois = (on: boolean) => { import("./poi-layer").then((m) => m.pausePois(on)).catch(() => { /* no WebGL: there is none */ }); };
/** Which map is tilted: the satellite pictures, or the flat map's drawing. */
export type Base3d = keyof typeof CREDITS;
/** Tilted this much (degrees) when switched on. */
const TILT = 55;
/** The compass: north marked at the top, and an arrow that points the way the view looks. */
const NEEDLE = `<svg viewBox="0 0 32 32" width="32" height="32" aria-hidden="true"><text x="16" y="8.6" text-anchor="middle" font-size="7.5" font-weight="800" fill="#e5383b">N</text>`
  + `<g class="sat3d-needle"><path d="M16 9.8 L20.4 21.2 L16 18.6 L11.6 21.2 Z" fill="currentColor"/></g></svg>`;
const WAYS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];

// ---- The close-up photos' colours evened out against Sentinel-2's (FAR). Pieced together from photos of different
// days, a valley can come out blue-green and the next one olive. Each close-up tile is compared, square by square
// (a grid of up to 8 by 8), with Sentinel's picture of the same ground, and its colour cast in each square turned
// towards Sentinel's there: only the cast, not how light or dark it is (detail, shade and snow stay as photographed).
// Where the photo is far lighter or darker than Sentinel's (snow in one, rock in the other), towards plain grey
// instead. The squares' corrections are smoothed and blended from one to the next across the tile: no edges inside
// it, and the next tile, compared with the same Sentinel picture, meets it with much the same correction. ---------
/** Sentinel's tiles at this zoom serve as the colours to match (its 10 m pixels: as fine as it comes). */
const EVEN_Z = 13;
/** Sentinel's tiles' pixels, the last few asked for (one serves 4 tiles at zoom 14, 16 at 15, and so on). */
const farPixels = new Map<string, Promise<Uint8ClampedArray | null>>();
function farAt(x: number, y: number) {
  const key = `${x}/${y}`;
  let got = farPixels.get(key);
  if (got) { farPixels.delete(key); farPixels.set(key, got); return got; }
  got = (async () => {
    try {
      const r = await fetch(FAR(EVEN_Z, x, y));
      if (!r.ok) return null;
      const bmp = await createImageBitmap(await r.blob()), c = new OffscreenCanvas(256, 256).getContext("2d")!;
      c.drawImage(bmp, 0, 0, 256, 256);
      return c.getImageData(0, 0, 256, 256).data;
    } catch { return null; }
  })();
  farPixels.set(key, got);
  if (farPixels.size > 64) farPixels.delete(farPixels.keys().next().value!);
  return got;
}
/** The close-up tile drawn into `tile` (zoom `z`, at x, y), its colours evened out (see above). */
async function evenOut(tile: HTMLCanvasElement, z: number, x: number, y: number) {
  const up = z - EVEN_Z;
  if (up < 1 || up > 7) return;
  const ref = await farAt(x >> up, y >> up);
  if (!ref) return;
  const S = 256, span = S >> up, ox = (x & ((1 << up) - 1)) * span, oy = (y & ((1 << up) - 1)) * span;
  const N = Math.max(1, Math.min(8, span >> 1));
  const ctx = tile.getContext("2d", { willReadFrequently: true })!, img = ctx.getImageData(0, 0, S, S), px = img.data;
  // Each square's average colour, in the photo and in Sentinel's picture.
  const t = new Float64Array(N * N * 4), r = new Float64Array(N * N * 4);
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
    const k = (j * S + i) * 4;
    if (px[k + 3] < 200) continue;
    const c = (((j * N) / S) | 0) * N + (((i * N) / S) | 0);
    t[c * 4] += px[k]; t[c * 4 + 1] += px[k + 1]; t[c * 4 + 2] += px[k + 2]; t[c * 4 + 3]++;
  }
  for (let j = 0; j < span; j++) for (let i = 0; i < span; i++) {
    const k = ((oy + j) * S + ox + i) * 4, c = (((j * N) / span) | 0) * N + (((i * N) / span) | 0);
    r[c * 4] += ref[k]; r[c * 4 + 1] += ref[k + 1]; r[c * 4 + 2] += ref[k + 2]; r[c * 4 + 3]++;
  }
  // Each square's correction: a factor for red, green and blue that leaves its lightness as it was.
  const g = new Float64Array(N * N * 3).fill(1);
  for (let c = 0; c < N * N; c++) {
    if (t[c * 4 + 3] < 16 || !r[c * 4 + 3]) continue;
    const pt = [0, 1, 2].map((q) => t[c * 4 + q] / t[c * 4 + 3]), pr = [0, 1, 2].map((q) => r[c * 4 + q] / r[c * 4 + 3]);
    const lt = (pt[0] + pt[1] + pt[2]) / 3, lr = (pr[0] + pr[1] + pr[2]) / 3;
    if (lt < 8) continue;
    // (Snow against rock, or the like: towards grey.)
    const aim = Math.abs(lt - lr) < 55 && lr > 4 ? pr.map((v) => (v / lr) * lt) : [lt, lt, lt];
    // (Three quarters of the way there, and never by much: a nudge, not a repaint.)
    for (let q = 0; q < 3; q++) g[c * 3 + q] = Math.max(0.82, Math.min(1.22, 1 + 0.75 * (aim[q] / Math.max(1, pt[q]) - 1)));
  }
  // Smoothed with the squares around (no square's own quirks), then blended across the tile.
  const sm = new Float64Array(N * N * 3);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) for (let q = 0; q < 3; q++) {
    let sum = 0, n = 0;
    for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const jj = j + b, ii = i + a; if (jj < 0 || ii < 0 || jj >= N || ii >= N) continue; sum += g[(jj * N + ii) * 3 + q]; n++; }
    sm[(j * N + i) * 3 + q] = sum / n;
  }
  const at = (i: number, j: number, q: number) => sm[(Math.max(0, Math.min(N - 1, j)) * N + Math.max(0, Math.min(N - 1, i))) * 3 + q];
  for (let j = 0; j < S; j++) {
    const fy = ((j + 0.5) * N) / S - 0.5, j0 = Math.floor(fy), wy = fy - j0;
    for (let i = 0; i < S; i++) {
      const k = (j * S + i) * 4;
      if (!px[k + 3]) continue;
      const fx = ((i + 0.5) * N) / S - 0.5, i0 = Math.floor(fx), wx = fx - i0;
      // (Near white, snow or cloud: less of it, or it would take on the colour of the rock beside it.)
      const l = (px[k] + px[k + 1] + px[k + 2]) / 3, bright = Math.max(0, Math.min(1, (l - 175) / 70)), w = 1 - 0.65 * bright * bright * (3 - 2 * bright);
      for (let q = 0; q < 3; q++) {
        const f = (at(i0, j0, q) * (1 - wx) + at(i0 + 1, j0, q) * wx) * (1 - wy) + (at(i0, j0 + 1, q) * (1 - wx) + at(i0 + 1, j0 + 1, q) * wx) * wy;
        px[k + q] = px[k + q] * (1 + (f - 1) * w);
      }
    }
  }
  ctx.putImageData(img, 0, 0);
}

// The pictures, asked for by this map as "sat3d://z/x/y": put together as on the flat map close up, Sentinel-2's
// further out (see FAR; Esri's where that doesn't come).
let protocol = false;
function addPictures() {
  if (protocol) return;
  protocol = true;
  addProtocol("sat3d", async (req) => {
    const [z, x, y] = req.url.slice("sat3d://".length).split("/").map(Number);
    if (z < SAT_CLOSE) {
      for (const url of [FAR(z, x, y), esriTile(z, x, y)]) {
        try { const r = await fetch(url); if (r.ok) return { data: await r.arrayBuffer() }; } catch { /* the next one */ }
      }
      throw new Error("no picture here");
    }
    const tile = document.createElement("canvas");
    if (!(await closeTile(tile, z, x, y))) throw new Error("no picture here");
    try { await evenOut(tile, z, x, y); } catch { /* as photographed */ }
    // (As drawn: not packed as a JPEG for the map to unpack again.)
    return { data: await createImageBitmap(tile) };
  });
}

/** What this file puts on either map: the land's heights, and what's copied from the flat map (shapes, lines, dots). */
const OURS = {
  sources: {
    // (Its 512-pixel tiles taken as 256: one level finer. The map shapes the land from heights a level coarser than
    // the pictures it lays on it, and in squares twice as large: taken as they are, the land would be two levels
    // coarser than the view, its finer shapes coming and going with small moves of the camera.)
    heights: { type: "raster-dem", tiles: [HEIGHTS], encoding: "terrarium", tileSize: 256, maxzoom: 16 },
    fills: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
    lines: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
    dots: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
    // (Where a line can be hovered and clicked: the line itself and a little to each side, as on the flat map.)
    bands: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
  },
  layers: [
    { id: "fills", type: "fill", source: "fills", paint: { "fill-color": ["get", "c"], "fill-opacity": ["get", "o"] } },
    // (Not seen. Its opacity comes from the data, 0 for each: a layer said to be see-through as a whole isn't drawn at
    // all, and then nothing on it can be found under the pointer.)
    { id: "bands", type: "line", source: "bands", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-width": ["get", "w"], "line-opacity": ["get", "o"] } },
    { id: "dots", type: "circle", source: "dots", paint: {
      "circle-radius": ["get", "r"], "circle-color": ["get", "f"], "circle-opacity": ["get", "fo"],
      "circle-stroke-color": ["get", "c"], "circle-stroke-width": ["get", "w"], "circle-stroke-opacity": ["get", "o"], "circle-pitch-alignment": "viewport",
    } },
  ],
};
/** (Its layers: not the map's own drawing.) */
const OWN = /^(relief|fills|bands|dots|lines-\d+|places-.*)$/;
/** The land's shape shaded on the flat map's drawing (its hillsides are one flat colour: from above, nothing tells a
 *  mountain from a plain), while Elevation is on. From the same heights, as a source of its own (the map asks for
 *  that). Shadow and light that read on the light map and on the dark one. */
const RELIEF = {
  source: { type: "raster-dem", tiles: [HEIGHTS], encoding: "terrarium", tileSize: 512, maxzoom: 16 },
  layer: (on: boolean) => ({
    id: "relief", type: "hillshade", source: "relief", layout: { visibility: on ? "visible" : "none" },
    paint: { "hillshade-exaggeration": 0.55, "hillshade-shadow-color": "rgba(20,24,32,.55)", "hillshade-highlight-color": "rgba(255,255,255,.3)", "hillshade-accent-color": "rgba(20,24,32,.25)" },
  }),
};
/** The land's shape: a switch in the Layers panel (Elevation), for each of the two maps. Off for the flat map until
 *  switched on: laid over the land, every layer of its drawing is painted onto the land's tiles first and every name
 *  and marker is given its height, at each frame, which is several times the work. (The satellite pictures are one
 *  layer.) */
const TERRAIN = { source: "heights", exaggeration: 1 };
/** How the detail falls off away from the camera in a tilted view (the land's shape, the pictures, the drawing): at
 *  most this many levels of detail on screen at once (the map's own: 9.3), and up to this many times the tiles it
 *  loads looking straight down (its own: 3). Fine shapes and sharp pictures further off, for some more tiles. */
const DETAIL = { levels: 7, tiles: 4 };
/** A second press of the left button this soon after the first (ms), on the same place: a double click, held to
 *  turn around the spot. A click waits as long before it picks anything. */
const DOUBLE = 350;
/** The sky, and the haze over the land far off, as in a globe app: a deep blue sky paling towards the horizon, and
 *  a bluish haze that thickens with distance (the fog starts close, 15 % of the way from the point looked at to the
 *  horizon, but MapLibre's is faint until well out): what's near stays clear, ridges further off turn blue, the far
 *  land fades into a pale band, and the edge where the map stops drawing doesn't show. */
const SKY = { "sky-color": "#3f6dc4", "horizon-color": "#dce7f5", "fog-color": "#c9d9ee", "sky-horizon-blend": 0.5, "horizon-fog-blend": 0.5, "fog-ground-blend": 0.15 };
/** (Over the flat map in the dark theme.) */
const NIGHT = { ...SKY, "sky-color": "#0c1622", "horizon-color": "#243140", "fog-color": "#243140" };
/** The satellite pictures. */
const STYLE = {
  version: 8,
  sources: {
    sat: { type: "raster", tiles: ["sat3d://{z}/{x}/{y}"], tileSize: 256, maxzoom: 20 },
    names: { type: "raster", tiles: [esriNames(0, 0, 0).replace("/0/0/0", "/{z}/{y}/{x}")], tileSize: 256, maxzoom: 16 },
    borders: BORDER_SOURCE,
    ...OURS.sources,
  },
  terrain: TERRAIN,
  sky: SKY,
  layers: [
    { id: "bg", type: "background", paint: { "background-color": "#1a2430" } },
    { id: "sat", type: "raster", source: "sat" },
    // (Names lie on the ground here: close up, where they would be smeared over the slopes, they are left out.)
    { id: "names", type: "raster", source: "names", maxzoom: 14, layout: { visibility: "none" } },
    // (The countries' borders on the blank map, which has none of the pictures' own: borders.ts.)
    ...borderLayers("borders", false),
    ...OURS.layers,
  ],
};
/** The buildings' colour. In the dark theme lighter than the ground they stand on (put through the theme's filter
 *  like the rest, they'd be the ground's own dark grey: blocks that can't be told from the streets between them). */
const BUILDING = { light: "#d9d0c9", dark: "#6a655f" };
/** Each building's colour: its walls' as OpenStreetMap has it (red brick, white plaster, blue glass; a colour name or
 *  "#rrggbb"), toned down towards the plain one so a street doesn't read as a box of crayons; the plain one where
 *  none is known. In the dark theme mostly the plain one. */
const buildingColour = (dark: boolean) => {
  const plain = dark ? BUILDING.dark : BUILDING.light;
  return ["interpolate", ["linear"], dark ? 0.75 : 0.45, 0, ["to-color", ["get", "colour"], plain], 1, plain];
};
/** The buildings standing up, as high as the map's data says (the drawing itself has them flat): from close up. A
 *  building drawn as its parts (a tower on a lower block) is drawn as those, not also as one block as high as its
 *  tallest part around them. */
const BUILDINGS = (source: string) => ({
  id: "building-3d", type: "fill-extrusion", source, "source-layer": "building", minzoom: 14,
  filter: ["!=", ["get", "hide_3d"], true],
  // (Solid, not see-through: a street full of glassy blocks with the names and roads behind showing through reads as
  // a jumble, and costs an extra pass to draw.)
  paint: { "fill-extrusion-base": ["get", "render_min_height"], "fill-extrusion-height": ["get", "render_height"], "fill-extrusion-color": buildingColour(false) },
});
/** The flat map's drawing (OpenFreeMap's, as english-map.ts restyles it), with this file's parts put on it. The
 *  buildings stand on everything that lies on the ground: the drawing's roads, rails and borders (it draws those
 *  after its flat buildings: they'd be painted across the standing ones) and the trip's own shapes and lines (those
 *  are put under "building-3d", see `copy`); only names, markers and dots are over them. */
const withOurs = (_before: unknown, next: { sources: object; layers: { id: string; type: string; source?: string }[] }) => {
  const flat = next.layers.find((l) => l.id === "building-top"), layers: unknown[] = [...next.layers];
  let top = layers.length;
  while (top > 0 && next.layers[top - 1].type === "symbol") top--;
  const [fills, ...over] = OURS.layers;
  layers.splice(top, 0, fills, ...(flat?.source ? [BUILDINGS(flat.source)] : []));
  // (The shading over the land and water, under the buildings, roads and everything after.)
  const ground = next.layers.findIndex((l) => l.id === "building");
  layers.splice(ground >= 0 ? ground : top, 0, RELIEF.layer(elevationOn("flat")));
  return { ...next, sources: { ...next.sources, ...OURS.sources, relief: RELIEF.source }, ...(elevationOn("flat") ? { terrain: TERRAIN } : {}), sky: SKY, layers: [...layers, ...over] };
};

// ---- The flat map in the dark theme. In 2D the whole drawing is turned dark by a filter (map.css); here the pins,
// lines and markers are in the same picture and must keep their colours, so each colour of the drawing is put through
// what that filter does: invert(1) hue-rotate(180deg) brightness(.9) contrast(.9) saturate(.6). -----------------------
const isDark = () => document.documentElement.dataset.theme === "dark";
const unit = (v: number) => Math.max(0, Math.min(1, v));
function darkOf(rgb: number[]): number[] {
  let c = rgb.map((v) => 1 - v);
  const mix = (m: number[]) => { const [r, g, b] = c; c = [0, 1, 2].map((i) => unit(m[i * 3] * r + m[i * 3 + 1] * g + m[i * 3 + 2] * b)); };
  mix([-0.574, 1.43, 0.144, 0.426, 0.43, 0.144, 0.426, 1.43, -0.856]);
  c = c.map((v) => unit(unit(v * 0.9) * 0.9 + 0.05));
  const s = 0.6;
  mix([0.213 + 0.787 * s, 0.715 - 0.715 * s, 0.072 - 0.072 * s, 0.213 - 0.213 * s, 0.715 + 0.285 * s, 0.072 - 0.072 * s, 0.213 - 0.213 * s, 0.715 - 0.715 * s, 0.072 + 0.928 * s]);
  return c;
}
let ink: CanvasRenderingContext2D | null = null;
/** A colour as the style writes it ("#fff", "hsl(…)", "rgba(…)") as [r, g, b, a] from 0 to 1; null for anything else. */
function colourOf(text: string): number[] | null {
  ink ||= document.createElement("canvas").getContext("2d");
  if (!ink) return null;
  // (The browser reads it: what isn't a colour leaves the one set before.)
  ink.fillStyle = "#010203"; ink.fillStyle = text; const read = ink.fillStyle;
  ink.fillStyle = "#040506"; ink.fillStyle = text;
  if (ink.fillStyle !== read) return null;
  const hex = /^#(..)(..)(..)$/.exec(read);
  if (hex) return [...hex.slice(1).map((h) => parseInt(h, 16) / 255), 1];
  const n = /^rgba?\(([^)]+)\)$/.exec(read)?.[1].split(",").map(Number);
  return n && n.length >= 3 ? [n[0] / 255, n[1] / 255, n[2] / 255, n[3] ?? 1] : null;
}
/** A colour, or a rule that gives colours (by zoom, by kind of road), for the dark theme. */
function darken(value: unknown): unknown {
  if (typeof value === "string") {
    const c = colourOf(value);
    if (!c) return value;
    const [r, g, b] = darkOf(c).map((v) => Math.round(v * 255));
    return `rgba(${r},${g},${b},${c[3]})`;
  }
  if (Array.isArray(value)) return value.map(darken);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, darken(v)]));
  return value;
}
/** How the view stood when it was last taken off at once (the other map picked): the next one tilts and turns to that. */
let carried: { pitch: number; bearing: number; at: number } | null = null;

type Feature = { type: "Feature"; properties: Record<string, unknown>; geometry: { type: string; coordinates: unknown } };
const xy = (p: L.LatLng) => [p.lng, p.lat];
/** A Leaflet line's or shape's points as GeoJSON rings/lines (they come nested one or two deep). */
const paths = (v: unknown): number[][][] => {
  const a = v as (L.LatLng | L.LatLng[] | L.LatLng[][])[];
  if (!a.length) return [];
  if (!Array.isArray(a[0])) return [(a as L.LatLng[]).map(xy)];
  return (a as (L.LatLng[] | L.LatLng[][])[]).flatMap(paths);
};

/** Puts the 3D option on the map (while `kind` is the map shown): its 3D / 2D button and, in 3D, the compass.
 *  `moved` is told when the pictures in view changed (for the line saying whose they are), `flat` whether the flat
 *  map's own pictures are wanted (not while this one covers them: they'd be loaded and drawn for nothing). */
export function attach3d(lmap: L.Map, kind: Base3d, moved: () => void, flat: (shown: boolean) => void): { remove(): void } {
  let view: ReturnType<typeof open3d> | null = null;
  const Ctl = L.Control.extend({
    onAdd() {
      const box = L.DomUtil.create("div", "sat3d-ctl");
      box.innerHTML = `<button type="button" class="sat3d-compass" hidden>${NEEDLE}</button><button type="button" class="sat3d-btn"></button>`;
      L.DomEvent.disableClickPropagation(box);
      L.DomEvent.disableScrollPropagation(box);
      return box;
    },
  });
  const ctl = new Ctl({ position: "bottomright" }).addTo(lmap), box = ctl.getContainer()!;
  const btn = box.querySelector<HTMLButtonElement>(".sat3d-btn")!, compass = box.querySelector<HTMLButtonElement>(".sat3d-compass")!;
  /** The arrow points the way the view looks, as the map is turned. */
  const turned = (bearing: number) => {
    const way = ((bearing % 360) + 360) % 360;
    compass.querySelector<SVGElement>(".sat3d-needle")!.style.transform = `rotate(${way.toFixed(1)}deg)`;
    compass.dataset.way = String(Math.round(way) % 360);
    compass.title = `Looking ${WAYS[Math.round(way / 45) % 8]}${Math.round(way) % 360 ? ". Click to turn the map north up" : ": north is up"}`;
  };
  const label = () => {
    btn.textContent = view ? "2D" : "3D";
    btn.title = view ? "Back to the flat map" : kind === "flat" ? "Tilt the map: hills, mountains and buildings in 3D" : "Tilt the map: hills and mountains in 3D";
    btn.setAttribute("aria-pressed", String(!!view));
    compass.hidden = !view;
  };
  /** Switches it on or off. `now`: off at once (the satellite map itself is going), not flattening first. */
  const set = (on: boolean, now = false) => {
    if (on && !view) {
      // (The flat map's pictures stay until this one shows what they show.)
      try { view = open3d(lmap, kind, moved, turned, () => flat(false)); } catch { view = null; box.hidden = true; /* no WebGL here */ }
    } else if (!on && view) {
      const closing = view;
      view = null;
      flat(true);
      if (now) closing.remove();
      else { btn.disabled = true; closing.close(() => { btn.disabled = false; }); }
    }
    label();
  };
  btn.onclick = () => { const on = !view; localStorage.setItem(KEY, on ? "1" : "0"); set(on); };
  compass.onclick = () => view?.north();
  // (Off until switched on; then as last left.)
  set(localStorage.getItem(KEY) === "1");
  return { remove() { set(false, true); ctl.remove(); } };
}

interface View3d {
  /** Takes it off at once. */ remove(): void;
  /** Flattens it to what the flat map shows, then takes it off (`done` is told). */ close(done: () => void): void;
  /** Turns north up. */ north(): void;
}

function open3d(lmap: L.Map, kind: Base3d, moved: () => void, turned: (bearing: number) => void, shown: () => void): View3d {
  if (kind === "satellite") addPictures();
  // (The place markers' layer on the flat map credits the same map data already: only the heights then.)
  // (The map data's makers once: the flat map's own layers name them already, and their line stays while this shows.)
  const named = /OpenFreeMap/.test(lmap.attributionControl?.getContainer()?.textContent || "");
  const CREDIT = named ? (kind === "flat" ? HEIGHTS_CREDIT.replace("heights", "Heights") : CREDITS.satellite) : CREDITS[kind] + (kind === "satellite" && poisOn() ? `, places: ${PLACES_CREDIT}` : "");
  const host = lmap.getContainer(), box = document.createElement("div");
  // (Not seen, and the pointer goes through it to the flat map, until it shows what that one shows: see `reveal`.)
  box.className = "sat3d-view opening";
  box.dataset.base = kind;
  // (Its clicks, drags and wheel are its own: the flat map underneath hears of them through the code below only.)
  for (const ev of ["click", "dblclick", "mousedown", "touchstart", "contextmenu", "wheel"]) box.addEventListener(ev, (e) => e.stopPropagation());
  // (Moved by hand, as on the flat map: the map no longer fits itself to new pins.)
  box.addEventListener("wheel", () => { session.userMoved = true; }, { passive: true });
  host.append(box);
  const c0 = lmap.getCenter();
  const gl = new GlMap({
    container: box, ...(kind === "satellite" ? { style: STYLE as never } : {}), center: [c0.lng, c0.lat], zoom: Math.max(0, lmap.getZoom() - 1), pitch: 0,
    // (Tilted as far as level, looking out at the horizon from close over the ground, as in a globe app: the detail
    // falling off with distance, DETAIL, keeps the tiles that takes in bounds. Tiles shown as they come, not faded in:
    // that costs a lot here.)
    // (The zoom as close as the map allows: looking out level from close over the ground, the camera looks at a
    // point a short way ahead, and a zoom capped short of that puts the camera back from where it's meant to be.)
    maxPitch: 90, maxZoom: 24, attributionControl: false, fadeDuration: 0,
    // (Tiles asked for go on loading while zooming: dropped, the view would be left to fill in after every zoom.)
    cancelPendingTileRequestsWhileZooming: false,
    // (How high the point looked at lies is set here, not by the map: see `ground`.)
    centerClampedToGround: false,
    // Turned by dragging sideways, the same way wherever the pointer is. (The map's own way turns it like a disc
    // around the middle of the view: a drag to the side slows to a stop as it comes level with the middle, and above
    // the middle the same drag turns it the other way.)
    aroundCenter: false,
  });
  // (The flat map's drawing, asked for once. Blank, the place markers and the names switch its layers in place, see
  // `look`: asked for anew while the land's shape is on it, the map trips over itself and stops drawing.)
  if (kind === "flat") gl.setStyle(FLAT_STYLE, { diff: false, transformStyle: withOurs as never });
  // (A tile or a letter that doesn't come: nothing to say, the map without it.)
  gl.on("error", () => { /* quiet */ });
  // Each source's detail away from the camera (see DETAIL), once it's on the map: also those put on it later, and
  // after the drawing is asked for anew.
  const detailed = new WeakSet<object>();
  gl.on("sourcedata", (e) => {
    const id = (e as { sourceId?: string }).sourceId, source = id ? gl.getSource(id) : undefined;
    if (!id || !source || detailed.has(source)) return;
    detailed.add(source);
    try { gl.setSourceTileLodParams(DETAIL.levels, DETAIL.tiles, id); } catch { /* gone again */ }
    // Tiles kept once out of view, for when it looks back there: the map keeps about five views' worth (as if
    // looking straight down), fewer than one turn around a mountain in a tilted view passes, so they were dropped and
    // loaded again at every turn. For the pictures and the drawing, fifteen. (Not for the heights: four times as
    // heavy, and the views' worth it keeps of those lasts.)
    const manager = (gl.style as unknown as { tileManagers?: Record<string, { _maxTileCacheZoomLevels?: number | null }> }).tileManagers?.[id];
    if (manager && "_maxTileCacheZoomLevels" in manager && (source as { type?: string }).type !== "raster-dem") manager._maxTileCacheZoomLevels = 15;
  });
  // (For looking into it from the browser's console, and for the tests.)
  Object.assign(box, { gl });
  lmap.attributionControl?.addAttribution(CREDIT);
  const offs: (() => void)[] = [];

  // ---- The two maps in step: where this one looks, the flat one looks (its tiles' credits, searches "in view" and
  // the like follow), and a move asked of the flat one (a day picked, a search result) is made here. -----------------
  let mine = false, gone = false, glide = 0, gliding = false, revealed = false, tilted = false, flatZoom = lmap.getZoom(), popAt = 0;
  /** The view put somewhere at once. (Always with the height of the point looked at: left out, the map would take the
   *  land's height there as it knows it just then, 0 while that's still loading.) */
  const jump = (to: { center?: [number, number]; zoom?: number; pitch?: number; bearing?: number; elevation?: number }) => gl.jumpTo({ elevation: gl.getCenterElevation(), ...to });

  // ---- The point looked at, on the ground. The map's zoom is how far the camera is from the point it looks at, and
  // that point has a height. Left to the map, it takes the land's height there at every frame, as 0 where the heights
  // haven't loaded yet, and moves the camera up or down to match: the view jumped closer and further as the land
  // loaded (when switched on, and after every drag over mountains). So the height is set here, in two ways only:
  // after a move by hand, the point is put where the view's middle meets the ground without moving the camera
  // (nothing to see; turning and zooming then go around what's in the middle); after being sent somewhere (switched
  // on, a day picked), the point stays and takes the land's height once that has loaded (so the place is as large as
  // on the flat map). In between, while dragging or zooming, it's left alone. -----------------------------------------
  let snap = true, grounding = false, loaded = false, orbiting = false, held = false, groundTimer: number | undefined;
  const heightAt = (at: LngLat) => gl.terrain?.getElevationForLngLatZoom(at, gl.transform.tileZoom) || 0;
  /** The heights in view have loaded (or the land lies flat: Elevation is off). */
  const heightsHere = () => loaded && (!gl.terrain || (!!gl.getSource("heights") && gl.isSourceLoaded("heights")));
  /** The land's shape on or off, as its switch says (Layers → Elevation). The point looked at then takes the land's
   *  height there, or sea level: it stays where it is, as large. */
  const hills = () => {
    if (gone || !loaded || !gl.getSource("heights")) return;
    const want = elevationOn(kind);
    if (want === !!gl.terrain) return;
    gl.setTerrain(want ? TERRAIN : null);
    if (gl.getLayer("relief")) gl.setLayoutProperty("relief", "visibility", want ? "visible" : "none");
    // (On: once the heights have loaded. Off: sea level, at once.)
    snap = want;
    if (!want) jump({ elevation: 0 });
    gl.triggerRepaint();
  };
  /** Where the line from the camera through the view's middle first meets the ground, as a share of the way to the
   *  point looked at now (1: that very point); "under" when the camera itself is under the land; null when it never
   *  does. However far behind the point looked at that is: a point left hanging in the air (dragged off a mountain
   *  out over the valley, or still as high as the place the view came from) is as close as the camera gets, since
   *  the zoom is the way to that point; zooming in then stops high over the ground, as if at the closest zoom. */
  const meets = (): { s: number; at: MercatorCoordinate } | "under" | null => {
    const tr = gl.transform, cam = MercatorCoordinate.fromLngLat(tr.getCameraLngLat(), tr.getCameraAltitude());
    const to = MercatorCoordinate.fromLngLat(gl.getCenter(), gl.getCenterElevation());
    const at = (s: number) => new MercatorCoordinate(cam.x + (to.x - cam.x) * s, cam.y + (to.y - cam.y) * s, cam.z! + (to.z! - cam.z!) * s);
    // (How far over the ground the line is there. The sea's floor isn't ground.)
    const over = (s: number) => { const p = at(s); return p.toAltitude() - Math.max(-450, heightAt(p.toLngLat())); };
    // (Under the land: the camera itself lower than the land beneath it. Not tried a bit of the way along: looking
    // out level from close over the ground, that's far ahead, and the land there may well be higher.)
    if (tr.getCameraAltitude() < heightAt(tr.getCameraLngLat()) - 1) return "under";
    let a = 1e-4;
    if (over(a) <= 0) return { s: a, at: at(a) };
    for (let b = a * 1.05; b < 2000; a = b, b *= 1.05) {
      if (over(b) > 0) continue;
      for (let i = 0; i < 16; i++) { const m = (a + b) / 2; if (over(m) > 0) a = m; else b = m; }
      return { s: b, at: at(b) };
    }
    return null;
  };
  // (After a move by hand, with the heights there are: not waited for until all of them in view have come, which
  // left the point hanging where the view came from for as long, and the zoom stopping short of the ground. Coarser
  // ones are there at once; it's put again as the finer ones come, see the "sourcedata" below. Sent somewhere, the
  // place is to be as large as on the flat map: then the heights there are waited for.)
  const ground = () => {
    // (Nor while the land is held by a button or a finger: the map lets go of a drag when the view is put anew, also
    // of one pressed and not moved yet.)
    if (gone || gliding || grounding || orbiting || held || !loaded || (snap && !heightsHere())) return;
    grounding = true;
    try {
      if (snap) {
        snap = false;
        jump({ elevation: heightAt(gl.getCenter()) });
      } else if (!gl.isMoving()) {
        const hit = meets();
        // (The camera under the land: the point looked at onto the land there, and the camera up with it.)
        if (hit === "under") { const up = heightAt(gl.getCenter()); if (Math.abs(up - gl.getCenterElevation()) > 1) jump({ elevation: up }); return; }
        if (!hit || Math.abs(hit.s - 1) < 0.002) return;
        const tr = gl.transform, to = gl.calculateCameraOptionsFromTo(tr.getCameraLngLat(), tr.getCameraAltitude(), hit.at.toLngLat(), hit.at.toAltitude());
        const c = LngLat.convert(to.center!);
        jump({ center: [c.lng, c.lat], zoom: to.zoom, elevation: to.elevation });
      }
    } finally { grounding = false; }
  };
  /** A moment later: the heights come tile by tile. */
  const groundSoon = () => { clearTimeout(groundTimer); groundTimer = window.setTimeout(() => { if (snap) arrived(); else ground(); }, 120); };
  gl.on("sourcedata", (e) => { if ((e as { sourceId?: string }).sourceId === "heights" && !snap) groundSoon(); });

  /** Tilts, turns and zooms to these over a moment, around the point looked at. (Step by step here, not with the
   *  map's own animated moves: those set the height of the point looked at themselves.) */
  const glideTo = (to: { pitch?: number; bearing?: number; zoom?: number }, ms: number, done?: () => void) => {
    const p0 = gl.getPitch(), z0 = gl.getZoom(), t0 = performance.now(), id = ++glide;
    // (Turned the short way round.)
    const b0 = to.bearing == null ? gl.getBearing() : to.bearing + ((((gl.getBearing() - to.bearing) % 360) + 540) % 360) - 180;
    gliding = true;
    const step = (now: number) => {
      if (gone || id !== glide) return;
      const k = Math.min(1, (now - t0) / ms), e = k * k * (3 - 2 * k), mix = (from: number, end?: number) => (end == null ? from : from + (end - from) * e);
      jump({ pitch: mix(p0, to.pitch), bearing: mix(b0, to.bearing), zoom: mix(z0, to.zoom) });
      if (k < 1) requestAnimationFrame(step); else { gliding = false; if (done) done(); else settled(); }
    };
    requestAnimationFrame(step);
  };
  /** Tilted to begin with (that's what it was switched on for), once, from looking straight down as the flat map does. */
  const tilt = () => {
    if (tilted || gone) return;
    tilted = true;
    // (The other map was tilted until a moment ago: as that one stood.)
    const was = carried && Date.now() - carried.at < 6000 && carried.pitch > 1 ? carried : null;
    carried = null;
    if (was) glideTo({ pitch: was.pitch, bearing: was.bearing }, 800); else if (gl.getPitch() < TILT - 1) glideTo({ pitch: TILT }, 1100);
  };
  // (Taken over by hand: a tilt or a turn under way stops.)
  const byHand = (e: unknown) => { if ((e as { originalEvent?: unknown }).originalEvent) { tilted = true; glide++; gliding = false; } };
  gl.on("pitchstart", byHand);
  gl.on("rotatestart", byHand);

  // ---- The mouse as in a globe app, everything around the spot pointed at, never the middle of the view. The
  // middle button held on the land (or Ctrl with the left): turns around that spot sideways and tilts up and down.
  // The right button held: up and down zooms towards the spot and away, sideways turns around it (no tilting). The
  // wheel: zooms towards the spot under the pointer. A ring marks the spot while a button is held. (The left button
  // drags the land, as the map does it.) The camera is moved as if on a rod from the spot: the spot stays where it
  // is on the screen. -----------------------------------------------------------------------------------------------
  gl.dragRotate.disable();
  gl.scrollZoom.disable();
  // (A double click is a second press held to turn around the spot, below: not the map's zoom in.)
  gl.doubleClickZoom.disable();
  const ring = document.createElement("div");
  ring.className = "sat3d-pivot";
  ring.hidden = true;
  box.append(ring);
  /** What the camera moves around; `sky`: pressed on the sky, so around the camera itself (it looks around). */
  type Spot = { pivot: MercatorCoordinate; at: LngLat; sky?: boolean };
  let orbit: (Spot & { x: number; y: number; zoom: boolean }) | null = null;
  const showRing = () => { if (!orbit || orbit.sky) return; const p = gl.project(orbit.at); ring.style.transform = `translate(${p.x}px, ${p.y}px)`; };
  /** The spot on the land at a point of the view (pixels from its top left); null over the sky. Roughly where the
   *  map has drawn the land there (what's in front, in front: a mountain before the camera hides what's behind it),
   *  then exactly: followed along the line from the camera through that point to where it meets the land, from the
   *  heights themselves, in small steps around there. (The map's own answer comes from a coarse picture of the view:
   *  off by enough to make the spot creep away under the pointer while zooming in on it.) */
  const spotAt = (x: number, y: number): Spot | null => {
    const tr = gl.transform as unknown as { screenPointToMercatorCoordinateAtZ(p: { x: number; y: number }): MercatorCoordinate; getCameraLngLat(): LngLat; getCameraAltitude(): number };
    const cam = MercatorCoordinate.fromLngLat(tr.getCameraLngLat(), tr.getCameraAltitude());
    const found = (c: MercatorCoordinate) => { const at = c.toLngLat(); return { pivot: MercatorCoordinate.fromLngLat(at, gl.terrain ? heightAt(at) : 0), at }; };
    // (Where that line meets the level of the point looked at, which is where the map's own sums put their level.)
    const sea = tr.screenPointToMercatorCoordinateAtZ({ x, y });
    const level = MercatorCoordinate.fromLngLat(gl.getCenter(), gl.getCenterElevation()).z!;
    const ahead = Number.isFinite(sea.x) && cam.z! > level;
    if (!gl.terrain) return ahead ? found(sea) : null;
    // The land as drawn there: none (the sky), or roughly where. (Asked of the land itself: the map's own answer, for
    // a point with no land drawn, is where the line meets the level of the point looked at, which can lie in the sky
    // when that point is higher than the camera.)
    const onLand = (gl.terrain as unknown as { pointCoordinate(p: { x: number; y: number }): MercatorCoordinate | null }).pointCoordinate({ x, y });
    const hit = !!onLand && Number.isFinite(onLand.x), drawn = hit ? new MercatorCoordinate(onLand!.x, onLand!.y, 0).toLngLat() : gl.getCenter();
    if (!ahead) return hit ? found(MercatorCoordinate.fromLngLat(drawn, heightAt(drawn))) : null;
    const along = (s: number) => new MercatorCoordinate(cam.x + (sea.x - cam.x) * s, cam.y + (sea.y - cam.y) * s, cam.z! + (level - cam.z!) * s);
    // (How far over the land the line is there; the sea's floor isn't land.)
    const over = (s: number) => { const c = along(s); return c.toAltitude() - Math.max(-450, heightAt(c.toLngLat())); };
    /** The first place from `from` to `to` where the line is no longer over the land, in steps of `step`. */
    const first = (from: number, to: number, step: (s: number) => number) => {
      let a = from;
      if (over(a) <= 0) return null;
      for (let b = a + step(a); b <= to; a = b, b += step(b)) {
        if (over(b) > 0) continue;
        for (let i = 0; i < 24; i++) { const m = (a + b) / 2; if (over(m) > 0) a = m; else b = m; }
        return along(b);
      }
      return null;
    };
    if (!hit) return null;
    {
      // How far along the line the drawn spot is, and the line met close around there.
      const d = MercatorCoordinate.fromLngLat(drawn, heightAt(drawn)), v = [sea.x - cam.x, sea.y - cam.y, level - cam.z!];
      const sd = ((d.x - cam.x) * v[0] + (d.y - cam.y) * v[1] + (d.z! - cam.z!) * v[2]) / (v[0] ** 2 + v[1] ** 2 + v[2] ** 2);
      const near = sd > 0 ? first(Math.max(1e-4, sd * 0.85), sd * 1.25, () => sd * 0.004) : null;
      return found(near ?? d);
    }
  };
  /** `v` turned by `angle` (radians) around the line through 0 along `axis` (of length 1). */
  const turnAround = (v: number[], axis: number[], angle: number) => {
    const c = Math.cos(angle), s = Math.sin(angle), d = axis[0] * v[0] + axis[1] * v[1] + axis[2] * v[2];
    const cross = [axis[1] * v[2] - axis[2] * v[1], axis[2] * v[0] - axis[0] * v[2], axis[0] * v[1] - axis[1] * v[0]];
    return v.map((x, i) => x * c + cross[i] * s + axis[i] * d * (1 - c));
  };
  /** The camera moved around a spot: turned by `turn` degrees around the upright through it, tilted by `tilt`
   *  degrees around the level line through it, and `scale` times as far from it. */
  const swing = (spot: Spot, turn: number, tilt: number, scale: number) => {
    const tr = gl.transform, b = gl.getBearing(), p = gl.getPitch(), P = spot.pivot;
    const cam = MercatorCoordinate.fromLngLat(tr.getCameraLngLat(), tr.getCameraAltitude());
    // (Not past straight down or the steepest it allows.)
    tilt = Math.max(0, Math.min(gl.getMaxPitch(), p + tilt)) - p;
    const place = (tilt: number) => {
      let v = [cam.x - P.x, cam.y - P.y, cam.z! - P.z!];
      v = turnAround(v, [0, 0, 1], (turn * Math.PI) / 180);
      const nb = ((b + turn) * Math.PI) / 180;
      v = turnAround(v, [Math.cos(nb), Math.sin(nb), 0], (-tilt * Math.PI) / 180);
      // (Not closer than 20 m to the spot, nor further than 3000 km. Around the camera itself: where it is.)
      const len = Math.hypot(v[0], v[1], v[2]), m = P.meterInMercatorCoordinateUnits();
      const k = spot.sky || !len ? 1 : Math.max(20 * m, Math.min(3e6 * m, len * scale)) / len;
      const to = new MercatorCoordinate(P.x + v[0] * k, P.y + v[1] * k, P.z! + v[2] * k);
      return { at: to.toLngLat(), alt: to.toAltitude() };
    };
    let to = place(tilt), pitch = p + tilt;
    // (Not down into the land, closer than 2 m over it: then only turned and zoomed, or not at all. Along it, or up
    // from it, is fine, however close.)
    const into = (t: { at: LngLat; alt: number }) => gl.terrain && t.alt < heightAt(t.at) + 2 && t.alt < tr.getCameraAltitude() - 0.01;
    if (tilt && into(to)) { to = place(0); pitch = p; }
    if (into(to)) return;
    // The camera there, looking the new way: by the map's own sums, which find the point looked at where the line of
    // sight meets the height of the one looked at now. Looking out level, or from little over that height, it isn't
    // met (or far off), and the camera would land somewhere else: then the camera looks at a point straight ahead,
    // as far off as the point looked at is now.
    let { center, zoom, elevation } = gl.calculateCameraOptionsFromCameraLngLatAltRotation(to.at, to.alt, b + turn, pitch);
    if (pitch >= 80 || to.alt < gl.getCenterElevation() + 10) {
      const here = MercatorCoordinate.fromLngLat(to.at, to.alt), was = MercatorCoordinate.fromLngLat(gl.getCenter(), gl.getCenterElevation());
      const far = Math.max(200 * P.meterInMercatorCoordinateUnits(), Math.hypot(was.x - cam.x, was.y - cam.y, was.z! - cam.z!));
      const nb = ((b + turn) * Math.PI) / 180, np = (Math.min(89.9, pitch) * Math.PI) / 180;
      const ahead = new MercatorCoordinate(here.x + Math.sin(np) * Math.sin(nb) * far, here.y - Math.sin(np) * Math.cos(nb) * far, here.z! - Math.cos(np) * far);
      ({ center, zoom, elevation } = gl.calculateCameraOptionsFromTo(to.at, to.alt, ahead.toLngLat(), ahead.toAltitude()));
    }
    // (Without its roll, given as "none" when not asked for: the map trips over that.)
    const c = LngLat.convert(center!);
    jump({ center: [c.lng, c.lat], zoom, elevation, bearing: b + turn, pitch });
  };
  // The camera eases towards where the mouse sends it, as in a globe app, and comes to rest softly: what's asked for
  // is gathered, and at each frame a part of what's left of it is done.
  const ask = { turn: 0, tilt: 0, zoom: 0 };
  let askSpot: Spot | null = null, easeFrame = 0, easeAt = 0;
  const ease = (now: number) => {
    easeFrame = 0;
    if (gone || !askSpot) return;
    const dt = Math.min(64, easeAt ? now - easeAt : 16);
    easeAt = now;
    // (About 90 ms to do most of it.)
    const f = 1 - Math.exp(-dt / 90), turn = ask.turn * f, tilt = ask.tilt * f, zoom = ask.zoom * f;
    ask.turn -= turn; ask.tilt -= tilt; ask.zoom -= zoom;
    swing(askSpot, turn, tilt, Math.exp(zoom));
    showRing();
    if (Math.abs(ask.turn) > 0.01 || Math.abs(ask.tilt) > 0.01 || Math.abs(ask.zoom) > 0.0005) { easeFrame = requestAnimationFrame(ease); return; }
    ask.turn = ask.tilt = ask.zoom = 0;
    easeAt = 0;
    askSpot = null;
    if (!orbit) { orbiting = false; groundSoon(); }
  };
  /** Turned, tilted and zoomed (as the log of how many times as far) around a spot, eased in. */
  const move = (spot: Spot, turn: number, tilt: number, zoom: number) => {
    askSpot = spot;
    ask.turn += turn; ask.tilt += tilt; ask.zoom += zoom;
    orbiting = true;
    easeFrame ||= requestAnimationFrame(ease);
  };
  /** What's left of an eased move dropped: the land is taken hold of otherwise (dragged, touched). */
  const stopEase = () => {
    if (!easeFrame) return;
    cancelAnimationFrame(easeFrame);
    easeFrame = 0; easeAt = 0; askSpot = null;
    ask.turn = ask.tilt = ask.zoom = 0;
    if (!orbit) orbiting = false;
  };
  const endOrbit = () => {
    if (!orbit) return;
    orbit = null;
    ring.hidden = true;
    box.classList.remove("orbiting");
    window.removeEventListener("mousemove", onOrbitMove);
    window.removeEventListener("mouseup", endOrbit);
    window.removeEventListener("blur", endOrbit);
    // (The click the browser tells of when the button is let go, just after: not one.)
    noClickUntil = performance.now() + 300;
    // (Once it has come to rest: the point looked at onto the land in the middle again, see `ground`.)
    if (!easeFrame) { orbiting = false; groundSoon(); }
  };
  const onOrbitMove = (e: MouseEvent) => {
    if (!orbit) return;
    const dx = e.clientX - orbit.x, dy = e.clientY - orbit.y;
    orbit.x = e.clientX; orbit.y = e.clientY;
    if (!dx && !dy) return;
    // (Right button: down brings the spot closer, as pulling it towards you.)
    if (orbit.zoom) move(orbit, dx * 0.5, 0, -dy * 0.008);
    else move(orbit, dx * 0.5, -dy * 0.4, 0);
  };
  /** Taken over by hand: a tilt or a turn under way stops; the point looked at onto the land first, so the camera
   *  can be placed by it. */
  const takeOver = () => { tilted = true; glide++; gliding = false; if (!orbiting) ground(); session.userMoved = true; };
  // (The left button's last press, for a second one quickly on the same place; a click waiting to see whether one
  // comes, see the click below.)
  let pressed = { t: 0, x: 0, y: 0 }, clickWait: number | undefined, noClickUntil = 0;
  // (Before the map hears of it: its own dragging doesn't start.)
  box.addEventListener("mousedown", (e) => {
    const r0 = gl.getCanvas().getBoundingClientRect();
    let zoom = e.button === 2, turn = e.button === 1 || (e.button === 0 && e.ctrlKey);
    if (e.button === 0 && !turn && revealed && !gone) {
      const now = performance.now(), again = now - pressed.t < DOUBLE && Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) < 8;
      pressed = again ? { t: 0, x: 0, y: 0 } : { t: now, x: e.clientX, y: e.clientY };
      // (A double click: the first click's place isn't picked after all.)
      // (Nor the click the browser tells of when the second press is let go: see `endOrbit`.)
      if (again) { turn = true; clearTimeout(clickWait); noClickUntil = Infinity; }
      // (Only the land is dragged: on the sky the left button does nothing.)
      else if (!spotAt(e.clientX - r0.left, e.clientY - r0.top)) { e.stopPropagation(); e.preventDefault(); stopEase(); return; }
    }
    // (The left button drags the land, as the map does it: a zoom still easing in stops, or it holds the land still.)
    if (!zoom && !turn) { stopEase(); return; }
    if (orbit || gone || !revealed) return;
    e.stopPropagation();
    // (Also: no scrolling by the middle button.)
    e.preventDefault();
    const r = gl.getCanvas().getBoundingClientRect();
    takeOver();
    // The spot pressed on; over the sky none (no ring in the air): the camera turns where it is.
    const camAt = gl.transform.getCameraLngLat();
    const spot = spotAt(e.clientX - r.left, e.clientY - r.top) ?? { pivot: MercatorCoordinate.fromLngLat(camAt, gl.transform.getCameraAltitude()), at: camAt, sky: true };
    orbiting = true;
    orbit = { ...spot, x: e.clientX, y: e.clientY, zoom };
    box.classList.add("orbiting");
    ring.hidden = !!spot.sky;
    showRing();
    window.addEventListener("mousemove", onOrbitMove);
    window.addEventListener("mouseup", endOrbit);
    window.addEventListener("blur", endOrbit);
  }, { capture: true });
  // (No browser menu over the map, and no opening of a link by the middle button: they move it.)
  box.addEventListener("contextmenu", (e) => e.preventDefault());
  box.addEventListener("auxclick", (e) => e.preventDefault());
  // The wheel: the camera towards the spot under the pointer, or away; over the sky, nothing. With a button held,
  // towards the spot held. (One spot for as long as the wheel turns with the pointer still:
  // picked anew at each step, the small errors of each pick would add up.)
  let wheelSpot: (Spot & { x: number; y: number; t: number }) | null = null;
  box.addEventListener("wheel", (e) => {
    if (gone || !revealed) return;
    e.preventDefault();
    // (In lines, as Firefox tells it, or pages: in pixels.)
    const by = Math.max(-600, Math.min(600, e.deltaY * (e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1)));
    if (orbit) { if (!orbit.sky) move(orbit, 0, 0, by * 0.0025); return; }
    const r = gl.getCanvas().getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top, now = performance.now();
    if (!wheelSpot || now - wheelSpot.t > 400 || Math.hypot(wheelSpot.x - x, wheelSpot.y - y) > 4) {
      const spot = spotAt(x, y);
      if (!spot) return;
      wheelSpot = { ...spot, x, y, t: now };
    }
    takeOver();
    wheelSpot.t = now;
    move(wheelSpot, 0, 0, by * 0.0025);
  }, { passive: false });
  offs.push(endOrbit);
  offs.push(() => cancelAnimationFrame(easeFrame));
  box.addEventListener("touchstart", stopEase, { capture: true, passive: true });
  // (Held: see `ground`. Let go: the point looked at onto the land again, once at rest.)
  const hold = () => { held = true; };
  const letGo = () => { if (!held) return; held = false; groundSoon(); };
  box.addEventListener("mousedown", hold, { capture: true });
  box.addEventListener("touchstart", hold, { capture: true, passive: true });
  window.addEventListener("mouseup", letGo);
  window.addEventListener("touchend", letGo);
  window.addEventListener("blur", letGo);
  offs.push(() => { window.removeEventListener("mouseup", letGo); window.removeEventListener("touchend", letGo); window.removeEventListener("blur", letGo); });
  // (Also for the tests: which spot the mouse would turn around.)
  Object.assign(box, { spotAt });

  /** Shown, in place of the flat map: once it shows what that one does (the pictures drawn, the point looked at as
   *  high as the land there, so everything is as large as it was), or after a few seconds of waiting for that. Then it
   *  tilts. */
  let openTimer: number | undefined;
  const reveal = () => {
    clearTimeout(openTimer);
    if (gone || revealed) return;
    revealed = true;
    box.classList.remove("opening");
    host.classList.add("sat3d");
    shown();
    pausePois(true);
    tilt();
  };
  /** Everything asked for has come and is drawn: the point looked at takes the land's height (see `ground`); shown
   *  after that. */
  const arrived = () => {
    if (gone) return;
    const was = snap;
    if (snap && heightsHere()) ground();
    if (revealed || snap) return;
    // (Drawn once more with that height first.)
    if (was) { gl.once("idle", reveal); clearTimeout(openTimer); openTimer = window.setTimeout(reveal, 300); } else reveal();
  };
  gl.on("idle", arrived);
  gl.once("load", () => { loaded = true; hills(); });
  offs.push(onElevationChange(hills));
  openTimer = window.setTimeout(reveal, 4000);

  /** The flat map looks where this one does. Told a moment after this one comes to rest, not at every step of a
   *  drag or the wheel (it redraws its lines, places and photos each time); at once before a click is handed to it.
   *  `again`: even when this one hasn't moved since (the flat one has). */
  let syncTimer: number | undefined, unsynced = false;
  const sync = (again = false) => {
    clearTimeout(syncTimer);
    if (gone || (!unsynced && !again) || !revealed) return;
    unsynced = false;
    const c = gl.getCenter(), z = Math.round(gl.getZoom() + 1);
    mine = true;
    try { lmap.setView([c.lat, c.lng], z, { animate: false }); } finally { mine = false; }
    flatZoom = lmap.getZoom();
    moved();
  };
  const settled = () => {
    if (gone || gliding) return;
    box.dataset.view = `${gl.getZoom().toFixed(1)}/${Math.round(gl.getPitch())}/${Math.round(gl.getBearing())}`;
    if (!revealed) return;
    unsynced = true;
    clearTimeout(syncTimer); syncTimer = window.setTimeout(sync, 400);
    // (A moment later: the map still counts as moving while it tells of having stopped.)
    if (!snap && !grounding) groundSoon();
  };
  gl.on("moveend", settled);
  const turn = () => turned(gl.getBearing());
  gl.on("rotate", turn);
  turn();
  const follow = () => {
    if (mine || gone) return;
    // (The flat map made room for a popup it opened: that popup shows here, and has room. Back where this one looks.)
    if (revealed && Date.now() - popAt < 900) return sync(true);
    const c = lmap.getCenter(), z = lmap.getZoom();
    // (Its zoom only when that changed: the flat map's is a whole number, this one's needn't be.)
    jump({ center: [c.lng, c.lat], ...(z !== flatZoom ? { zoom: Math.max(0, z - 1) } : {}) });
    flatZoom = z;
    snap = true;
    gl.triggerRepaint();
  };
  lmap.on("moveend", follow);
  const resized = () => gl.resize();
  lmap.on("resize", resized);

  // ---- What's drawn on the flat map, copied here: lines and shapes as this map's own, pins as they look there. --------
  const byId = new Map<number, L.Layer>();
  /** The pins: copies of the flat map's, put in place here on each frame drawn. (Not the 3D map's own markers: for
   *  each one of those it reads the picture back from the graphics card, to see whether a hill hides it, which with a
   *  trip's couple of hundred pins made everything crawl.) */
  interface Pin { el: HTMLElement; lng: number; lat: number; ax: number; ay: number; shown: boolean; /** The flat map's pin it copies. */ of: L.Marker }
  const pinBox = document.createElement("div");
  pinBox.className = "sat3d-pins";
  gl.getCanvasContainer().append(pinBox);
  let pins: Pin[] = [], lineLayers: string[] = [], timer: number | undefined, tip: Popup | null = null, drawn = "";
  const place = () => {
    if (gone || !pins.length) return;
    const b = gl.getBounds(), w = box.clientWidth, h = box.clientHeight;
    for (const p of pins) {
      let x = 0, y = 0, on = b.contains([p.lng, p.lat]);
      if (on) { const at = gl.project([p.lng, p.lat]); x = at.x; y = at.y; on = x > -80 && y > -80 && x < w + 80 && y < h + 80; }
      if (on !== p.shown) { p.shown = on; p.el.style.display = on ? "" : "none"; }
      if (on) p.el.style.transform = `translate(${Math.round(x - p.ax)}px,${Math.round(y - p.ay)}px)`;
    }
  };
  gl.on("render", place);
  let tipOf: L.Layer | null = null;
  const hideTip = () => { tip?.remove(); tip = null; tipOf = null; };
  const showTip = (of: L.Layer, at: [number, number]) => {
    // (Along a line it follows the pointer.)
    if (tip && tipOf === of) { tip.setLngLat(at); return; }
    const t = of.getTooltip?.(), html = t?.getContent();
    hideTip();
    tipOf = of;
    if (!t || typeof html !== "string" || !html || t.options.permanent) return;
    tip = new Popup({ closeButton: false, closeOnClick: false, className: "sat3d-tip", offset: 14, maxWidth: "320px" }).setLngLat(at).setHTML(html).addTo(gl);
  };
  /** A click on something copied: as if clicked on the flat map (its popup then shows here, see below). */
  const clicked = (of: L.Layer, at: L.LatLng, ev?: Event) => { hideTip(); sync(); of.fire("click", { latlng: at, originalEvent: ev }); };

  const copy = () => {
    if (gone) return;
    if (!gl.isStyleLoaded()) { gl.once("idle", copy); return; }
    // Only when something on the flat map changed (it also says so when it merely redrew the same things).
    let now = "";
    lmap.eachLayer((l) => {
      if (l instanceof L.Marker) { const el = l.getElement(), at = l.getLatLng(); now += `${L.stamp(l)}:${el ? el.className.length + el.innerHTML.length : -1}:${at.lat},${at.lng};`; }
      else if (l instanceof L.Path) now += `${L.stamp(l)}:${l.options.color}:${l.options.weight}:${l.options.opacity};`;
    });
    if (now === drawn) return;
    drawn = now;
    const fills: Feature[] = [], lines: Feature[] = [], dots: Feature[] = [], bands: Feature[] = [], dashes = new Set<string>();
    pinBox.replaceChildren();
    pins = []; byId.clear();
    lmap.eachLayer((l) => {
      const id = L.stamp(l);
      if (l instanceof L.Marker) {
        const el = l.getElement();
        if (!el || el.style.display === "none") return;
        const pin = el.cloneNode(true) as HTMLElement, ax = -parseFloat(el.style.marginLeft || "0"), ay = -parseFloat(el.style.marginTop || "0");
        pin.classList.remove("leaflet-marker-icon", "leaflet-zoom-animated", "leaflet-zoom-hide");
        pin.classList.add("sat3d-pin");
        pin.style.transform = ""; pin.style.margin = "0"; pin.style.zIndex = "";
        const live = l.options.interactive !== false && (!!l.getPopup() || l.listens("click"));
        pin.style.pointerEvents = l.options.interactive === false ? "none" : "auto";
        if (live) pin.style.cursor = "pointer";
        // A name always shown next to it (a stay's town): a label beside the pin.
        const t = l.getTooltip(), text = t?.getContent();
        if (t?.options.permanent && typeof text === "string") {
          const lab = document.createElement("span");
          lab.className = "sat3d-label"; lab.innerHTML = text;
          const off = L.point(t.options.offset || [0, 0]);
          lab.style.left = `${ax + off.x + 6}px`; lab.style.top = `${ay + off.y}px`;
          pin.append(lab);
        }
        const at = l.getLatLng();
        pin.addEventListener("click", (e) => { e.stopPropagation(); if (live) clicked(l, at, e); });
        pin.addEventListener("mouseenter", () => showTip(l, [at.lng, at.lat]));
        pin.addEventListener("mouseleave", hideTip);
        pin.style.display = "none";
        pinBox.append(pin);
        pins.push({ el: pin, lng: at.lng, lat: at.lat, ax, ay, shown: false, of: l });
      } else if (l instanceof L.CircleMarker && !(l instanceof L.Circle)) {
        const o = l.options;
        byId.set(id, l);
        dots.push({ type: "Feature", properties: {
          id, r: o.radius ?? 10, c: o.color || "#3388ff", w: o.stroke === false ? 0 : o.weight ?? 3, o: o.opacity ?? 1,
          f: o.fillColor || o.color || "#3388ff", fo: o.fill === false ? 0 : o.fillOpacity ?? 0.2,
        }, geometry: { type: "Point", coordinates: xy(l.getLatLng()) } });
      } else if (l instanceof L.Polyline) {
        const o = l.options, parts = paths(l.getLatLngs());
        if (!parts.length) return;
        if (l instanceof L.Polygon && o.fill !== false) fills.push({ type: "Feature", properties: { c: o.fillColor || o.color || "#3388ff", o: o.fillOpacity ?? 0.2 }, geometry: { type: "Polygon", coordinates: parts.map((r) => [...r, r[0]]) } });
        if (o.stroke === false) return;
        const w = o.weight ?? 3, line = l instanceof L.Polygon ? parts.map((r) => [...r, r[0]]) : parts;
        // A line that can be hovered or clicked (a route's leg, a transport line; on the flat map often a wide line
        // that isn't seen, laid over the one that is): where the pointer finds it.
        if (o.interactive !== false && (l.getTooltip() || l.listens("click"))) {
          byId.set(id, l);
          bands.push({ type: "Feature", properties: { id, w: Math.max(w, 12), o: 0 }, geometry: { type: "MultiLineString", coordinates: line } });
        }
        // (One that isn't drawn, only there to be hovered: nothing to see.)
        if (o.opacity === 0) return;
        const dash = o.dashArray ? String(o.dashArray).split(/[ ,]+/).map((n) => Math.max(0.1, +n / w).toFixed(2)).join(" ") : "";
        dashes.add(dash);
        lines.push({ type: "Feature", properties: { c: o.color || "#3388ff", w, o: o.opacity ?? 1, dash }, geometry: { type: "MultiLineString", coordinates: line } });
      }
    });
    const put = (name: string, features: Feature[]) => (gl.getSource(name) as { setData(d: unknown): void } | undefined)?.setData({ type: "FeatureCollection", features });
    put("fills", fills); put("lines", lines); put("dots", dots); put("bands", bands);
    place();
    // Lines by how they're dashed (a dash pattern can't differ line by line in one layer).
    for (const id of lineLayers) if (gl.getLayer(id)) gl.removeLayer(id);
    lineLayers = [...dashes].map((dash, i) => {
      const id = `lines-${i}`;
      gl.addLayer({
        id, type: "line", source: "lines", filter: ["==", ["get", "dash"], dash], layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": ["get", "c"], "line-width": ["get", "w"], "line-opacity": ["get", "o"], ...(dash ? { "line-dasharray": dash.split(" ").map(Number) } : {}) },
      // (On the flat map's drawing under the buildings, which stand on them; else under the dots.)
      } as never, gl.getLayer("building-3d") ? "building-3d" : "bands");
      return id;
    });
  };
  const later = () => { clearTimeout(timer); timer = window.setTimeout(copy, 60); };
  // A stop pointed at in the itinerary (map/days.ts): its pin's copy bigger, and in front of the others at the spot.
  const pinHot = (e: L.LeafletEvent) => {
    const pin = (e as unknown as { pin?: L.Marker }).pin;
    for (const p of pins) { const hot = !!pin && p.of === pin; p.el.style.zIndex = hot ? "1000" : ""; p.el.querySelector(".num-pin")?.classList.toggle("hot", hot); }
  };
  lmap.on("pinhot", pinHot);
  offs.push(() => lmap.off("pinhot", pinHot));
  lmap.on("layeradd layerremove", later);
  // (Put on the map once it's drawn: see `styled`.)

  // ---- The map's place markers (poi-layer.ts: restaurants, sights, peaks, the towns' names), here too: the same
  // markers, standing on the land at its height (on a peak, at the top). Switched in the Layers panel, as on the
  // flat map. -----------------------------------------------------------------------------------------------------
  let poi: typeof import("./poi-layer") | null = null, poiLayers: string[] = [];
  const showPois = () => {
    if (gone) return;
    const on = poisOn();
    for (const id of poiLayers) if (gl.getLayer(id)) gl.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    if (!gl.getLayer("names")) return;
    // The pictures' own names: none on the blank map (Layers → Blank). (With the markers the towns are named by the
    // markers' layer: the pictures' own names only far out then, not both.)
    gl.setLayoutProperty("names", "visibility", blankOn() ? "none" : "visible");
    for (const id of BORDER_LAYERS) if (gl.getLayer(id)) gl.setLayoutProperty(id, "visibility", blankOn() ? "visible" : "none");
    gl.setLayerZoomRange("names", 0, on && poiLayers.length ? 8 : 14);
  };
  /** From which zoom each of the markers' layers shows, as it comes; and how much later they show now (see `thin`). */
  const poiFrom = new Map<string, number>();
  let thinned = 0;
  /** Fewer of the small markers the more the view is tilted: tilted, it shows far more land than the same zoom does
   *  from above, all the way to the horizon, and every shop on it (thousands in a city: a carpet of markers, and a
   *  lot to place at each frame). So the single places come in a little closer in then. The towns' names stay. */
  const thin = () => {
    if (gone) return;
    const p = gl.getPitch(), by = p > 62 ? 1.5 : p > 40 ? 0.75 : 0;
    if (by === thinned && poiFrom.size) return;
    thinned = by;
    for (const [id, from] of poiFrom) if (gl.getLayer(id) && /^places-([a-e]|peak-)/.test(id)) gl.setLayerZoomRange(id, from + by, 24);
  };
  /** The markers' layers put on the map as it's drawn now (once: not while they're on it). */
  const putPois = () => {
    if (gone || !poi || !poisOn() || gl.getSource("places")) return;
    try {
      const parts = poi.poiParts(englishOn(), kind === "satellite" || isDark());
      if (kind === "satellite") gl.setGlyphs(parts.glyphs);
      gl.addSource("places", parts.source as never);
      poi.addPoiImages(gl);
      for (const l of parts.layers) { gl.addLayer(l as never); poiLayers.push(l.id); poiFrom.set(l.id, (l as { minzoom?: number }).minzoom ?? 0); }
      thinned = -1; thin();
    } catch { /* the map is being drawn anew just now: put on once that's done (`styled`) */ }
    showPois();
  };
  gl.on("pitchend", thin);
  const addPois = async () => {
    if (!poisOn() || poi || gone) return;
    const m = await import("./poi-layer");
    if (gone || poi) return;
    poi = m;
    putPois();
  };
  gl.on("styleimagemissing", () => { /* added as soon as it's drawn */ });

  // ---- The map drawn: its look, then this file's parts on it. --------------------------------------------------------
  /** The drawing's own colours, by layer and property: the dark theme's are made from these. */
  const paints = new Map<string, unknown>();
  const tint = () => {
    if (gone || kind !== "flat") return;
    const dark = isDark();
    for (const [key, value] of paints) { const [id, prop] = key.split("|"); if (gl.getLayer(id)) gl.setPaintProperty(id, prop, (dark ? darken(value) : value) as never); }
    if (gl.getLayer("building-3d")) gl.setPaintProperty("building-3d", "fill-extrusion-color", buildingColour(dark) as never);
    gl.setSky((dark ? NIGHT : SKY) as never);
    poi?.poiPaint(gl, dark);
  };
  /** The flat map's look as the Layers panel has it now: Blank, the names in English or not. (With the place markers
   *  on, they do the naming: the drawing's own names and icons of places are left out, as on the blank map. In 2D
   *  the markers lie on the ready-made map's own icons; here there'd be two of each.) */
  const look = () => {
    if (gone || kind !== "flat" || !paints.size) return;
    restyle(gl, blankOn() || poisOn(), englishOn(), true);
    tint();
  };
  const styled = () => {
    if (gone) return;
    if (kind === "flat") {
      restyle(gl, blankOn() || poisOn(), englishOn(), true);
      paints.clear();
      for (const layer of gl.getStyle().layers) {
        if (OWN.test(layer.id)) continue;
        for (const [prop, value] of Object.entries((layer as { paint?: Record<string, unknown> }).paint || {})) if (/-color$/.test(prop)) paints.set(`${layer.id}|${prop}`, value);
      }
      tint();
    }
    // What's copied from the flat map and the place markers: on the map as it's drawn now.
    drawn = ""; lineLayers = []; poiLayers = [];
    copy();
    if (poi) putPois(); else addPois().catch(() => { /* the places' data can't be reached: the map without them */ });
    showPois();
  };
  gl.on("style.load", styled);
  if (kind === "flat") {
    const themed = new MutationObserver(tint);
    themed.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    offs.push(() => themed.disconnect());
  }
  offs.push(onPoisChange(() => { look(); if (poi) { putPois(); showPois(); } else addPois().catch(() => {}); }));
  offs.push(onBlankChange(() => { look(); showPois(); }));
  // (Their names in English, or as written there: Layers → English names.)
  offs.push(onEnglishChange(() => {
    look();
    for (const id of poiLayers) if (poi && gl.getLayer(id)) gl.setLayoutProperty(id, "text-field", poi.poiNameField(englishOn()));
  }));
  /** The place whose marker or name is at a point of this view. */
  const poiAt = (pt: { x: number; y: number }): MapPoi | null => (poi && poisOn() && poiLayers.length ? poi.placeAt(gl, pt) : null);
  // (Read once a frame, the latest place the pointer is at: not more often than the map can show it.)
  let pointer: { x: number; y: number } | null = null, hoverFrame = 0, grown = "";
  gl.on("mousemove", (e) => {
    pointer = e.point;
    hoverFrame ||= requestAnimationFrame(() => {
      hoverFrame = 0;
      if (gone || !pointer) return;
      if (gl.getCanvas().style.cursor && gl.getCanvas().style.cursor !== "pointer") return;
      const at = poiAt(pointer);
      box.classList.toggle("on-place", !!at);
      // (The marker pointed at, a little bigger.)
      const key = at ? `${at.from}|${at.fid ?? at.raw}` : "";
      if (key !== grown) { grown = key; try { poi?.hotPoi(gl, at); } catch { /* the map is being drawn anew */ } }
    });
  });

  // Dots (saved places, a ride's stops): their names on hover, their click.
  gl.on("mousemove", "dots", (e) => {
    const f = e.features?.[0], of = f && byId.get(f.properties.id as number);
    gl.getCanvas().style.cursor = of ? "pointer" : "";
    if (of && f) showTip(of, (f.geometry as unknown as { coordinates: [number, number] }).coordinates);
  });
  gl.on("mouseleave", "dots", () => { gl.getCanvas().style.cursor = ""; hideTip(); });
  // Lines (a route's legs, the stays' lines, transport lines): what they say on hover, along the line; their click.
  const dotAt = (pt: { x: number; y: number }) => (gl.getLayer("dots") ? gl.queryRenderedFeatures(pt as never, { layers: ["dots"] })[0] : undefined);
  const lineAt = (pt: { x: number; y: number }) => { const f = gl.getLayer("bands") ? gl.queryRenderedFeatures(pt as never, { layers: ["bands"] })[0] : undefined; return f && byId.get(f.properties.id as number); };
  gl.on("mousemove", "bands", (e) => {
    // (A dot on the line comes first.)
    if (dotAt(e.point)) return;
    const of = lineAt(e.point);
    gl.getCanvas().style.cursor = of ? "pointer" : "";
    if (of) showTip(of, [e.lngLat.lng, e.lngLat.lat]);
  });
  gl.on("mouseleave", "bands", () => { gl.getCanvas().style.cursor = ""; hideTip(); });
  // A click: on a dot, that dot's; anywhere else, the flat map's own click there (add this spot, or pick it).
  // (Done a moment later, once it's clear it isn't the first of a double click, which turns the view instead; the
  // second click of one does nothing.)
  gl.on("click", (e) => {
    clearTimeout(clickWait);
    if ((e.originalEvent as MouseEvent).detail >= 2 || performance.now() < noClickUntil) return;
    const at = L.latLng(e.lngLat.lat, e.lngLat.lng);
    const f = dotAt(e.point), of = f && byId.get(f.properties.id as number);
    const line = of ? undefined : lineAt(e.point);
    // (On a place's marker or name: that very place. On the sky, nothing: where the map puts such a click is on no
    // land at all, often far off, and the flat map would add or pick a place there.)
    const poi = of || line ? null : poiAt(e.point);
    if (!of && !(line && line.listens("click")) && !poi && !spotAt(e.point.x, e.point.y)) return;
    clickWait = window.setTimeout(() => {
      if (gone) return;
      if (of) return clicked(of, (of as L.CircleMarker).getLatLng(), e.originalEvent);
      if (line && line.listens("click")) return clicked(line, at, e.originalEvent);
      // (No spot on the screen given: the flat map's own places aren't under the pointer here.)
      sync();
      lmap.fire("click", { latlng: at, originalEvent: e.originalEvent, poi: poi || undefined });
    }, DOUBLE);
  });
  offs.push(() => clearTimeout(clickWait));

  // ---- The flat map's popups, shown here: what's in them is moved over as it is (its buttons already work). -----------
  let pop: Popup | null = null, closing = false;
  const popOpened = (e: L.PopupEvent) => {
    popAt = Date.now();
    const from = e.popup.getElement()?.querySelector(".leaflet-popup-content"), at = e.popup.getLatLng();
    if (!from || !at) return;
    closing = true; pop?.remove(); closing = false;
    const inner = document.createElement("div");
    inner.className = `leaflet-popup-content ${e.popup.options.className || ""}`;
    // (The others listening for the popup were there first, see map.ts: its buttons are wired already.)
    inner.append(...Array.from(from.childNodes));
    const p = pop = new Popup({ className: "sat3d-pop", maxWidth: "360px", offset: 14, closeButton: e.popup.options.closeButton !== false }).setLngLat([at.lng, at.lat]).setDOMContent(inner).addTo(gl);
    p.on("close", () => { if (pop === p) pop = null; if (!closing) lmap.closePopup(e.popup); });
  };
  const popClosed = () => { closing = true; pop?.remove(); pop = null; closing = false; };
  lmap.on("popupopen", popOpened);
  lmap.on("popupclose", popClosed);

  let flattened = false;
  const remove = () => {
    if (gone) return;
    sync();
    carried = revealed && !flattened ? { pitch: gl.getPitch(), bearing: gl.getBearing(), at: Date.now() } : null;
    if (revealed) pausePois(false);
    gone = true;
    clearTimeout(timer); clearTimeout(syncTimer); clearTimeout(groundTimer); clearTimeout(openTimer); hideTip(); popClosed();
    for (const off of offs) off();
    lmap.off("moveend", follow); lmap.off("resize", resized); lmap.off("layeradd layerremove", later);
    lmap.off("popupopen", popOpened); lmap.off("popupclose", popClosed);
    lmap.closePopup();
    lmap.attributionControl?.removeAttribution(CREDIT);
    gl.remove(); box.remove();
    host.classList.remove("sat3d");
  };
  return {
    north() { glideTo({ bearing: 0 }, 600); },
    remove,
    close(done) {
      if (gone || !revealed) { remove(); done(); return; }
      // The flat map at the whole zoom nearest this one's, looking where this one looks: this view flattens to exactly
      // that picture (the flat map's own pictures load underneath meanwhile), then makes way for it.
      const c = gl.getCenter(), z = Math.max(lmap.getMinZoom(), Math.min(lmap.getMaxZoom(), Math.round(gl.getZoom() + 1)));
      clearTimeout(syncTimer); unsynced = false;
      mine = true;
      try { lmap.setView([c.lat, c.lng], z, { animate: false }); } finally { mine = false; }
      flatZoom = z;
      box.style.pointerEvents = "none";
      flattened = true;
      glideTo({ pitch: 0, bearing: 0, zoom: z - 1 }, 600, () => { remove(); done(); });
    },
  };
}
