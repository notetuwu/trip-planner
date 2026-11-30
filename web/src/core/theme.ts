// Light, dark, or following the system: chosen in Settings → General (saved in this browser).
// index.html sets the theme before the first paint; this keeps it up to date.
// Inside a portal (core/portal.ts) the look is the portal's: dark or light as it says, whatever was chosen here.
import { drawMap } from "../map/draw";
import { portal } from "./portal";

export type Choice = "system" | "light" | "dark";
const KEY = "trip-planner-theme";
const dark = matchMedia("(prefers-color-scheme: dark)");
let portalScheme = portal?.scheme;

export const choice = (): Choice => { const c = localStorage.getItem(KEY); return c === "light" || c === "dark" ? c : "system"; };

function apply() {
  const c = choice();
  const theme = portalScheme || (c === "system" ? (dark.matches ? "dark" : "light") : c);
  const changed = document.documentElement.dataset.theme !== theme;
  document.documentElement.dataset.theme = theme;
  if (changed) drawMap(); // pins and routes take their colours from the theme
}

export function initTheme() {
  apply();
  dark.addEventListener("change", apply);
}

/** Sets the theme (Settings → General). */
export function setTheme(c: Choice) { localStorage.setItem(KEY, c); apply(); }

/** The portal changed between dark and light. */
export function setPortalScheme(scheme: "light" | "dark") { portalScheme = scheme; apply(); }
