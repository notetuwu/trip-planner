// Settings → Map data: map data of the whole planet on a drive of this computer, used by the planner instead of the
// public servers. The same downloads and controls as Archmarshal's Settings → Map data (its src/MapsSettings.tsx, the
// server's in server/maps/): the street map, OpenStreetMap's raw data and search downloaded whole, the height map kept as
// the map shows it with areas saved ahead, a folder for each piece (with its disk's room and kind), search (Photon) set
// up in one click, and how the downloads behave (speed limit, hours, pause). And the planner's own: a switch per piece
// for whether the map and the search use it.
//
// Inside Archmarshal its map data is used and managed there: the pieces are shown as they are there, without controls.
import type { MapArea, MapJob, MapPiece, MapPlace, PlannerMaps } from "../../../shared/maps";
import { api, esc, toast } from "../core/dom";
import { icon } from "../core/icons";
import { askConfirm } from "../core/ask";
import { pickFolder } from "../core/folder-picker";
import { toggleMenu } from "../core/menu";
import { mapDataChanged } from "../map/map-data";

const RATES = [0, 5, 25, 100];
const ZOOMS = [14, 15, 16, 17, 18];
/** Metres a pixel of Mapterhorn's 512-pixel tiles cover at the equator, per zoom. */
const metres = (z: number) => 40_075_016 / 2 ** z / 512;
const num = (n: number, digits = 0) => n.toLocaleString(undefined, { maximumFractionDigits: digits });
const size = (n: number) => n >= 1e12 ? `${num(n / 1e12, 2)} TB` : n >= 1e9 ? `${num(n / 1e9, n >= 1e11 ? 0 : 1)} GB` : `${num(Math.max(0, n) / 1e6, n < 1e7 ? 1 : 0)} MB`;
const hour = (h: number) => new Date(2000, 0, 1, h).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
const clock = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
const duration = (sec: number) => sec >= 86400 ? `${num(Math.floor(sec / 86400))} d ${num(Math.round((sec % 86400) / 3600))} h` : sec >= 3600 ? `${num(Math.floor(sec / 3600))} h ${num(Math.round((sec % 3600) / 60))} min` : `${num(Math.max(1, Math.round(sec / 60)))} min`;

const PIECES: Record<MapPiece, { name: string; about: string }> = {
  tiles: { name: "Street map", about: "OpenStreetMap as vector tiles, the whole planet, sharp at every zoom (Protomaps)." },
  osm: { name: "OpenStreetMap data", about: "The raw data of the planet, weekly. Nothing in the planner uses it yet: routing by car, bike and on foot is made from it later." },
  search: { name: "Search", about: "Addresses and places worldwide (Photon). Unpacked, it takes about 95 GB." },
};
const PLACES: Record<MapPlace, string> = { tiles: "Street map", osm: "OpenStreetMap data", search: "Search", terrain: "Height map" };
/** What kind of disk suits each piece. */
const DISK: Record<MapPlace, string> = {
  search: "Best on an SSD: on a hard disk each search takes seconds. While unpacking it needs the 64 GB archive's room as well.",
  tiles: "An SSD pans smoothest; a hard disk is fine for one person.",
  terrain: "An SSD is better, a hard disk is fine.",
  osm: "A hard disk is fine.",
};
const KIND = { ssd: "SSD", hdd: "Hard disk", unknown: "" };

interface Place { name: string; kind: string; bounds: [number, number, number, number]; tiles: number[] }

let s: PlannerMaps | null = null, error = "", poll: number | undefined;
/** Saving an area: the box open, what's typed, the places found, the detail picked. */
const area = { open: false, q: "", places: null as Place[] | null, busy: false, error: "", zoom: 16 };
/** Of each place found, how many of its tiles at a detail are kept already ("place index|zoom"; null: too many to count). */
const haves = new Map<string, { total: number; have: number | null } | "asking">();
/** Asks how much of each place found is kept already, at the detail picked (once each). */
function askHaves() {
  for (const [i, p] of (area.places || []).entries()) {
    const key = `${i}|${area.zoom}`;
    if (haves.has(key)) continue;
    haves.set(key, "asking");
    void api<{ total: number; have: number | null }>(`/api/maps/terrain/have?bounds=${p.bounds.join(",")}&maxZoom=${area.zoom}`)
      .then((h) => { haves.set(key, h); draw(); }, () => { haves.delete(key); });
  }
}
let main: HTMLElement | null = null;

