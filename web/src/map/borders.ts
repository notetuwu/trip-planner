// Country borders over the blank satellite map (Layers → Blank): the pictures alone don't say where one country ends,
// and their own names and borders (one ready-made picture, Esri's) are left out there. Drawn from OpenFreeMap's map
// data, the same the place markers come from: the borders on land as a thin white line with a dark edge, so it reads
// on snow and on forest; disputed ones dashed; none across the sea. A layer of its own under everything else drawn on
// the map, and the same lines on the map in 3D (satellite-3d.ts). Loaded only when needed, since the renderer is large.
import "maplibre-gl/dist/maplibre-gl.css";
import { maplibreGL } from "@maplibre/maplibre-gl-leaflet";
import type * as L from "leaflet";
import type { Map as GlMap } from "maplibre-gl";
import { placesSource } from "./map-data";

/** Where the borders come from: the downloaded street map when that's used, else OpenFreeMap (map-data.ts). */
export const borderSource = () => placesSource();
export const BORDER_LAYERS = ["borders-edge", "borders", "borders-disputed"];

const country = ["<=", ["get", "admin_level"], 2], onLand = ["!=", ["get", "maritime"], 1], disputed = ["==", ["get", "disputed"], 1];
/** As wide as this (px) from far out to close up, plus `more`. */
const wide = (more: number) => ["interpolate", ["linear"], ["zoom"], 1, 0.8 + more, 6, 1.3 + more, 12, 1.9 + more];
/** The lines, from a source of the map's data by this name. `shown`: to begin with. */
export function borderLayers(source: string, shown = true) {
  const line = (id: string, filter: unknown, paint: object, cap = "round") => ({
    id, type: "line", source, "source-layer": "boundary", filter,
    layout: { "line-cap": cap, "line-join": "round", visibility: shown ? "visible" : "none" }, paint,
  });
  return [
    line("borders-edge", ["all", country, onLand], { "line-color": "rgba(0,0,0,.5)", "line-width": wide(1.8) }),
    line("borders", ["all", country, onLand, ["!", disputed]], { "line-color": "rgba(255,255,255,.92)", "line-width": wide(0) }),
    line("borders-disputed", ["all", country, onLand, disputed], { "line-color": "rgba(255,255,255,.92)", "line-width": wide(0), "line-dasharray": [3, 2.5] }, "butt"),
  ];
}

/** The borders as a layer for the flat (Leaflet) map; null where the browser can't draw it (no WebGL). `credit` is
 *  told whose data it is, as the data itself says, once that has come. */
export function bordersLayer(map: L.Map, credit: (by: string) => void): L.Layer | null {
  try {
    const c = document.createElement("canvas");
    if (!c.getContext("webgl2") && !c.getContext("webgl")) return null;
  } catch { return null; }
  // Right over the pictures: under the transport lines, the place markers and everything of the trip's.
  if (!map.getPane("borders")) { const pane = map.createPane("borders"); pane.style.zIndex = "250"; pane.style.pointerEvents = "none"; }
  // (Its credit is put on the map by the satellite map, for as long as the borders are wanted: not by this layer.)
  const layer = maplibreGL({
    style: { version: 8, sources: { borders: borderSource() }, layers: borderLayers("borders") },
    pane: "borders", interactive: false, fadeDuration: 0, attributionControl: false,
  } as never) as unknown as L.Layer & { getMaplibreMap(): GlMap };
  layer.on("add", () => {
    const gl = layer.getMaplibreMap();
    // (A tile that doesn't come: the map without its borders there.)
    gl.on("error", () => { /* quiet */ });
    gl.once("load", () => { const by = (gl.getSource("borders") as { attribution?: string } | undefined)?.attribution?.trim(); if (by) credit(by); });
  });
  return layer;
}
