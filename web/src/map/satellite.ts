// The satellite map: Esri's World Imagery everywhere (no key needed), and close up the countries' own aerial photos
// where they publish them freely and Esri has only satellite pictures (sharper: 10 to 25 cm against 30 to 50). Close
// up, each tile is drawn once: the country's photo where its server has one, Esri's picture where it hasn't (at sea,
// across the border), never one over the other. A line in the corner says what's in the middle of the view: whose
// photos, or when Esri's picture was taken. Loaded only when picked.
import * as L from "leaflet";
import { prefs } from "../core/prefs";
import { blankOn, onBlankChange } from "./poi-setting";


const SIZE = 256;
interface Source {
  key: string; /** "Japan" */ country: string; /** Who made the photos. */ by: string; link: string;
  /** Where its photos can be: [south, west, north, east]. */ box: [number, number, number, number];
  /** Boxes inside that where it isn't used (another source is better there). */ not?: [number, number, number, number][];
  /** The deepest zoom its server has (further in they're enlarged). */ maxZoom: number;
  /** The first zoom its server draws at, when that's closer in than the rest (it sends white further out). */ minZoom?: number;
  /** Its server sends white (not an error) where it has no photo: those parts are left to the next source. */ white?: boolean;
  url: (z: number, x: number, y: number) => string;
}
const wmts = (base: string, layer: string, style: string, set: string) => (z: number, x: number, y: number) =>
  `${base}?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${layer}&STYLE=${style}&FORMAT=image/jpeg&TILEMATRIXSET=${set}&TILEMATRIX=${z}&TILEROW=${y}&TILECOL=${x}`;
/** A map server that draws any piece asked for (WMS), asked for the tile's square. */
const HALF = 20037508.342789244;
const wms = (base: string, layers: string) => (z: number, x: number, y: number) => {
  const side = (2 * HALF) / 2 ** z;
  return `${base}${base.includes("?") ? "&" : "?"}SERVICE=WMS&VERSION=1.1.1&REQUEST=GetMap&LAYERS=${layers}&STYLES=&SRS=EPSG:3857&BBOX=${[-HALF + x * side, HALF - (y + 1) * side, -HALF + (x + 1) * side, HALF - y * side].join(",")}&WIDTH=${SIZE}&HEIGHT=${SIZE}&FORMAT=image/jpeg`;
};
/** A German state's photos (all 20 cm, all from a WMS that sends white outside the state). */
const state = (key: string, country: string, by: string, link: string, box: Source["box"], base: string, layers: string): Source =>
  ({ key, country, by, link, box, maxZoom: 19, white: true, url: wms(base, layers) });
/** Countries and regions whose own aerial photos are used: the ones that publish them freely (no key, readable by a
 *  page) where Esri has only satellite pictures. Each was tried by hand, with Esri's picture at the same spot. Not
 *  here because Esri shows their own photos already, with their date: Austria, Switzerland, Czechia, the Netherlands,
 *  Poland, Slovenia, Berlin, Hamburg, New Zealand. Not here because their servers need a key or can't be read by a
 *  page: Denmark, Sweden, Norway, Finland, Croatia, Schleswig-Holstein, Lower Saxony, Saxony-Anhalt.
 *  In this order where their boxes overlap (small ones first: the neighbour's server has nothing there). */
