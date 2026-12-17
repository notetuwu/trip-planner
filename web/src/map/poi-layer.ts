// The places on the map itself, as round markers that can be clicked, as in a maps app: a click on a restaurant's or a
// station's marker opens that very place, instead of guessing from the spot what was meant. The normal map and the
// satellite pictures are images, which can't tell what's drawn where; so the places come from OpenFreeMap's map data
// (the English map's), drawn by MapLibre in a layer of its own over whichever map shows: a coloured disc with an icon
// for the kind of place, colour-coded (food orange, sights teal, things to do purple, nature green, shops blue; over the
// normal map it lies on that map's own small icon). The further in, the finer: from far out the big peaks, then the
// important places, then all of them; never one over another. The towns and villages are named too (a name, no marker). Each with its name beside it, in its colour; over the satellite pictures, which
// name nothing, the names are written under them. Only what's drawn can be clicked.
// Countries and states are named from zoom 3, towns as the map gets closer. Loaded only once the map is that close, since the renderer is large; without WebGL, or when the data
// can't be reached, clicks simply work as before.
import "maplibre-gl/dist/maplibre-gl.css";
import { maplibreGL } from "@maplibre/maplibre-gl-leaflet";
import * as L from "leaflet";
import type { Map as GlMap } from "maplibre-gl";
import { type IconName, icon } from "../core/icons";
import { glyphsUrl, onMapDataChange, placesSource } from "./map-data";

export interface MapPoi {
  name: string; lat: number; lng: number; kind: string;
  /** A town or a village (its name on the map), not a single place in it. */
  town?: boolean;
  /** Which marker on the map it is (for making it bigger while pointed at): the map data's layer, the feature's id
   *  there, its name as written there, and all the map data says of it. */
  from?: string; fid?: string | number; raw?: string; props?: Record<string, unknown>;
}

const FROM = 3;
const named = ["has", "name"];
/** The kinds of marker, colour-coded: its colour and icon, and the classes of place (OpenMapTiles') that get it. */
// (The colours follow what maps apps have made familiar: food orange, places to stay pink, sights teal, things to see
// and do purple, nature green, shops and transport blue, health red. Near those, not anybody's exact ones.)
const KINDS: [string, string, IconName, string[]][] = [
  ["food", "#f08a24", "utensils", ["restaurant", "fast_food", "food_court", "bar", "beer", "pub", "biergarten", "bakery", "butcher", "alcohol_shop"]],
  ["cafe", "#f08a24", "coffee", ["cafe", "ice_cream"]],
  ["stay", "#e85b9c", "bed", ["lodging", "hotel", "hostel", "campsite"]],
  ["sight", "#17a3b3", "landmark", ["museum", "castle", "monument", "art_gallery", "town_hall", "place_of_worship", "library"]],
  ["fun", "#9a5fe0", "ticket", ["attraction", "theatre", "cinema", "zoo", "aquarium", "stadium"]],
  ["view", "#9a5fe0", "camera", []],
  ["peak", "#3fa35c", "mountain", []],
  ["nature", "#3fa35c", "tree", ["park", "garden", "playground", "golf", "swimming", "pitch", "cemetery"]],
  ["shop", "#4a8fe8", "shoppingBag", ["shop", "grocery", "clothing_store", "mall"]],
  ["rail", "#5b74c9", "train", ["railway", "aerialway", "ferry_terminal", "airport"]],
  ["bus", "#5b74c9", "bus", ["bus"]],
  ["parking", "#3d7fd9", "parking", ["parking"]],
  ["health", "#e5534b", "pill", ["pharmacy", "hospital", "doctors", "dentist", "veterinary"]],
  ["money", "#7389a8", "coins", ["bank", "atm"]],
  ["other", "#7d8792", "dot", []],
];
/** How important a place is: OpenMapTiles' rank (1 is the most important of its stretch of map), with a head start for
 *  what a traveller looks for first: a castle above all (in a crowded old town the data ranks it far down), a museum,
 *  a sight before the cafés and shops around it; then stations, churches, parks and places to stay. The lower, the
 *  more important. */
