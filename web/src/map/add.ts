// The place panel in the map's sidebar (it took the place of the "add this spot" popup): opened by clicking the map, a
// search result, a saved place (its dot on the map, or its name in a list), or a stop of the plan. Like a maps app's: the place's picture, what it is, whether it's
// open, links, and the Add button, whose dialog adds it to the trip. The details come from the server
// (server/geo/place-info.ts); until they're there, the picture's place holds a drawing and a spinner turns below.
import { thumbsHtml } from "../taste/taste";
import * as L from "leaflet";
import type { GeoHit, PlaceInfo, PlacePicture, ReverseHit } from "../../../shared/types";
import { $$, api, closeOnBackdrop, esc } from "../core/dom";
import { fmtDate, fmtTime } from "../core/format";
import { showGallery } from "../core/lightbox";
import { type AppPrefs, prefs, setPrefs } from "../core/prefs";
import { wmoIcon } from "../itinerary/weather";
import { PIN } from "./place-search";
import { mapSearchBar } from "./search";
import { isStation, stationLines } from "./station-lines";
import { session, state } from "../core/state";
import { byTitleMap, itemLoc } from "../geo/item-loc";
import { distKm, stayLoc } from "../geo/locate";
import { addCustomPlace, addStop } from "./edit";
import { wireSaved } from "./saved-place";
import { map } from "./map";
import { ext, icon } from "../core/icons";
import { mapsName, pointUrl, searchUrl } from "../core/maps-links";

/** Puts text on the clipboard; also over plain http on the home network, where the clipboard API isn't offered. */
export async function copyText(text: string) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* not a secure page: the old way */ }
  const t = document.createElement("textarea");
  t.value = text; t.style.position = "fixed"; t.style.opacity = "0";
  document.body.append(t); t.select();
  try { return document.execCommand("copy"); } catch { return false; } finally { t.remove(); }
}

export const toMin = (t: string | undefined) => { const m = /^(\d{1,2}):(\d{2})/.exec(t || ""); return m ? +m[1] * 60 + +m[2] : null; };
const fromMin = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** The day whose stops (or stay city) are closest to a point. */
function nearestDay(pt: L.LatLng) {
  const byTitle = byTitleMap();
  let best = 0, bestD = Infinity;
  state.itinerary!.days.forEach((d, i) => {
    const stay = state.stays.find((s) => s.city === d.city);
    const locs = [...d.items.map((x) => itemLoc(x, d, byTitle)), stay && stayLoc(stay)];
    for (const l of locs) if (l) { const dist = distKm(pt, l); if (dist < bestD) { bestD = dist; best = i; } }
  });
  return best;
}

/** Right after the day's stop nearest to the new spot (before the stop after it); else an hour after the last stop. */
function defaultTime(di: number, pt?: L.LatLng) {
  const d = state.itinerary!.days[di], byTitle = byTitleMap();
  const timed = d.items.map((x) => ({ t: toMin(x.time), loc: itemLoc(x, d, byTitle) })).filter((s): s is { t: number; loc: typeof s.loc } => s.t != null);
  if (!timed.length) return "12:00";
  const located = pt ? timed.filter((s) => s.loc) : [];
  if (pt && located.length) {
    const near = located.reduce((a, b) => (distKm(pt, b.loc!) < distKm(pt, a.loc!) ? b : a));
    const next = Math.min(...timed.map((s) => s.t).filter((t) => t > near.t), Infinity);
    return fromMin(Math.min(near.t + 45, next === Infinity ? 23 * 60 : Math.round((near.t + next) / 2)));
  }
  return fromMin(Math.min(Math.max(...timed.map((s) => s.t)) + 60, 23 * 60));
}

export interface PlacePreset {
  name?: string; label?: string; fromList?: boolean;
  /** One of the saved places, by its title: its star, list, Skip (and Rename, Remove) instead of adding it again. */
  saved?: string;
  /** A search result: what's known about it already (what it is, its address, its OpenStreetMap id). */
  hit?: GeoHit;
  /** It has a pin on the map already (one of the search's results): no other is drawn. */
  pinned?: boolean;
  /** The map goes there, zoomed in (a search result); a spot clicked on the map only comes out from under the panel. */
  go?: boolean;
  /** A town or village as a whole (its name clicked on the map): about it, not about the spot its name stands on.
   *  `area`: what it is (country, state, city, town…): its outline is drawn, and the map shows all of a country or state. */
  wide?: boolean; area?: string;
  /** A stop of the plan: it's shown, not added (no form), and its link into the maps app is the stop's own. */
  inPlan?: boolean; mapsUrl?: string;
}