const SOURCES: Source[] = [
  { key: "lu", country: "Luxembourg", by: "geoportail.lu", link: "https://www.geoportail.lu", box: [49.4, 5.7, 50.2, 6.55], maxZoom: 21, white: true, url: (z, x, y) => `https://wmts1.geoportail.lu/opendata/wmts/ortho_latest/GLOBAL_WEBMERCATOR_4_V3/${z}/${x}/${y}.jpeg` },
  state("de-sl", "Saarland", "LVGL Saarland", "https://geoportal.saarland.de", [49.11, 6.35, 49.64, 7.41], "https://geoportal.saarland.de/freewms/dop2020", "sl_dop2020"),
  state("de-hb", "Bremen", "Landesamt GeoInformation Bremen", "https://www.geo.bremen.de", [53.0, 8.48, 53.62, 8.99], "https://geodienste.bremen.de/wms_dop20_2023", "DOP20_2023_HB"),
  { key: "be", country: "Belgium", by: "NGI Belgium", link: "https://www.ngi.be", box: [49.49, 2.54, 51.51, 6.41], maxZoom: 19, white: true, url: wms("https://wms.ngi.be/inspire/ortho/service", "orthoimage_coverage") },
  state("de-nw", "North Rhine-Westphalia", "Geobasis NRW", "https://www.bezreg-koeln.nrw.de/geobasis-nrw", [50.32, 5.86, 52.54, 9.47], "https://www.wms.nrw.de/geobasis/wms_nw_dop", "nw_dop_rgb"),
  state("de-rp", "Rhineland-Palatinate", "LVermGeo RLP", "https://lvermgeo.rlp.de", [48.96, 6.11, 50.95, 8.51], "https://geo4.service24.rlp.de/wms/rp_dop20.fcgi", "rp_dop20"),
  { ...state("de-he", "Hesse", "HVBG", "https://hvbg.hessen.de", [49.39, 7.77, 51.66, 10.24], "https://www.gds-srv.hessen.de/cgi-bin/lika-services/ogc-free-images.ows", "he_dop20_rgb"), minZoom: 16 },
  state("de-bw", "Baden-Württemberg", "LGL Baden-Württemberg", "https://www.lgl-bw.de", [47.53, 7.51, 49.8, 10.5], "https://owsproxy.lgl-bw.de/owsproxy/ows/WMS_LGL-BW_ATKIS_DOP_20_C", "IMAGES_DOP_20_RGB"),
  state("de-by", "Bavaria", "Bayerische Vermessungsverwaltung", "https://geodaten.bayern.de", [47.27, 8.97, 50.57, 13.84], "https://geoservices.bayern.de/od/wms/dop/v1/dop20", "by_dop20c"),
  state("de-th", "Thuringia", "TLBG", "https://tlbg.thueringen.de", [50.2, 9.87, 51.65, 12.66], "https://www.geoproxy.geoportal-th.de/geoproxy/services/DOP", "th_dop"),
  state("de-sn", "Saxony", "GeoSN", "https://www.geosn.sachsen.de", [50.17, 11.87, 51.69, 15.05], "https://geodienste.sachsen.de/wms_geosn_dop-rgb/guest", "sn_dop_020"),
  // (Its server has Berlin too, but there Esri shows Berlin's own, newer photos.)
  { ...state("de-bb", "Brandenburg", "LGB Brandenburg", "https://geobasis-bb.de", [51.35, 11.26, 53.56, 14.77], "https://isk.geobasis-bb.de/mapproxy/dop20c/service/wms", "bebb_dop20c"), not: [[52.34, 13.09, 52.68, 13.76]] },
  state("de-mv", "Mecklenburg-Vorpommern", "LAiV M-V", "https://www.laiv-mv.de", [53.1, 10.59, 54.69, 14.42], "https://www.geodaten-mv.de/dienste/adv_dop", "mv_dop"),
  { key: "it-bz", country: "South Tyrol", by: "Provinz Bozen", link: "https://geoportal.buergernetz.bz.it", box: [46.2, 10.38, 47.1, 12.48], maxZoom: 19, white: true, url: wms("https://geoservices.buergernetz.bz.it/mapproxy/ows", "p_bz-Orthoimagery:Aerial-2023-RGB") },
  { key: "it-er", country: "Emilia-Romagna", by: "Regione Emilia-Romagna (AGEA)", link: "https://geoportale.regione.emilia-romagna.it", box: [43.73, 9.19, 45.14, 12.76], maxZoom: 19, white: true, url: wms("https://servizigis.regione.emilia-romagna.it/wms/agea2020_rgb", "Agea2020_RGB") },
  { key: "sk", country: "Slovakia", by: "ÚGKK SR", link: "https://www.geoportal.sk", box: [47.73, 16.83, 49.62, 22.57], maxZoom: 19, white: true, url: wms("https://zbgisws.skgeodesy.sk/zbgis_ortofoto_wms/service.svc/get", "1") },
  { key: "ee", country: "Estonia", by: "Maa-amet", link: "https://www.maaamet.ee", box: [57.5, 21.7, 59.7, 28.25], maxZoom: 18, white: true, url: (z, x, y) => `https://tiles.maaamet.ee/tm/tms/1.0.0/foto@GMC/${z}/${x}/${2 ** z - 1 - y}.jpg` },
  { key: "tw", country: "Taiwan", by: "NLSC", link: "https://maps.nlsc.gov.tw", box: [21.8, 119.9, 25.4, 122.1], maxZoom: 19, white: true, url: (z, x, y) => `https://wmts.nlsc.gov.tw/wmts/PHOTO2/default/GoogleMapsCompatible/${z}/${y}/${x}` },
  { key: "fr", country: "France", by: "IGN", link: "https://geoservices.ign.fr", box: [41.3, -5.2, 51.1, 9.6], maxZoom: 19, white: true, url: wmts("https://data.geopf.fr/wmts", "ORTHOIMAGERY.ORTHOPHOTOS", "normal", "PM") },
  { key: "es", country: "Spain", by: "IGN España (PNOA)", link: "https://pnoa.ign.es", box: [27.6, -18.2, 43.8, 4.4], maxZoom: 20, white: true, url: wmts("https://www.ign.es/wmts/pnoa-ma", "OI.OrthoimageCoverage", "default", "GoogleMapsCompatible") },
  { key: "jp", country: "Japan", by: "GSI Japan", link: "https://maps.gsi.go.jp/development/ichiran.html", box: [20.4, 122.9, 45.6, 154], maxZoom: 18, url: (z, x, y) => `https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/${z}/${x}/${y}.jpg` },
];
/** From this zoom Esri's pictures have a date; further out it's one worldwide picture. */
const NEAR = 12;
/** From this zoom the tiles are put together here (the countries' photos, Esri as deep as it goes); further out they're
 *  Esri's plain tiles. */
