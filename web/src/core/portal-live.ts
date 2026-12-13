// Inside a portal, with its chat (typed or spoken) working on the trip: the page shows what the chat changes as it's
// changed, says what changed with an Undo, goes where the chat shows ("day 3", "Salzburg on the map", "my trips"), and
// tells the portal what's on screen, so "that stop" or "the second one" can be understood. The chat's tools change the
// open trip on the server (server/portal-trip.ts); this page takes each change from there.
// On its own (no portal) nothing here runs: the page doesn't ask, doesn't post, and looks as ever.
import { addDays } from "./format";
import { api, toast } from "./dom";
import { showPane } from "./layout";
import { portal } from "./portal";
import { session, state } from "./state";
import { pullQuiet } from "./sync";
import { stayLoc } from "../geo/locate";
import { selectDay } from "../map/days";
import { drawMap } from "../map/draw";
import { map } from "../map/map";
import { openSave, refreshSaves } from "../saves/saves";
import { openTrips } from "../saves/trips";

/** Where the chat asked the page to go (a tool's `open`): `live` marks the planner's own targets for this. */
export interface LiveTarget { live?: unknown; trip?: unknown; view?: unknown; day?: unknown; stop?: unknown }

const town = (c: string) => String(c || "").split(",")[0].trim();
const SYNC_KEY = "trip-planner-v2-at";
const fmt = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }) : "");
const trips = () => document.querySelector<HTMLDialogElement>("#tripsDialog");

let shown = "", seen = -1, tripNames: string[] = [];
const have = () => Number(localStorage.getItem(SYNC_KEY)) || 0;

/** A change the chat made: taken at once, without the "changed in another window" note; said, with an Undo. */
async function poll() {
  try {
    const r = await api<{ at: number; chat: { at: number; label: string; undo: string } | null }>("/api/portal/live");
    // (What the chat changed before this page was up is on screen already: not said again.)
    if (seen < 0) { seen = r.at <= have() ? r.at : 0; }
    if (!r.chat || r.chat.at !== r.at || seen === r.at) return;
    const stays = JSON.stringify(state.stays);
    if (r.at > have()) await pullQuiet();
    if (have() < r.at) return; // not taken yet (a plan is being made here): next time
    // The stops changed: the map shows all of them again.
    if (JSON.stringify(state.stays) !== stays) { session.userMoved = false; drawMap({ fit: true }); }
    // (A trip the chat started or deleted: Your trips and "Saved as" know it.)
    if (r.chat.label) refreshSaves(state.saveName || undefined);
    if (r.chat.label) {
      seen = r.at;
      const id = r.chat.undo;
      toast(r.chat.label, id ? () => { api("/api/portal/undo", { method: "POST", body: JSON.stringify({ id }) }).catch((e: Error) => toast(e.message)); } : undefined);
    }
    postView();
  } catch { /* the server is away: next time */ }
}

/** What's on screen, for the portal (docs/apps.md "What is on screen"): the trip in front, what's picked, the stops. */
function viewNow() {
  if (trips()?.open) {
    return { title: "Your trips", text: `The list of saved trips is open (${tripNames.length}). The trip in front is ${state.saveName ? `"${state.saveName}"` : "not saved"}.`, items: tripNames.slice(0, 20).map((n) => ({ id: `trip:${n}`, label: n })) };
  }
  const sleeps = state.stays.filter((s) => s.city?.trim() && Number(s.nights) > 0), nights = sleeps.reduce((n, s) => n + (Number(s.nights) || 0), 0);
  const first = state.stays.find((s) => s.start)?.start || "", last = sleeps.at(-1), end = last?.start ? addDays(last.start, Number(last.nights)) : "";
  const days = state.itinerary?.days || [], day = session.selectedDay != null ? days[session.selectedDay] : null;
  const name = state.saveName ? `"${state.saveName}"` : "an unsaved trip";
  const text = [
    sleeps.length ? `The trip in front is ${name}: ${nights + 1} days, ${nights} nights${first ? `, ${fmt(first)} – ${fmt(end)}` : ""}, ${state.travelers || 1} traveler${Number(state.travelers) === 1 ? "" : "s"}. Stops in order: ${sleeps.map((s) => `${town(s.city)} (${s.nights})`).join(", ")}.` : `The trip in front is ${name}, with no stops yet.`,
    days.length ? `Its itinerary has ${days.length} days${days.some((d) => d.items?.length) ? "" : " (none planned yet)"}.` : "",
    day ? `Day ${session.selectedDay! + 1} (${fmt(day.date)}, ${town(day.city)}) is picked on the map.` : "",
  ].filter(Boolean).join(" ");
  // (The picked day's stops too, so "that stop" or "lunch" on it can be understood.)
  const dayItems = day ? (day.items || []).slice(0, 20).map((x, k) => ({ id: `item:${session.selectedDay! + 1}:${k + 1}`, label: `Day ${session.selectedDay! + 1}: ${x.time ? `${x.time} ` : ""}${x.place}` })) : [];
  return { title: state.saveName ? `Trip: ${state.saveName}` : "Trip planner", text, items: [...sleeps.slice(0, 20).map((s, k) => ({ id: `stop:${town(s.city)}`, label: `${k + 1}. ${town(s.city)} · ${s.nights} night${Number(s.nights) === 1 ? "" : "s"}${s.start ? ` from ${fmt(s.start)}` : ""}` })), ...dayItems] };
}

