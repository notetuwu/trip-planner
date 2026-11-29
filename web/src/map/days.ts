// The day chips above the map, selecting a day, and linking itinerary stops with their pins.
import { revealInSplit } from "../itinerary/split-tabs";
import { moveTo } from "./move";
import { openPlacePanel } from "./add";
import * as L from "leaflet";
import { legLines, lightLegs } from "./draw-days";
import { stayLines } from "./draw-stays";
import { showPane } from "../core/layout";
import { $, $$, esc, toast } from "../core/dom";
import { dayColor, fmtShort } from "../core/format";
import { session, state } from "../core/state";
import { placeLoc, sameName } from "../geo/locate";
import { drawMap } from "./draw";
import { itemMarkers, map } from "./map";

export function renderDayChips() {
  const it = state.itinerary, sel = session.selectedDay;
  $("#dayChips").innerHTML = !it ? `<span class="hint">Stays and saved places — generate an itinerary to see each day's route.</span>` :
    `<button class="day-chip ${sel == null ? "on" : ""}" data-day="">All days</button>` +
    it.days.map((d, i) => `<button class="day-chip ${sel === i ? "on" : ""}" data-day="${i}" style="--c:${dayColor(i)}" title="${esc(d.title)}"><i></i>${esc(fmtShort(d.date) || `Day ${i + 1}`)}</button>`).join("");
}