const CLOSE = 14;
const ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services";

// ---- Pictures by address, kept a while (a tile enlarged from the one above shares it with its neighbours). -----------
const KEPT = 240;
const pictures = new Map<string, Promise<ImageBitmap | null>>();
/** The picture at an address, or null when there's none (an error, or what `none` says isn't one). */
function picture(url: string, none?: (b: Blob) => boolean): Promise<ImageBitmap | null> {
  let p = pictures.get(url);
  if (!p) {
    p = fetch(url)
      .then(async (r) => { if (!r.ok) return null; const b = await r.blob(); return none?.(b) ? null : createImageBitmap(b); })
      // (Not reached just now: asked again next time.)
      .catch(() => { pictures.delete(url); return null; });
    pictures.set(url, p);
    if (pictures.size > KEPT) pictures.delete(pictures.keys().next().value!);
  }
  return p;
}
/** A tile's picture: all of one, or its part of one from further out (to be enlarged). */
interface Piece { img: ImageBitmap; x: number; y: number; size: number }
const pieceOf = (img: ImageBitmap, x: number, y: number, up: number): Piece => { const by = 2 ** up, size = SIZE / by; return { img, x: (x % by) * size, y: (y % by) * size, size }; };

/** Esri's picture for a tile, as deep as it goes there. How deep differs by place (to 18 in the country, to 22 in some
 *  cities), and deeper than that the server sends a grey "Map data not yet available" tile, as a picture and not an
 *  error: then the tile above is enlarged instead (and so on up). */
const PLACEHOLDER_BYTES = 2521;
async function esriPiece(z: number, x: number, y: number): Promise<Piece | null> {
  for (let up = 0; z - up >= CLOSE - 1; up++) {
    const img = await picture(`${ESRI}/World_Imagery/MapServer/tile/${z - up}/${y >> up}/${x >> up}`, (b) => b.size === PLACEHOLDER_BYTES);
    if (img) return pieceOf(img, x, y, up);
  }
  return null;
}
/** A country's photo for a tile (enlarged past its server's deepest zoom), if its server has one. */
async function sourcePiece(s: Source, z: number, x: number, y: number): Promise<Piece | null> {
  const up = Math.max(0, z - s.maxZoom), img = await picture(s.url(z - up, x >> up, y >> up));
  return img && pieceOf(img, x, y, up);
}

/** The tile's box as [south, west, north, east]. */
function tileBox(z: number, x: number, y: number): [number, number, number, number] {
  const n = 2 ** z, lat = (ty: number) => (Math.atan(Math.sinh(Math.PI * (1 - (2 * ty) / n))) * 180) / Math.PI;
  return [lat(y + 1), (x / n) * 360 - 180, lat(y), ((x + 1) / n) * 360 - 180];
}
const overlap = (a: number[], b: number[]) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
const within = (a: number[], b: number[]) => a[0] >= b[0] && a[2] <= b[2] && a[1] >= b[1] && a[3] <= b[3];
/** How often a source had nothing for a tile in an area (a tile of zoom AREA, some 15 km across), by source and area;
 *  -1 once it had something there (a border area: always asked). */
const AREA = 11;
const nothingAt = new Map<string, number>();

/** Empties the parts of a tile that are plain white or see-through (where a server has no photo), block by block; says
 *  how much of the tile that was (0 to 1). A roof or snow that's pure white over a whole block goes too: the picture
 *  underneath shows there, which does no harm. */
