// Things already booked (a concert, an expo, a theme park, a timed entry): name, date (or the days a ticket is valid
// for), an optional time or time window, where it is (an address with suggestions, or picked on the map) and cost. A
// booked ride (a train, a flight, a ferry) has two places: where it leaves and where it arrives. The planner plans
// around them, and they always end up on their day (see server/ai/output.ts).
import { bookingIsRide } from "../../../shared/bookings";
import type { Booking, GeoHit } from "../../../shared/types";
import { $, api, esc } from "../core/dom";
import { fmtShort, fmtTime, money } from "../core/format";
import { save, state } from "../core/state";
import { icon } from "../core/icons";
import { renderItinerary } from "../itinerary/render";
import { countryCodes, stayLoc, tripCountries } from "../geo/locate";
import { map, pickOnMap } from "../map/map";
import { drawMap } from "../map/draw";
import { docUrl } from "./chat-docs";

/** Which booking's editor is open (a new one opens by itself). */
let openRow = -1;

/** One line per booking ("teamLab Borderless · 14 Nov 10:30 · €120"), opening into its editor. */
function renderLine(b: Booking) {
  const days = b.date ? (b.until && b.until > b.date ? `${fmtShort(b.date)}–${fmtShort(b.until)}` : fmtShort(b.date)) : "";
  const when = [days, b.from ? `${fmtTime(b.from)}${b.to ? `–${fmtTime(b.to)}` : ""}` : ""].filter(Boolean).join(" ");
  const cost = b.cost != null ? `${money(b.cost, state.currency)}${b.countCost ? "" : " paid"}` : "";
  return `${icon("ticket")}<b>${esc(b.name || "New booking")}</b><span class="bk-when">${esc([when, cost].filter(Boolean).join(" · "))}</span>`;
}

/** A well-known thing people book ahead in one of the trip's countries, as the name field's example. */
const EXAMPLES: Record<string, string> = {
  JP: "teamLab Borderless", DE: "Schloss Neuschwanstein", AT: "Schönbrunn Palace", CH: "Jungfraujoch", IT: "The Last Supper",
  FR: "Eiffel Tower summit", ES: "Sagrada Família", GB: "Tower of London", NL: "Anne Frank House", CZ: "Prague Castle",
  PT: "Pena Palace", GR: "Acropolis", BE: "Atomium", DK: "Tivoli Gardens", HU: "Hungarian Parliament", PL: "Wieliczka Salt Mine",
  HR: "Plitvice Lakes", IE: "Guinness Storehouse", NO: "Flåm Railway", SE: "Vasa Museum", US: "Statue of Liberty crown",
  KR: "Gyeongbokgung hanbok tour", TH: "Grand Palace", CN: "Forbidden City", AU: "Sydney Opera House tour", LI: "Vaduz Castle tour",
};
function exampleBooking() {
  const ccs = tripCountries().map(([cc]) => cc.toUpperCase());
  const cc = ccs.find((c) => EXAMPLES[c]);
  return cc ? EXAMPLES[cc] : "a concert, a museum slot or a guided tour";
}

/** The two places a booking can have: where it is (a ride: where it leaves), and where a ride arrives. */
type WhereField = "where" | "toWhere";
const FIELDS: Record<WhereField, { lat: "lat" | "toLat"; lng: "lng" | "toLng" }> = { where: { lat: "lat", lng: "lng" }, toWhere: { lat: "toLat", lng: "toLng" } };

/** One place of a booking: its text field with suggestions, the map button, and the spot when it has one. */
function whereHtml(b: Booking, f: WhereField, placeholder: string, title: string) {
  const lat = b[FIELDS[f].lat], lng = b[FIELDS[f].lng];
  return `<div class="bk-where" data-f="${f}">
        <div class="bk-opts">
          <input data-bk="${f}" value="${esc(b[f] || "")}" placeholder="${esc(placeholder)}" autocomplete="off" title="${esc(title)}">
          <button type="button" class="icon-btn" data-bk-pick title="Pick the spot on the map" aria-label="Pick the spot on the map">${icon("crosshair")}</button>
        </div>
        <ul class="bk-suggest" hidden></ul>
        ${typeof lat === "number" && typeof lng === "number" ? `<div class="bk-at hint">${icon("pin")} ${lat.toFixed(5)}, ${lng.toFixed(5)} <button type="button" class="link-btn" data-bk-unpin>clear</button></div>` : ""}
      </div>`;
}