/** Shows one day on the map (or all again when it's already selected). */
export function selectDay(i: number | null, { scroll = false, fit = true } = {}) {
  session.selectedDay = session.selectedDay === i ? null : i;
  for (const el of $$(".day")) el.classList.toggle("selected", +el.dataset.i! === session.selectedDay);
  drawMap({ fit });
  const group = session.selectedDay != null ? $(`.day[data-i="${session.selectedDay}"]`)?.closest<HTMLElement>(".stay-group") : null;
  if (group?.classList.contains("folded")) { session.foldedStays.delete(+group.dataset.stayGroup!); group.classList.remove("folded"); }
  if (scroll && session.selectedDay != null) $(`.day[data-i="${session.selectedDay}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  $(".day-chip.on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

/** Scrolls the itinerary to a stop and flashes it. */
export function highlightItem(di: number, xi: number) {
  showPane("output");
  const el = $(`.item[data-k="${di}-${xi}"]`);
  if (!el) return;
  revealInSplit(el);
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.classList.toggle("flash", false); void el.offsetWidth; el.classList.toggle("flash", true);
}

/** Moves the map to a stop and opens its pin (showing its day if another one is selected). */
/** A stop of a ride (clicked in the itinerary): the map goes there, with its name. */
export function goToStop(lat: number, lng: number, name: string) {
  if (!map) return;
  showPane("map");
  session.userMoved = true;
  // (Listened for first: already there, the map says it's done at once.)
  map.once("moveend", () => { if (map) L.popup({ closeButton: false, className: "leg-tip-pop", offset: [0, -4] }).setLatLng([lat, lng]).setContent(esc(name || "Stop")).openOn(map); });
  moveTo(map, [lat, lng], 17);
}

/** The map goes to a stop of the plan and its place panel opens (what's known about the place, pictures, the link into
 *  the maps app: `mapsUrl`, the stop's own). */
export function showOnMap(di: number, xi: number, mapsUrl = "") {
  if (!map) return;
  showPane("map");
  // An open popup holds back redraws (so the day switch below wouldn't draw this stop's pin).
  map.closePopup();
  // Only the selected day's pins are drawn: switch to this stop's day if another is shown.
  if (session.selectedDay != null && session.selectedDay !== di) selectDay(di, { fit: false });
  const m = itemMarkers.get(`${di}-${xi}`);
  if (!m) { toast("This stop has no spot on the map yet: set where it is with the crosshair button"); return; }
  // Stays where it's put: redraws (lookups and routes arriving) don't fit the map back to the whole trip.
  session.userMoved = true;
  // The map is above or below the plan on narrower screens: bring it into view.
  const box = $("#map").getBoundingClientRect();
  if (box.bottom < 60 || box.top > innerHeight - 60) $("#map").scrollIntoView({ behavior: "smooth", block: "center" });
  const stop = state.itinerary?.days[di]?.items[xi];
  openPlacePanel(m.getLatLng(), { name: (stop?.place || "Stop").replace(/\s*\([^)]*\)/g, "").trim(), pinned: true, go: true, inPlan: true, mapsUrl });
}

/** A saved place (its dot clicked on the map, or its name in a list: the Places table, the must-sees, the places not in
 *  the plan): its place panel opens, the Places dialog closing out of the way. From a list the map goes to it, zoomed
 *  in (`go`); a dot clicked only comes out from under the panel. */
export function showSavedPlace(title: string, { go = true } = {}) {
  const p = session.places.find((x) => x.title === title) || session.places.find((x) => sameName(x.title) === sameName(title));
  if (!map || !p) return;
  const loc = placeLoc(p);
  if (!loc) { toast(`Where “${p.title}” is isn't known yet`); return; }
  document.querySelector<HTMLDialogElement>("#placesDialog[open]")?.close();
  showPane("map");
  map.closePopup();
  session.userMoved = true;
  const box = $("#map").getBoundingClientRect();
  if (go && (box.bottom < 60 || box.top > innerHeight - 60)) $("#map").scrollIntoView({ behavior: "smooth", block: "center" });
  openPlacePanel(L.latLng(loc.lat, loc.lng), { name: p.title, label: p.address, fromList: true, saved: p.title, go });
}

/** Puts a pin's picture into another layer of the map (all of them lie at the same spot, so it stays where it is). */
function inPane(m: L.Marker | undefined, pane: string) {
  const el = m?.getElement(), to = map?.getPane(pane);
  if (el?.isConnected && to && el.parentElement !== to) to.append(el);
}

/** The pin whose name is shown because its stop is hovered in the list (only one at a time). */
let shown: L.Marker | undefined;
function showPin(m: L.Marker | undefined) {
  if (m === shown) return;
  shown?.closeTooltip();
  // (Back among the others, as drawn.)
  shown?.setZIndexOffset(0);
  inPane(shown, "stopPins");
  for (const p of $$(".num-pin.hot")) p.classList.toggle("hot", false);
  shown = m;
  // In front of the other pins at the same spot (a place visited twice, a meal and a sight in one building): the
  // number shown is the stop that's pointed at.
  // And in front of the photos, which otherwise lie over the pins.
  if (m) { m.setZIndexOffset(10000); inPane(m, "hotPin"); m.getElement()?.querySelector(".num-pin")?.classList.add("hot"); m.openTooltip(); }
  // (The map in 3D has its own copies of the pins: told which one.)
  map?.fire("pinhot", { pin: m });
}

export function initDays() {
  // A mouse wheel scrolls the row of days sideways (it only scrolls up and down by itself).
  $("#dayChips").addEventListener("wheel", (e) => {
    const el = e.currentTarget as HTMLElement;
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || el.scrollWidth <= el.clientWidth) return;
    e.preventDefault();
    el.scrollLeft += e.deltaY;
  }, { passive: false });
  $("#dayChips").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-day]"); if (!b) return;
    selectDay(b.dataset.day === "" ? null : +b.dataset.day!, { scroll: true });
  });
  // Hovering a stop in the itinerary pops its pin on the map, and lights up the whole way there. In a travel day's
  // journey, the way between the two stays lights up too: anywhere on its card, or on a stop with no line of its own.
  let hot = "";
  const light = (keys: string[], stay: number | null) => {
    const now = `${keys}|${stay}`;
    if (now === hot) return;
    hot = now;
    const line = stay == null ? undefined : stayLines.get(stay);
    lightLegs(keys, line ? [line] : []);
  };
  $("#output").addEventListener("mouseover", (e) => {
    const at = e.target as HTMLElement, k = at.closest<HTMLElement>(".item")?.dataset.k;
    showPin(k ? itemMarkers.get(k) : undefined);
    const card = at.closest<HTMLElement>("[data-stay-leg]"), stay = card ? +card.dataset.stayLeg! : null;
    if (k) return light([k], legLines.has(k) ? null : stay);
    light(card ? [...card.querySelectorAll<HTMLElement>(".item")].map((el) => el.dataset.k!) : [], stay);
  });
  $("#output").addEventListener("mouseleave", () => { showPin(undefined); light([], null); });
  // The same for the way between two stays in the trip's setup.
  $("#stays").addEventListener("mouseover", (e) => {
    const leg = (e.target as HTMLElement).closest<HTMLElement>(".stay-leg");
    light([], leg ? +leg.dataset.i! : null);
  });
  $("#stays").addEventListener("mouseleave", () => light([], null));
}
