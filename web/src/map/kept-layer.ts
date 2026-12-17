// What of the height map is on this computer's drive (Settings → Map data → Show on the map): every place heights are
// kept for, coloured by how fine they are (from browsing the map, or from an area saved for offline: they're the same
// tiles), and the saved areas outlined with their names. A card in the map's corner says what the colours mean and
// takes it off again. Inside Archmarshal it's Archmarshal's height map.
import * as L from "leaflet";
import { api, esc } from "../core/dom";
import { icon } from "../core/icons";
import { map } from "./map";

interface Cell { z: number; x: number; y: number; finest: number; tiles: number }
interface Kept { cells: Cell[]; tiles: number; more: boolean; areas: { name: string; bounds: [number, number, number, number]; maxZoom: number; left: number }[]; managed: string | null }

/** The detail kept, by finest zoom: its colour (data colours, light to strong) and what it means on the ground. */
const DETAIL: { from: number; colour: string; words: string }[] = [
  { from: 17, colour: "#d6336c", words: "finest (under 1 m)" },
  { from: 15, colour: "#f08c00", words: "1 to 3 m" },
  { from: 13, colour: "#2f9e44", words: "5 to 10 m" },
  { from: 10, colour: "#1c7ed6", words: "coarse (20 m and more)" },
];
const colourOf = (z: number) => (DETAIL.find((d) => z >= d.from) || DETAIL.at(-1)!).colour;

/** A tile's bounds. */
function bounds(z: number, x: number, y: number): L.LatLngBoundsExpression {
  const n = 2 ** z, lon = (v: number) => (v / n) * 360 - 180, lat = (v: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * v) / n))) * 180) / Math.PI;
  return [[lat(y + 1), lon(x)], [lat(y), lon(x + 1)]];
}

let shown: { layer: L.LayerGroup; card: HTMLElement } | null = null;

/** Takes it off the map. */
export function hideKept() {
  shown?.layer.remove();
  shown?.card.remove();
  shown = null;
}

/** Shows what's kept on the map, and moves the map there when none of it is in view. */
export async function showKept() {
  if (!map) return;
  hideKept();
  const k = await api<Kept>("/api/maps/terrain/kept");
  const m = map;
  const renderer = L.canvas({ padding: 0.3 });
  const layer = L.layerGroup();
  // (Coarse first, finer over them.)
  for (const c of [...k.cells].sort((a, b) => a.finest - b.finest)) {
    L.rectangle(bounds(c.z, c.x, c.y), { renderer, stroke: false, fillColor: colourOf(c.finest), fillOpacity: 0.38, interactive: false }).addTo(layer);
  }
  for (const a of k.areas) {
    const [w, s, e, n] = a.bounds;
    L.rectangle([[s, w], [n, e]], { renderer, color: "#000", weight: 1.5, dashArray: "5 4", fill: false })
      .bindTooltip(`${esc(a.name)} · zoom ${a.maxZoom}${a.left ? ` · ${a.left.toLocaleString()} tiles still to get` : ""}`, { sticky: true }).addTo(layer);
  }
  // From far out the kept parts are too small to see: a dot for each region (cells together within about 100 km),
  // in the colour of its finest detail; a click goes there.
  const regions = new Map<string, { all: L.LatLngBounds; finest: number; tiles: number }>();
  for (const c of k.cells) {
    const key = `${c.x >> (c.z - 8)}/${c.y >> (c.z - 8)}`;
    const r = regions.get(key) || { all: L.latLngBounds([]), finest: 0, tiles: 0 };
    r.all.extend(bounds(c.z, c.x, c.y) as L.LatLngBoundsLiteral); r.finest = Math.max(r.finest, c.finest); r.tiles += c.tiles;
    regions.set(key, r);
  }
  const dots = L.layerGroup();
  for (const r of regions.values()) {
    L.circleMarker(r.all.getCenter(), { radius: 7, color: "#fff", weight: 2, fillColor: colourOf(r.finest), fillOpacity: 1 })
      .bindTooltip(`${r.tiles.toLocaleString()} height map tiles kept here`).on("click", () => m.fitBounds(r.all, { maxZoom: 14, padding: [30, 30] })).addTo(dots);
  }
  const far = () => { if (m.getZoom() < 9) dots.addTo(layer); else dots.remove(); };
  far();
  m.on("zoomend", far);
  layer.on("remove", () => m.off("zoomend", far));
  layer.addTo(m);
  const card = document.createElement("div");
  card.className = "kept-card";
  const used = DETAIL.filter((d, i) => k.cells.some((c) => c.finest >= d.from && (i === 0 || c.finest < DETAIL[i - 1].from)));
  card.innerHTML = `<div class="kept-head"><b>${icon("mountain")} Height map on this computer${k.managed ? ` <span class="md-where">in ${esc(k.managed)}</span>` : ""}</b>
      <button type="button" class="icon-btn kept-close" title="Take it off the map">${icon("x")}</button></div>
    <p>${k.tiles ? `${k.tiles.toLocaleString()} tiles kept. They work without the internet, as fine as the colour says; elsewhere the map gets them when it's online.` : "Nothing kept yet: heights are kept as the map shows them in 3D, or saved for an area in Settings → Map data."}${k.more ? " (Only the finest parts are drawn: there's too much to show all.)" : ""}</p>
    ${used.length ? `<ul>${used.map((d) => `<li><i style="background:${d.colour}"></i>${d.words}</li>`).join("")}</ul>` : ""}
    ${k.areas.length ? `<p class="kept-areas"><i></i><span>Areas saved for offline: ${k.areas.map((a, i) => `<button type="button" class="link-btn" data-kept-area="${i}" title="Go there">${esc(a.name)}</button>`).join(", ")}</span></p>` : ""}`;
  m.getContainer().parentElement!.append(card);
  card.querySelector<HTMLButtonElement>(".kept-close")!.onclick = hideKept;
  card.querySelectorAll<HTMLButtonElement>("[data-kept-area]").forEach((b) => {
    const [w, s, e, n] = k.areas[Number(b.dataset.keptArea)].bounds;
    b.onclick = () => m.fitBounds([[s, w], [n, e]], { maxZoom: 15, padding: [30, 30] });
  });
  shown = { layer, card };
  // (Nothing of it in view: the map goes to where it is; all of it in one region: there, close enough to see.)
  const all = L.latLngBounds([]);
  for (const c of k.cells) all.extend(bounds(c.z, c.x, c.y) as L.LatLngBoundsLiteral);
  if (all.isValid() && (!m.getBounds().intersects(all) || (regions.size === 1 && m.getZoom() < 9))) m.fitBounds(all, { maxZoom: 13, padding: [30, 30] });
}