function rowHtml(b: Booking, i: number) {
  const ride = bookingIsRide(b);
  return `
    <details class="booking" data-bi="${i}"${i === openRow ? " open" : ""}>
      <summary>${renderLine(b)}</summary>
      <div class="bk-top">
        <input data-bk="name" value="${esc(b.name)}" placeholder="e.g. ${esc(exampleBooking())}">
        <button class="icon-btn" data-bk-del title="Remove booking">${icon("trash")}</button>
      </div>
      <div class="bk-opts bk-days">
        <input type="date" data-bk="date" value="${esc(b.date)}" title="The day (or the first day the ticket is valid)">
        <span class="muted">to</span>
        <input type="date" data-bk="until" value="${esc(b.until || "")}" min="${esc(b.date)}" title="Valid until (optional): for a ticket valid on several days, the planner picks the best one">
      </div>
      <div class="bk-opts">
        <input type="time" data-bk="from" value="${esc(b.from || "")}" title="${ride ? "When it leaves" : "From (leave empty if any time that day)"}">
        <span class="muted">–</span>
        <input type="time" data-bk="to" value="${esc(b.to || "")}" title="${ride ? "When it arrives (optional)" : "Until (optional)"}">
        <label class="inline-check" title="A train, flight, ferry or bus you have a ticket for: it has a place it leaves from and one it arrives at, and becomes that day's journey in the plan"><input type="checkbox" data-bk="ride"${ride ? " checked" : ""}> a ride</label>
      </div>
      ${ride
    ? whereHtml(b, "where", "From (station, airport or town)", "Where it leaves: type a station or town and pick a suggestion, or pick the spot on the map")
      + whereHtml(b, "toWhere", "To (station, airport or town)", "Where it arrives: type a station or town and pick a suggestion, or pick the spot on the map")
    : whereHtml(b, "where", "Where (address or place)", "Where it is: type an address and pick a suggestion, or pick the spot on the map")}
      <div class="bk-opts">
        <input type="number" min="0" step="any" data-bk="cost" value="${b.cost ?? ""}" placeholder="Cost (${esc(state.currency)}, whole group)" title="What it costs the whole group">
        <label class="inline-check" title="Count the cost in that day's budget (off: already paid, shown as 0)"><input type="checkbox" data-bk="countCost"${b.countCost ? " checked" : ""}> in the day's cost</label>
      </div>
      ${b.docs?.length ? `<div class="bk-docs">${b.docs.map((n) => `<a class="cp-file" href="${esc(docUrl(n))}" target="_blank" rel="noopener" title="Open the confirmation">${icon("file")}<span>${esc(n)}</span></a>`).join("")}</div>` : ""}
    </details>`;
}

export function renderBookings() {
  const list = state.bookings || [];
  // Empty: the same kind of card as "Add places", so it's clear there's something to add here.
  $("#bookings").innerHTML = list.length
    ? list.map(rowHtml).join("") + `<button class="link-btn" type="button" data-bk-add>${icon("plus")} Add a booking</button>`
    : `<button type="button" class="list-empty" data-bk-add>${icon("plus")}<span><b>Add bookings</b><br><span class="hint">Tickets you already have (a concert, an expo, a timed entry): the plan is built around them.</span></span></button>`;
}

/** Address suggestions for a booking's "Where", near the trip (the map's view, else the first stay). */
let suggestTimer: number | undefined, suggestions: GeoHit[] = [];
function suggest(input: HTMLInputElement) {
  clearTimeout(suggestTimer);
  const ul = input.closest(".bk-where")!.querySelector<HTMLUListElement>(".bk-suggest")!;
  const q = input.value.trim();
  if (q.length < 3) { ul.hidden = true; return; }
  suggestTimer = window.setTimeout(async () => {
    const c = map?.getCenter() || stayLoc(state.stays[0]) || { lat: 0, lng: 0 };
    try {
      suggestions = await api<GeoHit[]>(`/api/search?${new URLSearchParams({ q, lat: c.lat.toFixed(4), lng: c.lng.toFixed(4), cc: countryCodes() })}`);
    } catch { suggestions = []; }
    if (input.value.trim() !== q) return;
    ul.innerHTML = suggestions.length ? suggestions.slice(0, 6).map((r, i) => `<li data-sug="${i}"><b>${esc(r.name)}</b><span>${esc(r.label)}</span></li>`).join("")
      : `<li class="muted">Nothing found: try the street and town, or pick the spot on the map.</li>`;
    ul.hidden = false;
  }, 400);
}

/** Where a booking is (or where a ride leaves, or arrives): kept with it and sent to the planner (its stop in the plan
 *  goes on that spot; a ride's, on where it arrives). */