let listed = false;
function postView() {
  if (!portal) return;
  // (The list opened by hand: its names are read first.)
  if (trips()?.open && !listed) { listed = true; listTrips().then(postView); return; }
  if (!trips()?.open) listed = false;
  const view = viewNow(), key = JSON.stringify(view);
  if (key === shown) return;
  shown = key;
  parent.postMessage({ type: "portal-view", app: "trip", view }, "*");
}

/** Goes where the chat showed: a trip, the trips, its days, the map, one day, one stop. */
export async function goLive(t: LiveTarget) {
  const stays = JSON.stringify(state.stays);
  await pullQuiet();
  if (JSON.stringify(state.stays) !== stays) { session.userMoved = false; drawMap({ fit: true }); }
  if (typeof t.trip === "string" && t.trip && t.trip !== state.saveName) await openSave(t.trip).catch(() => { /* gone meanwhile */ });
  const view = String(t.view || "trip");
  if (view === "trips") { await listTrips(); openTrips(); postView(); return; }
  if (trips()?.open) trips()!.close();
  if (view === "trip") { showPane("settings"); flash(document.querySelector("#stays")); }
  else if (view === "itinerary") showPane("output");
  else if (view === "map") { showPane("map"); session.userMoved = false; drawMap({ fit: true }); }
  else if (view === "day") {
    const i = Math.round(Number(t.day)) - 1;
    showPane("output"); showPane("map");
    session.userMoved = false;
    if (i >= 0 && session.selectedDay !== i) selectDay(i, { scroll: true });
    else drawMap({ fit: true });
  } else if (view === "stop") {
    const k = state.stays.findIndex((s) => town(s.city).toLowerCase() === String(t.stop || "").toLowerCase());
    if (k >= 0) {
      showPane("settings"); showPane("map");
      flash(document.querySelector(`.stay[data-i="${k}"]`));
      // (A stop just added may still be being looked up: the map goes there once it's found.)
      for (let n = 0; n < 20; n++) {
        const at = stayLoc(state.stays[k]);
        if (at && map) { session.userMoved = true; map.setView([at.lat, at.lng], 10); break; }
        await new Promise((r) => setTimeout(r, 500));
      }
    }
  }
  postView();
}

const flash = (el: Element | null) => {
  if (!el) return;
  el.scrollIntoView({ behavior: "smooth", block: "nearest" });
  el.classList.remove("collab-flash"); void (el as HTMLElement).offsetWidth; el.classList.add("collab-flash");
};

async function listTrips() {
  tripNames = (await api<{ name: string }[]>("/api/saves").catch(() => [])).map((s) => s.name);
}

/** Started once the page is up, inside a portal only. `landing`: the page was opened without anything to show (the
 *  portal's own "go to the planner"): with no trip open, the list of trips. */
export function initPortalLive() {
  if (!portal) return;
  const landing = !/portal-open=/.test(location.hash);
  window.setInterval(poll, 1000);
  window.setInterval(postView, 800);
  trips()?.addEventListener("close", () => setTimeout(postView, 50));
  if (landing) setTimeout(async () => {
    await listTrips();
    if (!state.stays.some((s) => s.city?.trim()) && tripNames.length && !trips()?.open) openTrips();
    postView();
  }, 1500);
}
