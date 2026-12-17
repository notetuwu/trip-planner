// A card on the map while map data downloads (Settings → Map data): what it is ("Height map: Hokkaido", the street map,
// search being set up), its bar, how much of how much, the speed and the time left, and what waits after it. Also while
// the map itself is getting the height map's tiles it shows (in 3D, or with Elevation on): how many are coming. Inside
// Archmarshal it's Archmarshal's downloads. A click opens Settings → Map data; × hides it until the next download.
import type { MapNow } from "../../../shared/maps";
import { api, esc } from "../core/dom";
import { icon } from "../core/icons";

const PIECE: Record<string, string> = { tiles: "Street map", osm: "OpenStreetMap data", search: "Search" };
const PLACE: Record<string, string> = { ...PIECE, terrain: "Height map" };

const num = (n: number, digits = 0) => n.toLocaleString(undefined, { maximumFractionDigits: digits });
const size = (n: number) => n >= 1e12 ? `${num(n / 1e12, 2)} TB` : n >= 1e9 ? `${num(n / 1e9, n >= 1e11 ? 0 : 1)} GB` : `${num(Math.max(0, n) / 1e6, n < 1e7 ? 1 : 0)} MB`;
const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const duration = (sec: number) => sec >= 86400 ? `${num(Math.floor(sec / 86400))} d ${num(Math.round((sec % 86400) / 3600))} h` : sec >= 3600 ? `${num(Math.floor(sec / 3600))} h ${num(Math.round((sec % 3600) / 60))} min` : `${num(Math.max(1, Math.round(sec / 60)))} min`;

let el: HTMLElement | null = null, timer: number | undefined, hidden = "", tilesUntil = 0;

/** Puts the card's place on the map and starts looking (every few seconds; every second while something runs). */
export function initMapDataCard() {
  const wrap = document.querySelector<HTMLElement>(".map-wrap");
  if (!wrap || el) return;
  el = document.createElement("div");
  el.className = "md-card";
  el.hidden = true;
  wrap.append(el);
  void look();
}

async function look() {
  clearTimeout(timer);
  let n: MapNow | null = null;
  if (!document.hidden) n = await api<MapNow>("/api/maps/now").catch(() => null);
  const busy = show(n);
  timer = window.setTimeout(look, busy ? 1000 : 5000);
}

/** What the card says for a download under way; its key (the same download keeps it); and whether it's moving. */
function jobText(n: MapNow) {
  const j = n.job!;
  const what = j.area ? `Height map: ${n.area?.name || "an area"}` : j.piece ? PIECE[j.piece] : j.move ? `Moving ${PLACE[j.move]?.toLowerCase() || "map data"}` : j.photon ? `Setting up search: ${j.photon === "java" ? "Java" : "Photon"}` : "Map data";
  const phase = j.phase === "looking" ? (j.area ? "Looking which tiles are needed" : "Looking what's needed") : j.phase === "checking" ? "Checking the file" : j.phase === "unpacking" ? "Unpacking"
    : j.phase === "moving" ? "Moving the files" : j.phase === "installing" ? "Installing Java" : j.phase === "waiting" ? `Waits for ${clock(j.until || 0)}` : j.phase === "error" ? `Tries again at ${clock(j.until || Date.now())}` : "Downloading";
  const key = `${j.piece || ""}${j.area || ""}${j.move || ""}${j.photon || ""}`;
  return { what, phase, key, still: j.phase === "waiting" || j.phase === "error" };
}

function show(n: MapNow | null): boolean {
  if (!el) return false;
  const live = n ? n.tiles.getting > 0 || n.tiles.recent > 0 : false;
  if (live) tilesUntil = Date.now() + 4000;
  const tilesShown = !!n && (live || Date.now() < tilesUntil);
  if (!n || (!n.job && !tilesShown)) { el.hidden = true; return false; }
  const where = n.managed ? ` <span class="md-where">in ${esc(n.managed)}</span>` : "";
  let html = "", key = "";
  if (n.job) {
    const j = n.job, t = jobText(n);
    key = t.key;
    const pct = j.total ? (j.done / j.total) * 100 : 0;
    const left = j.rate > 0 && j.total ? (j.total - j.done) / j.rate : 0;
    const detail = j.area && n.area ? `zoom ${n.area.maxZoom} · ${num(n.area.left)} tiles to get` : "";
    html = `<div class="pull md-pull${t.still ? " paused" : ""}">
      <div class="pull-head"><span class="pull-status"><span class="dl-arrow">${icon(t.still ? "clock" : j.area ? "mountain" : "download")}</span> <b>${esc(t.what)}</b>${where}</span><b>${j.total ? `${Math.round(pct)}%` : ""}</b></div>
      <div class="bar${j.total || t.still ? "" : " indeterminate"}"><i style="width:${Math.max(j.total ? pct : t.still ? 0 : 35, 1)}%"></i></div>
      <div class="pull-foot"><span>${esc(t.phase)}${j.total ? ` · ${size(j.done)} / ${size(j.total)}` : ""}${j.rate > 0 ? ` · ${size(j.rate)}/s` : ""}${left > 0 ? ` · ${duration(left)} left` : ""}</span></div>
      ${detail ? `<div class="md-line">${detail}</div>` : ""}
      ${j.phase === "error" && j.note ? `<div class="md-line md-warn">${icon("warn")} ${esc(j.note)}</div>` : ""}
      ${n.queued > 1 ? `<div class="md-line">${num(n.queued - 1)} more waiting after it</div>` : ""}
    </div>`;
  }
  if (tilesShown) {
    key ||= "tiles";
    html += `<div class="pull md-pull md-tiles">
      <div class="pull-head"><span class="pull-status"><span class="dl-arrow">${icon("mountain")}</span> <b>Height map for the map</b>${where}</span><b>${n.tiles.getting ? num(n.tiles.getting) : ""}</b></div>
      <div class="bar${live ? " indeterminate" : ""}"><i style="width:${live ? 35 : 100}%"></i></div>
      <div class="pull-foot"><span>${n.tiles.getting ? `Getting ${num(n.tiles.getting)} ${n.tiles.getting === 1 ? "tile" : "tiles"} as the map shows them` : live ? "Getting the tiles the map shows" : "All here"}${n.tiles.tiles ? ` · ${num(n.tiles.tiles)} in the last minute (${size(n.tiles.bytes)})` : ""}</span></div>
    </div>`;
  }
  // (Hidden with ×: until another download begins.)
  if (hidden && hidden === key) { el.hidden = true; return !!n.job || live; }
  hidden = "";
  el.hidden = false;
  el.innerHTML = `<button type="button" class="md-open" title="Open Settings → Map data">${html}</button><button type="button" class="icon-btn md-close" title="Hide until the next download">${icon("x")}</button>`;
  el.querySelector<HTMLButtonElement>(".md-close")!.onclick = () => { hidden = key; el!.hidden = true; };
  el.querySelector<HTMLButtonElement>(".md-open")!.onclick = () => { void import("../settings/settings").then((m) => m.openSettings("mapdata")); };
  return !!n.job || live;
}