const BLOCK = 8;
function emptyWhite(ctx: CanvasRenderingContext2D): number {
  const data = ctx.getImageData(0, 0, SIZE, SIZE), px = data.data;
  let gone = 0;
  for (let by = 0; by < SIZE; by += BLOCK) for (let bx = 0; bx < SIZE; bx += BLOCK) {
    let blank = true;
    for (let y = by; blank && y < by + BLOCK; y++) for (let x = bx; x < bx + BLOCK; x++) {
      const i = (y * SIZE + x) * 4;
      if (px[i + 3] >= 250 && (px[i] < 252 || px[i + 1] < 252 || px[i + 2] < 252)) { blank = false; break; }
    }
    if (!blank) continue;
    gone++;
    for (let y = by; y < by + BLOCK; y++) for (let x = bx; x < bx + BLOCK; x++) px[(y * SIZE + x) * 4 + 3] = 0;
  }
  // The white rim left where the photo ends inside a block (or just inside the tile, the rest of the white being in
  // the next one): the nearly white pixels reached from what was emptied or from the tile's edge go too.
  const pale = (i: number) => px[i + 3] > 0 && px[i] >= 244 && px[i + 1] >= 244 && px[i + 2] >= 244;
  const todo: number[] = [];
  let rim = false;
  const reach = (x: number, y: number) => { const i = (y * SIZE + x) * 4; if (pale(i)) { px[i + 3] = 0; todo.push(x, y); rim = true; } };
  for (let k = 0; k < SIZE; k++) { reach(k, 0); reach(k, SIZE - 1); reach(0, k); reach(SIZE - 1, k); }
  if (gone) for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    if (px[(y * SIZE + x) * 4 + 3]) continue;
    if (x) reach(x - 1, y); if (x < SIZE - 1) reach(x + 1, y); if (y) reach(x, y - 1); if (y < SIZE - 1) reach(x, y + 1);
  }
  while (todo.length) {
    const y = todo.pop()!, x = todo.pop()!;
    if (x) reach(x - 1, y); if (x < SIZE - 1) reach(x + 1, y); if (y) reach(x, y - 1); if (y < SIZE - 1) reach(x, y + 1);
  }
  if (gone || rim) ctx.putImageData(data, 0, 0);
  // (A rim alone still leaves the tile to be filled in underneath.)
  return gone ? gone / (SIZE / BLOCK) ** 2 : rim ? 0.001 : 0;
}

