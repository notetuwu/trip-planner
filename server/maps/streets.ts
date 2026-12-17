// The downloaded street map (Protomaps' planet.pmtiles, Settings → Map data), served as the map's vector tiles in place
// of OpenFreeMap's: GET /api/maps/streets/{z}/{x}/{y}.pbf. The planner's map styles (the English and blank map, the
// clickable places, the borders over the satellite pictures, the map in 3D) are written for OpenMapTiles' layout of the
// data, which OpenFreeMap serves; Protomaps lays the same OpenStreetMap data out in layers and properties of its own. So
// each tile is read (from the file in the map data folder, or from Archmarshal's copy by ranges), its features moved to
// the layers and given the properties OpenMapTiles has, and written out again: the styles draw it unchanged.
//
// Only what the styles read is made: the layers and properties of OpenFreeMap's "Bright" style (style.json lists them),
// poi-layer.ts and borders.ts. The shapes stay exactly as they are (mvt.ts keeps their bytes).
import zlib from "node:zlib";
import { type Feature, type Layer, type Value, readTile, writeTile } from "./mvt";
import { Archive } from "./pmtiles";

type Props = Record<string, Value>;
const POINT = 1, LINE = 2, POLYGON = 3;

/** A name written in Latin letters only (accents included). */
const latin = (s: string) => !/[^\u0000-ɏḀ-ỿ -⁯]/.test(s);

/** The names as OpenMapTiles has them: `name`, its English (`name:en`, `name_en`), its Latin form, and the name in its own
 *  script beside that when it isn't Latin (Bright writes both: "Tokyo 東京"). */
function names(p: Props): Props {
  const out: Props = {};
  const name = typeof p.name === "string" ? p.name : "";
  if (!name) return out;
  out.name = name;
  for (const [k, v] of Object.entries(p)) if (k.startsWith("name:") && typeof v === "string") out[k] = v;
  const en = typeof p["name:en"] === "string" ? p["name:en"] : "";
  if (en) out.name_en = en;
  if (latin(name)) out["name:latin"] = name;
  else if (en || typeof p["name:latin"] === "string") { out["name:latin"] = en || String(p["name:latin"]); out["name:nonlatin"] = name; }
  return out;
}
const num = (v: Value | undefined) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : undefined);
const str = (v: Value | undefined) => (v === undefined ? "" : String(v));

// ---- Roads, railways, ferries ------------------------------------------------------------------------------------------

const SERVICE = new Set(["service", "alley", "driveway", "parking_aisle", "drive-through", "emergency_access"]);
const TRANSIT = new Set(["subway", "light_rail", "tram", "monorail", "funicular"]);
const RAIL = new Set(["rail", "narrow_gauge", "preserved", "miniature"]);
/** A road's class and subclass in OpenMapTiles' words, and whether it's a slip road; null: not drawn. */
function roadClass(p: Props): { cls: string; sub?: string; ramp?: boolean; aeroway?: boolean } | null {
  const kind = str(p.kind), detail = str(p.kind_detail), link = p.is_link === true || /_link$/.test(detail);
  const base = detail.replace(/_link$/, "");
  if (kind === "highway") return { cls: "motorway", ramp: link };
  if (kind === "major_road") return { cls: ["trunk", "primary", "secondary", "tertiary"].includes(base) ? base : "tertiary", ramp: link };
  if (kind === "minor_road") return { cls: SERVICE.has(detail) ? "service" : "minor", ...(SERVICE.has(detail) && detail !== "service" ? { sub: detail } : {}) };
  if (kind === "path") {
    if (detail === "track") return { cls: "track" };
    if (detail === "pier") return { cls: "pier" };
    return { cls: "path", sub: detail === "sidewalk" || detail === "crossing" ? "footway" : detail || "path" };
  }
  if (kind === "rail") {
    if (TRANSIT.has(detail)) return { cls: "transit", sub: detail };
    if (RAIL.has(detail) || !detail) return { cls: "rail", sub: detail || "rail" };
    return null; // (disused, platforms, turntables)
  }
  if (kind === "aerialway") return { cls: "aerialway", sub: detail || "cable_car" };
  if (kind === "ferry") return { cls: "ferry" };
  if (kind === "aeroway" && (detail === "runway" || detail === "taxiway")) return { cls: detail, aeroway: true };
  return null;
}