const importance = ["-", ["get", "rank"], ["match", ["get", "class"],
  ["castle"], 80, ["museum", "zoo", "aquarium"], 40, ["attraction", "monument", "stadium", "theatre"], 25,
  ["railway", "aerialway", "airport", "ferry_terminal", "town_hall", "place_of_worship", "art_gallery", "park", "lodging"], 8,
  0]];
const rank = (from: number, to: number) => ["all", named, [">", importance, from], ["<=", importance, to]];
/** A place of one of the kinds with a marker of their own. The rest, a grey dot each, only show right up close. Public
 *  transport's stops have steps of their own (below). */
const busStop = ["==", ["get", "class"], "bus"];
/** Where a train, metro, tram, cable car or ferry stops. */
const railStop = ["in", ["get", "class"], ["literal", ["railway", "aerialway", "ferry_terminal"]]];
/** Where a car is left. Most have no name: the marker alone then (a click still opens it, as "Parking"). */
const carPark = ["==", ["get", "class"], "parking"];
const known = ["any", ["in", ["get", "class"], ["literal", KINDS.flatMap((k) => k[3]).filter((c) => c !== "bus" && c !== "parking")]], ["==", ["get", "subclass"], "viewpoint"]];
/** What's drawn from which zoom: the further in, the finer. The peaks from far out (the map data has them there), then
 *  the places, the important ones first. In this order the least important come first: where two would lie over each
 *  other, MapLibre keeps the one of the later layer, so the castle wins over the kiosk beside it. */
const TIERS: { id: string; from: string; minzoom: number; maxzoom?: number; filter: unknown }[] = [
  // (MapLibre's zoom: one less than the map's own, so the peaks start at the map's 9 and everything is there at its 18.)
  // Car parks last of all (a city has one on every block): only where nothing else wants the room, only from close
  // (the map's 17), and well apart from each other.
  { id: "parking", from: "poi", minzoom: 16, filter: carPark },
  { id: "e", from: "poi", minzoom: 17, filter: ["all", named, ["!", known], ["!", busStop], ["!", carPark]] },
  { id: "d", from: "poi", minzoom: 16, filter: ["all", rank(20, 9999), known, ["!", railStop]] },
  { id: "c", from: "poi", minzoom: 15, filter: ["all", rank(6, 20), known, ["!", railStop]] },
  // (The peaks under the important places: a hill in town has few rivals among peaks, and would push the castle on it out.)
  { id: "peak-c", from: "mountain_peak", minzoom: 11.5, filter: rank(3, 999) },
  { id: "peak-b", from: "mountain_peak", minzoom: 10, filter: rank(1, 3) },
  { id: "peak-a", from: "mountain_peak", minzoom: 8, filter: rank(-999, 1) },
  { id: "b", from: "poi", minzoom: 13.5, filter: ["all", rank(2, 6), known] },
  // Public transport's stops: how a traveller gets around, so before the cafés and shops around them; only the most
  // important places win over one. Bus stops once the streets can be told apart (the map's 16, where the map under
  // them names its stops); every station and tram stop a step before (the big stations are among the important places,
  // and show earlier still), and over a bus stop beside it.
  { id: "bus", from: "poi", minzoom: 15, filter: ["all", named, busStop] },
  { id: "stop", from: "poi", minzoom: 14, filter: ["all", named, railStop, [">", importance, 6]] },
  { id: "a", from: "poi", minzoom: 12, filter: ["all", rank(-999, 2), known] },
  // The towns and villages by name (no marker: the name is the thing), before everything else.
  { id: "town-c", from: "place", minzoom: 12, filter: ["all", named, ["in", ["get", "class"], ["literal", ["hamlet", "suburb", "quarter", "neighbourhood", "isolated_dwelling"]]]] },
  { id: "town-b", from: "place", minzoom: 10, filter: ["all", named, ["==", ["get", "class"], "village"]] },
  { id: "town-a", from: "place", minzoom: 8, filter: ["all", named, ["==", ["get", "class"], "town"]] },
  { id: "city", from: "place", minzoom: 4.5, filter: ["all", named, ["==", ["get", "class"], "city"]] },
  // From far out, the states and the countries, until the map is close enough for their towns.
  { id: "state", from: "place", minzoom: 3.5, maxzoom: 8, filter: ["all", named, ["in", ["get", "class"], ["literal", ["state", "province"]]]] },
  { id: "country", from: "place", minzoom: FROM - 1, maxzoom: 7, filter: ["all", named, ["==", ["get", "class"], "country"]] },
];
/** How big a town's name is written, by what it is. */
const TOWN_SIZE: Record<string, number> = { country: 16, state: 11.5, city: 14.5, "town-a": 13.5, "town-b": 12.5, "town-c": 11.5 };

