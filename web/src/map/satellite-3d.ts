// The satellite map in 3D: the same pictures laid over the land's heights (free elevation tiles, no key), the map
// tilted, so hills, valleys and mountains stand up. Buildings stay flat (no free source has them in 3D worldwide).
// It's a second map (MapLibre, which can tilt; Leaflet can't) laid over the flat one, which stays underneath and in
// step: whatever is drawn on the flat map (pins, routes, saved places, search results, photos) is copied onto this
// one, a click here is handed to the flat map, and its popups show here. An option of the satellite map, like Google
// Maps': a 3D / 2D button in the corner (the choice is kept in this browser) and, in 3D, a compass over it that shows
// where north is and turns the map back to it.
import * as L from "leaflet";
import "maplibre-gl/dist/maplibre-gl.css";
import { Map as GlMap, Popup, addProtocol } from "maplibre-gl";
import { SAT_CLOSE, closeTile, esriNames, esriTile } from "./satellite";
import { onPoisChange, poisOn } from "./poi-setting";
import type { MapPoi } from "./poi-layer";

const KEY = "trip-planner-sat-3d";
/** Heights of the land: Mapzen's Terrain Tiles on AWS's open data (free, no key). */
const HEIGHTS = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png";
const CREDIT = 'Imagery &copy; <a href="https://www.esri.com" target="_blank">Esri</a>, Maxar, Earthstar Geographics, heights: <a href="https://registry.opendata.aws/terrain-tiles/" target="_blank">Mapzen Terrain Tiles</a>';
/** Tilted this much (degrees) when switched on. */
const TILT = 55;
/** The compass: a needle, red to the north. */
const NEEDLE = `<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M12 2.5 L16 12 H8 Z" fill="#e5383b"/><path d="M12 21.5 L8 12 H16 Z" fill="currentColor" opacity=".55"/></svg>`;

// The pictures, asked for by this map as "sat3d://z/x/y": put together as on the flat map close up, Esri's further out.
let protocol = false;
function addPictures() {
  if (protocol) return;
  protocol = true;
  addProtocol("sat3d", async (req) => {
    const [z, x, y] = req.url.slice("sat3d://".length).split("/").map(Number);
    if (z < SAT_CLOSE) { const r = await fetch(esriTile(z, x, y)); if (!r.ok) throw new Error("no picture here"); return { data: await r.arrayBuffer() }; }
    const tile = document.createElement("canvas");
    if (!(await closeTile(tile, z, x, y))) throw new Error("no picture here");
    // (As drawn: not packed as a JPEG for the map to unpack again.)
    return { data: await createImageBitmap(tile) };
  });
}

const STYLE = {
  version: 8,
  sources: {
    sat: { type: "raster", tiles: ["sat3d://{z}/{x}/{y}"], tileSize: 256, maxzoom: 20 },
    names: { type: "raster", tiles: [esriNames(0, 0, 0).replace("/0/0/0", "/{z}/{y}/{x}")], tileSize: 256, maxzoom: 16 },
    // (Its 256-pixel tiles used as 512: one level coarser, a quarter as many to load and to shape the land from.)
    heights: { type: "raster-dem", tiles: [HEIGHTS], encoding: "terrarium", tileSize: 512, maxzoom: 15 },
    fills: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
    lines: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
    dots: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
  },
  terrain: { source: "heights", exaggeration: 1 },
  sky: { "sky-color": "#7fb2e6", "horizon-color": "#dbe8f4", "fog-color": "#dbe8f4", "sky-horizon-blend": 0.6, "horizon-fog-blend": 0.7, "fog-ground-blend": 0.5 },
  layers: [
    { id: "bg", type: "background", paint: { "background-color": "#1a2430" } },
    { id: "sat", type: "raster", source: "sat" },
    // (Names lie on the ground here: close up, where they would be smeared over the slopes, they are left out.)
    { id: "names", type: "raster", source: "names", maxzoom: 14 },
    { id: "fills", type: "fill", source: "fills", paint: { "fill-color": ["get", "c"], "fill-opacity": ["get", "o"] } },
    { id: "dots", type: "circle", source: "dots", paint: {
      "circle-radius": ["get", "r"], "circle-color": ["get", "f"], "circle-opacity": ["get", "fo"],
      "circle-stroke-color": ["get", "c"], "circle-stroke-width": ["get", "w"], "circle-stroke-opacity": ["get", "o"], "circle-pitch-alignment": "viewport",
    } },
  ],
};

