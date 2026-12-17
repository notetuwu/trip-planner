// The Leaflet map: tiles, layers, and the click-to-add behaviour.
import * as L from "leaflet";
import { linesSettingChanged } from "./transit-lines";
import { gridSettingChanged } from "./lines-grid";
import { onAppPrefs, prefs } from "../core/prefs";
import { $, toast } from "../core/dom";
import { session } from "../core/state";
import { blankChosen, blankOn, englishOn, onBlankChange, onEnglishChange, onPoisChange, poisOn, setBlankOn, setEnglishOn } from "./poi-setting";
import { openPlacePanel } from "./add";
import { drawMap } from "./draw";
import { initTransitLines } from "./transit-lines";
import { initLayerPicker } from "./layer-picker";
import { initLinesDownload, resyncLines } from "./lines-download";
import { initLinesGrid } from "./lines-grid";
import { initPhotos } from "./photos";
import { openPhotosView } from "../itinerary/photos-view";
import { closeMapSearch } from "./search";
import { loadMapData, localStreets, onMapDataChange } from "./map-data";
import { initMapDataCard } from "./map-data-card";

export let map: L.Map | null = null;
export const layers = {
  places: L.layerGroup(), stays: L.layerGroup(), routes: L.layerGroup(), items: L.layerGroup(),
};
/** Saved-place dots by title, and itinerary pins by "day-item". */
export const placeMarkers = new Map<string, L.CircleMarker>();
/** A popup is open on the map (a redraw would close it: markers are drawn anew). */
let popupOpen = false;
export const popupIsOpen = () => popupOpen;
let popupOpenedAt = 0;
/** When the popup that is open was opened (the click that opened it came before). */
export const popupOpened = () => popupOpenedAt;
const afterPopup: (() => void)[] = [];
/** Runs `fn` once the open popup closes (right away if none is open). */
export function whenPopupCloses(fn: () => void) { if (popupOpen) afterPopup.push(fn); else fn(); }
export const itemMarkers = new Map<string, L.Marker>();

/** Which map shows: the flat map or satellite pictures, as last picked in this browser (not kept in the trip). The
 *  flat map is OpenStreetMap's own pictures, labelled in the local language and script; with English names, or blank
 *  (both switches in the Layers panel, poi-setting.ts), it's drawn here from OpenFreeMap's data (loaded only then). */
export type MapKind = "flat" | "satellite";
const KIND_KEY = "trip-planner-map-kind";
/** (Where the choice was kept when the names were part of it: "local", "english" or "satellite".) */
const OLD_KEY = "trip-planner-map-labels";
let base: L.Layer | null = null, wanted: MapKind = "flat", shown = "", asked = "";
/** The flat map's 3D option (satellite-3d.ts; the satellite map brings its own): its button, and whether the 3D view
 *  covers the flat map just now (then the flat one isn't drawn underneath for nothing). */
let flat3d: { remove(): void } | null = null, covered = false;
const cover = (flatShown: boolean) => {
  covered = !flatShown;
  if (!map || !base || wanted !== "flat") return;
  if (covered) base.remove(); else base.addTo(map);
};
/** The map's own places made clickable (poi-layer.ts): loaded once the map is close enough to show any. */
let pois: typeof import("./poi-layer") | null = null, poisAsked = false;
function wantPois() {
  if (!map || poisAsked || !poisOn() || map.getZoom() < 3) return;
  poisAsked = true;
  import("./poi-layer").then((m) => { if (map) { m.addPoiLayer(map, wanted === "satellite", englishOn()); m.setPoisShown(poisOn()); pois = m; } }).catch(() => { /* no WebGL: clicks work as before */ });
}
// (Switched on or off in the Layers panel.)
onPoisChange(() => { if (pois) pois.setPoisShown(poisOn()); else wantPois(); });

/** Picks the map and remembers the choice in this browser (not in the trip). */
function chooseKind(kind: MapKind) {
  localStorage.setItem(KIND_KEY, kind);
  setBase(kind);
}

