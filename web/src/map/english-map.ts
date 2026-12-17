// The flat map drawn here (not OpenStreetMap's ready-made pictures), for what those can't do: English place names
// (Munich, Cologne, Osaka) and the blank map, without the names and icons of places. OpenFreeMap's flat "Bright" map
// drawn by MapLibre inside Leaflet, redrawn to look like OpenStreetMap's own map: its colours (pink motorways, orange
// trunk roads, yellow main roads, green parks and woods, blue water, grey-brown buildings), its road widths at each zoom,
// its dotted salmon footpaths and grey pedestrian streets, its dark street names; with every name label switched to the
// English name where one exists (when asked for). Loaded only when needed, since the renderer is large. (There's no free map without a
// key that is OpenStreetMap's own in English: Wikimedia's may only be used on its own sites, CARTO's now need a key.)
import "maplibre-gl/dist/maplibre-gl.css";
import { maplibreGL } from "@maplibre/maplibre-gl-leaflet";
import type * as L from "leaflet";
import type { Map as GlMap } from "maplibre-gl";
import { STREETS_CREDIT, brightStyle, localStreets, streetsBroken } from "./map-data";

const STYLE = "https://tiles.openfreemap.org/styles/bright";
/** (The same drawing is the flat map in 3D: satellite-3d.ts.) */
export const FLAT_STYLE = STYLE;
const ENGLISH = ["coalesce", ["get", "name:en"], ["get", "name_en"], ["get", "name"]];

/** OpenStreetMap's own colours (its "Carto" style), by layer of the Bright style. */
const ROAD: [RegExp, string, string][] = [
  // [layer ids, the road's colour, its edge's]
  [/motorway/, "#e892a2", "#dc2a67"],
  [/highway-trunk(-casing)?$/, "#f9b29c", "#c84e2f"],
  [/primary|(?<!motorway-)link/, "#fcd6a4", "#a06b00"],
  [/minor|service-track/, "#ffffff", "#bbbbbb"],
];
/** (Secondary and tertiary roads are one layer of the Bright style: told apart by their class.) */
const SECONDARY_TERTIARY = { fill: ["match", ["get", "class"], "tertiary", "#ffffff", "#f7fabf"], edge: ["match", ["get", "class"], "tertiary", "#8f8f8f", "#707d05"] };

/** How wide OpenStreetMap's map draws each kind of road (px, without its edges) at its zooms 12 to 19. The map drawn
 *  here is one zoom lower for the same ground (its tiles are 512px, OSM's 256px): OSM's zoom 12 is this map's 11. */
const WIDTH: Record<string, number[]> = {
  motorway: [2, 3.5, 6.5, 10, 12.5, 18, 21, 27],
  trunk: [2, 3.5, 6.5, 10, 12.5, 18, 21, 27],
  primary: [2, 3.5, 6.5, 10, 12.5, 18, 21, 27],
  secondary: [1.5, 3, 6, 10, 12.5, 18, 21, 27],
  tertiary: [1, 2.5, 5, 8, 11, 16, 18, 24],
  minor: [0.5, 0.8, 1.8, 5, 9, 12, 15, 21],
  service: [0, 0, 0.8, 2, 4, 7, 8.5, 12],
  track: [0, 0, 1, 2, 3, 4, 5, 6],
  link: [1, 2, 4, 6, 8, 11, 13, 16],
};
/** Both edges of a road together, at the same zooms. */
const EDGE = [0.3, 0.5, 0.8, 1.5, 2, 2, 2.5, 3];
/** A width by zoom from OSM's widths at its zooms 12 to 19 (`at(i, times)`). Past its deepest pictures (19) OSM's map
 *  is enlarged: twice as wide each zoom further in, as here.
 *  `in3d`: for the map in 3D (satellite-3d.ts), where the roads are painted onto the land's tiles, which are a few zooms
 *  coarser than the view's own zoom (looking out over the land, that's very close): a width growing with the view's
 *  zoom lands on those coarser tiles several times too wide. There the widths stop at the zoom the land's tiles end
 *  at (its 16, OSM's 17), from where a road keeps its width on the ground. */
const byZoom = (at: (i: number, times?: number) => unknown, in3d = false) =>
  ["interpolate", ["exponential", 1.3], ["zoom"], ...EDGE.slice(0, in3d ? 6 : EDGE.length).flatMap((_, i) => [11 + i, at(i)]), ...(in3d ? [] : [21, at(7, 8)])];