/** A road number's network as Bright's shields know it (the US' own shields; the rest one plain shield). */
function network(p: Props): string {
  const n = str(p.network_1 || p.network);
  if (n === "US:I") return "us-interstate";
  if (n === "US:US") return "us-highway";
  if (/^US:[A-Z]{2}$/.test(n)) return "us-state";
  return "road";
}

// ---- Places, points of interest ----------------------------------------------------------------------------------------

/** OpenMapTiles' class for a kind of place (Protomaps keeps OpenStreetMap's own value, which is OpenMapTiles' subclass). */
const POI_CLASS: Record<string, string> = {
  pub: "beer", biergarten: "beer", nightclub: "bar",
  hotel: "lodging", motel: "lodging", hostel: "lodging", guest_house: "lodging", bed_and_breakfast: "lodging", chalet: "lodging", alpine_hut: "lodging", apartment: "lodging", wilderness_hut: "lodging",
  camp_site: "campsite", caravan_site: "campsite",
  station: "railway", halt: "railway", tram_stop: "railway", subway_entrance: "entrance", train_station_entrance: "entrance",
  bus_stop: "bus", bus_station: "bus",
  aerodrome: "airport", airport: "airport", airfield: "airport",
  townhall: "town_hall", arts_centre: "art_gallery", gallery: "art_gallery",
  supermarket: "grocery", convenience: "grocery", greengrocer: "grocery", deli: "grocery",
  clothes: "clothing_store", shoes: "clothing_store", fashion: "clothing_store", boutique: "clothing_store",
  department_store: "mall",
  university: "college", college: "college", kindergarten: "school",
  clinic: "doctors", water_park: "swimming", swimming_pool: "swimming", golf_course: "golf", miniature_golf: "golf",
  memorial: "monument", fort: "castle", viewpoint: "attraction", ruins: "attraction", archaeological_site: "attraction",
  picnic_site: "park", dog_park: "park", nature_reserve: "park", national_park: "park",
  beverages: "alcohol_shop", wine: "alcohol_shop", alcohol: "alcohol_shop",
  books: "shop", gift: "shop", electronics: "shop", toys: "shop", hobby: "shop", jewelry: "shop", sports: "shop", outdoor: "shop", bicycle: "shop",
  furniture: "shop", florist: "shop", hardware: "shop", doityourself: "shop", mobile_phone: "shop", optician: "shop", cosmetics: "shop",
  variety_store: "shop", second_hand: "shop", stationery: "shop", kiosk: "shop", confectionery: "shop", tea: "shop", coffee: "shop", souvenir: "shop", art: "shop", music: "shop", video_games: "shop",
};
/** Kinds that aren't places anyone looks for on a map (named area labels, street furniture, crossings). */
const NOT_POI = new Set(["administrative", "building", "water", "construction", "platform", "crossing", "traffic_signals", "switch", "buffer_stop", "street_lamp",
  "tree", "railway_crossing", "vending_machine", "smoking_area", "ticket_validator", "parking_entrance", "stop", "bench", "waste_basket", "commercial", "residential",
  "industrial", "pedestrian", "common", "retail", "level_crossing", "milestone", "motorway_junction", "turning_circle", "give_way", "stop_position", "entrance",
  "forest", "wood", "grass", "farmland", "military", "neighbourhood", "locality", "island", "islet", "village_green"]);
const PEAKS = new Set(["peak", "volcano"]);

/** How important a place is, as OpenMapTiles ranks it (1 the most): from the zoom Protomaps first shows it at. */
const poiRank = (minZoom: number | undefined) => Math.max(1, ((minZoom ?? 16) - 12) * 5 + 1);

function placeClass(p: Props): string | null {
  const kind = str(p.kind), detail = str(p.kind_detail);
  if (kind === "country") return "country";
  if (kind === "region") return "state";
  if (kind === "locality") return ["city", "town", "village", "hamlet", "isolated_dwelling"].includes(detail) ? detail : detail === "farm" ? "isolated_dwelling" : "hamlet";
  if (kind === "macrohood") return detail === "quarter" ? "quarter" : "suburb";
  if (kind === "neighbourhood") return detail === "suburb" ? "suburb" : "neighbourhood";
  return null;
}

// ---- Land and water ----------------------------------------------------------------------------------------------------

