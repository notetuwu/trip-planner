// A station's lines in the place panel, and a line's own view in the sidebar. A station (train, metro, tram or bus stop,
// ferry terminal, lift station; an airport for the trains and buses at it) lists the lines calling there under what's
// known about it; a click on one puts the line in the sidebar instead: what it is, who runs it, how often, and all its
// stops in order with how far along they are, the station it was opened from marked. The line is drawn on the map from
// stop to stop, in its colour, and the map shows all of it; a stop clicked goes there. The arrow at the search bar's
// left goes back to the station. The data comes from the server as it's looked at (server/geo/station-lines.ts).
import * as L from "leaflet";
import { api, esc } from "../core/dom";
import { ext, icon } from "../core/icons";
import { prefs } from "../core/prefs";
import { map } from "./map";
import { moveTo } from "./move";
import { mapSearchBar } from "./search";
import { LINE_KINDS, type LineKind } from "./transit-lines";

interface StationLine { ids: number[]; kind: LineKind; ref: string; name: string; from: string; to: string; colour?: string; network?: string; operator?: string }
interface LineStop { name: string; lat: number; lng: number; km: number }
interface LineDetails {
  id: number; kind: LineKind; ref: string; name: string; from: string; to: string; colour?: string;
  operator?: string; network?: string; interval?: string; duration?: string; hours?: string; website?: string; wheelchair?: boolean;
  stops: LineStop[];
}

/** What a place is called in OpenStreetMap or the map's data when lines call there. */
export const isStation = (kind: string) => /^(station|train_station|halt|tram_stop|bus_stop|bus_station|ferry_terminal|subway|subway_entrance|platform|stop_position|stop|aerodrome|airport|terminal|railway|bus|aerialway)$/.test(kind);

const kindOf = (k: LineKind) => LINE_KINDS.find((x) => x.k === k) || LINE_KINDS[0];
const colourOf = (l: { kind: LineKind; colour?: string }) => l.colour || kindOf(l.kind).colour;
const chip = (ref: string, colour: string) => (ref ? `<span class="ln-chip" style="--c:${esc(colour)}">${esc(ref)}</span>` : "");
const way = (l: { from: string; to: string; name: string }) => (l.from && l.to ? `${l.from} → ${l.to}` : l.name || l.to || l.from || "");
const dist = (km: number) => (prefs.app.units === "mi" ? `${(km / 1.609344).toFixed(km < 16 ? 1 : 0)} mi` : `${km < 10 ? km.toFixed(1) : Math.round(km)} km`);

/** The station's lines, into `el` (under what's known about the station): asked for, then listed, each opening its view.
 *  `back`: opens the station's panel again (the way back from a line). */
export async function stationLines(el: HTMLElement, at: { lat: number; lng: number }, kind: string, station: string, back: () => void) {
  el.hidden = false;
  el.innerHTML = `<b>Lines here</b><div class="ln-wait"><i class="ps-spin" aria-hidden="true"></i>Looking up the lines that stop here…</div>`;
  const ask = async () => {
    let lines: StationLine[];
    try { lines = await api<StationLine[]>(`/api/station/lines?${new URLSearchParams({ lat: at.lat.toFixed(5), lng: at.lng.toFixed(5), kind })}`); }
    catch (e) {
      if (!el.isConnected) return;
      el.innerHTML = `<b>Lines here</b><p class="ln-note">${esc((e as Error).message)} <button type="button" class="link-btn" data-again>Try again</button></p>`;
      el.querySelector<HTMLButtonElement>("[data-again]")!.onclick = () => { el.innerHTML = `<b>Lines here</b><div class="ln-wait"><i class="ps-spin" aria-hidden="true"></i>Looking up the lines that stop here…</div>`; ask(); };
      return;
    }
    if (!el.isConnected) return;
    if (!lines.length) { el.innerHTML = `<b>Lines here</b><p class="ln-note">OpenStreetMap lists no lines at this ${/aerodrome|airport/.test(kind) ? "airport (flights aren't in it; these would be its trains and buses)" : "stop"}.</p>`; return; }
    el.innerHTML = `<b>Lines here <span>${lines.length}</span></b><ul class="ln-list">${lines.map((l, i) => {
      const k = kindOf(l.kind);
      return `<li><button type="button" data-line="${i}" title="Show all its stops"><i class="ln-kind" style="--c:${k.colour}">${icon(k.ic)}</i>${chip(l.ref, colourOf(l))}<span>${esc(way(l) || k.name)}</span></button></li>`;
    }).join("")}</ul>`;
    for (const b of el.querySelectorAll<HTMLButtonElement>("[data-line]")) b.onclick = () => openLine(lines[+b.dataset.line!], 0, { at, station, back });
  };
  await ask();
}

/** The line drawn on the map while its view is open. */
let drawn: L.LayerGroup | null = null, showing = 0;
const undraw = () => { const d = drawn; drawn = null; d?.remove(); };