// ---- The close-up layer: each tile put together from the first source that has it. ------------------------------------
/** Whose photo each tile drawn is ("" for Esri's), for the line in the corner. */
const drawnBy = new Map<string, string>();
/** From this zoom the tiles are put together here (closeTile); further out they're Esri's plain ones (esriTile). */
export const SAT_CLOSE = CLOSE;
export const esriTile = (z: number, x: number, y: number) => `${ESRI}/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
export const esriNames = (z: number, x: number, y: number) => `${ESRI}/Reference/World_Boundaries_and_Places/MapServer/tile/${z}/${y}/${x}`;
/** The pictures further out (below zoom SAT_CLOSE), on the flat map and in 3D: EOX's Sentinel-2 cloudless of 2025 (free, no key), the whole world
 *  from a year of cloud-free passes, in one even colour. Esri's there are pieced together from photos of different
 *  seasons and light: a valley in one tint and the next in another (blue-green, olive, hazy, late snow), plain to see
 *  in a tilted view and from afar. Sentinel's 10 m are too coarse closer in, where the countries' and Esri's sharper photos take
 *  over, as before. (Its licence: free to use, not commercially, crediting it as below.) */
export const FAR = (z: number, x: number, y: number) => `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2025_3857/default/g/${z}/${y}/${x}.jpg`;
export const FAR_CREDIT = '<a href="https://s2maps.eu" target="_blank">Sentinel-2 cloudless 2025</a> by EOX (modified Copernicus Sentinel data 2025, <a href="https://creativecommons.org/licenses/by-nc-sa/4.0/" target="_blank">CC BY-NC-SA</a>)';

// ---- The close-up photos' colours evened out against Sentinel-2's (FAR). Pieced together from photos of different
// days, a valley can come out blue-green and the next one olive. Each close-up tile is compared, square by square
// (a grid of up to 8 by 8), with Sentinel's picture of the same ground, and its colour cast in each square turned
// towards Sentinel's there, and its lightness most of the way (detail and shade stay as photographed). Where the
// photo is far lighter or darker than Sentinel's (snow in one, rock in the other), its lightness as it is and its
// colour towards plain grey instead. The squares' corrections are smoothed and blended from one to the next across the tile: no edges inside
// it, and the next tile, compared with the same Sentinel picture, meets it with much the same correction. ---------
/** Sentinel's tiles at this zoom serve as the colours to match (its 10 m pixels: as fine as it comes). */
const EVEN_Z = 13;
/** Sentinel's tiles' pixels, the last few asked for (one serves 4 tiles at zoom 14, 16 at 15, and so on). */
const farPixels = new Map<string, Promise<Uint8ClampedArray | null>>();
function farAt(x: number, y: number) {
  const key = `${x}/${y}`;
  let got = farPixels.get(key);
  if (got) { farPixels.delete(key); farPixels.set(key, got); return got; }
  got = (async () => {
    try {
      const r = await fetch(FAR(EVEN_Z, x, y));
      if (!r.ok) return null;
      const bmp = await createImageBitmap(await r.blob()), c = new OffscreenCanvas(256, 256).getContext("2d")!;
      c.drawImage(bmp, 0, 0, 256, 256);
      return c.getImageData(0, 0, 256, 256).data;
    } catch { return null; }
  })();
  farPixels.set(key, got);
  if (farPixels.size > 64) farPixels.delete(farPixels.keys().next().value!);
  return got;
}
/** The close-up tile drawn into `tile` (zoom `z`, at x, y), its colours evened out (see above). */
export async function evenOut(tile: HTMLCanvasElement, z: number, x: number, y: number) {
  const up = z - EVEN_Z;
  if (up < 1 || up > 7) return;
  const ref = await farAt(x >> up, y >> up);
  if (!ref) return;
  const S = 256, span = S >> up, ox = (x & ((1 << up) - 1)) * span, oy = (y & ((1 << up) - 1)) * span;
  const N = Math.max(1, Math.min(8, span >> 1));
  const ctx = tile.getContext("2d", { willReadFrequently: true })!, img = ctx.getImageData(0, 0, S, S), px = img.data;
  // Each square's average colour, in the photo and in Sentinel's picture.
  const t = new Float64Array(N * N * 4), r = new Float64Array(N * N * 4);
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
    const k = (j * S + i) * 4;
    if (px[k + 3] < 200) continue;
    const c = (((j * N) / S) | 0) * N + (((i * N) / S) | 0);
    t[c * 4] += px[k]; t[c * 4 + 1] += px[k + 1]; t[c * 4 + 2] += px[k + 2]; t[c * 4 + 3]++;
  }
  for (let j = 0; j < span; j++) for (let i = 0; i < span; i++) {
    const k = ((oy + j) * S + ox + i) * 4, c = (((j * N) / span) | 0) * N + (((i * N) / span) | 0);
    r[c * 4] += ref[k]; r[c * 4 + 1] += ref[k + 1]; r[c * 4 + 2] += ref[k + 2]; r[c * 4 + 3]++;
  }
  // Each square's correction: a factor for red, green and blue that leaves its lightness as it was.
  const g = new Float64Array(N * N * 3).fill(1);
  for (let c = 0; c < N * N; c++) {
    if (t[c * 4 + 3] < 16 || !r[c * 4 + 3]) continue;
    const pt = [0, 1, 2].map((q) => t[c * 4 + q] / t[c * 4 + 3]), pr = [0, 1, 2].map((q) => r[c * 4 + q] / r[c * 4 + 3]);
    const lt = (pt[0] + pt[1] + pt[2]) / 3, lr = (pr[0] + pr[1] + pr[2]) / 3;
    if (lt < 8) continue;
    // Towards Sentinel's colour there, and part of the way towards its lightness: where the close-up photos give way
    // to Sentinel's further out, both then look alike, and the edge between them doesn't show. Snow against rock,
    // or the like (far lighter or darker): its lightness as photographed, its colour towards grey.
    // (The colour three quarters of the way, the lightness half of it, and neither by much: a nudge, not a repaint.
    // Sentinel's colours are stronger: all the way, a forest comes out a bright green and rock pink.)
    const odd = Math.abs(lt - lr) >= 70 || lr < 4;
    const light = odd ? lt : Math.max(lt * 0.8, Math.min(lt * 1.08, lt + 0.5 * (lr - lt)));
    const aim = odd ? [light, light, light] : pr.map((v) => (v / lr) * light);
    for (let q = 0; q < 3; q++) {
      const want = 1 + 0.75 * (aim[q] / Math.max(1, pt[q]) - 1), shade = light / lt;
      g[c * 3 + q] = Math.max(0.82 * shade, Math.min(1.22 * shade, want));
    }
  }
  // Smoothed with the squares around (no square's own quirks), then blended across the tile.
  const sm = new Float64Array(N * N * 3);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) for (let q = 0; q < 3; q++) {
    let sum = 0, n = 0;
    for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) { const jj = j + b, ii = i + a; if (jj < 0 || ii < 0 || jj >= N || ii >= N) continue; sum += g[(jj * N + ii) * 3 + q]; n++; }
    sm[(j * N + i) * 3 + q] = sum / n;
  }
  const at = (i: number, j: number, q: number) => sm[(Math.max(0, Math.min(N - 1, j)) * N + Math.max(0, Math.min(N - 1, i))) * 3 + q];
  for (let j = 0; j < S; j++) {
    const fy = ((j + 0.5) * N) / S - 0.5, j0 = Math.floor(fy), wy = fy - j0;
    for (let i = 0; i < S; i++) {
      const k = (j * S + i) * 4;
      if (!px[k + 3]) continue;
      const fx = ((i + 0.5) * N) / S - 0.5, i0 = Math.floor(fx), wx = fx - i0;
      // (Near white, snow or cloud: less of it, or it would take on the colour of the rock beside it.)
      const l = (px[k] + px[k + 1] + px[k + 2]) / 3, bright = Math.max(0, Math.min(1, (l - 175) / 70)), w = 1 - 0.65 * bright * bright * (3 - 2 * bright);
      for (let q = 0; q < 3; q++) {
        const f = (at(i0, j0, q) * (1 - wx) + at(i0 + 1, j0, q) * wx) * (1 - wy) + (at(i0, j0 + 1, q) * (1 - wx) + at(i0 + 1, j0 + 1, q) * wx) * wy;
        px[k + q] = px[k + q] * (1 + (f - 1) * w);
      }
    }
  }
  ctx.putImageData(img, 0, 0);
}

/** Draws a close-up tile (zoom SAT_CLOSE and on) into `tile`; says whether there was any picture for it. Used by the
 *  flat map's layer and by the 3D view (satellite-3d.ts): the same pictures in both. */
export async function closeTile(tile: HTMLCanvasElement, z: number, x: number, y: number): Promise<boolean> {
  tile.width = tile.height = SIZE;
  const box = tileBox(z, x, y);
  const ctx = tile.getContext("2d", { willReadFrequently: true })!;
  // Each source fills what's still empty (drawn underneath what's there).
  const under = (p: Piece) => {
    const c = document.createElement("canvas"); c.width = c.height = SIZE;
    const cx = c.getContext("2d", { willReadFrequently: true })!;
    cx.drawImage(p.img, p.x, p.y, p.size, p.size, 0, 0, SIZE, SIZE);
    return { c, cx };
  };
  let full = false, any = false, by = "";
  // (Settings → Map: the countries' sharper photos, or always Esri's newer pictures.)
  for (const s of prefs.app.satPhotos === "new" ? [] : SOURCES) {
    if (full) break;
    if (z < (s.minZoom || 0) || !overlap(s.box, box) || s.not?.some((b) => within(box, b))) continue;
    // (The boxes of neighbours overlap: one that has had nothing around here isn't asked again.)
    const area = `${s.key}/${x >> (z - AREA)}/${y >> (z - AREA)}`, nothing = nothingAt.get(area) || 0;
    if (nothing >= 4) continue;
    const p = await sourcePiece(s, z, x, y);
    const { c, cx } = p ? under(p) : { c: null, cx: null }, gone = !cx ? 1 : s.white ? emptyWhite(cx) : 0;
    if (gone >= 1) { if (nothing >= 0) nothingAt.set(area, nothing + 1); continue; }
    nothingAt.set(area, -1);
    ctx.globalCompositeOperation = "destination-over";
    ctx.drawImage(c!, 0, 0);
    any = true; full = !gone;
    if (!by && gone < 0.5) by = s.key;
  }
  if (!full) {
    const p = await esriPiece(z, x, y);
    if (p) { ctx.globalCompositeOperation = "destination-over"; ctx.drawImage(under(p).c, 0, 0); any = true; }
  }
  drawnBy.set(`${z}/${x}/${y}`, by);
  if (drawnBy.size > 800) drawnBy.delete(drawnBy.keys().next().value!);
  return any;
}
/** Further out: Sentinel-2's pictures (FAR), Esri's where those don't come. */
function farLayer(): L.GridLayer {
  const Far = L.GridLayer.extend({
    createTile(coords: L.Coords, done: L.DoneCallback) {
      const img = document.createElement("img"), z = coords.z, n = 2 ** z, x = ((coords.x % n) + n) % n;
      let again = false;
      img.alt = "";
      img.onload = () => done(undefined, img);
      img.onerror = () => { if (again) return done(new Error("no picture here"), img); again = true; img.src = esriTile(z, x, coords.y); };
      img.src = FAR(z, x, coords.y);
      return img;
    },
  });
  return new (Far as unknown as new (o: L.GridLayerOptions) => L.GridLayer)({ maxZoom: CLOSE - 1, zIndex: 1, attribution: FAR_CREDIT });
}
function closeLayer(): L.GridLayer {
  const Close = L.GridLayer.extend({
    createTile(coords: L.Coords, done: L.DoneCallback) {
      const tile = document.createElement("canvas");
      const z = coords.z, n = 2 ** z, x = ((coords.x % n) + n) % n;
      // (Its colours evened out against Sentinel's, see evenOut: as photographed if that can't be done.)
      closeTile(tile, z, x, coords.y)
        .then(async (any) => { if (any) await evenOut(tile, z, x, coords.y).catch(() => { /* as photographed */ }); done(any ? undefined : new Error("no picture here"), tile); }, (e) => done(e as Error, tile));
      return tile;
    },
  });
  return new (Close as unknown as new (o: L.GridLayerOptions) => L.GridLayer)({ minZoom: CLOSE, maxNativeZoom: 22, maxZoom: 22, zIndex: 1, className: "sat-close",
    attribution: 'Imagery &copy; <a href="https://www.esri.com" target="_blank">Esri</a>, Maxar, Earthstar Geographics' });
}

// ---- What's in the middle of the view: whose photos, or when Esri's picture was taken. --------------------------------
interface Picture { /** "20260116" */ date: string; /** Metres per pixel. */ res: number }
/** Esri's picture at a spot and zoom: its service says which one it shows there. */
async function esriPicture(map: L.Map, signal: AbortSignal): Promise<Picture | null> {
  const c = map.getCenter().wrap(), b = map.getBounds(), size = map.getSize(), z = Math.min(19, Math.round(map.getZoom()));
  const q = new URLSearchParams({
    f: "json", geometry: `${c.lng},${c.lat}`, geometryType: "esriGeometryPoint", sr: "4326", layers: "all:0", tolerance: "1", returnGeometry: "false",
    mapExtent: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].join(","), imageDisplay: `${size.x},${size.y},96`,
  });
  const res = await fetch(`https://services.arcgisonline.com/arcgis/rest/services/World_Imagery/MapServer/identify?${q}`, { signal });
  if (!res.ok) return null;
  const all = ((await res.json()).results || []).map((r: { attributes?: Record<string, string> }) => r.attributes || {}) as Record<string, string>[];
  // The one shown at this zoom (pictures differ by zoom), else the first.
  const a = all.find((x) => +x.MinMapLevel <= z && z <= +x.MaxMapLevel) || all[0];
  if (!a) return null;
  const date = String(a["DATE (YYYYMMDD)"] || "");
  return { date: /^\d{8}$/.test(date) ? date : "", res: +a["RESOLUTION (M)"] || 0 };
}
const monthOf = (d: string) => new Date(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, 1)).toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" });
const sharp = (m: number) => (m >= 1 ? `${Math.round(m)} m` : `${Math.round(m * 100)} cm`);