type Feature = { type: "Feature"; properties: Record<string, unknown>; geometry: { type: string; coordinates: unknown } };
const xy = (p: L.LatLng) => [p.lng, p.lat];
/** A Leaflet line's or shape's points as GeoJSON rings/lines (they come nested one or two deep). */
const paths = (v: unknown): number[][][] => {
  const a = v as (L.LatLng | L.LatLng[] | L.LatLng[][])[];
  if (!a.length) return [];
  if (!Array.isArray(a[0])) return [(a as L.LatLng[]).map(xy)];
  return (a as (L.LatLng[] | L.LatLng[][])[]).flatMap(paths);
};

/** Puts the 3D option on the satellite map (while that's the map shown): its 3D / 2D button and, in 3D, the compass.
 *  `moved` is told when the pictures in view changed (for the line saying whose they are), `flat` whether the flat
 *  map's own pictures are wanted (not while this one covers them: they'd be loaded and drawn for nothing). */
export function attach3d(lmap: L.Map, moved: () => void, flat: (shown: boolean) => void): { remove(): void } {
  let view: ReturnType<typeof open3d> | null = null;
  const Ctl = L.Control.extend({
    onAdd() {
      const box = L.DomUtil.create("div", "sat3d-ctl");
      box.innerHTML = `<button type="button" class="sat3d-compass" hidden>${NEEDLE}</button><button type="button" class="sat3d-btn"></button>`;
      L.DomEvent.disableClickPropagation(box);
      L.DomEvent.disableScrollPropagation(box);
      return box;
    },
  });
  const ctl = new Ctl({ position: "bottomright" }).addTo(lmap), box = ctl.getContainer()!;
  const btn = box.querySelector<HTMLButtonElement>(".sat3d-btn")!, compass = box.querySelector<HTMLButtonElement>(".sat3d-compass")!;
  /** The needle points north as the map is turned. */
  const turned = (bearing: number) => {
    (compass.firstElementChild as HTMLElement).style.transform = `rotate(${-bearing}deg)`;
    compass.title = Math.abs(bearing) < 1 ? "North is up" : "Turn the map north up";
  };
  const set = (on: boolean) => {
    if (on && !view) { try { view = open3d(lmap, moved, turned); } catch { view = null; box.hidden = true; /* no WebGL here */ } }
    else if (!on && view) { view.remove(); view = null; }
    flat(!view);
    btn.textContent = view ? "2D" : "3D";
    btn.title = view ? "Back to the flat map" : "Tilt the map: hills and mountains in 3D";
    btn.setAttribute("aria-pressed", String(!!view));
    compass.hidden = !view;
  };
  btn.onclick = () => { const on = !view; localStorage.setItem(KEY, on ? "1" : "0"); set(on); };
  compass.onclick = () => view?.north();
  // (Off until switched on; then as last left.)
  set(localStorage.getItem(KEY) === "1");
  return { remove() { set(false); ctl.remove(); } };
}