const image = (kind: string) => `place-${kind}`;
/** The map data's layers whose markers are marked while pointed at. */
const HOT = ["poi", "mountain_peak"];
/** The colour of the name of the place pointed at: a link's, as in a maps app; lighter over a dark map. */
const LINK = (dark: boolean) => (dark ? "#8ab4f8" : "#1a73e8");
/** A marker's name's colour: its own (`base`), or the link colour while pointed at (see hotPoi). */
const nameColour = (base: unknown, dark: boolean) => ["case", ["boolean", ["feature-state", "hot"], false], LINK(dark), base];
/** The marker pointed at on each map that draws them. */
const hotOn = new WeakMap<GlMap, { from: string; id: string | number }>();
/** Marks the place pointed at on a map that draws the markers (null: none): its name in the link colour, as a maps
 *  app does, the marker itself as it was (made bigger, it had to be drawn a second time over itself, which stuttered
 *  and showed both for an instant). One the map data gives no id (rare) can't be marked. */
export function hotPoi(gl: GlMap, poi: MapPoi | null) {
  const was = hotOn.get(gl);
  if (was) { try { gl.removeFeatureState({ source: "places", sourceLayer: was.from, id: was.id }, "hot"); } catch { /* its tile is gone */ } hotOn.delete(gl); }
  if (!poi?.from || !HOT.includes(poi.from) || poi.fid == null) return;
  try { gl.setFeatureState({ source: "places", sourceLayer: poi.from, id: poi.fid }, { hot: true }); hotOn.set(gl, { from: poi.from, id: poi.fid }); } catch { /* the map is being drawn anew */ }
}
/** Which marker a place gets: a viewpoint its own, else by its class. */
const markerOf = ["case", ["in", ["get", "subclass"], ["literal", ["viewpoint", "picnic_site"]]], image("view"),
  ["match", ["get", "class"], ...KINDS.filter((k) => k[3].length).flatMap(([kind, , , classes]) => [classes, image(kind)]), image("other")]];

/** Its name's colour: the marker's own. */
const colourOf = ["case", ["in", ["get", "subclass"], ["literal", ["viewpoint", "picnic_site"]]], KINDS.find((k) => k[0] === "view")![1],
  ["match", ["get", "class"], ...KINDS.filter((k) => k[3].length).flatMap(([, colour, , classes]) => [classes, colour]), KINDS.at(-1)![1]]];
const PEAK = KINDS.find((k) => k[0] === "peak")![1];
/** What a marker is called: its name as written there (in Latin letters where it has that), or, with the English names
 *  picked for the map, its English name where it has one ("Cologne", "Old Town Hall"). */
