// Two switches of the map's own, in the Layers panel, each remembered in this browser: whether it shows its place
// markers (poi-layer.ts; on unless switched off), and whether the map under them is blank, without the place names and
// icons it comes with (the street map drawn without them, the satellite pictures without their names), so the markers'
// names are the only ones.
const KEY = "trip-planner-map-place-markers", BLANK = "trip-planner-map-blank";
const listeners: (() => void)[] = [], blankListeners: (() => void)[] = [];
const read = (key: string) => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key: string, on: boolean) => { try { localStorage.setItem(key, on ? "1" : "0"); } catch { /* no storage: until the page is closed */ } };

export const poisOn = () => read(KEY) !== "0";
export function setPoisOn(on: boolean) { write(KEY, on); for (const fn of listeners) fn(); }
export const onPoisChange = (fn: () => void) => { listeners.push(fn); };

export const blankOn = () => read(BLANK) === "1";
export function setBlankOn(on: boolean) { write(BLANK, on); for (const fn of blankListeners) fn(); }
export const onBlankChange = (fn: () => void) => { blankListeners.push(fn); };