/** The satellite map, as one layer: the pictures, place names on top (not on the blank map), and (while it's on the
 *  map) the line saying what's shown. */
export function satelliteLayer(map: L.Map): L.Layer {
  const esri = (service: string) => `${ESRI}/${service}/MapServer/tile/{z}/{y}/{x}`;
  drawnBy.clear();
  const close = closeLayer();
  const pictures = [
    farLayer(),
    close,
  ];
  // (Past where the names go the server sends empty tiles: the last ones are enlarged.) Left out on the blank map
  // (Layers → Blank), where the map's own place markers do the naming.
  const names = L.tileLayer(esri("Reference/World_Boundaries_and_Places"), { maxNativeZoom: 16, maxZoom: 22, zIndex: 3 });
  const group = L.layerGroup(blankOn() ? pictures : [...pictures, names]);
  /** The flat map's pictures: taken off while the 3D view covers them (they'd be loaded and drawn for nothing). */
  let flatShown = true, unlisten: (() => void) | null = null;
  // The countries' borders on the blank map, where the pictures' own (drawn with their names) are left out: lines
  // from the map's data (borders.ts), loaded when first wanted. Credited while they're wanted, in 2D and in 3D, in
  // the data's own words (the place markers' layer credits it the same way: one line for both).
  let borders: L.Layer | null = null, bordersAsked = false, bordersBy = "", bordersCredited = false;
  const creditBorders = () => {
    const want = on && blankOn() && !!bordersBy;
    if (want === bordersCredited) return;
    bordersCredited = want;
    if (want) map.attributionControl?.addAttribution(bordersBy); else map.attributionControl?.removeAttribution(bordersBy);
  };
  const wantBorders = () => {
    creditBorders();
    if (!on || !blankOn() || bordersAsked) return;
    bordersAsked = true;
    import("./borders").then((m) => {
      borders = m.bordersLayer(map, (by) => { if (!bordersBy) { bordersBy = by; creditBorders(); } });
      if (on) flat(flatShown);
    }).catch(() => { /* can't be drawn here: the pictures without them */ });
  };
  const flat = (shown: boolean) => {
    flatShown = shown;
    wantBorders();
    const put = () => {
      for (const l of [...pictures, names]) if (flatShown && (l !== names || !blankOn())) group.addLayer(l); else group.removeLayer(l);
      if (!borders) return;
      try { if (flatShown && on && blankOn()) group.addLayer(borders); else group.removeLayer(borders); } catch { group.removeLayer(borders); borders = null; /* no WebGL after all */ }
    };
    // (Put back while the satellite map is being taken off, as the 3D view closes with it: only once it's off. Until
    // then the group still counts as on the map, and the pictures would be left lying under the next map.)
    if (shown && !on) queueMicrotask(put); else put();
  };

  const Note = L.Control.extend({ onAdd: () => L.DomUtil.create("div", "sat-note") });
  const note = new Note({ position: "bottomright" });
  const credited = new Set<Source>();
  const credit = (s: Source) => `&copy; <a href="${s.link}" target="_blank">${s.by}</a>`;
  let timer: number | undefined, asking: AbortController | null = null;

  const say = (text: string) => { const el = note.getContainer(); if (el) { el.textContent = text; el.hidden = !text; } };
  /** Whose photo the tile in the middle is: a source, "" for Esri's, or undefined while it's still loading. */
  const middle = (): Source | "" | undefined => {
    const z = Math.round(map.getZoom()), n = 2 ** z, c = map.getCenter().wrap(), r = (c.lat * Math.PI) / 180;
    const by = drawnBy.get(`${z}/${Math.floor(((c.lng + 180) / 360) * n)}/${Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)}`);
    return by === undefined ? undefined : SOURCES.find((s) => s.key === by) || "";
  };
  const update = async () => {
    asking?.abort(); asking = null;
    const zoom = map.getZoom(), b = map.getBounds(), view = [b.getSouth(), b.getWest(), b.getNorth(), b.getEast()];
    // Credits for the countries in view only (not all of them, all the time).
    for (const s of SOURCES) {
      const on = zoom >= Math.max(CLOSE, s.minZoom || 0) && prefs.app.satPhotos !== "new" && overlap(s.box, view);
      if (on === credited.has(s)) continue;
      if (on) { credited.add(s); map.attributionControl?.addAttribution(credit(s)); } else { credited.delete(s); map.attributionControl?.removeAttribution(credit(s)); }
    }
    if (zoom < NEAR) return say("");
    if (zoom >= CLOSE) {
      const s = middle();
      // Still loading: said once it's drawn (the layer's "load").
      if (s === undefined) return say("");
      if (s) return say(`Aerial photos of ${s.country} · ${s.by}`);
    }
    // (Further out: Sentinel's, one picture of the year.)
    if (zoom < CLOSE) return say("Sentinel-2 · 2025 · 10 m per pixel");
    const mine = asking = new AbortController();
    try {
      const p = await esriPicture(map, mine.signal);
      if (asking !== mine) return;
      say(p ? [p.date ? `Picture from ${monthOf(p.date)}` : "Picture's date unknown", p.res ? `${sharp(p.res)} per pixel` : ""].filter(Boolean).join(" · ") : "");
    } catch { if (asking === mine) say(""); /* can't be asked now: no line */ }
  };
  // A moment after the map stops moving (not for every step of a drag or a zoom), and once the tiles are drawn.
  const later = () => { clearTimeout(timer); timer = window.setTimeout(update, 400); };

  // Its 3D option (hills and mountains standing up, the map tilted): a button in the corner. Loaded apart.
  let view3d: { remove(): void } | null = null, on = false;
  group.on("add", () => {
    note.addTo(map); say(""); map.on("moveend", later); close.on("load", later); update();
    on = true;
    unlisten = onBlankChange(() => flat(flatShown));
    flat(flatShown);
    import("./satellite-3d").then((m) => { if (on) view3d = m.attach3d(map, "satellite", later, flat); }).catch(() => { /* no WebGL here: the flat pictures */ });
  });
  group.on("remove", () => {
    on = false; view3d?.remove(); view3d = null; flat(true);
    unlisten?.(); unlisten = null;
    clearTimeout(timer); asking?.abort(); asking = null;
    map.off("moveend", later); close.off("load", later);
    for (const s of credited) map.attributionControl?.removeAttribution(credit(s));
    credited.clear();
    note.remove();
  });
  return group;
}
