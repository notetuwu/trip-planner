// Settings → Map data (src/MapsSettings.tsx, server/maps/): map data of the whole planet on a folder of the person's (a
// big hard drive), for the trip planner and the map app to use without the internet.
//
// - The street map, OpenStreetMap's raw data and search are downloaded whole (one file each, 60 to 140 GB).
// - The height map (Mapterhorn, 9.9 TB in full) isn't: its tiles are fetched as the map shows them and kept, and an
//   area can be saved ahead of time for when there's no internet.
// - Routing and timetables are made here from the raw data, later.

/** The pieces downloaded whole, in the order they're listed. */
export type MapPiece = "tiles" | "osm" | "search";
export const MAP_PIECES: MapPiece[] = ["tiles", "osm", "search"];

/** What can be kept in a folder of its own: the pieces, and the height map's kept tiles. */
export type MapPlace = MapPiece | "terrain";
export const MAP_PLACES: MapPlace[] = ["tiles", "osm", "search", "terrain"];

/** A folder's disk: free bytes, its size (null: unknown), and whether it's an SSD or a hard disk. */
export interface MapDisk { free: number | null; size: number | null; kind: "ssd" | "hdd" | "unknown" }

/** Photon, the search server that answers from the downloaded search database (`search/photon_data`). */
export interface MapPhoton {
  /** The Java it runs with: its java.exe (null: none fitting found), its version, and whether it's the portable one
   *  in `<search folder>/java`. */
  java: { found: string | null; version: string | null; portable: boolean };
  state: "none" | "setting-up" | "starting" | "running" | "stopped" | "error";
  /** Why it stopped or what went wrong (error), else "". */
  note: string;
  /** The port on 127.0.0.1 it listens on, while it runs. */
  port: number | null;
}

export interface MapHave { version: string; bytes: number; at: number }

export interface MapPieceState {
  id: MapPiece;
  /** Roughly how big (bytes), until the real size is known. */
  about: number;
  have: MapHave | null;
  /** Waiting in the queue, or under way (`job`). */
  queued: boolean;
  /** Bytes of it already here as a partial file. */
  partial: number;
}

/** An area whose height map is kept for offline use. */
export interface MapArea {
  id: string; name: string;
  /** West, south, east, north, in degrees. */
  bounds: [number, number, number, number];
  /** Up to which zoom (Mapterhorn has up to 18 where a country's laser survey is open). */
  maxZoom: number;
  tiles: number; bytes: number;
  /** Tiles still to get (0: all here). */
  left: number;
  at: number;
}

export interface MapJob {
  /** A piece, an area of the height map, a piece's files moving to another folder, or setting up search (Photon). */
  piece?: MapPiece; area?: string; move?: MapPlace; photon?: "java" | "jar";
  /** looking (what's needed), downloading, checking (the checksum), unpacking, moving, installing (Java, by winget),
   *  waiting (for the night, or to try again), error. */
  phase: "looking" | "downloading" | "checking" | "unpacking" | "moving" | "installing" | "waiting" | "error";
  done: number; total: number; rate: number;
  /** Why it waits, or what went wrong. */
  note: string;
  /** When it goes on by itself (waiting). */
  until?: number;
}

export interface MapsState {
  /** The folder the map data goes to (null: not chosen yet). */
  folder: string | null;
  /** Free bytes on its disk, and the disk's size (null: unknown). */
  free: number | null; disk: number | null;
  /** A folder of its own for a piece (null: `folder`). Set with PUT /api/maps { folders: { search: "…" } }. */
  folders: Record<MapPlace, string | null>;
  /** The disk each piece's folder is on. */
  disks: Record<MapPlace, MapDisk>;
  /** Moves waiting in the queue: a piece's files going to another folder (to: null, the main folder). */
  moves: { place: MapPlace; to: string | null }[];
  /** The speed limit of background downloads, MB a second (0: none). */
  rate: number;
  /** Only download between these hours (0–23, this computer's time), when on. */
  night: { on: boolean; from: number; to: number };
  /** Paused by the person: nothing downloads in the background. */
  paused: boolean;
  pieces: MapPieceState[];
  /** The height map: tiles kept so far (counted when asked), and the areas saved for offline. */
  terrain: { tiles: number; bytes: number; areas: MapArea[] };
  job: MapJob | null;
  photon: MapPhoton;
  /** Where the map data is served, for the trip planner and the map app. `search` (Photon's /api and /reverse under
   *  it) is null while Photon isn't running. */
  urls: { tiles: string; terrain: string; search: string | null };
}

// ---- The trip planner's own (its Settings → Map data) ---------------------------------------------------------------

/** Which pieces the planner uses: the street map instead of OpenStreetMap's and OpenFreeMap's, the height map instead of
 *  Mapterhorn's, search instead of photon.komoot.io. Each falls back to the public one when it isn't there. */
export interface MapUse { tiles: boolean; terrain: boolean; search: boolean }

/** GET /api/maps in the planner: the map data's state (inside Archmarshal, Archmarshal's), the switches (`use`), what's
 *  used right now (`using`: switched on and there), and who manages it (`managed`: Archmarshal's name, or null: the
 *  planner itself). */
export type PlannerMaps = MapsState & { use: MapUse; using: MapUse; managed: string | null };

/** GET /api/maps/now in the planner: what map data does right now, for the progress card on the map. `area`: the height
 *  map's area the job is getting; `queued`: what waits after it; `tiles`: the height map's tiles the map is getting as
 *  it's looked at (now, those that came in the last five seconds, and in the last minute). */
export interface MapNow {
  job: MapJob | null;
  area: { name: string; maxZoom: number; tiles: number; left: number } | null;
  queued: number; paused: boolean; managed: string | null;
  tiles: { getting: number; tiles: number; bytes: number; recent: number };
}