function open3d(lmap: L.Map, moved: () => void, turned: (bearing: number) => void): { remove(): void; /** Turns north up. */ north(): void } {
  addPictures();
  const host = lmap.getContainer(), box = document.createElement("div");
  box.className = "sat3d-view";
  // (Its clicks, drags and wheel are its own: the flat map underneath hears of them through the code below only.)
  for (const ev of ["click", "dblclick", "mousedown", "touchstart", "contextmenu", "wheel"]) box.addEventListener(ev, (e) => e.stopPropagation());
  host.append(box);
  const c0 = lmap.getCenter();
  const gl = new GlMap({
    container: box, style: STYLE as never, center: [c0.lng, c0.lat], zoom: Math.max(0, lmap.getZoom() - 1), pitch: 0,
    // (Not tilted all the way to the horizon, and tiles shown as they come, not faded in: both cost a lot here.)
    maxPitch: 72, maxZoom: 21, attributionControl: false, fadeDuration: 0,
  });
  host.classList.add("sat3d");
  lmap.attributionControl?.addAttribution(CREDIT);

  // ---- The two maps in step: where this one looks, the flat one looks (its tiles' credits, searches "in view" and
  // the like follow), and a move asked of the flat one (a day picked, a search result) is made here. -----------------
  let mine = false, auto = true, gone = false, glide = 0, gliding = false;
  /** Tilts and turns to these degrees over a moment. (Step by step here, not with the map's own animated moves:
   *  after one of those over land whose heights were still loading, it went on looking at a point far under the
   *  ground.) */
  const glideTo = (to: { pitch?: number; bearing?: number }) => {
    const p0 = gl.getPitch(), b0 = gl.getBearing(), t0 = performance.now(), id = ++glide;
    gliding = true;
    const step = (now: number) => {
      if (gone || id !== glide) return;
      const k = Math.min(1, (now - t0) / 700), e = k * (2 - k);
      gl.jumpTo({ pitch: to.pitch == null ? p0 : p0 + (to.pitch - p0) * e, bearing: to.bearing == null ? b0 : b0 + (to.bearing - b0) * e });
      if (k < 1) requestAnimationFrame(step); else { gliding = false; settled(); }
    };
    requestAnimationFrame(step);
  };
  /** Tilted to begin with (that's what it was switched on for), until tilted or turned by hand. */
  const tilt = () => { if (auto && !gone && !gliding && Math.abs(gl.getPitch() - TILT) > 1) glideTo({ pitch: TILT }); };
  const byHand = (e: unknown) => { if ((e as { originalEvent?: unknown }).originalEvent) { auto = false; glide++; gliding = false; } };
  gl.on("pitchstart", byHand);
  gl.on("rotatestart", byHand);
  /** The flat map looks where this one does. Told a moment after this one comes to rest, not at every step of a
   *  drag or the wheel (it redraws its lines, places and photos each time); at once before a click is handed to it. */
  let syncTimer: number | undefined, unsynced = false;
  const sync = () => {
    clearTimeout(syncTimer);
    if (gone || !unsynced) return;
    unsynced = false;
    const c = gl.getCenter();
    mine = true;
    try { lmap.setView([c.lat, c.lng], Math.round(gl.getZoom() + 1), { animate: false }); } finally { mine = false; }
    moved();
  };
  const settled = () => {
    if (gone || gliding) return;
    unsynced = true;
    clearTimeout(syncTimer); syncTimer = window.setTimeout(sync, 400);
    box.dataset.view = `${gl.getZoom().toFixed(1)}/${Math.round(gl.getPitch())}/${Math.round(gl.getBearing())}`;
    tilt();
  };
  gl.on("moveend", settled);
  const turn = () => turned(gl.getBearing());
  gl.on("rotate", turn);
  turn();
  const follow = () => {
    if (mine || gone) return;
    const c = lmap.getCenter();
    gl.jumpTo({ center: [c.lng, c.lat], zoom: Math.max(0, lmap.getZoom() - 1) });
  };
  lmap.on("moveend", follow);
  const resized = () => gl.resize();
  lmap.on("resize", resized);

  // ---- What's drawn on the flat map, copied here: lines and shapes as this map's own, pins as they look there. --------
  const byId = new Map<number, L.Layer>();
  /** The pins: copies of the flat map's, put in place here on each frame drawn. (Not the 3D map's own markers: for
   *  each one of those it reads the picture back from the graphics card, to see whether a hill hides it, which with a
   *  trip's couple of hundred pins made everything crawl.) */
  interface Pin { el: HTMLElement; lng: number; lat: number; ax: number; ay: number; shown: boolean }
  const pinBox = document.createElement("div");
  pinBox.className = "sat3d-pins";
  gl.getCanvasContainer().append(pinBox);
  let pins: Pin[] = [], lineLayers: string[] = [], timer: number | undefined, tip: Popup | null = null, drawn = "";
  const place = () => {
    if (gone || !pins.length) return;
    const b = gl.getBounds(), w = box.clientWidth, h = box.clientHeight;
    for (const p of pins) {
      let x = 0, y = 0, on = b.contains([p.lng, p.lat]);
      if (on) { const at = gl.project([p.lng, p.lat]); x = at.x; y = at.y; on = x > -80 && y > -80 && x < w + 80 && y < h + 80; }
      if (on !== p.shown) { p.shown = on; p.el.style.display = on ? "" : "none"; }
      if (on) p.el.style.transform = `translate(${Math.round(x - p.ax)}px,${Math.round(y - p.ay)}px)`;
    }
  };
  gl.on("render", place);
  const hideTip = () => { tip?.remove(); tip = null; };
  const showTip = (of: L.Layer, at: [number, number]) => {
    const t = of.getTooltip?.(), html = t?.getContent();
    hideTip();
    if (!t || typeof html !== "string" || !html || t.options.permanent) return;
    tip = new Popup({ closeButton: false, closeOnClick: false, className: "sat3d-tip", offset: 14, maxWidth: "320px" }).setLngLat(at).setHTML(html).addTo(gl);
  };
  /** A click on something copied: as if clicked on the flat map (its popup then shows here, see below). */
  const clicked = (of: L.Layer, at: L.LatLng, ev?: Event) => { hideTip(); sync(); of.fire("click", { latlng: at, originalEvent: ev }); };

  const copy = () => {
    if (gone) return;
    if (!gl.isStyleLoaded()) { gl.once("idle", copy); return; }
    // Only when something on the flat map changed (it also says so when it merely redrew the same things).
    let now = "";
    lmap.eachLayer((l) => {
      if (l instanceof L.Marker) { const el = l.getElement(), at = l.getLatLng(); now += `${L.stamp(l)}:${el ? el.className.length + el.innerHTML.length : -1}:${at.lat},${at.lng};`; }
      else if (l instanceof L.Path) now += `${L.stamp(l)}:${l.options.color}:${l.options.weight}:${l.options.opacity};`;
    });
    if (now === drawn) return;
    drawn = now;
    const fills: Feature[] = [], lines: Feature[] = [], dots: Feature[] = [], dashes = new Set<string>();
    pinBox.replaceChildren();
    pins = []; byId.clear();
    lmap.eachLayer((l) => {
      const id = L.stamp(l);
      if (l instanceof L.Marker) {
        const el = l.getElement();
        if (!el || el.style.display === "none") return;
        const pin = el.cloneNode(true) as HTMLElement, ax = -parseFloat(el.style.marginLeft || "0"), ay = -parseFloat(el.style.marginTop || "0");
        pin.classList.remove("leaflet-marker-icon", "leaflet-zoom-animated", "leaflet-zoom-hide");
        pin.classList.add("sat3d-pin");
        pin.style.transform = ""; pin.style.margin = "0"; pin.style.zIndex = "";
        const live = l.options.interactive !== false && (!!l.getPopup() || l.listens("click"));
        pin.style.pointerEvents = l.options.interactive === false ? "none" : "auto";
        if (live) pin.style.cursor = "pointer";
        // A name always shown next to it (a stay's town): a label beside the pin.
        const t = l.getTooltip(), text = t?.getContent();
        if (t?.options.permanent && typeof text === "string") {
          const lab = document.createElement("span");
          lab.className = "sat3d-label"; lab.innerHTML = text;
          const off = L.point(t.options.offset || [0, 0]);
          lab.style.left = `${ax + off.x + 6}px`; lab.style.top = `${ay + off.y}px`;
          pin.append(lab);
        }
        const at = l.getLatLng();
        pin.addEventListener("click", (e) => { e.stopPropagation(); if (live) clicked(l, at, e); });
        pin.addEventListener("mouseenter", () => showTip(l, [at.lng, at.lat]));
        pin.addEventListener("mouseleave", hideTip);
        pin.style.display = "none";
        pinBox.append(pin);
        pins.push({ el: pin, lng: at.lng, lat: at.lat, ax, ay, shown: false });
      } else if (l instanceof L.CircleMarker && !(l instanceof L.Circle)) {
        const o = l.options;
        byId.set(id, l);
        dots.push({ type: "Feature", properties: {
          id, r: o.radius ?? 10, c: o.color || "#3388ff", w: o.stroke === false ? 0 : o.weight ?? 3, o: o.opacity ?? 1,
          f: o.fillColor || o.color || "#3388ff", fo: o.fill === false ? 0 : o.fillOpacity ?? 0.2,
        }, geometry: { type: "Point", coordinates: xy(l.getLatLng()) } });
      } else if (l instanceof L.Polyline) {
        const o = l.options, parts = paths(l.getLatLngs());
        if (!parts.length) return;
        if (l instanceof L.Polygon && o.fill !== false) fills.push({ type: "Feature", properties: { c: o.fillColor || o.color || "#3388ff", o: o.fillOpacity ?? 0.2 }, geometry: { type: "Polygon", coordinates: parts.map((r) => [...r, r[0]]) } });
        // (A line that isn't drawn, only there to be hovered: not copied.)
        if (o.stroke === false || o.opacity === 0) return;
        const w = o.weight ?? 3, dash = o.dashArray ? String(o.dashArray).split(/[ ,]+/).map((n) => Math.max(0.1, +n / w).toFixed(2)).join(" ") : "";
        dashes.add(dash);
        lines.push({ type: "Feature", properties: { c: o.color || "#3388ff", w, o: o.opacity ?? 1, dash },
          geometry: { type: "MultiLineString", coordinates: l instanceof L.Polygon ? parts.map((r) => [...r, r[0]]) : parts } });
      }
    });
    const put = (name: string, features: Feature[]) => (gl.getSource(name) as { setData(d: unknown): void } | undefined)?.setData({ type: "FeatureCollection", features });
    put("fills", fills); put("lines", lines); put("dots", dots);
    place();
    // Lines by how they're dashed (a dash pattern can't differ line by line in one layer).
    for (const id of lineLayers) if (gl.getLayer(id)) gl.removeLayer(id);
    lineLayers = [...dashes].map((dash, i) => {
      const id = `lines-${i}`;
      gl.addLayer({
        id, type: "line", source: "lines", filter: ["==", ["get", "dash"], dash], layout: { "line-cap": "round", "line-join": "round" },
        paint: { "line-color": ["get", "c"], "line-width": ["get", "w"], "line-opacity": ["get", "o"], ...(dash ? { "line-dasharray": dash.split(" ").map(Number) } : {}) },
      } as never, "dots");
      return id;
    });
  };
  const later = () => { clearTimeout(timer); timer = window.setTimeout(copy, 60); };
  lmap.on("layeradd layerremove", later);
  gl.once("load", () => { copy(); tilt(); });

  // ---- The map's place markers (poi-layer.ts: restaurants, sights, peaks, the towns' names), here too: the same
  // markers, standing on the land at its height (on a peak, at the top). Switched in the Layers panel, as on the
  // flat map. -----------------------------------------------------------------------------------------------------
  let poi: typeof import("./poi-layer") | null = null, poiLayers: string[] = [];
  const showPois = () => {
    if (gone) return;
    const on = poisOn();
    for (const id of poiLayers) if (gl.getLayer(id)) gl.setLayoutProperty(id, "visibility", on ? "visible" : "none");
    // (The towns are named by the markers' layer then: the pictures' own names only far out, not both.)
    if (gl.getLayer("names")) gl.setLayerZoomRange("names", 0, on && poiLayers.length ? 8 : 14);
  };
  const addPois = async () => {
    if (!poisOn() || poi || gone) return;
    const m = await import("./poi-layer");
    if (gone || poi) return;
    poi = m;
    const parts = m.poiParts();
    gl.setGlyphs(parts.glyphs);
    gl.addSource("places", parts.source as never);
    m.addPoiImages(gl);
    gl.on("styleimagemissing", () => { /* added as soon as it's drawn */ });
    for (const l of parts.layers) { gl.addLayer(l as never); poiLayers.push(l.id); }
    showPois();
  };
  gl.once("load", () => { addPois().catch(() => { /* the places' data can't be reached: the map without them */ }); });
  onPoisChange(() => { if (!gone) { if (poi) showPois(); else addPois().catch(() => {}); } });
  /** The place whose marker or name is at a point of this view. */
  const poiAt = (pt: { x: number; y: number }): MapPoi | null => (poi && poisOn() && poiLayers.length ? poi.placeAt(gl, pt) : null);
  let hovered = 0;
  gl.on("mousemove", (e) => {
    if (Date.now() - hovered < 60) return;
    hovered = Date.now();
    if (!gl.getCanvas().style.cursor || gl.getCanvas().style.cursor === "pointer") box.classList.toggle("on-place", !!poiAt(e.point));
  });

  // Dots (saved places, a ride's stops): their names on hover, their click.
  gl.on("mousemove", "dots", (e) => {
    const f = e.features?.[0], of = f && byId.get(f.properties.id as number);
    gl.getCanvas().style.cursor = of ? "pointer" : "";
    if (of && f) showTip(of, (f.geometry as unknown as { coordinates: [number, number] }).coordinates);
  });
  gl.on("mouseleave", "dots", () => { gl.getCanvas().style.cursor = ""; hideTip(); });
  // A click: on a dot, that dot's; anywhere else, the flat map's own click there (add this spot, or pick it).
  gl.on("click", (e) => {
    const at = L.latLng(e.lngLat.lat, e.lngLat.lng);
    const f = gl.getLayer("dots") ? gl.queryRenderedFeatures(e.point, { layers: ["dots"] })[0] : undefined, of = f && byId.get(f.properties.id as number);
    if (of) return clicked(of, (of as L.CircleMarker).getLatLng(), e.originalEvent);
    // (No spot on the screen given: the flat map's own places aren't under the pointer here.)
    sync();
    // (On a place's marker or name: that very place.)
    lmap.fire("click", { latlng: at, originalEvent: e.originalEvent, poi: poiAt(e.point) || undefined });
  });

  // ---- The flat map's popups, shown here: what's in them is moved over as it is (its buttons already work). -----------
  let pop: Popup | null = null, closing = false;
  const popOpened = (e: L.PopupEvent) => {
    const from = e.popup.getElement()?.querySelector(".leaflet-popup-content"), at = e.popup.getLatLng();
    if (!from || !at) return;
    closing = true; pop?.remove(); closing = false;
    const inner = document.createElement("div");
    inner.className = `leaflet-popup-content ${e.popup.options.className || ""}`;
    // (The others listening for the popup were there first, see map.ts: its buttons are wired already.)
    inner.append(...Array.from(from.childNodes));
    const p = pop = new Popup({ className: "sat3d-pop", maxWidth: "360px", offset: 14, closeButton: e.popup.options.closeButton !== false }).setLngLat([at.lng, at.lat]).setDOMContent(inner).addTo(gl);
    p.on("close", () => { if (pop === p) pop = null; if (!closing) lmap.closePopup(e.popup); });
  };
  const popClosed = () => { closing = true; pop?.remove(); pop = null; closing = false; };
  lmap.on("popupopen", popOpened);
  lmap.on("popupclose", popClosed);

  return {
    north() { glideTo({ bearing: 0 }); },
    remove() {
      sync();
      gone = true;
      clearTimeout(timer); clearTimeout(syncTimer); hideTip(); popClosed();
      lmap.off("moveend", follow); lmap.off("resize", resized); lmap.off("layeradd layerremove", later);
      lmap.off("popupopen", popOpened); lmap.off("popupclose", popClosed);
      lmap.closePopup();
      lmap.attributionControl?.removeAttribution(CREDIT);
      gl.remove(); box.remove();
      host.classList.remove("sat3d");
    },
  };
}