export const poiNameField = (english: boolean) => ["coalesce", ...(english ? [["get", "name:en"], ["get", "name_en"]] : []), ["get", "name:latin"], ["get", "name"]];
let englishNow = false;
/** What a name is outlined with, so it reads on the map under it: dark over satellite pictures and the dark map, else white. */
const halo = (dark: boolean) => (dark ? "rgba(0,0,0,.88)" : "rgba(255,255,255,.95)");
/** A town's name: white on the dark, nearly black on the light. */
const townColour = (dark: boolean) => (dark ? "#ffffff" : "#1f2328");

function style(dark: boolean) {
  return {
    // (The places from the downloaded street map when that's used, else OpenFreeMap's: map-data.ts.)
    version: 8, glyphs: glyphsUrl(),
    sources: { places: placesSource() },
    layers: [...TIERS.map(({ id, from, minzoom, maxzoom, filter }) => (from === "place" ? {
      id: `places-${id}`, type: "symbol", source: "places", "source-layer": from, minzoom, ...(maxzoom ? { maxzoom } : {}), filter,
      layout: {
        "text-field": poiNameField(englishNow), "text-font": [id === "town-c" || id === "state" ? "Noto Sans Regular" : "Noto Sans Bold"], "text-size": TOWN_SIZE[id], "text-max-width": 8, "text-padding": 6, "symbol-sort-key": ["get", "rank"],
        ...(id === "state" ? { "text-transform": "uppercase", "text-letter-spacing": 0.12 } : {}),
      },
      paint: { "text-color": townColour(dark), "text-halo-color": halo(dark), "text-halo-width": 1.8 },
    } : {
      id: `places-${id}`, type: "symbol", source: "places", "source-layer": from, minzoom, filter,
      // A marker with its name to its left, in the marker's colour (always there: a name hopping from side to side
      // reads as a jumble). One that has no room for its name isn't drawn: that's what keeps the map from filling up
      // with markers.
      layout: {
        "icon-image": from === "mountain_peak" ? image("peak") : markerOf, "symbol-sort-key": importance, "icon-padding": id === "parking" ? 26 : 6,
        "text-field": poiNameField(englishNow), "text-font": ["Noto Sans Bold"], "text-size": 11.5, "text-max-width": 8, "text-padding": 6,
        // ("right": the name's right end at the marker.)
        "text-variable-anchor": ["right"], "text-radial-offset": 1.05, "text-justify": "right",
      },
      paint: { "text-color": nameColour(from === "mountain_peak" ? PEAK : colourOf, dark), "text-halo-color": halo(dark), "text-halo-width": 1.6 },
    }))],
  };
}

/** A marker's picture, drawn from the app's icons: a disc in the kind's colour, white-edged, the icon white on it. */
function markerSvg(colour: string, name: IconName, size: number) {
  const inner = icon(name).replace(/^<svg[^>]*>|<\/svg>$/g, "");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 22 22"><circle cx="11" cy="11" r="9.6" fill="${colour}" stroke="#fff" stroke-width="1.4"/>`
    + `<g transform="translate(5.2 5.2) scale(.483)" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">${inner}</g></svg>`;
}
/** The markers' pictures, added to a map that draws them. */
function addMarkers(gl: GlMap) {
  for (const [kind, colour, name] of KINDS) {
    const svg = markerSvg(colour, name, 44);
    const img = new Image(44, 44);
    img.onload = () => { try { if (!gl.hasImage(image(kind))) gl.addImage(image(kind), img, { pixelRatio: 2 }); } catch { /* the map is gone */ } };
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  }
}

let layer: (L.Layer & { getMaplibreMap(): GlMap }) | null = null, host: L.Map | null = null, satNow = false, shown = true, paused = false;
/** Taken off the map while the map in 3D covers it (which draws the markers itself): left on, it would go on loading
 *  and drawing its own picture of them underneath at every move, for nothing. */