/** A road layer's width as OSM's map draws it. `edge`: the casing under the road (the road and its edges); `link`:
 *  slip roads, the same for every class. `only`: one kind of road whatever the class (pedestrian streets: "minor"). */
function roadWidth(edge: boolean, link: boolean, only?: string, in3d = false): unknown {
  return byZoom((i, times = 1) => {
    const w = (kind: string) => (WIDTH[kind][i] + (edge && WIDTH[kind][i] ? EDGE[i] : 0)) * times;
    if (link || only) return w(only || "link");
    return ["match", ["get", "class"], ...["motorway", "trunk", "primary", "secondary", "tertiary", "service", "track"].flatMap((k) => [k, w(k)]), w("minor")];
  }, in3d);
}
/** Footpaths, steps and cycleways: OSM's thin dotted lines (salmon; cycleways blue, bridleways green). */
const PATH = { colour: ["match", ["get", "subclass"], "cycleway", "#0000ff", "bridleway", "#008000", "#fa8072"], width: ["interpolate", ["linear"], ["zoom"], 14, 1, 16, 1.6, 18, 2.4, 20, 3.5] };
/** Railway lines: OSM's darker grey, wider than Bright's hairlines. */
const RAIL = ["interpolate", ["exponential", 1.4], ["zoom"], 12, 0.8, 15, 1.6, 17, 2.6, 20, 4];
/** Street names: OSM's near-black with a white outline (Bright's are a faint grey). */
const STREET_NAME = { "text-color": "#222222", "text-halo-color": "#ffffff", "text-halo-width": 1.5, "text-halo-blur": 0 };
const FILL: Record<string, Record<string, string | number>> = {
  background: { "background-color": "#f2efe9" },
  "landuse-residential": { "fill-color": "#e0dfdf" },
  "landuse-suburb": { "fill-color": "#e0dfdf" },
  "landuse-commercial": { "fill-color": "#f2dad9" },
  "landuse-industrial": { "fill-color": "#ebdbe8" },
  "landuse-cemetery": { "fill-color": "#aacbaf" },
  "landuse-hospital": { "fill-color": "#ffffe5" },
  "landuse-school": { "fill-color": "#ffffe5" },
  "landuse-railway": { "fill-color": "#ebdbe8" },
  park: { "fill-color": "#c8facc", "fill-opacity": 1 },
  "landcover-grass": { "fill-color": "#cdebb0" },
  "landcover-grass-park": { "fill-color": "#c8facc" },
  "landcover-wood": { "fill-color": "#add19e", "fill-opacity": 1, "fill-outline-color": "rgba(0,0,0,0)" },
  "landcover-sand": { "fill-color": "#f5e9c6" },
  water: { "fill-color": "#aad3df" },
  "water-intermittent": { "fill-color": "#aad3df" },
  building: { "fill-color": "#d9d0c9", "fill-outline-color": "#b5a596" },
  "building-top": { "fill-color": "#d9d0c9", "fill-outline-color": "#b5a596" },
  // (Squares and pedestrian areas.)
  "highway-area": { "fill-color": "#dddde8", "fill-opacity": 1, "fill-outline-color": "#999999" },
  "road_area_pier": { "fill-color": "#f2efe9" },
  "road_pier": { "line-color": "#f2efe9" },
};

/** Sets a paint property, if the layer has it (a style that changed on the server mustn't break the map). */
function paint(gl: GlMap, id: string, prop: string, value: unknown) {
  try { gl.setPaintProperty(id, prop, value as never); } catch { /* not in this style */ }
}

/** What OSM's map draws that Bright doesn't: farmland, and pedestrian streets as streets (grey-lilac, a grey edge,
 *  as wide as a small street) rather than as footpaths. Added once to each style loaded. */