/** Puts the map picked under everything else: again when its switches change (Blank, English names). */
async function setBase(kind: MapKind = wanted) {
  if (!map) return;
  wanted = kind;
  // (Whether the downloaded street map is used: asked once, before the first map is drawn.)
  await loadMapData();
  const blank = blankOn(), english = englishOn(), local = localStreets();
  // (The satellite pictures take their names off and put them on themselves: not loaded anew for that.)
  const want = kind === "satellite" ? `satellite/${prefs.app.satPhotos}` : `flat/${blank}/${english}/${local}`;
  // (Shown already, or on its way.)
  if (want === shown || want === asked) { pois?.showPois(kind === "satellite", english); return; }
  asked = want;
  const still = () => wanted === kind && blankOn() === blank && englishOn() === english && localStreets() === local;
  /** The map drawn here can't be shown: without what needed it (Blank first, then the English names). */
  const without = (why: string) => {
    // (Blank is how the map starts: not chosen, so nothing to explain.)
    if (blank && !blankChosen()) return setBlankOn(false);
    toast(why);
    // (The downloaded street map gave up: drawn again from the public one, with the same switches.)
    if (local && !localStreets()) return;
    if (blank) setBlankOn(false); else if (english) setEnglishOn(false);
  };
  let next: L.Layer;
  try {
    next = kind === "satellite" ? (await import("./satellite")).satelliteLayer(map)
    // (The downloaded street map: drawn here too, as OpenStreetMap's own map looks, in place of its pictures.)
    : english || blank || (local && !(await import("./english-map")).englishUnavailable()) ? await (await import("./english-map")).englishLayer((why) => { if (still() || (local && !localStreets())) without(why); }, blank, english)
    // As deep as the map drawn here: OSM's tiles end at 19, further in they're enlarged.
    : L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxNativeZoom: 19, maxZoom: 22, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    });
  } catch (e) {
    if (asked === want) asked = "";
    if (still() && kind === "flat") without((e as Error).message); else toast((e as Error).message);
    return;
  }
  if (asked === want) asked = "";
  if (!still()) return; // picked something else while loading
  if (kind === "satellite") { flat3d?.remove(); flat3d = null; covered = false; }
  base?.remove();
  base = next;
  if (!covered) base.addTo(map);
  shown = want;
  if (kind === "flat" && !flat3d) {
    import("./satellite-3d").then((m) => { if (map && wanted === "flat" && !flat3d) flat3d = m.attach3d(map, "flat", () => { /* no line about the pictures */ }, cover); })
      .catch(() => { /* no WebGL here: the flat map only */ });
  }
  // (Photos from above keep their colours in the dark theme: see map.css.)
  map.getContainer().classList.toggle("satellite", kind === "satellite");
  pois?.showPois(kind === "satellite", english);
}

