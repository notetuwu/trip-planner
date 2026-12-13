// Shown inside a portal: an app on this computer that embeds the planner next to other apps, with one look and one
// AI setup for all of them. The portal serves the planner's page through itself and puts `window.__PORTAL__` into it
// (its name and whether it's dark or light), which is how the page knows; on its own the planner never has it, and
// nothing here does anything.
//
// Inside one: the colours and font are the portal's (a stylesheet it adds, kept up to date as they change there), the
// models and API keys are the portal's (the server sees to that, see server/portal.ts; the places where the planner's
// own would be set up point there instead), and the portal can hand over a route to import or ask for a saved trip.

/** `models`: the portal gave the planner its models and API keys (so the planner's own aren't used, or shown). */
export interface Portal { name: string; scheme: "light" | "dark"; models: boolean }
/** What the portal asks to be shown: a saved trip, or a route accepted in its chat (by a one-time token); or (`live`) a
 *  place the chat showed or changed: a trip, the trips, a day, the map, a stop (core/portal-live.ts). */
interface Target { save?: unknown; import?: unknown; live?: unknown; trip?: unknown; view?: unknown; day?: unknown; stop?: unknown }
type Message = { type?: string; css?: string; scheme?: string; target?: Target };

export const portal: Portal | null = (() => {
  const p = (window as { __PORTAL__?: Partial<Portal> & { grants?: { models?: boolean } } }).__PORTAL__;
  return p && typeof p.name === "string" && parent !== window ? { name: p.name, scheme: p.scheme === "light" ? "light" : "dark", models: p.grants?.models === true } : null;
})();

/** Tells the portal something ("portal-app-ready", "portal-open-settings"). */
export function tellPortal(type: string) {
  if (portal) parent.postMessage({ type, app: "trip" }, "*");
}

/** What the planner is busy with, for the portal to show (a filling ring by its name, a pill at the top while
 *  another page is open). `doing` is kept, to say what finished. Nothing happens outside a portal. */
let doingNow = "";
export function portalActivity(a: { label?: string; doing?: string; detail?: string; progress?: number | null; state?: "running" | "done" | "error" | "clear" }) {
  if (!portal) return;
  if (a.doing) doingNow = a.doing;
  const { doing: _doing, ...rest } = a;
  parent.postMessage({ type: "portal-activity", app: "trip", id: "generate", ...rest }, "*");
}

/** Where the planner's own model and key settings would open: the portal's settings instead. */
export function openPortalSettings() { tellPortal("portal-open-settings"); }

interface Actions {
  /** Opens a saved trip (Your trips → Open). */
  openSave: (name: string) => Promise<void>;
  /** Imports a trip file (Import): it asks first, and saves the trip under its own name. */
  importTrip: (file: File) => Promise<void>;
  /** The look changed between dark and light. */
  setScheme: (scheme: "light" | "dark") => void;
  /** The trip may have been changed from outside (the portal's chat added an expense): take the newer copy. */
  refresh: () => void;
  /** A place the chat showed or changed (a tool's `open` with `live`). */
  go?: (t: Target) => void;
}

/** Called once the page is up. */
export function initPortal(act: Actions) {
  if (!portal) return;
  document.body.classList.add("in-portal");

  // A route accepted in the portal's chat: the portal keeps it as a trip file until the page fetches it (once).
  const importFrom = async (token: string) => {
    const t = await fetch(`/api/portal/import/${encodeURIComponent(token)}`).then((r) => (r.ok ? r.json() : null)).catch(() => null) as { file?: string; body?: string } | null;
    if (t?.body) await act.importTrip(new File([t.body], t.file || "Trip.trip.json", { type: "application/json" }));
  };

  const show = (t: Target | undefined) => {
    if (t?.live) act.go?.(t);
    else if (typeof t?.save === "string") act.openSave(t.save).catch(() => { /* gone meanwhile: stays on the trip it had */ });
    else if (typeof t?.import === "string") importFrom(t.import);
  };

  addEventListener("message", (e) => {
    if (e.source !== parent) return;
    const d = (e.data || {}) as Message;
    if (d.type === "portal-theme") {
      const style = document.getElementById("portal-theme");
      if (style && typeof d.css === "string") style.textContent = d.css;
      act.setScheme(d.scheme === "light" ? "light" : "dark");
    } else if (d.type === "portal-open") show(d.target);
    else if (d.type === "portal-refresh") act.refresh();
  });

  // The same, asked for in the address the portal opened the page with.
  const open = location.hash.match(/portal-open=([^&]+)/);
  if (open) {
    history.replaceState(null, "", location.pathname + location.search);
    try { show(JSON.parse(decodeURIComponent(open[1]))); } catch { /* not a target: the page as it is */ }
  }

  // A plan that's done (or cancelled, or failed): the portal shows it's ready for a moment, or takes it away.
  addEventListener("generation-state", (e) => {
    const d = (e as CustomEvent<{ busy?: boolean; ok?: boolean }>).detail;
    if (d?.busy) return;
    const what = doingNow.replace(/^\w/, (c) => c.toUpperCase());
    portalActivity(d?.ok ? { label: /planning your trip|revising/.test(doingNow) ? "Your plan is ready" : `Done: ${what || "the change"}`, state: "done" } : { state: "clear" });
  });

  tellPortal("portal-app-ready");
}