export function pausePois(on: boolean) {
  if (paused === on) return;
  paused = on;
  if (!layer || !host) return;
  if (on) layer.remove(); else layer.addTo(host);
}
/** The map under the names is dark: satellite pictures, or the normal map in the dark theme. */
const darkUnder = () => satNow || document.documentElement.dataset.theme === "dark";

/** Adds the layer to the map (once). `satellite`: over satellite pictures. */
export function addPoiLayer(map: L.Map, satellite: boolean, english = false) {
  if (layer) return;
  // Over the map and the transport lines, under the trip's own lines (the way is never hidden behind a station's
  // marker), the photos, the rides' stops and the numbered pins; the pointer goes through to the map.
  if (!map.getPane("places")) { const pane = map.createPane("places"); pane.style.zIndex = "395"; pane.style.pointerEvents = "none"; }
  satNow = satellite; englishNow = english;
  // (No margin around the view: the layer's picture is then exactly the map's, point for point.)
  layer = maplibreGL({ style: style(darkUnder()), pane: "places", padding: 0, interactive: false, fadeDuration: 0 } as never) as unknown as L.Layer & { getMaplibreMap(): GlMap };
  host = map;
  // (Each time it's put on the map it draws anew: taken off while the map in 3D covers it, see pausePois.)
  layer.on("add", () => {
    const gl = layer!.getMaplibreMap();
    addMarkers(gl);
    // (A marker's picture asked for before it's ready, a tile or font that doesn't come: nothing to say; it draws later, or
    // the places there just aren't shown.)
    gl.on("styleimagemissing", () => { /* added as soon as it's drawn */ });
    gl.on("error", () => { /* quiet */ });
    // (As the map under it and the names are now, not as when the layer was first made.)
    gl.once("load", () => { poiPaint(gl, darkUnder()); for (const id of TIERS.map((t) => t.id)) if (gl.getLayer(`places-${id}`)) gl.setLayoutProperty(`places-${id}`, "text-field", poiNameField(englishNow)); });
  });
  if (!paused) layer.addTo(map);
  // Pointed at (the marker or its name): the hand, and its name in the link colour.
  let grown = "";
  const grow = (at: MapPoi | null) => {
    const key = at ? `${at.from}|${at.fid ?? at.raw}` : "", gl = layer?.getMaplibreMap();
    if (key === grown || !gl) return;
    grown = key;
    try { hotPoi(gl, at); } catch { /* the map is being drawn anew */ }
  };
  // (Read once a frame, the latest place the pointer is at: not more often than the map can show it.)
  let pointer: L.Point | null = null, frame = 0;
  map.on("mousemove", (e) => {
    pointer = e.containerPoint;
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      if (!pointer) return;
      const at = poiAt(pointer);
      map.getContainer().classList.toggle("on-place", !!at);
      grow(at);
    });
  });
  map.on("zoomstart movestart mouseout", () => { pointer = null; map.getContainer().classList.remove("on-place"); grow(null); });
  // The theme changed: the names' outlines with it.
  new MutationObserver(restyle).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  // The places' data now comes from elsewhere (Settings → Map data): drawn anew from there.
  onMapDataChange(() => {
    const gl = layer?.getMaplibreMap();
    if (!gl) return;
    // (Whose data it is, said under the map: the layer tells Leaflet only when it's first drawn, so it's swapped here.)
    const credit = (layer as unknown as { getAttribution(): string }).getAttribution() || "";
    gl.once("style.load", () => { addMarkers(gl); poiPaint(gl, darkUnder()); });
    gl.once("idle", () => {
      const now = (layer as unknown as { getAttribution(): string } | null)?.getAttribution() || "";
      host?.attributionControl?.removeAttribution(credit);
      if (now) host?.attributionControl?.addAttribution(now);
    });
    gl.setStyle(style(darkUnder()) as never, { diff: false });
  });
}

