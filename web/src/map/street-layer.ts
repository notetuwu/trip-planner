// The plain street map for the small maps (a planned route, the trips' pictures, a chat's changes, placing photos):
// OpenStreetMap's pictures, or, while the downloaded street map is used (Settings → Map data, map-data.ts), the same map
// drawn from that, as the big map draws it. The renderer for that is large: loaded only then.
import * as L from "leaflet";
import { loadMapData, localStreets, onMapDataChange } from "./map-data";

const OSM = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const OSM_CREDIT = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';

/** The street map as a layer. `drawn`: the downloaded one may be drawn here (a page with many small maps says no past
 *  a few: each drawn one is a graphics context of its own, and a browser allows only so many). */
export async function streetLayer(o: { maxZoom?: number; credit?: string; drawn?: boolean } = {}): Promise<L.Layer> {
  await loadMapData();
  if (localStreets() && o.drawn !== false) {
    try {
      const m = await import("./english-map");
      if (!m.englishUnavailable()) return await m.englishLayer(undefined, false, false);
    } catch { /* OpenStreetMap's pictures, below */ }
  }
  return L.tileLayer(OSM, { maxNativeZoom: 19, maxZoom: o.maxZoom ?? 19, attribution: o.credit ?? OSM_CREDIT });
}

/** Puts the street map on a small map, and puts it on anew when what's used changes. */
export function addStreetLayer(map: L.Map, o: Parameters<typeof streetLayer>[0] = {}) {
  let layer: L.Layer | null = null, n = 0, gone = false;
  const put = () => {
    const mine = ++n;
    void streetLayer(o).then((next) => {
      // (The map was closed, or asked again meanwhile.)
      if (mine !== n || gone) return;
      layer?.remove();
      layer = next.addTo(map);
      (layer as L.GridLayer).bringToBack?.();
    });
  };
  put();
  const stop = onMapDataChange(put);
  map.on("unload", () => { stop(); gone = true; });
}