export function initMap() {
  // (Its closest and furthest zoom said here: left to its layers, the map zooms itself in to 14 the moment the satellite
  // map's close-up pictures, which start there, are the only layer on it that says.)
  map = L.map("map", { zoomControl: false, worldCopyJump: true, minZoom: 0, maxZoom: 22 }).setView([30, 10], 2);
  // The stops of the plan's rides (where to get on, with the line): over the lines and photos, under the day's pins.
  map.createPane("rideStops").style.zIndex = "430";
  // The day's numbered pins: over the rides' stops, under the photos (a photo isn't hidden behind the pin of the place
  // it was taken at). The one whose stop is pointed at in the itinerary comes in front of the photos (days.ts).
  map.createPane("stopPins").style.zIndex = "435";
  map.createPane("hotPin").style.zIndex = "445";
  // The map as last picked in this browser (the flat one to begin with), its names as last picked, else as set in
  // Settings; picking them in Settings applies at once.
  // (The names were part of that choice once: "local", "english" or "satellite" in one. Taken apart here.)
  const old = localStorage.getItem(OLD_KEY);
  if (old) {
    localStorage.removeItem(OLD_KEY);
    if (old === "satellite") localStorage.setItem(KIND_KEY, "satellite");
    else if (old === "english" || old === "local") setEnglishOn(old === "english");
  }
  setBase(localStorage.getItem(KIND_KEY) === "satellite" ? "satellite" : "flat");
  onBlankChange(() => setBase());
  onEnglishChange(() => setBase());
  // Settings → Map data switched the street map on or off, or it can't be read: drawn anew from what's used now.
  onMapDataChange(() => setBase());
  // Map data downloading (an area of the height map, the street map…): a card on the map with its progress.
  initMapDataCard();
  let setting = prefs.app.mapNames;
  onAppPrefs(() => { if (prefs.app.mapNames !== setting) setEnglishOn((setting = prefs.app.mapNames) === "english"); });
  // Which satellite pictures to show close up (Settings → Map): drawn anew when that changes.
  onAppPrefs(() => setBase());
  // Keep auto-fitting to new pins until the user moves the map themselves.
  for (const ev of ["pointerdown", "wheel"]) $("#map").addEventListener(ev, () => { session.userMoved = true; }, { passive: true });
  for (const layer of Object.values(layers)) layer.addTo(map);
  // Clicking empty map adds that spot; a click that merely closes an open popup doesn't.
  let popupClosedAt = 0;
  map.on("popupopen", () => { popupOpen = true; popupOpenedAt = Date.now(); });
  map.on("popupclose", () => {
    popupClosedAt = Date.now(); popupOpen = false;
    // Redraws that waited for the popup (see drawMap) happen now.
    for (const fn of afterPopup.splice(0)) setTimeout(fn);
  });
  map.on("click", (e) => {
    if (closeMapSearch()) return;
    if (picking) { const done = picking; endPick(); done(e.latlng); return; }
    if (Date.now() - popupClosedAt <= 300) return;
    // A place's own icon on the map: that very place. Anywhere else: whatever is at the spot.
    // (The 3D satellite view says which place itself: its picture isn't the flat map's.)
    const poi = (e as { poi?: import("./poi-layer").MapPoi }).poi || pois?.poiAt(e.containerPoint);
    if (poi) openPlacePanel(L.latLng(poi.lat, poi.lng), { name: poi.name, wide: poi.town, area: poi.town ? poi.kind : "", hit: { lat: poi.lat, lng: poi.lng, name: poi.name, label: poi.name, country: "", cc: "", kind: poi.kind } });
    else openPlacePanel(e.latlng);
  });
  map.on("zoomend", wantPois);
  map.whenReady(wantPois);
  L.DomEvent.disableClickPropagation($("#mapSearch"));
  L.DomEvent.disableScrollPropagation($("#mapSearch"));
  // Places and routes start as set in Settings → General (the boxes change them until the next start).
  $<HTMLInputElement>("#showPlaces").checked = prefs.app.showPlaces;
  $<HTMLInputElement>("#showRoutes").checked = prefs.app.showRoutes;
  $<HTMLInputElement>("#showPlaces").onchange = () => drawMap();
  $<HTMLInputElement>("#showRoutes").onchange = () => drawMap();
  initTransitLines(map);
  initLinesGrid(map);
  initPhotos(map);
  $("#photosBtn").onclick = () => openPhotosView();
  // The Layers button (bottom left): which map, what's on it, and the transport lines.
  initLayerPicker(map, { get: () => wanted, set: chooseKind });
  // The trip's areas' lines, downloaded ahead in the background (Settings → General → Map); asked again when that changes.
  initLinesDownload(map);
  onAppPrefs(() => { resyncLines(); linesSettingChanged(); gridSettingChanged(); });
}

/** Waiting for a click on the map that picks a spot (for a booking, say) instead of adding one. */
let picking: ((at: L.LatLng) => void) | null = null;
function endPick() {
  picking = null;
  document.getElementById("mapPick")?.remove();
  map?.getContainer().classList.remove("picking");
}

/** Stops waiting for a click on the map (the panel that asked for it closed); with `only`, just when that's what it's
 *  waiting for (not a newer ask). */
export const stopPicking = (only?: (at: L.LatLng) => void) => { if (!only || picking === only) endPick(); };

/** Asks for a spot on the map: the next click there is handed to `done` (Esc or Cancel gives up). The map scrolls into
 *  view first (on a phone it's above the sidebar), unless `scroll` is false (it's offered next to a search). */
export function pickOnMap(what: string, done: (at: L.LatLng) => void, { scroll = true } = {}) {
  if (!map) return;
  endPick();
  picking = done;
  map.closePopup();
  map.getContainer().classList.add("picking");
  const bar = document.createElement("div");
  bar.id = "mapPick";
  bar.className = "map-pick";
  bar.innerHTML = `<span>Click the spot on the map for <b></b></span><button type="button" class="btn">Cancel</button>`;
  bar.querySelector("b")!.textContent = what;
  bar.querySelector("button")!.onclick = endPick;
  $(".map-wrap").append(bar);
  L.DomEvent.disableClickPropagation(bar);
  if (scroll) $(".map-wrap").scrollIntoView({ block: "nearest", behavior: "smooth" });
  const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { endPick(); document.removeEventListener("keydown", esc); } };
  document.addEventListener("keydown", esc);
}

/** A CSS variable's current value (colours follow light/dark mode). */
export function cssVar(name: string) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
