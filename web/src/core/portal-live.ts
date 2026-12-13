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
import { type Section, openSection } from "../itinerary/sections";
import { openCosts } from "../itinerary/costs";
import { openJournal } from "../itinerary/journal";
import { openPhotosView } from "../itinerary/photos-view";
import { openPreview } from "../itinerary/preview-view";
import { openReview } from "../itinerary/review";
import { openPlaces } from "../places/lists";
import { openHistory } from "../saves/collab";
import { openRecover } from "../saves/recover";
import { openChat } from "../trip/companion";
import { offlineHtml } from "../export/offline";
import { mapModel } from "../export/map-file";
import { toGpx, toKml } from "../../../shared/map-file";
import { allPhotos, onPhotosChange } from "../map/photos";

/** Where the chat asked the page to go (a tool's `open`): `live` marks the planner's own targets for this. */
export interface LiveTarget { live?: unknown; trip?: unknown; view?: unknown; day?: unknown; stop?: unknown; tab?: unknown }

const town = (c: string) => String(c || "").split(",")[0].trim();
const SYNC_KEY = "trip-planner-v2-at";
const fmt = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" }) : "");
const trips = () => document.querySelector<HTMLDialogElement>("#tripsDialog");

let shown = "", seen = -1, tripNames: string[] = [];
const have = () => Number(localStorage.getItem(SYNC_KEY)) || 0;