/** Where a landuse or landcover area goes: [layer, class, subclass?]. */
function areaOf(kind: string): [string, string, string?] | null {
  switch (kind) {
    case "forest": case "wood": return ["landcover", "wood"];
    case "grass": case "grassland": case "meadow": case "scrub": case "recreation_ground": case "village_green": return ["landcover", "grass"];
    case "farmland": case "farmyard": case "orchard": case "allotments": case "vineyard": return ["landcover", "farmland"];
    case "sand": case "beach": return ["landcover", "sand"];
    case "wetland": return ["landcover", "wetland"];
    case "bare_rock": case "barren": return ["landcover", "rock"];
    case "glacier": return ["landcover", "ice", "glacier"];
    case "park": case "garden": case "dog_park": case "playground": return ["park", "park"];
    case "national_park": case "nature_reserve": case "protected_area": return ["park", kind];
    case "urban_area": case "residential": case "neighbourhood": return ["landuse", "residential"];
    case "commercial": case "retail": return ["landuse", "commercial"];
    case "industrial": return ["landuse", "industrial"];
    case "cemetery": case "hospital": case "railway": case "stadium": case "pitch": case "zoo": case "military": case "golf_course": return ["landuse", kind];
    case "school": case "college": case "university": case "kindergarten": return ["landuse", "school"];
    case "aerodrome": case "airfield": return ["aeroway", "aerodrome"];
    case "runway": case "taxiway": return ["aeroway", kind];
    case "pedestrian": return ["transportation", "path", "pedestrian"];
    case "pier": return ["transportation", "pier"];
    default: return null;
  }
}
/** How high a building without a height of its own is drawn (OpenMapTiles' own default). */
const BUILDING_HEIGHT = 5;
const OCEAN = new Set(["ocean", "sea", "bay", "strait", "fjord"]);

// ---- The conversion ----------------------------------------------------------------------------------------------------

/** From which zoom OpenMapTiles has each kind of place (Bright names every place it's given: without this, every
 *  neighbourhood of a city would be named from far out). */
const PLACE_FROM: Record<string, number> = { country: 0, state: 3, city: 3, town: 6, village: 9, suburb: 11, hamlet: 12, isolated_dwelling: 13, quarter: 13, neighbourhood: 14 };
/** Protomaps' tiles hold some features before the zoom its own maps show them at (their `min_zoom`, one more than that
 *  zoom): left out until then, as its maps do. Its deepest tiles hold everything, for all the zooms past them. */
const shownAt = (p: Props, z: number) => z >= 15 || (num(p.min_zoom) ?? 0) <= z + 1;