function setWhere(i: number, where: string, at: { lat: number; lng: number } | null, f: WhereField = "where") {
  const b = state.bookings![i], { lat, lng } = FIELDS[f];
  b[f] = where;
  if (at) { b[lat] = +at.lat.toFixed(6); b[lng] = +at.lng.toFixed(6); } else { delete b[lat]; delete b[lng]; }
  openRow = i;
  save(); renderBookings(); renderItinerary(); drawMap();
}

export function initBookings() {
  const box = $("#bookings");
  box.addEventListener("input", (e) => {
    const el = e.target as HTMLInputElement;
    if (el.dataset.bk === "where" || el.dataset.bk === "toWhere") suggest(el);
  });
  box.addEventListener("keydown", (e) => {
    const el = e.target as HTMLInputElement;
    if ((el.dataset.bk === "where" || el.dataset.bk === "toWhere") && e.key === "Escape") el.closest(".bk-where")!.querySelector<HTMLElement>(".bk-suggest")!.hidden = true;
  });
  box.addEventListener("change", (e) => {
    const el = e.target as HTMLInputElement, k = el.dataset.bk as keyof Booking | undefined;
    const row = el.closest<HTMLElement>(".booking");
    if (!k || !row) return;
    const b = state.bookings![+row.dataset.bi!], wasRide = bookingIsRide(b);
    if (k === "countCost") b.countCost = el.checked;
    else if (k === "cost") b.cost = el.value === "" ? undefined : Math.max(0, Number(el.value));
    // Typed by hand: the spot no longer matches (a suggestion or the map sets it again).
    else if (k === "where" || k === "toWhere") { b[k] = el.value.trim(); delete b[FIELDS[k].lat]; delete b[FIELDS[k].lng]; }
    // A ride or a place: the form shows two places or one (what a ride's second place held is kept, in case).
    else if (k === "ride") { b.ride = el.checked; openRow = +row.dataset.bi!; save(); renderBookings(); renderItinerary(); return; }
    else if (k === "until") { if (el.value && el.value > b.date) b.until = el.value; else delete b.until; }
    else (b as unknown as Record<string, string>)[k] = el.value.trim();
    openRow = +row.dataset.bi!;
    save(); renderItinerary();
    // Named like a ride now ("Train to Milano"), or no longer: the form shows its two places, or one.
    if (bookingIsRide(b) !== wasRide) { renderBookings(); return; }
    // The summary line shows the new values (without closing the editor).
    const line = renderLine(b);
    row.querySelector("summary")!.innerHTML = line;
  });
  box.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    if (t.closest("[data-bk-add]")) {
      (state.bookings ||= []).push({ name: "", date: state.stays[0]?.start || "", countCost: true });
      openRow = state.bookings.length - 1;
      save(); renderBookings();
      box.querySelectorAll<HTMLInputElement>('[data-bk="name"]').item((state.bookings.length || 1) - 1)?.focus();
      return;
    }
    const sug = t.closest<HTMLElement>("[data-sug]");
    if (sug) {
      const r = suggestions[+sug.dataset.sug!], i = +sug.closest<HTMLElement>(".booking")!.dataset.bi!;
      if (r) setWhere(i, r.label || r.name, r, sug.closest<HTMLElement>(".bk-where")!.dataset.f as WhereField);
      return;
    }
    const pick = t.closest<HTMLElement>("[data-bk-pick]");
    if (pick) {
      const i = +pick.closest<HTMLElement>(".booking")!.dataset.bi!, b = state.bookings![i], f = pick.closest<HTMLElement>(".bk-where")!.dataset.f as WhereField;
      pickOnMap(f === "toWhere" ? `where ${b.name || "the ride"} arrives` : b.name || "the booking", async (at) => {
        const r = await api<{ label?: string; short?: string }>(`/api/reverse?lat=${at.lat}&lng=${at.lng}`).catch(() => null);
        setWhere(i, b[f] && b[FIELDS[f].lat] == null ? b[f]! : r?.short || r?.label || `${at.lat.toFixed(5)}, ${at.lng.toFixed(5)}`, at, f);
      });
      return;
    }
    const unpin = t.closest<HTMLElement>("[data-bk-unpin]");
    if (unpin) { const i = +unpin.closest<HTMLElement>(".booking")!.dataset.bi!, f = unpin.closest<HTMLElement>(".bk-where")!.dataset.f as WhereField; setWhere(i, state.bookings![i][f] || "", null, f); return; }
    const del = t.closest<HTMLElement>("[data-bk-del]");
    if (del) { state.bookings!.splice(+del.closest<HTMLElement>(".booking")!.dataset.bi!, 1); openRow = -1; save(); renderBookings(); }
  });
  renderBookings();
}