async function act(p: Promise<PlannerMaps>) {
  error = "";
  try { s = await p; } catch (e) { error = (e as Error).message; }
  draw();
}
const put = (body: object) => act(api<PlannerMaps>("/api/maps", { method: "PUT", body: JSON.stringify(body) }));
const post = (url: string, body: object = {}) => act(api<PlannerMaps>(url, { method: "POST", body: JSON.stringify(body) }));
const del = (url: string) => act(api<PlannerMaps>(url, { method: "DELETE" }));

/** Opens the tab: draws it, and keeps it up to date while something runs. */
export function renderMaps(el: HTMLElement) {
  main = el;
  draw();
  void load();
}
/** Settings closed or another tab opened: stops looking. */
export function leaveMaps() { clearInterval(poll); poll = undefined; main = null; }

async function load() {
  try { s = await api<PlannerMaps>("/api/maps"); error = ""; } catch (e) { error = (e as Error).message; }
  // (What the server said can't be shown: said so, not left at "Loading…".)
  try { draw(); } catch (e) { console.error(e); s = null; error = `Map data can't be shown: ${(e as Error).message}`; draw(); }
}

/** Something is under way (a download, a move, setting up or starting search): the bars follow it. */
const busy = () => !!s && (!!s.job || s.photon?.state === "setting-up" || s.photon?.state === "starting");

function draw() {
  if (!main?.isConnected) { leaveMaps(); return; }
  if (busy() && !poll) poll = window.setInterval(() => { if (!main?.isConnected) leaveMaps(); else void load(); }, 1000);
  if (!busy() && poll) { clearInterval(poll); poll = undefined; }
  if (!s) { main.innerHTML = `<h3>Map data</h3><p class="hint">${error ? `${icon("warn")} ${esc(error)}` : "Loading…"}</p>`; return; }
  const focused = document.activeElement?.id, caret = (document.activeElement as HTMLInputElement | null)?.selectionStart;
  main.innerHTML = `<h3>Map data</h3>
    <p class="hint set-intro">The map of the whole planet on a drive of this computer: the planner draws the map, its heights and its search from it instead of the public servers, also without the internet.</p>
    ${error ? `<p class="hint maps-error">${icon("warn")} ${esc(error)}</p>` : ""}
    ${useHtml(s)}
    ${s.managed ? managedHtml(s) : ownHtml(s)}`;
  wire(main);
  if (focused) { const f = main.querySelector<HTMLInputElement>(`#${focused}`); f?.focus(); if (f && caret != null) f.setSelectionRange(caret, caret); }
}

// ---- What the planner uses ---------------------------------------------------------------------------------------------

function useHtml(m: PlannerMaps) {
  const where = m.managed ? `${esc(m.managed)}'s map data` : "the map data";
  const row = (key: "tiles" | "terrain" | "search", name: string, on: string, off: string, why: string) => `
    <div class="set-row"><div><b>${name}</b><div class="hint">${m.using[key] ? on : m.use[key] ? `${why} ${off}` : off}</div></div>
      <div class="segs"><button type="button" class="seg${m.use[key] ? " on" : ""}" data-use="${key}" data-v="1">On</button><button type="button" class="seg${m.use[key] ? "" : " on"}" data-use="${key}" data-v="0">Off</button></div></div>`;
  return `<div class="set-card">
    <b class="card-title">Use on this computer</b>
    ${row("tiles", "Street map", `In use: the map is drawn from ${where}.`, "The map comes from OpenStreetMap and OpenFreeMap.", "Not downloaded yet.")}
    ${row("terrain", "Height map", `In use: heights come from ${where}, and the ones shown are kept there.`, "Heights come from Mapterhorn.", "No folder for map data yet.")}
    ${row("search", "Search", `In use: places are looked up with search on this computer, as fast as it answers.`, "Places are looked up with Photon's public server (and Nominatim, as ever).", "Search isn't running.")}
    <p class="hint">Each falls back to the public servers by itself when it's missing or can't be read. Finding addresses (Nominatim), places around (Overpass), routes and timetables stay with the public servers.</p>
  </div>`;
}

