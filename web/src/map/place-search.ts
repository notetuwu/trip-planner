// The search bar on a map, like a maps app's: a round box with suggestions as they type (Photon only: Nominatim's rules
// don't allow a search per key press; what's in the map's view or near it first, with how far it is), an icon for what
// each is, arrow keys, ✕ to clear, and Esc to close them. An empty field offers the last searches and the common kinds
// of place. The first row searches the map's view for everything that matches ("McDonald's", "konbini", "Rathaus";
// Enter does the same when no suggestion is picked): red pins on the map with their names, and a list of results under
// the bar that stays open, each with what it is, its address, whether it's open, and its website (the places at once,
// their details when they come: server/geo/area-search.ts). A result's pin is a red dot with an icon for what it is;
// with its card pointed at, or picked, it's a drop pin with the name over it (pointed at on the map, the dot stays, with
// the name over it). After the map is moved, "Search this
// area" asks again, or the results follow the map by themselves when that's ticked.
// With results or a place to show, the bar is the top of a sidebar flush with the map's left edge (over a narrow map: a
// sheet along its bottom, the bar staying on top); the suggestions open over it. The host can show a place in it
// (showPlace: the main map's place panel): in the results' place, with a way back to them.
// An address (with a number, or in Japanese) is found instead: Enter goes to it, the other matches stay in the list.
// Used by the main map and by the Photos window's Place on map.
import * as L from "leaflet";
import type { GeoHit } from "../../../shared/types";
import { kindLabel, plainWord } from "../../../shared/place-kinds";
import { api, esc } from "../core/dom";
import { fmtTime } from "../core/format";
import { type IconName, icon } from "../core/icons";
import { mapsName, searchUrl } from "../core/maps-links";
import { prefs } from "../core/prefs";
import { countryCodes, distKm } from "../geo/locate";

/** A search result's icon, by what it is. */
const kindIcon = (k: string): IconName =>
  /station|halt|subway|train|tram_stop|platform|railway/.test(k) ? "train" : /bus/.test(k) ? "bus"
    : /hotel|hostel|guest_house|motel/.test(k) ? "hotel"
      : /restaurant|fast_food|food_court|biergarten/.test(k) ? "utensils" : /cafe|ice_cream/.test(k) ? "coffee"
        : /pharmacy|chemist|hospital|clinic|doctors/.test(k) ? "pill" : /townhall|museum|castle|monument|attraction|memorial|place_of_worship/.test(k) ? "landmark"
          : /supermarket|convenience|mall|department_store|bakery/.test(k) ? "shoppingBag"
            : /residential|primary|secondary|tertiary|trunk|motorway|footway|pedestrian|road|living_street|unclassified|service|path|street/.test(k) ? "route"
              : /city|town|village|suburb|neighbourhood|quarter|hamlet|district|state|country|county/.test(k) ? "map" : "pin";

/** The icon in a result's dot: what it is, or a plain point. */
const dotIcon = (k: string): IconName => { const i = kindIcon(k); return i === "pin" || i === "map" || i === "route" ? "dot" : i; };

export interface PlaceSearch {
  /** Empties the field, closes the results and takes the area's pins away (and calls onClear). */
  clear: () => void;
  /** Closes the suggestions; true when they were open. */
  close: () => boolean;
  /** Shows a place (the host's own view of it) in the sidebar, over the results, its name in the field; `onClose` when
   *  it's closed or replaced. The field's ✕ closes it (and the results); an arrow at the field's left goes back to them,
   *  or where `back` says (a line's view goes back to its station). */
  showPlace: (view: HTMLElement, onClose?: () => void, name?: string, back?: () => void) => void;
  closePlace: () => void;
  /** The place shown is called this now (a clicked spot is named once it's looked up). */
  namePlace: (name: string) => void;
  /** How much of the map the sidebar lies over: pixels from its left edge, or (as a sheet) from its bottom. */
  covered: () => { left: number; bottom: number };
}

/** How close (metres) two results of the same name are to be the same place. */
const SAME = 40;
/** The most results listed and pinned at once (the nearest the middle of the view). */
const MOST = 60;

/** Typed text that's an address rather than a kind of place (the same test as the server's). */
const addressLike = (q: string) => /\d/.test(q) || /[぀-ヿ㐀-鿿가-힯]/.test(q);