function addOsmLayers(gl: GlMap, in3d = false) {
  if (gl.getLayer("osm-pedestrian") || !gl.getLayer("highway-path")) return;
  const source = (gl.getLayer("highway-path") as unknown as { source: string }).source;
  if (gl.getLayer("landcover-wood"))
    gl.addLayer({ id: "osm-farmland", type: "fill", source, "source-layer": "landcover", filter: ["==", ["get", "class"], "farmland"], paint: { "fill-color": "#eef0d5" } }, "landcover-wood");
  const pedestrian = ["all", ["==", ["get", "class"], "path"], ["==", ["get", "subclass"], "pedestrian"], ["match", ["geometry-type"], ["LineString", "MultiLineString"], true, false], ["!=", ["get", "brunnel"], "tunnel"]];
  const line = { type: "line", source, "source-layer": "transportation", filter: pedestrian, layout: { "line-cap": "round", "line-join": "round" } };
  gl.addLayer({ ...line, id: "osm-pedestrian-casing", paint: { "line-color": "#999999", "line-width": roadWidth(true, false, "minor", in3d) } } as never, "highway-path");
  gl.addLayer({ ...line, id: "osm-pedestrian", paint: { "line-color": "#dddde8", "line-width": roadWidth(false, false, "minor", in3d) } } as never, "highway-path");
  for (const id of ["highway-path", "bridge-path", "tunnel-path"])
    if (gl.getLayer(id)) gl.setFilter(id, ["all", gl.getFilter(id), ["!=", ["get", "subclass"], "pedestrian"]] as never);
}

/** The layers that name or mark places (towns, shops, sights, peaks, airports): what the blank map leaves out, so the
 *  map's own place markers are the only ones. Streets and waters keep their names. */
const PLACES = new Set(["place", "poi", "mountain_peak", "aerodrome_label", "park"]);

/** What a map's name layers said before they were switched, and which were shown: so it can be switched again. */
const BEFORE = new WeakMap<GlMap, { texts: Map<string, unknown>; shown: Set<string> }>();

/** OpenStreetMap's colours, road-number shields hidden (they clutter the map), nothing 3D. `english`: name labels in
 *  English (else as the map data writes them: the local name). `blank`: without the names and icons of places.
 *  `in3d`: the buildings standing up (the map tilted, satellite-3d.ts). Can be done again on the same map, with other
 *  choices. */
export function restyle(gl: GlMap, blank = false, english = true, in3d = false) {
  let before = BEFORE.get(gl);
  if (!before) BEFORE.set(gl, before = { texts: new Map(), shown: new Set() });
  addOsmLayers(gl, in3d);
  for (const layer of gl.getStyle().layers) {
    const id = layer.id;
    if (layer.type === "fill-extrusion") { if (!in3d) gl.setLayoutProperty(id, "visibility", "none"); continue; }
    if (FILL[id]) for (const [prop, value] of Object.entries(FILL[id])) paint(gl, id, prop, value);
    if (layer.type === "line" && /^waterway/.test(id)) paint(gl, id, "line-color", "#aad3df");
    // (Flat, as OSM's map: Bright's tops of buildings sit a little up and to the left, as if raised.)
    if (id === "building-top") gl.setLayoutProperty(id, "visibility", "none");
    if (layer.type === "line" && /^(highway|tunnel|bridge)-/.test(id) && !/path|railway/.test(id)) {
      const edge = /casing/.test(id), road = ROAD.find(([re]) => re.test(id));
      if (/secondary-tertiary/.test(id)) paint(gl, id, "line-color", edge ? SECONDARY_TERTIARY.edge : SECONDARY_TERTIARY.fill);
      else if (road) paint(gl, id, "line-color", edge ? road[2] : road[1]);
      if (/motorway|trunk|primary|secondary|link|minor|service/.test(id)) paint(gl, id, "line-width", roadWidth(edge, /link/.test(id), undefined, in3d));
    }
    if (layer.type === "line" && /^(highway|bridge|tunnel)-path$/.test(id)) {
      paint(gl, id, "line-color", PATH.colour); paint(gl, id, "line-dasharray", [1, 1]); paint(gl, id, "line-width", PATH.width);
    }
    if (layer.type === "line" && /railway/.test(id) && !/hatching/.test(id)) { paint(gl, id, "line-color", "#8a8a8a"); paint(gl, id, "line-width", RAIL); }
    if (layer.type !== "symbol") continue;
    if (/^highway-name/.test(id)) for (const [prop, value] of Object.entries(STREET_NAME)) paint(gl, id, prop, value);
    if (!before.texts.has(id)) {
      before.texts.set(id, gl.getLayoutProperty(id, "text-field"));
      if (gl.getLayoutProperty(id, "visibility") !== "none") before.shown.add(id);
      // Names and arrows written along a street repeat every so many pixels. The map's data ends at zoom 14 and is
      // enlarged from there, so right up close a street is tens of thousands of pixels long and gets more arrows
      // than the map can hold (it then stops drawing altogether). From zoom 16 on: as far apart on the ground as there.
      const gap = gl.getLayoutProperty(id, "symbol-spacing");
      if (gl.getLayoutProperty(id, "symbol-placement") === "line" && (gap == null || typeof gap === "number"))
        gl.setLayoutProperty(id, "symbol-spacing", ["interpolate", ["exponential", 2], ["zoom"], 16, gap ?? 250, 22, (gap ?? 250) * 64] as never);
    }
    const hide = /shield/.test(id) || (blank && PLACES.has(String((layer as { "source-layer"?: string })["source-layer"] || "")));
    if (before.shown.has(id)) gl.setLayoutProperty(id, "visibility", hide ? "none" : "visible");
    const text = before.texts.get(id);
    if (text && JSON.stringify(text).includes("name")) gl.setLayoutProperty(id, "text-field", (english ? ENGLISH : text) as never);
  }
}