// ---- Inside Archmarshal -------------------------------------------------------------------------------------------------

function managedHtml(m: PlannerMaps) {
  const name = esc(m.managed!);
  const pieces = m.pieces.map((p) => `<div class="set-row"><div><b>${PIECES[p.id].name}</b><div class="hint">${p.have ? `${size(p.have.bytes)}, version ${esc(p.have.version)}.` : p.queued ? "Waiting its turn." : "Not downloaded."}</div></div>
    ${p.have ? `<span class="fit ok">${icon("check")} Here</span>` : `<span class="fit bad">Not here</span>`}</div>`).join("");
  return `<div class="set-card maps-managed">
    <div class="set-row"><div><b>${icon("lock")} Managed in ${name} → Settings → Map data</b><div class="hint">While the planner is open inside ${name}, it uses ${name}'s map data: nothing is downloaded twice. Downloads, folders and search are set up there.</div></div></div>
    ${pieces}
    <div class="set-row"><div><b>Height map</b><div class="hint">${m.terrain.tiles ? `${num(m.terrain.tiles)} tiles kept (${size(m.terrain.bytes)}).` : "Kept as the map shows it."}${m.terrain.areas.length ? ` Areas saved: ${m.terrain.areas.map((a) => esc(a.name)).join(", ")}.` : ""}</div></div>
      <button type="button" class="btn" data-kept-show title="Colour on the map where heights are kept, by how fine they are, with the saved areas outlined">${icon("map")} Show on the map</button></div>
    <div class="set-row"><div><b>Search</b><div class="hint">${m.urls.search ? "Running." : "Not running."}</div></div></div>
  </div>`;
}

// ---- The planner's own ----------------------------------------------------------------------------------------------------