/** The kinds of place offered under an empty field: what's shown, what's searched, and the icon. */
const KINDS: [string, string, IconName][] = [
  ["Restaurants", "restaurants", "utensils"], ["Cafés", "cafes", "coffee"], ["Hotels", "hotels", "hotel"], ["Sights", "sights", "landmark"],
  ["Supermarkets", "supermarkets", "shoppingBag"], ["Cash machines", "atms", "coins"], ["Pharmacies", "pharmacies", "pill"], ["Toilets", "toilets", "toilet"],
];

// ---- The last searches (kept in this browser) ----
interface Recent { q: string; hit?: GeoHit }
const RECENT_KEY = "trip-planner-recent-searches", LIVE_KEY = "trip-planner-search-follows-map";
const recents = (): Recent[] => { try { const r = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"); return Array.isArray(r) ? r.filter((x) => x && typeof x.q === "string") : []; } catch { return []; } };
const saveRecents = (list: Recent[]) => { try { localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 6))); } catch { /* no storage: nothing kept */ } };
const remember = (r: Recent) => saveRecents([r, ...recents().filter((x) => plainWord(x.q) !== plainWord(r.q))]);

/** "350 m", "1.2 km", "48 km" (or miles, as set in Settings). */
function howFar(km: number) {
  if (prefs.app.units === "mi") { const mi = km / 1.609344; return mi < 0.1 ? `${Math.round(mi * 5280 / 50) * 50} ft` : mi < 10 ? `${mi.toFixed(1)} mi` : `${Math.round(mi)} mi`; }
  return km < 1 ? `${Math.max(10, Math.round(km * 100) * 10)} m` : km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km)} km`;
}

/** A result's second line: what it is and where ("Fast food · Lannova tř. 22"), or its label without the name. */
const about = (r: GeoHit) => [r.type, r.address].filter(Boolean).join(" · ")
  || r.label.replace(new RegExp(`^${r.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")},\\s*`), "");

/** The pin: a red drop with a white dot, its point on the place. */
export const PIN = `<svg viewBox="0 0 26 36" aria-hidden="true"><path d="M13 .8C6.3.8.9 6.1.9 12.8c0 8.900 12.1 22.2 12.1 22.2s12.100-13.300 12.100-22.200C25.1 6.100 19.700.800 13 .800z"/><circle cx="13" cy="12.800" r="4.600"/></svg>`;

export function placeSearch(form: HTMLFormElement, o: {
  map: () => L.Map | null; placeholder: string;
  /** A result picked; `pinned`: it's one of the area's, with its pin on the map. */
  onPick: (hit: GeoHit, pinned: boolean) => void; onClear?: () => void;
  /** Where the area's pins go (a layer of the map's own, else one of this search's). */
  layer?: () => L.LayerGroup | null;
}): PlaceSearch {
  form.classList.add("place-search");
  form.setAttribute("role", "search");
  form.autocomplete = "off";
  form.innerHTML = `<div class="ps-top"><div class="ps-box"><button type="button" class="ps-btn ps-backbtn" title="Back to the results" aria-label="Back to the results" hidden>${icon("arrowLeft")}</button><input type="search" placeholder="${esc(o.placeholder)}" aria-label="${esc(o.placeholder)}">
      <button type="button" class="ps-btn ps-go" title="Search" aria-label="Search">${icon("search")}</button>
      <button type="button" class="ps-clear" title="Clear" aria-label="Clear" hidden>${icon("x")}</button></div>
    <ul role="listbox" hidden></ul></div>
    <div class="ps-sheet" hidden>
    <div class="ps-panel" hidden>
      <div class="ps-panel-head"><b>Results</b><span class="ps-count"></span><button type="button" class="ps-fold" title="Hide the list" aria-label="Hide the list" aria-expanded="true">${icon("chevronDown")}</button></div>
      <div class="ps-note" hidden></div>
      <ol class="ps-cards"></ol>
      <label class="ps-live"><input type="checkbox"> Update results when map moves</label>
    </div>
    <div class="ps-place" hidden>
      <div class="ps-place-body"></div>
    </div></div>`;
  const again = document.createElement("button");
  again.type = "button"; again.className = "ps-again"; again.hidden = true;
  again.innerHTML = `${icon("search")} Search this area`;
  form.after(again);
  const q = <T extends HTMLElement>(sel: string) => form.querySelector<T>(sel)!;
  const query = q<HTMLInputElement>("input[type=search]"), results = q<HTMLUListElement>("ul"), clearBtn = q<HTMLButtonElement>(".ps-clear");
  const panel = q(".ps-panel"), cards = q<HTMLOListElement>(".ps-cards"), count = q(".ps-count"), note = q(".ps-note"), fold = q<HTMLButtonElement>(".ps-fold");
  const live = q<HTMLInputElement>(".ps-live input");
  const sheet = q(".ps-sheet"), place = q(".ps-place"), placeBody = q(".ps-place-body");
  /** The place the host shows, and what to call when it goes. */
  let placeOn = false, placeGone: (() => void) | null = null;
  /** What the place shown is called: the field says so, as it says what the results are of. */
  let placeName = "";
  /** Where the arrow goes from the view shown, when not to the results (a line back to its station). */
  let placeBack: (() => void) | null = null;
  const backBtn = q<HTMLButtonElement>(".ps-backbtn");
  /** A result is being handed to the host (which may show it as the place). */
  let picking = false;
  try { live.checked = localStorage.getItem(LIVE_KEY) === "1"; } catch { /* no storage */ }
  let hits: GeoHit[] = [], asked = 0, active = -1, typing = 0;
  const cache = new Map<string, GeoHit[]>();
  /** A search by name is under way: the list says so, with a spinner. */
  let busy = false;
  const loading = (yes: boolean) => { busy = yes; form.setAttribute("aria-busy", String(yes)); };
  const spinner = `<i class="ps-spin" aria-hidden="true"></i>`;
  const waiting = (text: string) => `<li class="muted ps-wait">${spinner}${text}</li>`;

  // ---- The area: what's searched, what was found, and its pins ----
  interface Area {
    q: string; hits: GeoHit[]; box: L.LatLngBounds; error: string;
    /** Still looking for places; then for their details ("" when done). */
    more: boolean; details: "" | "coming" | "none";
    /** How many were found before the nearest were kept. */
    total: number;
    /** Nothing in view: these are the matches elsewhere. */
    elsewhere: boolean;
  }
  let area: Area | null = null;
  /** The area's result the pointer or the arrow keys are on, and the one picked. */
  let lit = -1, picked: GeoHit | null = null;
  let pins: L.Marker[] = [];
  let own: L.LayerGroup | null = null, watching: L.Map | null = null;
  /** The map is moving to a result that was picked: that isn't the user moving on to another area. */
  let going = false, moved = 0;
  const pinLayer = () => o.layer?.() || (own ||= o.map() ? L.layerGroup().addTo(o.map()!) : null);
  const typed = () => query.value.trim();
  /** The map is hardly wider than the sidebar: what's found goes in a sheet along its bottom instead. */
  const tight = () => { const el = o.map()?.getContainer(); return !!el && el.clientWidth < 760; };
  /** What shows under the bar: the suggestions, else the place, else the results. With a place or results, the bar is
   *  the top of the sidebar (unless the results are folded away). */
  const layout = () => {
    // (The suggestions lie over whatever shows: it isn't hidden for them.)
    place.hidden = !placeOn;
    panel.hidden = !area || placeOn;
    sheet.hidden = place.hidden && panel.hidden;
    // (Back to the results: the arrow at the bar's left, while a place shows over them.)
    backBtn.hidden = !(placeOn && (area || placeBack));
    backBtn.title = placeBack ? "Back" : "Back to the results"; backBtn.setAttribute("aria-label", backBtn.title);
    form.classList.toggle("ps-tight", tight());
    form.classList.toggle("open", !sheet.hidden && (placeOn || !panel.classList.contains("folded")));
  };
  const closeList = () => { results.hidden = true; layout(); };
  function setFolded(folded: boolean) {
    panel.classList.toggle("folded", folded);
    fold.setAttribute("aria-expanded", String(!folded));
    fold.title = folded ? "Show the list" : "Hide the list"; fold.setAttribute("aria-label", fold.title);
    layout();
  }
  /** How much of the map the sidebar lies over (as it is, or as it will be once there's something to show). */
  function covered(soon = false) {
    const el = o.map()?.getContainer();
    if (!el || (!soon && !form.classList.contains("open") && sheet.hidden)) return { left: 0, bottom: 0 };
    if (tight()) return { left: 0, bottom: soon ? Math.round(el.clientHeight * 0.46) : sheet.offsetHeight };
    return { left: soon || form.classList.contains("open") ? Math.max(form.offsetWidth, 380) : 0, bottom: 0 };
  }
  /** The part of the map that isn't under the sidebar: that's where a search looks. */
  function visibleBounds(m: L.Map) {
    const size = m.getSize(), c = covered(true);
    if (size.x - c.left < 200 || size.y - c.bottom < 160) return m.getBounds();
    return L.latLngBounds(m.containerPointToLatLng([c.left, size.y - c.bottom]), m.containerPointToLatLng([size.x, 0]));
  }
  function closePlace() {
    if (!placeOn) return;
    placeOn = false;
    const gone = placeGone; placeGone = null;
    placeBody.replaceChildren();
    gone?.();
    unpick(); // (back at the results: none of them is the picked one any more)
    // The field says again what the results are of; with none, it's empty.
    placeName = ""; placeBack = null;
    query.value = area ? area.q : "";
    clearBtn.hidden = !area;
    layout();
  }
  /** The place shown is called this (a clicked spot's name comes after it's shown, and changes with what it's taken as):
   *  the field says so, unless something is being typed there. */
  function namePlace(name: string) {
    if (!placeOn || name === placeName) return;
    const typing = document.activeElement === query && typed() !== placeName;
    placeName = name;
    if (!typing) { query.value = name; clearBtn.hidden = false; }
  }
  function unpick() {
    if (!picked) return;
    picked = null;
    area?.hits.forEach((_, i) => { cards.children[i]?.classList.remove("picked"); pins[i]?.getElement()?.querySelector(".ps-pin")?.classList.remove("picked"); pins[i]?.setZIndexOffset(-300); });
  }
  function showPlace(view: HTMLElement, onClose?: () => void, name = "", back?: () => void) {
    const gone = placeGone; placeGone = null;
    gone?.();
    if (!picking) unpick(); // (another spot than the result that was picked)
    placeOn = true; placeGone = onClose || null;
    placeBack = back || null;
    placeName = name;
    query.value = name; clearBtn.hidden = false;
    placeBody.replaceChildren(view);
    place.scrollTop = 0;
    closeList();
  }
  backBtn.onclick = () => { if (placeBack) placeBack(); else closePlace(); };

  const row = (r: GeoHit, attr: string, on: boolean, from: L.LatLng | null, text: string) => {
    const at = text ? r.name.toLowerCase().indexOf(text.toLowerCase()) : -1;
    const name = at < 0 ? esc(r.name) : `${esc(r.name.slice(0, at))}<mark>${esc(r.name.slice(at, at + text.length))}</mark>${esc(r.name.slice(at + text.length))}`;
    const km = from ? distKm(from, r) : Infinity;
    return `<li ${attr} role="option" aria-selected="${on}"${on ? ' class="active"' : ""}>${icon(kindIcon(r.kind || ""))}<div><b>${name}</b><span>${r.near ? "The number wasn't found: the street or area · " : ""}${esc(about(r))}</span></div>${km < 2000 ? `<small>${howFar(km)}</small>` : ""}</li>`;
  };

  /** The suggestions: the area search first (while typing), then what was found by name; under an empty field, the
   *  last searches and the common kinds of place. */
  function show() {
    const text = typed(), from = o.map()?.getCenter() || null;
    if (area && text === area.q) return closeList(); // (the results of exactly this are what shows)
    if (placeOn && text === placeName && !hits.length) return closeList(); // (the place shown is what this is)
    if (!text) {
      const last = recents();
      results.innerHTML = last.map((r, i) => `<li data-recent="${i}" role="option"${i === active ? ' class="active"' : ""}>${icon("history")}<div><b>${esc(r.q)}</b><span>${r.hit ? esc(about(r.hit)) : esc(kindLabel(r.q) || "Searched on the map")}</span></div><button type="button" class="ps-forget" data-forget="${i}" title="Remove from the list" aria-label="Remove ${esc(r.q)} from the list">${icon("x")}</button></li>`).join("")
        + `<li class="ps-kinds">${KINDS.map(([label, word, ic]) => `<button type="button" data-kind="${word}">${icon(ic)}${label}</button>`).join("")}</li>`;
    } else {
      const label = kindLabel(text);
      const areaRow = text.length >= 2 ? `<li data-area class="ps-area-row${active === -1 ? " active" : ""}" role="option">${icon("search")}<div><b>${esc(label || text)}</b><span>${addressLike(text) ? "Find this address" : label ? `“${esc(text)}” · search in this area` : "Search in this area"}</span></div></li>` : "";
      results.innerHTML = areaRow + (hits.length ? hits.map((r, i) => row(r, `data-r="${i}"`, i === active, from, text)).join("") : busy ? waiting("Searching…") : "");
    }
    results.hidden = !results.innerHTML;
    layout();
  }

  /** "Open · Closes 20:00", "Closed · Opens 07:00 Mon"; "" when the hours aren't known. */
  const openLine = (r: GeoHit) => (r.open
    ? `<em class="${r.open.now ? "open" : "closed"}">${r.open.now ? "Open" : "Closed"}</em>${r.open.until ? ` · ${r.open.now ? "Closes" : "Opens"} ${esc(fmtTime(r.open.until))}${r.open.day ? ` ${esc(r.open.day)}` : ""}` : r.open.now ? " · 24 hours" : ""}`
    : r.hours ? esc(r.hours) : "");

  /** The results panel: its heading and a card per place. */
  function showArea() {
    if (!area) return layout();
    const n = area.hits.length, label = kindLabel(area.q);
    count.innerHTML = area.more && !n ? `${spinner}Searching this area…`
      : `${area.more ? spinner : ""}${area.elsewhere ? "Not in this area · elsewhere" : `${n}${area.total > n ? ` nearest of ${area.total}${area.total >= 50 ? "+" : ""}` : ""}${label ? ` · ${esc(label)}` : n === 1 ? " result" : " results"}`}`;
    const msg = !n && !area.more ? `Nothing ${label ? `of that kind` : `called “${esc(area.q)}”`} in this area.${area.error ? "" : " Zoom out or move the map, and search again."}` : "";
    note.innerHTML = [msg, area.error ? `<em>${esc(area.error)}</em>` : "", area.details === "coming" && n ? `${spinner}Looking up opening hours…` : "",
      area.details === "none" && n ? "Opening hours and websites aren't available right now." : ""].filter(Boolean).join(" ");
    note.hidden = !note.innerHTML;
    cards.innerHTML = area.hits.map((r, i) => {
      const hours = openLine(r);
      const site = r.website ? `<a class="ps-act" href="${esc(r.website)}" target="_blank" rel="noopener" title="${esc(r.website)}">${icon("globe")}<span>Website</span></a>` : "";
      const maps = `<a class="ps-act" href="${esc(searchUrl([r.name, r.address].filter(Boolean).join(", "), r))}" target="_blank" rel="noopener" title="Open in ${mapsName()}: reviews, photos, directions">${icon("external")}<span>Maps</span></a>`;
      return `<li data-a="${i}" role="option" class="${[i === lit ? "on" : "", r === picked ? "picked" : ""].join(" ").trim()}"><div class="ps-card">
        <b>${esc(r.name)}</b><span>${esc(about(r))}</span>
        ${hours ? `<span class="ps-hours">${hours}</span>` : ""}${r.phone ? `<span>${esc(r.phone)}</span>` : ""}${r.facts?.length ? `<span>${esc(r.facts.join(" · "))}</span>` : ""}
      </div><div class="ps-acts">${site}${maps}</div></li>`;
    }).join("");
    layout();
  }

  /** A result and its pin light up together (`scroll`: the card comes into view, for a pin pointed at). */
  function light(i: number, scroll = false, onMap = false) {
    if (i === lit) return;
    for (const [at, on] of [[lit, false], [i, true]] as const) {
      if (at < 0) continue;
      cards.children[at]?.classList.toggle("on", on);
      const mk = pins[at], isPicked = area?.hits[at] === picked;
      // (Pointed at on the map itself, the dot stays a dot, with its label; from the list it becomes the drop pin, which
      // shows where in the map the card's place is.)
      mk?.getElement()?.querySelector(".ps-pin")?.classList.toggle("on", on && !onMap);
      mk?.setZIndexOffset(on ? 900 : isPicked ? 600 : -300);
      const tip = mk?.getTooltip();
      if (tip) tip.options.offset = L.point(0, on && onMap && !isPicked ? -16 : -50);
      if (on) mk?.openTooltip(); else mk?.closeTooltip();
    }
    lit = i;
    if (scroll && i >= 0 && !panel.hidden) cards.children[i]?.scrollIntoView({ block: "nearest" });
  }

  function drawPins() {
    const layer = pinLayer();
    if (!layer) return;
    for (const l of [...layer.getLayers()]) if ((l as L.Marker & { psArea?: boolean }).psArea) layer.removeLayer(l);
    lit = -1;
    pins = (area?.hits || []).map((r, i) => {
      const mk = L.marker([r.lat, r.lng], {
        keyboard: false, zIndexOffset: r === picked ? 600 : -300,
        icon: L.divIcon({ className: "ps-pin-box", html: `<div class="ps-pin${r === picked ? " picked" : ""}"><i class="ps-dot">${icon(dotIcon(r.kind || ""))}</i>${PIN}<span>${esc(r.name)}</span></div>`, iconSize: [0, 0] }),
      }) as L.Marker & { psArea?: boolean };
      mk.psArea = true;
      mk.bindTooltip(`<b>${esc(r.name)}</b><span>${esc(about(r))}</span>`, { direction: "top", offset: [0, -50], className: "ps-tip", opacity: 1 })
        .on("mouseover", () => light(i, true, true)).on("mouseout", () => light(-1)).on("click", () => pick(r, true)).addTo(layer);
      return mk;
    });
    nameLabels();
  }
  /** The pins' names beside them, where there's room: a name that would lie over another pin or name isn't shown. */
  function nameLabels() {
    const m = o.map();
    if (!m || !area) return;
    const at = area.hits.map((r) => m.latLngToLayerPoint([r.lat, r.lng]));
    type Rect = [number, number, number, number];
    const over = (a: Rect, b: Rect) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
    const taken: Rect[] = at.map((p) => [p.x - 12, p.y - 12, p.x + 12, p.y + 12]);
    area.hits.forEach((r, i) => {
      const p = at[i], box: Rect = [p.x + 13, p.y - 9, p.x + 22 + Math.min(150, r.name.length * 6.6), p.y + 9];
      const free = !taken.some((t, j) => j !== i && over(box, t));
      if (free) taken.push(box);
      pins[i]?.getElement()?.querySelector(".ps-pin")?.classList.toggle("named", free);
    });
  }

  const same = (a: GeoHit, b: GeoHit) => (a.id && b.id ? a.id === b.id
    : L.latLng(a.lat, a.lng).distanceTo([b.lat, b.lng]) < SAME && plainWord(a.name) === plainWord(b.name));
  /** More results into the area's: a place that's there already takes on what's new about it (its details). */
  function takeIn(more: GeoHit[]) {
    if (!area) return;
    const all = area.hits;
    for (const m of more) {
      const i = all.findIndex((h) => same(h, m));
      if (i < 0) all.push(m);
      else { const old = all[i]; all[i] = { ...old, ...m, name: old.name, label: old.label, country: old.country || m.country, cc: old.cc || m.cc }; if (picked === old) picked = all[i]; }
    }
    const mid = area.box.getCenter();
    all.sort((a, b) => distKm(mid, a) - distKm(mid, b));
    area.total = Math.max(area.total, all.length);
    all.length = Math.min(all.length, MOST);
    if (all.length) area.error = "";
    showArea(); drawPins();
  }

  /** Everything in the map's view that matches: by name and by kind at once, their details when they come.
   *  `quiet`: asked again as the map moved, so what's listed stays until the new places are there. */
  async function searchArea(text = typed(), quiet = false) {
    const m = o.map();
    if (!m || text.length < 2) return;
    const mine = ++asked, b = visibleBounds(m);
    const url = (what: string, ids = "") => `/api/search/area?${new URLSearchParams({ q: text, what, s: b.getSouth().toFixed(5), w: b.getWest().toFixed(5), n: b.getNorth().toFixed(5), e: b.getEast().toFixed(5), ...(ids ? { ids } : {}) })}`;
    clearTimeout(typing);
    hits = []; active = -1; again.hidden = true;
    const before = quiet && area ? area.hits : [];
    area = { q: text, hits: [], more: true, details: "", error: "", box: b, total: 0, elsewhere: false };
    if (!quiet) { closePlace(); picked = null; remember({ q: text }); setFolded(false); }
    loading(false);
    query.value = text; clearBtn.hidden = false;
    closeList();
    if (!before.length) { showArea(); drawPins(); }
    watch(m);
    const ok = () => mine === asked && !!area;
    const part = async (what: string) => {
      const got = await api<GeoHit[]>(url(what)).catch((e) => { if (ok()) area!.error = (e as Error).message; return [] as GeoHit[]; });
      if (ok() && (got.length || !before.length)) takeIn(got);
    };
    await Promise.all([part("names"), part("kinds")]);
    if (!ok()) return;
    area.more = false;
    // What's known about them (and the kinds only OpenStreetMap's own search knows: a temple, a shrine).
    area.details = "coming";
    showArea(); drawPins();
    const ids = area.hits.map((h) => h.id).filter(Boolean).join(",");
    const found = area.hits.length > 0;
    const more = await api<GeoHit[]>(url("details", ids)).catch((e) => { if (ok() && !found) area!.error ||= (e as Error).message; return null; });
    if (!ok()) return;
    area.details = more ? "" : "none";
    if (more?.length) takeIn(more); else showArea();
    // Nothing here: where else there's something of that name.
    if (!area.hits.length && !quiet) {
      await search(false, true);
      if (!ok() || !hits.length) return;
      area.hits = hits.slice(0, 8); area.total = area.hits.length; area.elsewhere = true; area.error = "";
      hits = [];
      showArea(); drawPins();
    }
  }
  /** After the map moves away from the area searched, "Search this area" asks again; or it's asked by itself. */
  function watch(m: L.Map) {
    if (watching === m) return;
    watching = m;
    m.on("zoomend", nameLabels);
    m.on("resize", layout);
    m.on("moveend", () => {
      clearTimeout(moved);
      if (going) { going = false; return; }
      if (!area || area.box.contains(visibleBounds(m).pad(-0.25))) { again.hidden = true; return; }
      if (live.checked) moved = window.setTimeout(() => { if (area && !area.elsewhere) searchArea(area.q, true); }, 500);
      else again.hidden = false;
    });
  }
  again.onclick = () => { if (area) searchArea(area.q); };
  live.onchange = () => {
    try { localStorage.setItem(LIVE_KEY, live.checked ? "1" : "0"); } catch { /* no storage */ }
    if (live.checked && !again.hidden && area) searchArea(area.q, true);
  };
  fold.onclick = () => setFolded(!panel.classList.contains("folded"));
  window.addEventListener("resize", () => { if (!sheet.hidden) layout(); });

  /** `silent`: what's in the list stays until the answer is there. */
  async function search(quick: boolean, silent = false) {
    const text = typed(), mine = ++asked, m = o.map();
    if (!text || !m) return loading(false);
    const c = m.getCenter().wrap(), b = m.getBounds(), key = `${quick ? "q" : "f"}|${text.toLowerCase()}|${c.lat.toFixed(2)},${c.lng.toFixed(2)},${m.getZoom()}`;
    loading(true);
    if (!hits.length && !silent) show();
    try {
      const got = cache.get(key) || await api<GeoHit[]>(`/api/search?${new URLSearchParams({
        q: text, lat: c.lat.toFixed(4), lng: c.lng.toFixed(4), cc: countryCodes(), ...(quick ? { quick: "1" } : {}),
        s: b.getSouth().toFixed(4), w: b.getWest().toFixed(4), n: b.getNorth().toFixed(4), e: b.getEast().toFixed(4), z: String(m.getZoom()),
      })}`);
      cache.set(key, got);
      if (mine !== asked) return;
      hits = got; active = -1;
      loading(false);
      if (!silent) show();
    } catch (e) { if (mine === asked && !silent) { results.innerHTML = `<li class="muted">${esc((e as Error).message)}</li>`; results.hidden = false; layout(); } }
    finally { if (mine === asked) loading(false); }
  }
  /** An address: looked up properly (not just as typed so far), and the map goes to the best match; the others stay in
   *  the list for when it's not the one. */
  async function findAddress() {
    const text = typed();
    if (!text) return;
    results.hidden = false; layout();
    results.innerHTML = waiting(`Finding “${esc(text)}”…`);
    await search(false, true);
    if (typed() !== text) return; // typed on meanwhile
    if (hits[0]) pick(hits[0], false, true);
    else results.innerHTML = `<li class="muted">Couldn't find “${esc(text)}”. Try the street and town, or a place nearby.</li>`;
  }
  /** A result picked: the map goes there (the area's pins and list stay when it's one of them). An address keeps its text. */
  function pick(r: GeoHit, fromArea = false, keepText = false) {
    // (Picked while still searching: that answer isn't waited for. An area search goes on adding its places.)
    if (!fromArea) {
      asked++; loading(false);
      if (!keepText) query.value = r.name;
      area = null; picked = null; again.hidden = true;
      remember({ q: keepText ? typed() : r.name, hit: r });
      drawPins();
    } else {
      picked = r; going = true;
      // (The map may not move at all: then nothing clears this by itself.)
      setTimeout(() => { going = false; }, 1500);
      area?.hits.forEach((h, i) => {
        cards.children[i]?.classList.toggle("picked", h === r);
        pins[i]?.getElement()?.querySelector(".ps-pin")?.classList.toggle("picked", h === r);
        pins[i]?.setZIndexOffset(h === r ? 600 : -300);
      });
    }
    closeList();
    clearBtn.hidden = false;
    picking = true;
    try { o.onPick(r, fromArea); } finally { picking = false; }
  }
  function clear() {
    asked++; clearTimeout(typing); clearTimeout(moved); loading(false);
    query.value = ""; hits = []; active = -1; area = null; picked = null;
    clearBtn.hidden = true; again.hidden = true;
    closePlace();
    closeList();
    drawPins();
    o.onClear?.();
  }
  /** One of the last searches, done again. */
  function redo(r: Recent) {
    query.value = r.q; clearBtn.hidden = false;
    if (r.hit) pick(r.hit); else searchArea(r.q);
  }

  query.oninput = () => {
    clearTimeout(typing);
    clearBtn.hidden = !query.value && !area;
    hits = []; active = -1;
    // (Whatever was asked for the text before is out of date. The area's results stay until something else is searched.)
    asked++;
    if (area?.more) { area.more = false; area.details = ""; }
    if (typed().length < 2) { loading(false); return show(); }
    loading(true);
    show();
    typing = window.setTimeout(async () => {
      const text = typed();
      await search(true);
      // Nothing found as they type (the quick service doesn't know the place, or is away, which happens): once they
      // have stopped typing for a moment, the slower, thorough search is asked, once for what stands there.
      if (hits.length || typed() !== text) return;
      typing = window.setTimeout(() => { if (typed() === text && !hits.length && !area) search(false); }, 700);
    }, 250);
  };
  query.onfocus = () => { active = -1; show(); };
  query.onkeydown = (e) => {
    // With the suggestions closed, the arrows go through the area's results.
    const inPanel = !!area && results.hidden && !placeOn;
    const last = !typed() && !results.hidden ? recents() : [];
    const n = inPanel ? area!.hits.length : last.length || hits.length;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!n) return;
      e.preventDefault();
      // (Past either end: back to the area search, or the field.)
      const at = inPanel ? lit : active, next = e.key === "ArrowDown" ? (at + 1 >= n ? -1 : at + 1) : (at < 0 ? n - 1 : at - 1);
      if (inPanel) light(next, true); else { active = next; show(); }
    } else if (e.key === "Enter") {
      e.preventDefault();
      clearTimeout(typing);
      // A result picked with the arrows goes there; otherwise an address is found, or the area searched, like a maps app.
      if (inPanel && lit >= 0 && area!.hits[lit]) pick(area!.hits[lit], true);
      else if (!inPanel && active >= 0 && last[active]) redo(last[active]);
      else if (!inPanel && active >= 0 && hits[active]) pick(hits[active]);
      else if (addressLike(typed())) findAddress();
      else searchArea();
    } else if (e.key === "Escape" && (!results.hidden || query.value)) {
      // Esc closes the suggestions (then empties the field), not a window it's in.
      e.preventDefault(); e.stopPropagation();
      if (!results.hidden) { if (placeOn) query.value = placeName; else if (area) query.value = area.q; closeList(); } else clear();
    }
  };
  form.onsubmit = (e) => e.preventDefault();
  results.onmousedown = (e) => e.preventDefault(); // (the field keeps the focus)
  results.onclick = (e) => {
    const t = e.target as HTMLElement, li = t.closest<HTMLElement>("li");
    const forget = t.closest<HTMLElement>("[data-forget]"), kind = t.closest<HTMLElement>("[data-kind]");
    if (forget) { saveRecents(recents().filter((_, i) => i !== +forget.dataset.forget!)); show(); }
    else if (kind) searchArea(kind.dataset.kind!);
    else if (!li) return;
    else if (li.dataset.area != null) { if (addressLike(typed())) findAddress(); else searchArea(); }
    else if (li.dataset.recent != null && recents()[+li.dataset.recent]) redo(recents()[+li.dataset.recent]);
    else if (li.dataset.r != null && hits[+li.dataset.r]) pick(hits[+li.dataset.r]);
  };
  cards.onclick = (e) => {
    const t = e.target as HTMLElement, li = t.closest<HTMLElement>("li[data-a]");
    if (t.closest("a") || !li || !area?.hits[+li.dataset.a!]) return; // (a link opens by itself)
    pick(area.hits[+li.dataset.a!], true);
  };
  cards.onmouseover = (e) => { const li = (e.target as HTMLElement).closest<HTMLElement>("li[data-a]"); if (li) light(+li.dataset.a!); };
  cards.onmouseleave = () => light(-1);
  clearBtn.onclick = () => { clear(); query.focus(); };
  query.addEventListener("blur", () => setTimeout(() => {
    if (document.activeElement === query) return;
    // (Left with something else typed: the field says again what the results are of.)
    if (placeOn) query.value = placeName; else if (area && typed() !== area.q) query.value = area.q;
    closeList();
  }, 150));
  // The magnifier does what Enter does.
  q<HTMLButtonElement>(".ps-go").onclick = () => { if (!typed()) return query.focus(); clearTimeout(typing); if (addressLike(typed())) findAddress(); else searchArea(); };

  return { clear, close: () => { const was = !results.hidden; closeList(); return was; }, showPlace, closePlace, namePlace, covered: () => covered() };
}
