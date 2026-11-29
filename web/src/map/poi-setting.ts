// The map's own switches in the Layers panel (Map filters), each remembered in this browser: whether it shows its place
// markers (poi-layer.ts), whether the map under them is blank, without the place names and icons it comes with (the
// street map drawn without them, the satellite pictures without their names), so the markers' names are the only ones,
// and whether names are written in English where there is one, or as written locally. Blank with place markers is how
// the map starts; after that it's as last left. The names start as set in Settings → Map.
// And one for the map in 3D (satellite-3d.ts): Elevation, the land's shape (hills and mountains standing up), kept for
// each of the two maps: on for the satellite pictures, off for the flat map, where it costs a lot to draw.
import { prefs } from "../core/prefs";

const KEY = "trip-planner-map-place-markers", BLANK = "trip-planner-map-blank", NAMES = "trip-planner-map-names";
type Fn = () => void;
const ELEVATION = "trip-planner-map-elevation-";
const listeners: Fn[] = [], blankListeners: Fn[] = [], englishListeners: Fn[] = [], elevationListeners: Fn[] = [];
const read = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* no storage: until the page is closed */ } };
/** Listens until the function it returns is called. */
const listen = (all: Fn[], fn: Fn) => { all.push(fn); return () => { const i = all.indexOf(fn); if (i >= 0) all.splice(i, 1); }; };
const tell = (all: Fn[]) => { for (const fn of [...all]) fn(); };

export const poisOn = () => read(KEY) !== "0";
export function setPoisOn(on: boolean) { write(KEY, on ? "1" : "0"); tell(listeners); }
export const onPoisChange = (fn: Fn) => listen(listeners, fn);

export const blankOn = () => read(BLANK) !== "0";
/** Blank was switched on or off by hand (not just how the map starts). */
export const blankChosen = () => read(BLANK) !== null;
export function setBlankOn(on: boolean) { write(BLANK, on ? "1" : "0"); tell(blankListeners); }
export const onBlankChange = (fn: Fn) => listen(blankListeners, fn);

export const englishOn = () => (read(NAMES) ?? prefs.app.mapNames) === "english";
export function setEnglishOn(on: boolean) { write(NAMES, on ? "english" : "local"); tell(englishListeners); }
export const onEnglishChange = (fn: Fn) => listen(englishListeners, fn);

export const elevationOn = (map: "flat" | "satellite") => (read(ELEVATION + map) ?? (map === "satellite" ? "1" : "0")) === "1";
export function setElevationOn(map: "flat" | "satellite", on: boolean) { write(ELEVATION + map, on ? "1" : "0"); tell(elevationListeners); }
export const onElevationChange = (fn: Fn) => listen(elevationListeners, fn);
