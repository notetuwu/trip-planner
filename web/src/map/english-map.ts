// The flat map drawn here (not OpenStreetMap's ready-made pictures), for what those can't do: English place names
// (Munich, Cologne, Osaka) and the blank map, without the names and icons of places. OpenFreeMap's flat "Bright" map
// drawn by MapLibre inside Leaflet, recoloured in the colours of OpenStreetMap's own map (pink motorways, orange trunk
// roads, yellow main roads, green parks, blue water, grey-brown buildings), with every name label switched to the
// English name where one exists (when asked for). Loaded only when needed, since the renderer is large. (There's no free map without a
// key that is OpenStreetMap's own in English: Wikimedia's may only be used on its own sites, CARTO's now need a key.)
import "maplibre-gl/dist/maplibre-gl.css";
import { maplibreGL } from "@maplibre/maplibre-gl-leaflet";
import type * as L from "leaflet";
import type { Map as GlMap } from "maplibre-gl";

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
  [/secondary-tertiary/, "#f7fabf", "#707d05"],
  [/minor|service-track/, "#ffffff", "#bbbbbb"],
];
const FILL: Record<string, Record<string, string>> = {
  background: { "background-color": "#f2efe9" },
  "landuse-residential": { "fill-color": "#e0dfdf" },
  "landuse-suburb": { "fill-color": "#e0dfdf" },
  "landuse-commercial": { "fill-color": "#f2dad9" },
  "landuse-industrial": { "fill-color": "#ebdbe8" },
  "landuse-cemetery": { "fill-color": "#aacbaf" },
  "landuse-hospital": { "fill-color": "#ffffe5" },
  "landuse-school": { "fill-color": "#ffffe5" },
  "landuse-railway": { "fill-color": "#ebdbe8" },
  park: { "fill-color": "#c8facc" },
  "landcover-grass": { "fill-color": "#cdebb0" },
  "landcover-grass-park": { "fill-color": "#c8facc" },
  "landcover-wood": { "fill-color": "#add19e" },
  "landcover-sand": { "fill-color": "#f5e9c6" },
  water: { "fill-color": "#aad3df" },
  "water-intermittent": { "fill-color": "#aad3df" },
  building: { "fill-color": "#d9d0c9", "fill-outline-color": "#c4b6ab" },
  "building-top": { "fill-color": "#d9d0c9", "fill-outline-color": "#c4b6ab" },
  "highway-area": { "fill-color": "#ffffff", "fill-outline-color": "#bbbbbb" },
  "road_area_pier": { "fill-color": "#f2efe9" },
  "road_pier": { "line-color": "#f2efe9" },
};

/** Sets a paint property, if the layer has it (a style that changed on the server mustn't break the map). */
function paint(gl: GlMap, id: string, prop: string, value: string) {
  try { gl.setPaintProperty(id, prop, value); } catch { /* not in this style */ }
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
  for (const layer of gl.getStyle().layers) {
    const id = layer.id;
    if (layer.type === "fill-extrusion") { if (!in3d) gl.setLayoutProperty(id, "visibility", "none"); continue; }
    if (FILL[id]) for (const [prop, value] of Object.entries(FILL[id])) paint(gl, id, prop, value);
    if (layer.type === "line" && /^waterway/.test(id)) paint(gl, id, "line-color", "#aad3df");
    if (layer.type === "line" && /^(highway|tunnel|bridge)-/.test(id) && !/path|railway/.test(id)) {
      const road = ROAD.find(([re]) => re.test(id));
      if (road) paint(gl, id, "line-color", /casing/.test(id) ? road[2] : road[1]);
    }
    if (layer.type === "line" && /railway/.test(id) && !/hatching/.test(id)) paint(gl, id, "line-color", "#999999");
    if (layer.type !== "symbol") continue;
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

const UNREACHABLE = "The English map's server (tiles.openfreemap.org) can't be reached from this browser. A blocker or the browser's tracking protection may be stopping it; allow that site, or switch off Blank and English names in the map's Layers.";

/** The map drawn here. `failed` is told (once) when its map server can't be reached, so the caller can go back.
 *  `blank`: the blank map, the same drawing without the names and icons of places. `english`: names in English. */
export function englishLayer(failed?: (why: string) => void, blank = false, english = true): L.Layer {
  const why = englishUnavailable();
  if (why) throw new Error(why);
  const layer = maplibreGL({
    style: STYLE,
    attribution: '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> &copy; <a href="https://www.openmaptiles.org/" target="_blank">OpenMapTiles</a>, data &copy; <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>',
  } as never) as unknown as L.Layer & { getMaplibreMap(): GlMap };
  let told = false;
  layer.on("add", () => {
    const gl = layer.getMaplibreMap();
    if (gl.isStyleLoaded()) restyle(gl, blank, english); else gl.once("load", () => restyle(gl, blank, english));
    // The style or its tiles' description not coming at all (not one tile missing): nothing could be drawn.
    gl.on("error", (e: { error?: { message?: string; url?: string } }) => {
      const msg = String(e.error?.message || ""), url = String(e.error?.url || msg);
      if (told || !failed || !/AJAXError|NetworkError|Failed to fetch/i.test(msg) || !/\/styles\/|\/planet(\b|$)/.test(url)) return;
      told = true;
      failed(UNREACHABLE);
    });
  });
  return layer;
}
