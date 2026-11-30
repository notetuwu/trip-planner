// Redraws everything on the map from the current trip.
import * as L from "leaflet";
import type { LatLng } from "../../../shared/types";
import { $, esc } from "../core/dom";
import { session, state } from "../core/state";
import { byTitleMap } from "../geo/item-loc";
import { placeLoc } from "../geo/locate";
import { renderDayChips, showSavedPlace } from "./days";
import { drawDays } from "./draw-days";
import { drawStays } from "./draw-stays";
import { cssVar, itemMarkers, layers, map, placeMarkers, popupIsOpen, popupOpened, whenPopupCloses } from "./map";
import { dayLegs, requestRoutes } from "./routes";

/** Saved places as small dots, must-sees highlighted. Places already in the itinerary are drawn as its stops. */
function drawPlaces(fitToPlaces: boolean, bounds: LatLng[]) {
  const it = state.itinerary;
  const scheduled = new Set(it ? it.days.flatMap((d) => d.items.map((x) => x.place)) : []);
  for (const p of session.places) {
    const loc = placeLoc(p); if (!loc) continue;
    if (it && scheduled.has(p.title)) continue;
    const mark = state.marks[p.title];
    const color = mark === "must" ? cssVar("--ok") : mark === "skip" ? cssVar("--skip") : cssVar("--muted");
    const m = L.circleMarker([loc.lat, loc.lng], {
      radius: mark === "must" ? 7 : 5, color: "#fff", weight: 1.5, fillColor: color,
      fillOpacity: mark === "skip" ? .35 : .9, opacity: mark === "skip" ? .4 : 1,
      // (A click is the place's, not the map's: no panel about whatever lies under it.)
      bubblingMouseEvents: false,
    }).bindTooltip(esc(p.title), { direction: "top", offset: [0, -6] })
      .on("click", () => showSavedPlace(p.title, { go: false }))
      .addTo(layers.places);
    // (Pointed at: a little bigger.)
    const r = mark === "must" ? 7 : 5;
    m.on("mouseover", () => { m.setRadius(r + 2.5); m.bringToFront(); }).on("mouseout", () => m.setRadius(r));
    placeMarkers.set(p.title, m);
    if (fitToPlaces) bounds.push([loc.lat, loc.lng]);
  }
}

const QUIET = "trip-planner-quiet-map";
/** The quiet map (Layers): the map's roads and place markers stepped back, so the trip's lines are what shows. Off
 *  unless switched on. */
export const quietMapOn = () => localStorage.getItem(QUIET) === "1";
export function setQuietMap(on: boolean) { localStorage.setItem(QUIET, on ? "1" : "0"); map?.getContainer().classList.toggle("quiet", on); }

let waiting: { fit: boolean } | null = null;
// When they last clicked or pressed a key outside a popup: a redraw right after that is something they asked for (another
// day picked, a layer switched), and doesn't wait for the popup they left open.
let lastInput = 0;
for (const ev of ["pointerdown", "keydown"]) document.addEventListener(ev, (e) => { if (!(e.target as Element | null)?.closest?.(".leaflet-popup")) lastInput = Date.now(); }, { capture: true, passive: true });

export function drawMap({ fit = false } = {}) {
  if (!map) return;
  // Redrawing makes every marker anew, which would close the popup someone is reading (and new lookups or routes come
  // in all the time while a big trip loads): wait until it's closed. Actions in a popup close it first; what they do
  // elsewhere on the page (picking a day, switching a layer) closes it and is drawn at once.
  // (Not the click that opened the popup itself: that one came before it.)
  if (popupIsOpen() && Date.now() - lastInput < 1000 && lastInput > popupOpened()) map.closePopup();
  if (popupIsOpen()) {
    if (!waiting) whenPopupCloses(() => { const w = waiting; waiting = null; if (w) drawMap(w); });
    waiting = { fit: fit || !!waiting?.fit };
    return;
  }
  for (const layer of Object.values(layers)) layer.clearLayers();
  placeMarkers.clear(); itemMarkers.clear();
  const it = state.itinerary, byTitle = byTitleMap();
  const bounds: LatLng[] = [];

  const stayPts = drawStays();
  if (session.selectedDay == null) bounds.push(...stayPts);
  if ($<HTMLInputElement>("#showPlaces").checked) drawPlaces(!it && session.selectedDay == null && stayPts.length === 0, bounds);
  map.getContainer().classList.toggle("quiet", quietMapOn());
  if (it) {
    bounds.push(...drawDays(it.days, byTitle));
    requestRoutes(it.days.flatMap((d) => dayLegs(d, byTitle)));
  }

  if ((fit || !session.userMoved) && bounds.length) {
    if (fit) session.userMoved = false;
    // A hidden map (a phone's other tab, a hidden column) has no size to fit into: it's fitted when it shows.
    if (!map.getContainer().clientWidth) { fitLater = true; renderDayChips(); return; }
    fitLater = false;
    // Extra top padding keeps pins out from under the search box.
    map.flyToBounds(L.latLngBounds(bounds), { maxZoom: 14, duration: .6, paddingTopLeft: [30, 70], paddingBottomRight: [30, 30] });
  }
  renderDayChips();
}

let fitLater = false;
/** The map has come into view: fitted to the trip if that was missed while it was hidden. */
export function mapShown() {
  if (!map?.getContainer().clientWidth) return;
  map.invalidateSize();
  if (fitLater) drawMap({ fit: !session.userMoved });
}