/** Why the English map can't be drawn here ("" when it can): it needs WebGL, which browsers no longer fake in
 *  software when hardware acceleration is off or the graphics card is blocked. */
export function englishUnavailable(): string {
  try {
    const c = document.createElement("canvas");
    if (c.getContext("webgl2") || c.getContext("webgl")) return "";
  } catch { /* no WebGL */ }
  return "The English map needs WebGL, which this browser has switched off. Turn on “Use graphics acceleration when available” in the browser's settings (System) and restart it.";
}

const LOCAL_BROKEN = "The downloaded street map can't be read just now, so the map is OpenStreetMap's again (Settings → Map data says why).";
const UNREACHABLE = "The English map's server (tiles.openfreemap.org) can't be reached from this browser. A blocker or the browser's tracking protection may be stopping it; allow that site, or switch off Blank and English names in the map's Layers.";

/** The map drawn here. `failed` is told (once) when its map server can't be reached, so the caller can go back.
 *  `blank`: the blank map, the same drawing without the names and icons of places. `english`: names in English. From
 *  the downloaded street map when that's used (map-data.ts): then also the plain map with local names (neither), in
 *  place of OpenStreetMap's pictures. */
export async function englishLayer(failed?: (why: string) => void, blank = false, english = true): Promise<L.Layer> {
  const why = englishUnavailable();
  if (why) throw new Error(why);
  const local = localStreets();
  const layer = maplibreGL({
    style: await brightStyle(STYLE),
    attribution: local ? STREETS_CREDIT : '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> &copy; <a href="https://www.openmaptiles.org/" target="_blank">OpenMapTiles</a>, data &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>',
  } as never) as unknown as L.Layer & { getMaplibreMap(): GlMap };
  let told = false;
  // (Whose map data it is, as the layer put it under the map once drawn: taken off again with the layer. Asked only
  // then, the layer can't say any more, and the line would stay when the map is switched to another one.)
  let credit = "", host: L.Map | null = null;
  layer.on("remove", () => { if (credit) host?.attributionControl?.removeAttribution(credit); credit = ""; });
  layer.on("add", () => {
    const gl = layer.getMaplibreMap();
    host = (layer as unknown as { _map: L.Map })._map;
    gl.once("load", () => { credit = (layer as unknown as { getAttribution(): string }).getAttribution() || ""; });
    if (gl.isStyleLoaded()) restyle(gl, blank, english); else gl.once("load", () => restyle(gl, blank, english));
    // The style or its tiles' description not coming at all (not one tile missing): nothing could be drawn.
    gl.on("error", (e: { error?: { message?: string; url?: string } }) => {
      const msg = String(e.error?.message || ""), url = String(e.error?.url || msg);
      // The downloaded street map can't be read (its drive gone, Archmarshal closed): the public map again, everywhere.
      if (local && /\/api\/maps\/streets\//.test(url) && /\b(50\d|404)\b|Failed to fetch|NetworkError/i.test(`${msg} ${(e.error as { status?: number })?.status ?? ""}`)) {
        if (streetsBroken() && !told && failed) { told = true; failed(LOCAL_BROKEN); }
        return;
      }
      if (told || !failed || !/AJAXError|NetworkError|Failed to fetch/i.test(msg) || !/\/styles\/|\/planet(\b|$)/.test(url)) return;
      told = true;
      failed(UNREACHABLE);
    });
  });
  return layer;
}