/** A line's view in the sidebar, in place of the station's. `dir`: which of its directions. */
async function openLine(line: StationLine, dir: number, from: { at: { lat: number; lng: number }; station: string; back: () => void }) {
  const bar = mapSearchBar();
  if (!map || !bar) return;
  const mine = ++showing, k = kindOf(line.kind), colour = colourOf(line);
  const title = [line.ref, way(line)].filter(Boolean).join(" · ") || k.name;
  const el = document.createElement("div");
  el.className = "ln";
  el.innerHTML = `<div class="ln-head" style="--c:${esc(colour)}"><i class="ln-kind big" style="--c:${k.colour}">${icon(k.ic)}</i><div>
      <div class="ln-title">${chip(line.ref, colour)}<span data-way>${esc(way(line) || k.name)}</span></div>
      <div class="ln-sub" data-sub>${esc([k.name, line.operator || line.network].filter(Boolean).join(" · "))}</div></div></div>
    <div class="ln-facts" data-facts hidden></div>
    <div class="ln-body" data-body><div class="plc-loading" role="status" aria-label="Loading the line's stops"><i class="ps-spin" aria-hidden="true"></i></div></div>`;
  undraw();
  bar.showPlace(el, () => { if (mine === showing) { showing++; undraw(); } }, title, from.back);
  const q = <T extends HTMLElement = HTMLElement>(sel: string) => el.querySelector<T>(sel)!;

  let d: LineDetails;
  try { d = await api<LineDetails>(`/api/station/line?id=${line.ids[dir]}`); }
  catch (e) {
    if (mine !== showing) return;
    q("[data-body]").innerHTML = `<p class="ln-note">${esc((e as Error).message)} <button type="button" class="link-btn" data-again>Try again</button></p>`;
    q<HTMLButtonElement>("[data-again]").onclick = () => openLine(line, dir, from);
    return;
  }
  if (mine !== showing) return;
  const stops = d.stops, total = stops.at(-1)?.km || 0;
  q("[data-way]").textContent = way(d) || k.name;
  q("[data-sub]").textContent = [k.name, d.operator || d.network].filter(Boolean).join(" · ");
  // What's known about it: how often and how long, when, how far, how many stops.
  const facts = [
    d.interval ? `${icon("clock")}${esc(d.interval[0].toUpperCase() + d.interval.slice(1))}` : "",
    d.duration ? `${icon("hourglass")}${esc(d.duration)} end to end` : "",
    stops.length ? `${icon("route")}${stops.length} stops${total ? ` · ${dist(total)}` : ""}` : "",
    d.hours ? `${icon("calendar")}${esc(d.hours)}` : "",
    d.wheelchair ? `${icon("check")}Wheelchair access` : "",
    d.website ? `${icon("globe")}<a href="${esc(d.website)}" target="_blank" rel="noopener">${esc(d.website.replace(/^https?:\/\/(www\.)?/, "").replace(/\/.*$/, ""))}${ext()}</a>` : "",
  ].filter(Boolean);
  q("[data-facts]").innerHTML = facts.map((f) => `<span>${f}</span>`).join("");
  q("[data-facts]").hidden = !facts.length;
  if (!stops.length) { q("[data-body]").innerHTML = `<p class="ln-note">OpenStreetMap has no list of stops for this line.</p>`; return; }
  // The stop it was opened from: of that name, else the nearest one right there.
  const far = (s: LineStop) => map!.distance([s.lat, s.lng], [from.at.lat, from.at.lng]);
  let here = stops.findIndex((s) => s.name && s.name === from.station);
  if (here < 0) { const near = stops.reduce((a, b) => (far(b) < far(a) ? b : a)); here = far(near) < 400 ? stops.indexOf(near) : -1; }
  q("[data-body]").innerHTML = `<div class="ln-tools">
      <b>${stops.length} stops</b>
      ${line.ids.length > 1 ? `<button type="button" class="link-btn" data-dir title="The stops the other way round, as that direction calls at them">${icon("arrowLeftRight")} Other direction</button>` : ""}
    </div>
    <ol class="ln-stops" style="--c:${esc(colour)}">${stops.map((s, i) => `<li class="${i === here ? "here" : ""}"><button type="button" data-stop="${i}">
      <b>${esc(s.name || "Stop")}</b><span>${i === here ? "You're looking at this one · " : ""}${i === 0 ? "Start" : dist(s.km)}</span></button></li>`).join("")}</ol>
    <p class="ln-note">From OpenStreetMap. Distances are from stop to stop in a straight line; there are no timetables here.</p>`;
  q<HTMLButtonElement>("[data-dir]")?.addEventListener("click", () => openLine(line, (dir + 1) % line.ids.length, from));
  // On the map: the line from stop to stop in its colour, its stops as rings; the map shows all of it beside the sidebar.
  undraw();
  const group = drawn = L.layerGroup().addTo(map);
  const pts = stops.map((s) => L.latLng(s.lat, s.lng));
  L.polyline(pts, { color: colour, weight: 4, opacity: .85, interactive: false }).addTo(group);
  const rings = stops.map((s, i) => L.circleMarker(pts[i], { radius: i === here ? 7 : 4.5, color: colour, weight: i === here ? 4 : 2.5, fillColor: "#fff", fillOpacity: 1, bubblingMouseEvents: false })
    .bindTooltip(esc(s.name || "Stop"), { direction: "top", offset: [0, -6], className: "leg-tip" }).addTo(group));
  const pick = (i: number, move: boolean) => {
    for (const li of el.querySelectorAll(".ln-stops li.on")) li.classList.remove("on");
    const li = el.querySelectorAll<HTMLElement>(".ln-stops li")[i];
    li?.classList.add("on");
    if (move) moveTo(map!, pts[i], 15); else li?.scrollIntoView({ block: "nearest" });
  };
  for (const b of el.querySelectorAll<HTMLButtonElement>("[data-stop]")) b.onclick = () => pick(+b.dataset.stop!, true);
  rings.forEach((r, i) => r.on("click", () => pick(i, false)));
  const cover = bar.covered();
  if (pts.length > 1) map.fitBounds(L.latLngBounds(pts), { paddingTopLeft: [cover.left + 40, 70], paddingBottomRight: [40, cover.bottom + 40], maxZoom: 16 });
  el.querySelector(".ln-stops li.here")?.scrollIntoView({ block: "center" });
}