/** Names the spot at the level you're looking at: zoomed out on a region you mean the town, not the shop under the cursor. */
function pickName(r: ReverseHit) {
  const z = map!.getZoom(), want = z >= 16 ? "place" : z >= 13 ? "area" : "town";
  const options = r.options || [];
  return options.find((o) => o.level === want) || (want === "area" && options.find((o) => o.level === "town")) || options[0];
}

/** The picture's place while there's none (yet, or at all): a skyline with a pin, in the app's colours. */
const PLACEHOLDER = `<svg class="plc-ph" viewBox="0 0 400 200" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
  <circle cx="318" cy="52" r="20" opacity=".35"/><path d="M0 200V150l40-22 46 30 52-44 60 40 44-26 62 34 96-40v78z" opacity=".22"/>
  <path d="M28 200v-62h30v-22h26v84zM96 200v-96h14v-16h20v16h14v96zM156 200v-54h34v54zM204 200v-118l22-14 22 14v118zM262 200v-70h20v-12h18v82zM312 200v-44h40v44z" opacity=".5"/>
  <path d="M226 96c-9 0-16 7-16 16 0 12 16 30 16 30s16-18 16-30c0-9-7-16-16-16zm0 22a6 6 0 110-12 6 6 0 010 12z" opacity=".95"/></svg>`;
/** The weather in words, by its WMO code. */
const weatherWords = (code: number) => (code === 0 ? "Clear" : code <= 2 ? "Partly cloudy" : code === 3 ? "Cloudy" : code <= 48 ? "Fog" : code <= 57 ? "Drizzle" : code <= 67 ? "Rain"
  : code <= 77 ? "Snow" : code <= 82 ? "Showers" : code <= 86 ? "Snow showers" : "Thunderstorm");

/** The pin of the place the panel is about, and (a country, a state, a town) its outline. */
let spot: L.Marker | null = null, outline: L.GeoJSON | null = null;
const unmark = () => { spot?.remove(); spot = null; outline?.remove(); outline = null; };
/** Which panel is open (a newer one, or a closed one, takes no late answers). */
let opened = 0;

/** "Open · Closes 20:00", "Closed · Opens 07:00 Mon". */
const openLine = (r: GeoHit) => (r.open
  ? `<em class="${r.open.now ? "open" : "closed"}">${r.open.now ? "Open" : "Closed"}</em>${r.open.until ? ` · ${r.open.now ? "Closes" : "Opens"} ${esc(fmtTime(r.open.until))}${r.open.day ? ` ${esc(r.open.day)}` : ""}` : r.open.now ? " · 24 hours" : ""}`
  : "");

/**
 * The place panel, in the map's sidebar: what a spot is (a search result, a click on the map, or a saved place's "Add to
 * a day"), with its picture, what's known about it, links, and the button that adds it to the trip.
 */