/** Protomaps' layers in OpenMapTiles' layout, for a tile of zoom `z`. */
export function toOpenMapTiles(layers: Layer[], z = 15): Layer[] {
  const extent = layers[0]?.extent || 4096;
  const out = new Map<string, Feature[]>();
  const put = (layer: string, f: Feature, props: Props) => {
    let list = out.get(layer);
    if (!list) out.set(layer, list = []);
    list.push({ ...(f.id !== undefined ? { id: f.id } : {}), type: f.type, geometry: f.geometry, props });
  };
  for (const l of layers) {
    for (const f of l.features) {
      const p = f.props, kind = str(p.kind);
      if (l.name === "roads" && f.type === LINE) {
        const c = roadClass(p);
        if (!c) continue;
        if (c.aeroway) { put("aeroway", f, { class: c.cls }); continue; }
        const brunnel = p.is_bridge === true ? "bridge" : p.is_tunnel === true ? "tunnel" : "";
        const base: Props = { class: c.cls, ...(c.sub ? { subclass: c.sub } : {}), ...(c.ramp ? { ramp: 1 } : {}), ...(brunnel ? { brunnel } : {}), ...(p.oneway === "yes" ? { oneway: 1 } : {}), ...(num(p.layer) !== undefined ? { layer: num(p.layer)! } : {}), ...(p.service !== undefined ? { service: str(p.service) } : {}) };
        put("transportation", f, base);
        const ref = str(p.shield_text_1 || p.shield_text || p.ref).split(";")[0];
        const named = names(p);
        if ((named.name || ref) && !["rail", "transit", "ferry", "aerialway"].includes(c.cls))
          put("transportation_name", f, { ...named, class: c.cls, ...(c.sub ? { subclass: c.sub } : {}), ...(brunnel ? { brunnel } : {}), ...(ref ? { ref, ref_length: ref.length, network: network(p) } : {}) });
      } else if (l.name === "water") {
        if (f.type === POLYGON) {
          if (kind === "swimming_pool" || kind === "fountain") continue;
          const cls = OCEAN.has(kind) ? "ocean" : kind === "river" || kind === "riverbank" || kind === "canal" || kind === "stream" ? "river" : kind === "dock" ? "dock" : "lake";
          put("water", f, { class: cls, intermittent: 0, ...(p.tunnel ? { brunnel: "tunnel" } : {}) });
        } else if (f.type === LINE) {
          put("waterway", f, { ...names(p), class: kind === "water" ? str(p.kind_detail) || "stream" : kind, intermittent: 0, ...(p.tunnel ? { brunnel: "tunnel" } : p.bridge ? { brunnel: "bridge" } : {}) });
        } else if (f.type === POINT && p.name) {
          put("water_name", f, { ...names(p), class: OCEAN.has(kind) ? (kind === "bay" ? "bay" : kind === "strait" ? "strait" : kind === "sea" ? "sea" : "ocean") : "lake" });
        }
      } else if ((l.name === "landuse" || l.name === "landcover") && f.type === POLYGON) {
        const a = areaOf(kind);
        if (a) put(a[0], f, { class: a[1], ...(a[2] ? { subclass: a[2] } : {}) });
      } else if (l.name === "buildings" && f.type === POLYGON && kind !== "address") {
        // (Every building has a height in OpenMapTiles: its own, else 5 m, as OpenMapTiles gives one without. The map in 3D
        // stands them up by it; without, all but the few with a height in OpenStreetMap would lie flat on the ground.)
        const base = Math.max(0, num(p.min_height) ?? 0);
        put("building", f, { render_height: Math.max(num(p.height) ?? BUILDING_HEIGHT, base + 1), render_min_height: base });
      } else if (l.name === "boundaries" && f.type === LINE) {
        const level = num(p.kind_detail);
        if (level === undefined) continue;
        put("boundary", f, { admin_level: level, maritime: 0, disputed: p.disputed === true ? 1 : 0 });
      } else if (l.name === "places" && f.type === POINT) {
        const cls = placeClass(p);
        if (!cls || !p.name || z < (PLACE_FROM[cls] ?? 12) || !shownAt(p, z)) continue;
        const mz = num(p.min_zoom) ?? 12, pr = num(p.population_rank);
        const rank = cls === "country" ? (mz <= 3 ? 1 : mz <= 4 ? 2 : Math.min(6, mz - 2)) : pr !== undefined ? Math.max(1, 18 - pr) : Math.max(1, mz);
        const capital = p.capital === "yes" ? 2 : num(p.capital);
        put("place", f, { ...names(p), class: cls, rank, ...(capital !== undefined ? { capital } : {}) });
      } else if (l.name === "pois" && f.type === POINT) {
        if (!kind || NOT_POI.has(kind) || !shownAt(p, z)) continue;
        const mz = num(p.min_zoom);
        if (PEAKS.has(kind)) {
          if (!p.name) continue;
          put("mountain_peak", f, { ...names(p), class: kind, rank: Math.max(1, (mz ?? 14) - 10), ...(num(p.elevation) !== undefined ? { ele: Math.round(num(p.elevation)!) } : {}) });
          continue;
        }
        const cls = POI_CLASS[kind] || kind;
        put("poi", f, { ...names(p), class: cls, subclass: kind, rank: poiRank(mz), ...(p.kind_detail !== undefined && kind === "place_of_worship" ? { religion: str(p.kind_detail) } : {}) });
        if (cls === "airport" && p.name) put("aerodrome_label", f, { ...names(p), class: "international", ...(p.iata ? { iata: str(p.iata) } : {}) });
      }
    }
  }
  return [...out].map(([name, features]) => ({ name, extent, features }));
}

// ---- Serving -----------------------------------------------------------------------------------------------------------

const made = new Map<string, Uint8Array>();
/** Tile z/x/y of an archive in OpenMapTiles' layout (gzipped), or null where it has none. Kept a little while: the map
 *  asks for the same tiles again as it's moved about. */
export async function streetTile(archive: Archive, key: string, z: number, x: number, y: number): Promise<Uint8Array | null> {
  const id = `${key}/${z}/${x}/${y}`;
  const hit = made.get(id);
  if (hit) { made.delete(id); made.set(id, hit); return hit; }
  const h = await archive.header();
  if (z > h.maxZoom) return null;
  const raw = await archive.tile(z, x, y);
  if (!raw) return null;
  const plain = h.tileCompression === 2 ? zlib.gunzipSync(raw) : h.tileCompression === 3 ? zlib.brotliDecompressSync(raw) : raw;
  const out = zlib.gzipSync(writeTile(toOpenMapTiles(readTile(plain), z)), { level: 3 });
  made.set(id, out);
  if (made.size > 600) made.delete(made.keys().next().value!);
  return out;
}