/** A change the chat made: taken at once, without the "changed in another window" note; said, with an Undo. */
async function poll() {
  try {
    const r = await api<{ at: number; chat: { at: number; label: string; undo: string } | null; jobs?: { id: string; kind: string; trip: string }[] }>("/api/portal/live");
    for (const j of r.jobs || []) void makeFile(j);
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
      refreshOpen();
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
  const open = openWindow();
  const sleeps = state.stays.filter((s) => s.city?.trim() && Number(s.nights) > 0), nights = sleeps.reduce((n, s) => n + (Number(s.nights) || 0), 0);
  const first = state.stays.find((s) => s.start)?.start || "", last = sleeps.at(-1), end = last?.start ? addDays(last.start, Number(last.nights)) : "";
  const days = state.itinerary?.days || [], day = session.selectedDay != null ? days[session.selectedDay] : null;
  const name = state.saveName ? `"${state.saveName}"` : "an unsaved trip";
  const text = [
    sleeps.length ? `The trip in front is ${name}: ${nights + 1} days, ${nights} nights${first ? `, ${fmt(first)} – ${fmt(end)}` : ""}, ${state.travelers || 1} traveler${Number(state.travelers) === 1 ? "" : "s"}. Stops in order: ${sleeps.map((s) => `${town(s.city)} (${s.nights})`).join(", ")}.` : `The trip in front is ${name}, with no stops yet.`,
    days.length ? `Its itinerary has ${days.length} days${days.some((d) => d.items?.length) ? "" : " (none planned yet)"}.` : "",
    day ? `Day ${session.selectedDay! + 1} (${fmt(day.date)}, ${town(day.city)}) is picked on the map.` : "",
    open ? `Open window: ${open}.` : "",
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
  if (view === "close") { closeWindows(); postView(); return; }
  if (view === "trips") { await listTrips(); openTrips(); postView(); return; }
  if (trips()?.open) trips()!.close();
  if (WINDOWS[view]) { closeWindows(); WINDOWS[view](t); setTimeout(postView, 100); return; }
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

/** The page's windows the chat opens (server/portal-tools.ts show), by the name it gives them. */
const WINDOWS: Record<string, (t: LiveTarget) => void> = {
  bookings: () => { showPane("settings"); flash(document.querySelector("#bookings")); },
  ideas: () => { showPane("settings"); const f = document.querySelector<HTMLDetailsElement>("#ideasFold"); if (f) { f.open = true; flash(f); } },
  book_ahead: () => section("ahead"), packing: () => section("packing"), events: () => section("events"), balance: () => section("balance"), reasoning: () => section("reasoning"), key: () => section("key"),
  places: () => openPlaces(),
  costs: (t) => openCosts(({ overview: "overview", plan: "plan", expenses: "spent", owe: "owe" } as const)[String(t.tab || "") as "plan"] || undefined),
  journal: () => openJournal(), photos: () => openPhotosView(), preview: () => openPreview(), review: () => openReview(),
  changes: () => openHistory(), recover: () => openRecover(), route_planner: () => document.querySelector<HTMLButtonElement>("#planRoute")?.click(),
  chat: () => openChat(),
};
const section = (k: Section) => { if (state.itinerary) { showPane("output"); openSection(k, () => {}); } };

/** The window that's open, by its heading ("Packing list", "Costs", "Journal"). */
function openWindow() {
  const open = [...document.querySelectorAll<HTMLDialogElement>("dialog[open]")].at(-1);
  if (!open) return "";
  const head = open.querySelector("h2")?.textContent?.trim() || open.querySelector("h1, h3")?.textContent?.trim() || open.id || "a window";
  return head.replace(/\s+/g, " ").slice(0, 60);
}
/** "Close that": every window that's open (the page's own way: as its Close button does). */
function closeWindows() { for (const d of document.querySelectorAll<HTMLDialogElement>("dialog[open]")) d.close(); }

/** A window open while the chat changed the trip shows the change (the packing list, the journal, the costs). */
function refreshOpen() {
  const sec = document.querySelector<HTMLDialogElement>("#sectionDialog");
  const kind = /\bsec-(\w+)/.exec(document.querySelector("#sectionBody")?.className || "")?.[1] as Section | undefined;
  if (sec?.open && kind && state.itinerary) openSection(kind, () => {});
  if (document.querySelector<HTMLDialogElement>("#costsDialog")?.open) openCosts();
  if (document.querySelector<HTMLDialogElement>(".journal-dialog")?.open) openJournal();
}

/** A file the chat asked for that only this page can make (the phone file, a map file), sent to the server to save. */
const making = new Set<string>();
async function makeFile(j: { id: string; kind: string; trip: string }) {
  if (making.has(j.id)) return;
  making.add(j.id);
  const send = (body: object) => api("/api/portal/page-file", { method: "POST", body: JSON.stringify({ id: j.id, ...body }) }).catch(() => {});
  try {
    await pullQuiet();
    if (j.trip !== state.saveName) await openSave(j.trip);
    if (!state.itinerary?.days?.length) { await send({ error: "the trip has no planned days" }); return; }
    // (The plan drawn as it is now, as the Export menu's buttons take it.)
    if (j.kind === "phone") { showPane("output"); await new Promise((r) => setTimeout(r, 300)); await send({ name: "phone.html", body: offlineHtml() }); }
    else if (j.kind === "kml" || j.kind === "gpx") { const m = mapModel(); await send({ name: `map.${j.kind}`, body: j.kind === "kml" ? toKml(m) : toGpx(m) }); }
    else await send({ error: `the page doesn't make ${j.kind} files` });
  } catch (e) { await send({ error: (e as Error).message || "the page couldn't make it" }); }
}

/** The photos this page has read (the Photos window, the map's Photos layer), told to the server so the chat can say
 *  which there are on a day or at a place. Only inside a portal. */
let photosSent = "";
function reportPhotos() {
  if (!state.saveName) return;
  const list = allPhotos(true).map((p) => ({ key: p.key, name: p.name, t: p.t, lat: p.lat, lng: p.lng, near: p.near, placed: p.placed, guessed: p.guessed, video: p.video, folder: p.folderName }));
  const key = `${state.saveName}|${JSON.stringify(list)}`;
  if (key === photosSent || !list.length) return;
  photosSent = key;
  api("/api/portal/photos", { method: "POST", body: JSON.stringify({ trip: state.saveName, photos: list }) }).catch(() => { photosSent = ""; });
}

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
  onPhotosChange(reportPhotos);
  window.setInterval(reportPhotos, 5000);
  // (A window opened or closed by hand: what's on screen says so.)
  document.addEventListener("close", () => setTimeout(postView, 50), true);
  if (landing) setTimeout(async () => {
    await listTrips();
    if (!state.stays.some((s) => s.city?.trim()) && tripNames.length && !trips()?.open) openTrips();
    postView();
  }, 1500);
}