export function openPlacePanel(latlng: L.LatLng, preset: PlacePreset = {}) {
  const bar = mapSearchBar();
  if (!map || !bar) return;
  const mine = ++opened, it = state.itinerary;
  /** A country or a state: too big for a pin, or for the map to zoom in on. */
  const big = /^(country|state|province|continent)$/.test(preset.area || "");
  const di = it ? session.selectedDay ?? nearestDay(latlng) : 0;
  const coords = `${latlng.lat.toFixed(5)}, ${latlng.lng.toFixed(5)}`;
  const el = document.createElement("div");
  el.className = "plc";
  el.innerHTML = `
    <div class="plc-hero loading" data-hero>${PLACEHOLDER}<div data-pic></div></div>
    <div class="plc-head">
      <div>
        <div class="plc-title" role="heading" aria-level="3" data-title>${esc(preset.name || "")}</div>
        <div class="plc-sub" data-sub></div>
        <div class="plc-sub plc-hours" data-open hidden></div>
      </div>
      <div class="plc-now" data-now hidden></div>
    </div>
    <div class="plc-acts">
      <button type="button" class="plc-act main" data-to-add>${icon(it ? "plus" : "star")}<span>${it ? "Add" : "Must-see"}</span></button>
      <button type="button" class="plc-act plc-must${it ? "" : " main"}" data-saved-must hidden>${icon("star")}<span>Must-see</span></button>
      <a class="plc-act" data-site target="_blank" rel="noopener" hidden>${icon("globe")}<span>Website</span></a>
      <a class="plc-act" data-maps target="_blank" rel="noopener" title="Open in ${esc(mapsName())}: reviews, photos, directions">${icon("external")}<span>Maps</span></a>
      <button type="button" class="plc-act" data-copy title="Copy the address">${icon("copy")}<span>Copy</span></button>
      <span class="plc-rate" data-rate></span>
    </div>
    <div class="plc-saved" data-saved hidden></div>
    <div class="name-options plc-as" data-options></div>
    <ul class="plc-rows" data-rows></ul>
    <p class="plc-about" data-about hidden></p>
    <div class="plc-lines" data-lines hidden></div>
    <div class="plc-photos" data-photos hidden></div>
    <button type="button" class="plc-pics-on" data-pics-on hidden>${icon("image")} Show pictures from Wikipedia and Wikimedia Commons</button>
    <div class="plc-loading" data-wait role="status" aria-label="Looking up details"><i class="ps-spin" aria-hidden="true"></i></div>`;
  const q = <T extends HTMLElement = HTMLElement>(sel: string) => el.querySelector<T>(sel)!;
  /** What the place is called (a clicked spot: as which of the things there it's taken). */
  let name = preset.name || "";
  if (preset.inPlan || (preset.saved && !it)) q("[data-to-add]").hidden = true;
  if (preset.saved) wireSaved(el, preset.saved, { reopen: (n) => openPlacePanel(latlng, { ...preset, name: n, saved: n, go: false }), close: () => bar.closePlace() });

  // What's known: from the search result, then from the lookups as they answer.
  let address = preset.label || "", hit: GeoHit | null = preset.hit || null;
  /** The address a place added from here is saved with (the short one, where there is one). */
  let saveAs = preset.label || "";
  let id = preset.hit?.id || "", cc = preset.hit?.cc || "", city = "";
  /** What a clicked spot can be taken as (the thing there, what it lies in, the area, the town), and which it is. */
  let options: ReverseHit["options"] = [], chosen = preset.name || "";
  /** Its words and pictures; whether something is still being looked up; whether the week's hours are unfolded. */
  let info: PlaceInfo | null = null, waiting = true, hoursOpen = false, asked = 0;
  const row = (ic: Parameters<typeof icon>[0], html: string) => (html ? `<li>${icon(ic)}<div>${html}</div></li>` : "");
  /** Times as set in Settings ("2:30 pm"). */
  const times = (s: string) => s.replace(/\b\d{1,2}:\d{2}\b/g, (t) => fmtTime(t));
  /** Whether it's open, with the arrow that unfolds the week (today first) and the rules for other times of the year. */
  function hoursRow() {
    if (!hit?.hours) return "";
    const week = hit.week?.length ? `<table class="plc-week">${hit.week.map((d, i) => `<tr${i === 0 ? ' class="today"' : ""}><th>${esc(d.day)}</th><td>${esc(times(d.hours))}</td></tr>`).join("")}</table>` : `<span class="plc-dim">${esc(hit.hours)}</span>`;
    const rules = hit.rules?.length ? `<div class="plc-rules"><b>Through the year</b>${hit.rules.map((r) => `<span>${esc(times(r))}</span>`).join("")}</div>` : "";
    return `<button type="button" class="plc-hours-btn" data-hours aria-expanded="${hoursOpen}" title="${hoursOpen ? "Hide the week" : "Show the whole week"}"><span>${openLine(hit) || "Opening hours"}</span>${icon("chevronDown")}</button>
      <div class="plc-hours-more"${hoursOpen ? "" : " hidden"}>${week}${rules}</div>`;
  }
  function draw() {
    q("[data-title]").textContent = name || (waiting ? "Looking up this spot…" : "This spot");
    if (mine === opened && name) bar!.namePlace(name);
    // (What it is: its kind and address, else Wikipedia's few words for it, "Capital of Hungary".)
    const what = info?.about?.desc || "";
    q("[data-sub]").textContent = [hit?.type, hit?.address].filter(Boolean).join(" · ") || (what ? what[0].toUpperCase() + what.slice(1) : "");
    const open = hit ? openLine(hit) : "";
    q("[data-open]").innerHTML = open; q("[data-open]").hidden = !open;
    const site = q<HTMLAnchorElement>("[data-site]");
    site.hidden = !hit?.website; if (hit?.website) { site.href = hit.website; site.title = hit.website; }
    q<HTMLAnchorElement>("[data-maps]").href = preset.mapsUrl ? preset.mapsUrl : name ? searchUrl([name, hit?.address || address].filter(Boolean).join(", "), latlng) : pointUrl(latlng, "");
    q("[data-wait]").hidden = !waiting;
    // Your taste: a thumb for the place (not for a town, a region or a country).
    const rate = name && !preset.wide && !preset.area ? thumbsHtml({ name, lat: latlng.lat, lng: latlng.lng, kind: hit?.kind, what: hit?.type, city, cc }) : "";
    if (q("[data-rate]").dataset.for !== `${name}|${hit?.kind || ""}|${city}`) { q("[data-rate]").dataset.for = `${name}|${hit?.kind || ""}|${city}`; q("[data-rate]").innerHTML = rate; }
    q("[data-rows]").innerHTML = [
      row("pin", address || !waiting ? `<span class="plc-sel">${esc(address || coords)}</span>` : ""),
      row("clock", hoursRow()),
      row("call", hit?.phone ? `<a href="tel:${esc(hit.phone.replace(/[^\d+]/g, ""))}">${esc(hit.phone)}</a>` : ""),
      row("globe", hit?.website ? `<a href="${esc(hit.website)}" target="_blank" rel="noopener">${esc(hit.website.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, ""))}${ext()}</a>` : ""),
      row("info", hit?.facts?.length ? esc(hit.facts.join(" · ")) : ""),
    ].join("");
  }
  q("[data-rows]").onclick = (e) => { if ((e.target as HTMLElement).closest("[data-hours]")) { hoursOpen = !hoursOpen; draw(); } };
  /** Words and pictures from Wikimedia. */
  function drawInfo() {
    const credit = (p: PlacePicture) => [p.author, p.licence].filter(Boolean).join(" · ");
    const hero = q("[data-hero]"), pic = info?.picture, more = info?.photos || [];
    // (The picture's place is always there, with a drawing until, or instead of, the picture: nothing jumps.)
    hero.classList.toggle("loading", waiting);
    q("[data-pic]").innerHTML = !pic ? "" : `<button type="button" data-shot="0" title="${esc(pic.title)}"><img src="${esc(pic.url)}" alt="${esc(pic.title)}" loading="lazy"></button><a href="${esc(pic.page)}" target="_blank" rel="noopener" title="The picture's page on Wikimedia Commons, with its licence">${esc(credit(pic) || "Wikimedia Commons")}</a>`;
    const now = q("[data-now]");
    now.hidden = !info?.now;
    if (info?.now) {
      const t = prefs.app.temp === "f" ? `${Math.round(info.now.temp * 9 / 5 + 32)}°F` : `${Math.round(info.now.temp)}°C`;
      now.innerHTML = `${wmoIcon(info.now.code)}<span>${weatherWords(info.now.code)} · ${t.replace("-", "−")}</span><span title="The time there now">${esc(fmtTime(info.now.time))}</span>`;
    }
    const about = q("[data-about]");
    about.hidden = !info?.about;
    if (info?.about) about.innerHTML = `${esc(info.about.text)} <a href="${esc(info.about.url)}" target="_blank" rel="noopener">Wikipedia${ext()}</a>`;
    const photos = q("[data-photos]"), all = [...(pic ? [pic] : []), ...more];
    photos.hidden = !more.length;
    // Said apart: the place's own photos, its chain's, and those only taken close by. (Each a grid of up to six; the
    // last one says how many more there are, and all of them open in the viewer.)
    const grid = (title: string, from: PlacePicture["from"]) => {
      const mine = more.map((p, i) => ({ p, i })).filter((x) => x.p.from === from), tiles = mine.slice(0, 6), rest = mine.length - tiles.length;
      return !mine.length ? "" : `<b>${esc(title)}</b><div class="n${Math.min(tiles.length, 3)}">${tiles.map(({ p, i }, k) => `<button type="button" data-shot="${i + (pic ? 1 : 0)}" title="${esc(p.title)}"><img src="${esc(p.url)}" alt="${esc(p.title)}" loading="lazy">${rest && k === tiles.length - 1 ? `<span>+${rest}</span>` : ""}</button>`).join("")}</div>`;
    };
    photos.innerHTML = grid(pic ? "More photos" : "Photos", undefined) + grid(`About ${info?.chain || "the chain"}`, "chain") + grid("Photos taken nearby", "near");
    for (const b of el.querySelectorAll<HTMLElement>("[data-shot]")) b.onclick = () => showGallery(all.map((p) => ({ src: p.url, caption: [p.title, credit(p)].filter(Boolean).join(" · "), open: p.page, openLabel: "Open on Wikimedia Commons" })), +b.dataset.shot!);
    q("[data-pics-on]").hidden = !info || info.pictures === "on";
  }
  /** What's known about the spot as it's taken now (its details, words and pictures): asked for, with a note meanwhile. */
  async function details() {
    const now = ++asked;
    waiting = true; draw(); q("[data-hero]").classList.add("loading");
    try {
      const got = await api<PlaceInfo>(`/api/place?${new URLSearchParams({ lat: latlng.lat.toFixed(6), lng: latlng.lng.toFixed(6), name: chosen || name, ...(id ? { id } : preset.wide || options.length ? { wide: "1", ...(big ? { km: preset.area === "country" ? "3000" : "700" } : {}) } : { find: "1" }), ...(cc ? { cc } : {}), ...(city ? { city } : {}) })}`);
      if (mine !== opened || now !== asked) return;
      if (got.hit) hit = { ...(hit || got.hit), ...got.hit, name: hit?.name || got.hit.name, label: hit?.label || got.hit.label, ...(got.hit.address ? {} : { address: hit?.address }) };
      if (!address && got.hit?.label) { address = got.hit.label; saveAs ||= [got.hit.address, got.hit.label.split(", ").at(-1)].filter(Boolean).join(", "); }
      info = got;
    } catch { /* offline: the panel stays as it is */ }
    if (mine !== opened || now !== asked) return;
    waiting = false;
    draw(); drawInfo();
    lines();
  }
  /** A station: the lines that call there, each opening its own view (from which the arrow comes back here). */
  let linesOf = "";
  function lines() {
    const box = q("[data-lines]"), kind = hit?.kind || "", key = `${name}|${kind}`;
    if (!isStation(kind)) { box.hidden = true; box.innerHTML = ""; linesOf = ""; return; }
    if (key === linesOf) return;
    linesOf = key;
    stationLines(box, hit ? { lat: hit.lat, lng: hit.lng } : latlng, kind, name, () => openPlacePanel(latlng, { ...preset, go: false }));
  }
  /** A clicked spot taken as one of the things it can be: named so, with that thing's details. */
  function choose(as: string) {
    const o = options.find((x) => x.name === as);
    name = as; chosen = as;
    id = o?.id || "";
    hit = o?.id ? { lat: latlng.lat, lng: latlng.lng, name, label: address, country: "", cc, kind: o.kind || "", id: o.id } : null;
    info = null; hoursOpen = false;
    for (const x of $$("[data-name]", el)) x.classList.toggle("on", x.dataset.name === name);
    drawInfo();
    details();
  }

  draw();
  if (preset.name) details();
  else {
    api<ReverseHit>(`/api/reverse?lat=${latlng.lat}&lng=${latlng.lng}`).then((r) => {
      if (mine !== opened) return;
      address = r.label || r.short || ""; saveAs = r.short || r.label || "";
      cc = r.cc || ""; city = r.city || ""; options = r.options || [];
      if (options.length > 1) q("[data-options]").innerHTML = options.map((o) => `<button type="button" data-name="${esc(o.name)}" title="${o.level}">${esc(o.name)}</button>`).join("");
      const first = name ? "" : pickName(r)?.name || r.name || "";
      if (first) choose(first); else { waiting = false; draw(); }
    }).catch(() => { if (mine === opened) { address = ""; waiting = false; draw(); } });
  }

  q("[data-to-add]").onclick = () => addDialog();
  q<HTMLButtonElement>("[data-copy]").onclick = async (e) => {
    const b = e.currentTarget as HTMLButtonElement;
    const ok = await copyText(address || coords);
    b.querySelector("svg")!.outerHTML = icon(ok ? "check" : "x");
    b.title = ok ? "Copied" : "Couldn't copy: select the text instead";
    setTimeout(() => { if (b.isConnected) { b.querySelector("svg")!.outerHTML = icon("copy"); b.title = "Copy the address"; } }, 1500);
  };
  q("[data-options]").onclick = (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-name]");
    if (b) choose(b.dataset.name!);
  };
  q("[data-pics-on]").onclick = async () => {
    try { setPrefs(await api<{ app: AppPrefs }>("/api/settings", { method: "POST", body: JSON.stringify({ app: { placePictures: true } }) })); } catch { return; }
    q("[data-pics-on]").hidden = true;
    details();
  };
  /** The Add button's dialog: the name (as it'll be in the trip), with a plan the day and time, and a note. Escape or a
   *  click outside closes it without adding. */
  function addDialog() {
    const d = document.createElement("dialog");
    d.className = "keys-dialog ask-dialog add-dialog";
    d.innerHTML = `<form method="dialog" class="ask-form add-form">
        <h3>${icon(it ? "plus" : "star")}${it ? "Add to the itinerary" : "Add as a must-see place"}</h3>
        <p class="ask-text">${esc((hit?.address ? [hit.type, hit.address].filter(Boolean).join(" · ") : address) || coords)}</p>
        <label class="ask-label">Name<input name="placeName" class="ask-input" required value="${esc(name)}"></label>
        ${it ? `<div class="add-row">
          <label class="ask-label">Day<select name="day">${it.days.map((day, i) => `<option value="${i}" ${i === di ? "selected" : ""}>${esc(fmtDate(day.date) || `Day ${i + 1}`)} · ${esc(day.city)}</option>`).join("")}</select></label>
          <label class="ask-label">Time<input name="time" type="time" value="${defaultTime(di, latlng)}"></label>
        </div>` : ""}
        <label class="ask-label">Note<input name="desc" class="ask-input" placeholder="Optional"></label>
        <div class="ask-acts"><button type="button" class="btn" data-no>Cancel</button><button type="submit" class="btn solid" value="ok">${it ? "Add" : "Add must-see"}</button></div>
      </form>`;
    document.body.append(d);
    closeOnBackdrop(d);
    const form = d.querySelector<HTMLFormElement>("form")!;
    const field = <T extends HTMLElement = HTMLInputElement>(n: string) => form.elements.namedItem(n) as T;
    const daySelect = field<HTMLSelectElement>("day"), timeInput = field("time");
    if (it) daySelect.onchange = () => { timeInput.value = defaultTime(+daySelect.value, latlng); };
    d.querySelector<HTMLButtonElement>("[data-no]")!.onclick = () => d.close();
    d.addEventListener("close", () => d.remove());
    form.onsubmit = (e) => {
      e.preventDefault();
      const called = field("placeName").value.trim(); if (!called) return;
      const pos = { lat: +latlng.lat.toFixed(5), lng: +latlng.lng.toFixed(5) }, desc = field("desc").value.trim();
      d.close();
      bar!.closePlace();
      if (it) addStop(+daySelect.value, { time: timeInput.value || defaultTime(+daySelect.value), place: called, description: desc, fromList: !!preset.fromList, ...pos });
      else addCustomPlace({ title: called, note: desc, address: saveAs, ...pos });
    };
    d.showModal();
    field("placeName").select();
  }

  // Into the sidebar, with its pin; the map moves so the spot isn't under the panel.
  unmark();
  map.closePopup();
  bar.showPlace(el, () => { if (mine === opened) { opened++; unmark(); } }, name);
  // A country, a state or a town: its outline (when OpenStreetMap has one), and all of a country or state in view.
  if (preset.area && name) {
    api<{ shape?: GeoJSON.GeoJsonObject; box?: [number, number, number, number] }>(`/api/boundary?${new URLSearchParams({ name, lat: latlng.lat.toFixed(5), lng: latlng.lng.toFixed(5), kind: preset.area })}`).then((b) => {
      if (mine !== opened || !b.shape || !map) return;
      outline?.remove();
      outline = L.geoJSON(b.shape, { interactive: false, style: { color: "#e8453c", weight: 2.5, dashArray: "1 7", lineCap: "round", fillColor: "#e8453c", fillOpacity: 0.05 } }).addTo(map);
      const cover = bar.covered();
      if (big && b.box) map.fitBounds([[b.box[0], b.box[1]], [b.box[2], b.box[3]]], { paddingTopLeft: [cover.left + 30, 50], paddingBottomRight: [30, cover.bottom + 30] });
    }).catch(() => { /* no outline: the panel is enough */ });
  }
  if (!preset.pinned && !big) spot = L.marker(latlng, { interactive: false, keyboard: false, zIndexOffset: 800, icon: L.divIcon({ className: "ps-pin-box", html: `<div class="ps-pin picked">${PIN}</div>`, iconSize: [0, 0] }) }).addTo(map);
  const { left, bottom } = bar.covered();
  if (preset.go) {
    const z = Math.max(map.getZoom(), 16);
    map.setView(map.unproject(map.project(latlng, z).subtract([left / 2, -bottom / 2]), z), z, { animate: true });
  } else map.panInside(latlng, { paddingTopLeft: [left + 50, 90], paddingBottomRight: [50, bottom + 50] });
}