function ownHtml(m: PlannerMaps) {
  const job = m.job;
  return `
    <div class="set-card">
      <b class="card-title">Folders</b>
      <div class="set-row"><div><b>Main folder</b><div class="hint">${m.folder ? `<code class="set-path">${esc(m.folder)}</code>${m.free !== null && m.disk !== null ? ` ${size(m.free)} free of ${size(m.disk)}.` : ""}` : "None chosen yet. A big drive is best: the downloads take about 300 GB."}</div></div>
        <button type="button" class="btn" data-folder="main">${icon("folder")} ${m.folder ? "Change" : "Choose"}</button></div>
      ${(["tiles", "search", "terrain", "osm"] as MapPlace[]).map((p) => folderRow(m, p)).join("")}
    </div>

    <div class="set-card">
      <b class="card-title">Downloaded whole</b>
      ${m.pieces.map((p) => {
        const mine = job?.piece === p.id ? job : job?.move === p.id ? job : null;
        return `<div class="set-row maps-piece"><div><b>${PIECES[p.id].name}</b><div class="hint">${PIECES[p.id].about} ${p.have ? `${size(p.have.bytes)}, version ${esc(p.have.version)}.` : `About ${size(p.about)} to download.`}</div></div>
          ${mine ? jobHtml(mine, job?.move ? `data-unmove="${p.id}"` : `data-stop="${p.id}"`, job?.move ? "Stop the move (what's moved so far stays in the new folder, to be overwritten next time)" : "Stop (what's here is thrown away)")
            : p.queued ? `<div class="maps-acts"><span class="hint">${m.paused ? "Waiting: downloads are paused." : "Waiting its turn."}</span><button type="button" class="icon-btn" data-stop="${p.id}" title="Take it out of the queue">${icon("x")}</button></div>`
            : `<div class="maps-acts">
              ${!p.have ? `<button type="button" class="btn" data-get="${p.id}" ${m.folder || m.folders[p.id] ? "" : "disabled title=\"Choose a folder first\""}>${icon("download")} ${p.partial ? `Continue (${size(p.partial)} here)` : "Download"}</button>` : ""}
              ${p.have ? `<button type="button" class="btn" data-get="${p.id}" title="Look for a newer version and download it if there is one">${icon("refresh")} Update</button>` : ""}
              ${p.have ? `<button type="button" class="icon-btn" data-delete="${p.id}" title="Delete the downloaded files">${icon("trash")}</button>` : ""}
            </div>`}
        </div>${p.id === "search" && p.have ? photonHtml(m) : ""}`;
      }).join("")}
    </div>

    <div class="set-card">
      <b class="card-title">Height map</b>
      <p class="hint">Mapterhorn's height map is 9.9 TB in full, so it isn't downloaded whole: the tiles the map shows are fetched and kept, and stay there without the internet. Save an area to have all of it there ahead of time, down to the detail you pick. Each tile is kept once, however it came: saving an area gets only what isn't here yet.</p>
      <div class="set-row"><div><b>Kept so far</b><div class="hint">${num(m.terrain.tiles)} tiles (${size(m.terrain.bytes)}), from browsing the map and the areas below.</div></div>
        <button type="button" class="btn" data-kept-show title="Colour on the map where heights are kept, by how fine they are, with the saved areas outlined">${icon("map")} Show on the map</button></div>
      ${m.terrain.areas.map((a) => areaRow(a, job?.area === a.id ? job : null, m.paused)).join("")}
      ${areaForm(!(m.folder || m.folders.terrain))}
    </div>

    <div class="set-card">
      <b class="card-title">Downloading</b>
      <div class="set-row"><div><b>Speed limit</b><div class="hint">For everything map data downloads in the background. Tiles the map shows come at full speed.</div></div>
        <div class="segs">${RATES.map((n) => `<button type="button" class="seg${m.rate === n ? " on" : ""}" data-rate="${n}">${n ? `${num(n)} MB/s` : "None"}</button>`).join("")}</div></div>
      <div class="set-row"><div><b>Download hours</b><div class="hint">${m.night.on ? `Only between ${hour(m.night.from)} and ${hour(m.night.to)} (this computer's time).` : "Any time."}</div></div>
        <div class="maps-acts">
          <div class="segs"><button type="button" class="seg${m.night.on ? "" : " on"}" data-night="0">Any time</button><button type="button" class="seg${m.night.on ? " on" : ""}" data-night="1">Only between</button></div>
          ${m.night.on ? `<button type="button" class="btn" data-hour="from">${icon("clock")} ${hour(m.night.from)}</button><span class="hint">–</span><button type="button" class="btn" data-hour="to">${hour(m.night.to)}</button>` : ""}
        </div></div>
      <div class="set-row"><div><b>${m.paused ? "Downloads are paused." : "Downloads run in the background, one at a time."}</b><div class="hint">They go on where they stopped after the planner or this computer was restarted.</div></div>
        <button type="button" class="btn" data-pause>${m.paused ? `${icon("play")} Resume` : `${icon("pause")} Pause`}</button></div>
    </div>`;
}

/** A piece's folder: the main one or its own, its disk's room and kind, and what disk suits it. */
function folderRow(m: PlannerMaps, p: MapPlace) {
  const own = m.folders[p], dir = own || m.folder, d = m.disks[p];
  const kind = d.kind !== "unknown" ? KIND[d.kind] : "";
  const warn = p === "search" && d.kind === "hdd";
  const moving = m.moves.find((x) => x.place === p);
  return `<div class="set-row"><div><b>${PLACES[p]}</b>
      <div class="hint">${dir ? `${own ? `<code class="set-path">${esc(own)}</code>` : "The main folder."}${d.free !== null && d.size !== null ? ` ${size(d.free)} free of ${size(d.size)}` : ""}${kind ? ` · ${kind}` : ""}.` : "No folder yet."} ${DISK[p]}${moving ? ` Moving its files${moving.to ? "" : " to the main folder"}.` : ""}</div>
      ${warn ? `<div class="hint maps-warn">${icon("warn")} This folder is on a hard disk: each search will take seconds. An SSD is much better for search.</div>` : ""}</div>
    <div class="maps-acts">
      <button type="button" class="btn" data-folder="${p}" title="A folder of its own for ${PLACES[p].toLowerCase()}">${icon("folder")} ${own ? "Change" : "Own folder"}</button>
      ${own ? `<button type="button" class="icon-btn" data-main="${p}" title="Back to the main folder">${icon("x")}</button>` : ""}
    </div></div>`;
}

/** A download, move or setting up under way: its bar, figures and stop; or why it waits; or what went wrong. */
function jobHtml(job: MapJob, stopAttr: string, stopTip: string) {
  const pct = job.total ? (job.done / job.total) * 100 : 0;
  const left = job.rate > 0 && job.total ? (job.total - job.done) / job.rate : 0;
  const label = job.phase === "looking" ? (job.photon === "jar" ? "Looking for Photon's newest release" : "Looking what's needed") : job.phase === "checking" ? "Checking the file" : job.phase === "unpacking" ? (job.photon ? "Unpacking Java" : "Unpacking (this takes a few hours)")
    : job.phase === "moving" ? "Moving the files" : job.phase === "installing" ? "Installing Java (Windows asks for permission)"
    : job.phase === "waiting" ? `Waits for ${hour(new Date(job.until || 0).getHours())}` : job.phase === "error" ? `Tries again at ${clock(job.until || Date.now())}` : job.photon === "java" ? "Downloading Java" : job.photon === "jar" ? "Downloading Photon" : "Downloading";
  const still = job.phase === "waiting" || job.phase === "error";
  return `<div class="pull maps-pull${still ? " paused" : ""}">
      <div class="pull-head"><span class="pull-status"><span class="dl-arrow">${icon(still ? "clock" : "download")}</span> ${label}</span><b>${job.total ? `${Math.round(pct)}%` : ""}</b></div>
      <div class="bar${job.total || still ? "" : " indeterminate"}"><i style="width:${Math.max(job.total ? pct : still ? 0 : 35, 1)}%"></i></div>
      <div class="pull-foot"><span>${job.total ? `${size(job.done)} / ${size(job.total)}` : ""}${job.rate > 0 ? ` · ${size(job.rate)}/s` : ""}${left > 0 ? ` · ${duration(left)} left` : ""}</span>
        ${stopAttr ? `<span class="pull-acts"><button type="button" class="icon-btn" ${stopAttr} title="${esc(stopTip)}" aria-label="Stop">${icon("x")}</button></span>` : ""}</div>
      ${job.phase === "error" ? `<div class="hint maps-warn">${icon("warn")} ${esc(job.note)}</div>` : ""}
    </div>`;
}

/** Search (Photon), once its database is here: Java, then Photon in one click; its state, start, stop and remove. */
function photonHtml(m: PlannerMaps) {
  const ph = m.photon, job = m.job?.photon ? m.job : null;
  const java = ph.java.found ? `Java ${esc(ph.java.version || "")}${ph.java.portable ? " (portable, in the search folder)" : ""} is here.` : "";
  let body = "", acts = "";
  if (ph.state === "setting-up") {
    body = job ? "" : "Setting up search…";
    acts = job ? jobHtml(job, "data-photon-remove", "Stop setting it up") : `<span class="hint">${icon("hourglass")} Waiting its turn</span>`;
  } else if (ph.state === "none") {
    body = ph.java.found ? `${java} Search downloads Photon (about 100 MB, from GitHub) and runs it on this computer only.`
      : "Search runs Photon, which needs Java 21 or newer, and none was found. Portable Java (about 50 MB, Temurin from Adoptium) goes into the search folder and installs nothing; Install Java installs it for this computer (Windows asks for permission).";
    acts = ph.java.found ? `<button type="button" class="btn solid" data-photon="found">${icon("power")} Set up search</button>`
      : `<button type="button" class="btn solid" data-photon="portable">${icon("download")} Portable Java</button><button type="button" class="btn" data-photon="install">${icon("download")} Install Java</button>`;
  } else {
    const say = { starting: "Starting: opening the database takes a few minutes.", running: `Running on this computer only (port ${ph.port}). Kept running with the planner.`, stopped: "Set up, not running.", error: "Stopped by an error." } as Record<string, string>;
    body = `${say[ph.state] || ""} ${java}`;
    acts = `${ph.state === "running" || ph.state === "starting" ? `<button type="button" class="btn" data-photon-stop>${icon("stop")} Stop</button>` : `<button type="button" class="btn solid" data-photon-start>${icon("play")} Start</button>`}
      <button type="button" class="icon-btn" data-photon-remove title="Remove Photon and a portable Java (the search database stays)">${icon("trash")}</button>`;
  }
  const status = ph.state === "running" ? `<span class="fit ok">${icon("check")} Running</span>` : ph.state === "starting" || ph.state === "setting-up" ? `<span class="fit warn">${icon("hourglass")} ${ph.state === "starting" ? "Starting" : "Setting up"}</span>` : ph.state === "error" ? `<span class="fit warn">${icon("warn")} Error</span>` : "";
  return `<div class="set-row maps-photon"><div><b>${icon("search")} Search on this computer ${status}</b><div class="hint">${body}</div>
      ${ph.state === "error" && ph.note ? `<div class="hint maps-warn">${icon("warn")} ${esc(ph.note)}</div>` : ""}</div>
    <div class="maps-acts">${acts}</div></div>`;
}

function areaRow(a: MapArea, job: MapJob | null, paused: boolean) {
  return `<div class="set-row"><div><b>${esc(a.name)}</b><div class="hint">Zoom ${a.maxZoom}, ${num(metres(a.maxZoom), 1)} m · ${a.left ? `${num(a.left)} tiles to get` : `${num(a.tiles)} tiles, ${size(a.bytes)}`}</div></div>
    ${job ? jobHtml(job, `data-area-remove="${esc(a.id)}"`, "Forget this area (its tiles stay kept)")
      : `<div class="maps-acts">${a.left > 0 ? `<span class="hint">${paused ? "Waiting: downloads are paused." : "Waiting its turn."}</span>` : ""}<button type="button" class="icon-btn" data-area-remove="${esc(a.id)}" title="Forget this area (its tiles stay kept)">${icon("x")}</button></div>`}</div>`;
}

/** Find a place by name, pick the detail, save its height map for offline. */
function areaForm(disabled: boolean) {
  if (!area.open) return `<div class="set-row"><div></div><button type="button" class="btn" data-area-open ${disabled ? "disabled title=\"Choose a folder first\"" : ""}>${icon("plus")} Save an area for offline</button></div>`;
  return `<div class="maps-area">
    <form class="maps-find" data-area-find>
      <input id="mapsAreaQ" type="search" placeholder="A place, region or country" value="${esc(area.q)}" autocomplete="off" spellcheck="false">
      <button type="submit" class="btn" ${area.busy || !area.q.trim() ? "disabled" : ""}>${icon(area.busy ? "hourglass" : "search")} Find</button>
      <button type="button" class="icon-btn" data-area-close title="Close">${icon("x")}</button>
    </form>
    <div class="set-row"><div><b>Detail</b><div class="hint">How sharp the heights are kept. Finer than about 1 m exists only where a country's laser survey is open.</div></div>
      <div class="segs">${ZOOMS.map((z) => `<button type="button" class="seg${area.zoom === z ? " on" : ""}" data-zoom="${z}" title="Zoom ${z}">${num(metres(z), 1)} m</button>`).join("")}</div></div>
    ${area.error ? `<p class="hint maps-warn">${icon("warn")} ${esc(area.error)}</p>` : ""}
    ${area.places && !area.places.length ? `<p class="hint">Nothing found by that name.</p>` : ""}
    ${(area.places || []).map((p, i) => {
      const n = p.tiles[ZOOMS.indexOf(area.zoom)], big = n > 5_000_000, h = haves.get(`${i}|${area.zoom}`);
      const here = !h || h === "asking" ? " · looking what's here already…" : h.have === null ? "" : h.have >= h.total ? " · all of it is here already" : h.have ? ` · ${num(h.have)} here already, up to ${num(h.total - h.have)} to get` : " · none of it here yet";
      return `<div class="set-row"><div><b>${esc(p.name)}</b><div class="hint">Up to ${num(n)} tiles${here}</div></div>
        <button type="button" class="btn" data-area-save="${i}" ${big ? "disabled title=\"Too big for one area: pick less detail or a smaller place.\"" : ""}>${icon("download")} Save</button></div>`;
    }).join("")}
  </div>`;
}

// ---- Wiring --------------------------------------------------------------------------------------------------------------

function wire(el: HTMLElement) {
  const on = (sel: string, fn: (b: HTMLElement) => void) => el.querySelectorAll<HTMLElement>(sel).forEach((b) => { b.onclick = () => fn(b); });
  on("[data-use]", async (b) => {
    try {
      const r = await api<Pick<PlannerMaps, "use" | "using" | "managed">>("/api/maps/use", { method: "PUT", body: JSON.stringify({ [b.dataset.use!]: b.dataset.v === "1" }) });
      if (s) s = { ...s, ...r };
      mapDataChanged();
      draw();
    } catch (e) { toast((e as Error).message); }
  });
  // What's kept, on the map (also inside Archmarshal: its height map).
  on("[data-kept-show]", () => {
    document.querySelector<HTMLDialogElement>("#settingsDialog")?.close();
    void import("../map/kept-layer").then((k) => k.showKept()).catch((e) => toast((e as Error).message));
  });
  if (!s || s.managed) return;
  const m = s;
  on("[data-folder]", (b) => void chooseFolder(b.dataset.folder as MapPlace | "main"));
  on("[data-main]", (b) => void backToMain(b.dataset.main as MapPlace));
  on("[data-get]", (b) => void post(`/api/maps/pieces/${b.dataset.get}`));
  on("[data-stop]", (b) => void del(`/api/maps/pieces/${b.dataset.stop}`));
  on("[data-unmove]", (b) => void del(`/api/maps/move/${b.dataset.unmove}`));
  on("[data-delete]", async (b) => {
    const p = m.pieces.find((x) => x.id === b.dataset.delete);
    if (!p?.have) return;
    if (await askConfirm({ title: `Delete ${PIECES[p.id].name.toLowerCase()}?`, text: `Its ${size(p.have.bytes)} are removed from the drive and can be downloaded again.`, ok: "Delete", danger: true })) {
      await del(`/api/maps/pieces/${p.id}/files`); mapDataChanged();
    }
  });
  on("[data-photon]", (b) => void post("/api/maps/photon", { java: b.dataset.photon === "found" ? undefined : b.dataset.photon }).then(() => { if (s?.photon.state === "none" && !s.photon.java.found && b.dataset.photon === "found") toast("No Java 21 or newer was found: pick Portable Java or Install Java."); }));
  on("[data-photon-start]", () => void post("/api/maps/photon/start").then(mapDataChanged));
  on("[data-photon-stop]", () => void post("/api/maps/photon/stop").then(mapDataChanged));
  on("[data-photon-remove]", async () => {
    if (await askConfirm({ title: "Remove search's program?", text: "Photon, and a portable Java if there is one, are removed. The search database stays: setting search up again takes a minute.", ok: "Remove", danger: true })) {
      await del("/api/maps/photon"); mapDataChanged();
    }
  });
  on("[data-rate]", (b) => void put({ rate: Number(b.dataset.rate) }));
  on("[data-night]", (b) => void put({ night: { ...m.night, on: b.dataset.night === "1" } }));
  on("[data-hour]", (b) => {
    const which = b.dataset.hour as "from" | "to";
    toggleMenu(b, Array.from({ length: 24 }, (_, h) => ({ id: String(h), icon: m.night[which] === h ? "check" : "clock", label: hour(h), run: () => void put({ night: { ...m.night, [which]: h } }) })));
  });
  on("[data-pause]", () => void put({ paused: !m.paused }));
  on("[data-area-remove]", (b) => void del(`/api/maps/areas/${b.dataset.areaRemove}`));
  on("[data-area-open]", () => { area.open = true; draw(); el.querySelector<HTMLInputElement>("#mapsAreaQ")?.focus(); });
  on("[data-area-close]", () => { Object.assign(area, { open: false, places: null, error: "" }); draw(); });
  on("[data-zoom]", (b) => { area.zoom = Number(b.dataset.zoom); askHaves(); draw(); });
  on("[data-area-save]", (b) => {
    const p = area.places?.[Number(b.dataset.areaSave)];
    if (!p) return;
    Object.assign(area, { open: false, places: null, q: "", error: "" });
    void post("/api/maps/areas", { name: p.name.split(",")[0], bounds: p.bounds, maxZoom: area.zoom });
  });
  const q = el.querySelector<HTMLInputElement>("#mapsAreaQ");
  if (q) q.oninput = () => { area.q = q.value; const go = el.querySelector<HTMLButtonElement>("[data-area-find] button[type=submit]"); if (go) go.disabled = area.busy || !q.value.trim(); };
  const form = el.querySelector<HTMLFormElement>("[data-area-find]");
  if (form) form.onsubmit = async (e) => {
    e.preventDefault();
    if (!area.q.trim()) return;
    Object.assign(area, { busy: true, error: "" }); draw();
    try { area.places = (await api<{ places: Place[] }>(`/api/maps/place?q=${encodeURIComponent(area.q.trim())}`)).places; haves.clear(); askHaves(); }
    catch (err) { area.error = (err as Error).message; }
    area.busy = false; draw();
  };
}

/** A folder for map data (the main one, or a piece's own): picked in the planner's folder browser, where a path can be
 *  typed too. A piece whose files are there already is asked about: move them along, or start afresh there. */
async function chooseFolder(which: MapPlace | "main") {
  if (!s) return;
  const name = which === "main" ? "map data" : PLACES[which].toLowerCase();
  const got = await pickFolder({ title: `Choose a folder for ${name}`, note: which === "main" ? "A big drive is best: the downloads take about 300 GB." : DISK[which], providers: ["local"] });
  if (!got) return;
  const to = got.id;
  if (which === "main") {
    const has = s.folder && (s.pieces.some((p) => p.have) || s.terrain.tiles > 0);
    const move = has ? await askConfirm({ title: "Move the map data there?", text: `What's downloaded is moved to ${to}, piece by piece (a move on the same drive is instant). Pieces with a folder of their own stay where they are.`, ok: "Move it", cancel: "Don't move" }) : false;
    if (has && !move && !await askConfirm({ title: "Start afresh there?", text: "The files stay where they are, and the pieces are downloaded again into the new folder.", ok: "Use the new folder" })) return;
    return put({ folder: to, move });
  }
  return placeTo(which, to);
}
async function backToMain(p: MapPlace) { return placeTo(p, null); }

/** A piece to another folder: its files moved along, or left (and the piece got again there). */
async function placeTo(p: MapPlace, to: string | null) {
  if (!s) return;
  const has = p === "terrain" ? s.terrain.tiles > 0 : !!s.pieces.find((x) => x.id === p)?.have;
  const where = to || "the main folder";
  if (has && await askConfirm({ title: `Move ${PLACES[p].toLowerCase()} there?`, text: `Its files are moved to ${where} (on the same drive that's instant; else they're copied, then deleted here). It's used from where it is until they're all in.`, ok: "Move them", cancel: "Don't move" })) {
    return post("/api/maps/move", { place: p, to });
  }
  if (has && !await askConfirm({ title: "Start afresh there?", text: `The files stay where they are, and ${PLACES[p].toLowerCase()} is downloaded again into ${where}.`, ok: "Use the new folder" })) return;
  await put({ folders: { [p]: to } });
  mapDataChanged();
}