/** The names' outlines and the towns' names, for a dark or a light map under them, on a map that draws the markers. */
export function poiPaint(gl: GlMap, dark: boolean) {
  for (const { id, from } of TIERS) {
    if (!gl.getLayer(`places-${id}`)) continue;
    gl.setPaintProperty(`places-${id}`, "text-halo-color", halo(dark));
    gl.setPaintProperty(`places-${id}`, "text-color", from === "place" ? townColour(dark) : nameColour(from === "mountain_peak" ? PEAK : colourOf, dark));
  }
}
function restyle() {
  const gl = layer?.getMaplibreMap();
  if (!gl) return;
  const set = () => poiPaint(gl, darkUnder());
  if (gl.isStyleLoaded()) set(); else gl.once("load", set);
}
/** The map under the markers is satellite pictures, or not; and the names are the English ones, or as written there. */
export function showPois(satellite: boolean, english = false) {
  const renamed = english !== englishNow;
  satNow = satellite; englishNow = english;
  restyle();
  const gl = layer?.getMaplibreMap();
  if (!renamed || !gl) return;
  const set = () => { for (const id of TIERS.map((t) => t.id)) if (gl.getLayer(`places-${id}`)) gl.setLayoutProperty(`places-${id}`, "text-field", poiNameField(englishNow)); };
  if (gl.isStyleLoaded()) set(); else gl.once("load", set);
}

/** The markers are shown, or switched off (Layers → Place markers): then nothing of them can be clicked either. */
export function setPoisShown(on: boolean) {
  shown = on;
  const pane = host?.getPane("places");
  if (pane) pane.style.display = on ? "" : "none";
  if (!on) host?.getContainer().classList.remove("on-place");
}

/** The place whose marker or name is at a point of the map's view; null when there's none. */
export function poiAt(pt: L.Point | undefined): MapPoi | null {
  const gl = layer?.getMaplibreMap();
  if (!gl || !host || !pt || !shown || host.getZoom() < FROM) return null;
  return placeAt(gl, pt);
}

/** The markers' parts, for another map that draws them too (the map in 3D, satellite-3d.ts): where the names' letters
 *  and the places come from, and the layers, written for over a dark map (satellite pictures, the dark theme) or a
 *  light one. `english`: the names in English (the same for a click on one, here and there). */
export function poiParts(english: boolean, dark = true) {
  englishNow = english;
  const s = style(dark);
  return { glyphs: s.glyphs, source: s.sources.places, layers: s.layers };
}
/** The markers' pictures, added to a map that draws them. */
export const addPoiImages = addMarkers;

/** The place whose marker or name is at a point of a map that draws them; null when there's none. */
export function placeAt(gl: GlMap, pt: { x: number; y: number }): MapPoi | null {
  try {
    const layers = TIERS.map(({ id }) => `places-${id}`).filter((id) => gl.getLayer(id));
    if (!layers.length) return null;
    // (A marker, or the name beside it.)
    const found = gl.queryRenderedFeatures([[pt.x - 5, pt.y - 5], [pt.x + 5, pt.y + 5]], { layers });
    let best: MapPoi | null = null, bestD = Infinity;
    for (const f of found) {
      const g = f.geometry, p = f.properties || {};
      if (g.type !== "Point") continue;
      const [lng, lat] = g.coordinates as [number, number], at = gl.project([lng, lat]);
      const d = Math.hypot(at.x - pt.x, at.y - pt.y);
      const name = String((englishNow && (p["name:en"] || p.name_en)) || p["name:latin"] || p.name || (p.class === "parking" ? "Parking" : "")).trim();
      if (name && d < bestD) { bestD = d; best = { name, lat, lng, kind: String(p.subclass || p.class || (f.sourceLayer === "mountain_peak" ? "peak" : "")), ...(f.sourceLayer === "place" ? { town: true } : {}), from: f.sourceLayer, ...(f.id != null ? { fid: f.id } : {}), raw: String(p.name || ""), props: p }; }
    }
    return best;
  } catch { return null; }
}
