// Browser tests of the main flows, against the built app in a headless browser (npm run build && npm run e2e).
// The server calls that need the internet or an AI model are answered inside the page (see STUBS), so the tests are
// fast and repeatable: place lookups know a few towns, routes come back as straight lines, and "the model" returns
// whatever the test sets in window.__e2e.answer.
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { launch } from "./browser.mjs";

const STUBS = `(() => {
  const TOWNS = {
    padua: [45.4064, 11.8768, "it", "Italy"], venice: [45.4408, 12.3155, "it", "Italy"], milano: [45.4642, 9.19, "it", "Italy"],
    lucerne: [47.0502, 8.3093, "ch", "Switzerland"], bregenz: [47.5031, 9.7471, "at", "Austria"],
    osaka: [34.6937, 135.5023, "jp", "Japan"], kyoto: [35.0116, 135.7681, "jp", "Japan"], hakone: [35.2324, 139.1069, "jp", "Japan"],
    tunis: [36.8065, 10.1815, "tn", "Tunisia"], "cape town": [-33.9249, 18.4241, "za", "South Africa"],
    cairo: [30.0444, 31.2357, "eg", "Egypt"], nairobi: [-1.2921, 36.8219, "ke", "Kenya"],
  };
  const geoKey = (q, cc, near, stop) => String(q).trim().toLowerCase() + "|" + (cc || "")
    + (near ? "|" + (+near[0]).toFixed(1) + "," + (+near[1]).toFixed(1) : "") + (stop ? "|s2" : "");
  const hit = (q) => {
    const name = String(q).split(",")[0].trim().toLowerCase(), t = TOWNS[name];
    return t ? { lat: t[0], lng: t[1], name: name[0].toUpperCase() + name.slice(1), label: name + ", " + t[3], country: t[3], cc: t[2], kind: "city" } : null;
  };
  const p5 = (n) => (+n).toFixed(5);
  const json = (o) => Promise.resolve(new Response(JSON.stringify(o), { status: 200, headers: { "Content-Type": "application/json" } }));
  window.__e2e = { open: [], requests: [], answer: () => null, delay: 0, stops: { km: 12733, hours: 156, stops: [], picked: "model" } };
  const real = window.fetch.bind(window);
  window.fetch = (u, o = {}) => {
    // (The address, also of a request handed over ready-made, as the 3D map does.)
    const url = String((u && u.url) || u), body = () => JSON.parse(o.body || "{}");
    if (url.includes("/api/geocode")) {
      const results = {};
      for (const q of body().queries || []) results[geoKey(q.q, q.cc, q.near, q.stop)] = hit(q.q);
      return json({ results, pending: 0, queued: 0 });
    }
    if (url.includes("/api/routes")) {
      const routes = {};
      for (const l of body().legs || []) {
        routes[l.mode + ":" + p5(l.from[0]) + "," + p5(l.from[1]) + ">" + p5(l.to[0]) + "," + p5(l.to[1])] = null;
        (window.__e2e.routeModes ||= []).push(l.mode);
      }
      return json({ routes, pending: 0 });
    }
    // The map's search: scripted by the test through window.__e2e.suggest (as they type) and .area (in the map's view).
    if (url.includes("/api/search/area") && window.__e2e.area) { const q = new URL(url, location.origin).searchParams; return json(window.__e2e.area(q.get("what"), q.get("q"), q.get("ids") || "")); }
    if (url.includes("/api/search?") && window.__e2e.suggest) return json(window.__e2e.suggest);
    // The place panel: what's known about a place (scripted through window.__e2e.place; absent: nothing more), and what's
    // at a clicked spot (window.__e2e.reverse; absent: the real lookup).
    if (url.includes("/api/place?")) { (window.__e2e.placeAsked ||= []).push(Object.fromEntries(new URL(url, location.origin).searchParams)); return json(window.__e2e.place || { photos: [], pictures: "off" }); }
    if (url.includes("/api/reverse") && window.__e2e.reverse) return json(window.__e2e.reverse);
    if (url.includes("/api/hours")) return json((body().checks || []).map(() => ({ status: "unknown", text: "" })));
    if (url.includes("/api/open")) { window.__e2e.open.push(body().url); return json({ ok: true }); }
    if (url.includes("/api/nearby")) return json({ warming: 0 });
    // Exchange rates per euro, fixed (the live ones change).
    if (url.includes("/api/fx")) return json({ JPY: 160, USD: 1.1, CHF: 0.95 });
    // Updates: scripted by the test through window.__e2e.update (absent: no update).
    const up = window.__e2e.update;
    if (up && url.includes("/api/update/status")) return json(up.statuses.length > 1 ? up.statuses.shift() : up.statuses[0]);
    if (up && url.endsWith("/api/update") && (o.method || "GET") === "POST") return json({ phase: "downloading", received: 0, total: 1 });
    if (up && url.endsWith("/api/update")) return json(up.info);
    if (up && url.includes("/api/health")) return json({ app: "trip-planner", version: up.statuses.length > 1 ? up.info.current : up.info.latest });
    // Streamed helpers: a status line, a token count, then the result (like the real server).
    const stream = (result) => Promise.resolve(new Response([{ type: "status", text: "Working…" }, { type: "tokens", n: 42 }, { type: "reasoning", text: "Lakes first, then the loop home." }, { type: "done", result }]
      .map((e) => JSON.stringify(e)).join(String.fromCharCode(10)) + String.fromCharCode(10), { status: 200 }));
    // The satellite map's close-up tiles (Esri's, and Japan's own photos): plain coloured squares, and who was asked.
    const tilePic = (who, colour) => new Promise((r) => {
      (window.__e2e.tiles ||= []).push(who);
      const c = document.createElement("canvas"); c.width = c.height = 256;
      const x = c.getContext("2d"); x.fillStyle = colour; x.fillRect(0, 0, 256, 256);
      c.toBlob((b) => r(new Response(b, { status: 200 })), "image/jpeg");
    });
    if (url.includes("World_Imagery/MapServer/tile/")) return tilePic("esri", "#334455");
    if (url.includes("cyberjapandata.gsi.go.jp")) return tilePic("gsi", "#445533");
    if (url.includes("tiles.maps.eox.at")) return tilePic("eox", "#3a4a33");
    // The heights of the land for the satellite map in 3D: 1000 m everywhere (as its tiles write that).
    if (url.includes("tiles.mapterhorn.com")) return new Promise((r) => {
      const c = document.createElement("canvas"); c.width = c.height = 256;
      const x = c.getContext("2d"); x.fillStyle = "rgb(131,232,0)"; x.fillRect(0, 0, 256, 256);
      c.toBlob((b) => r(new Response(b, { status: 200 })), "image/png");
    });
    // Which satellite picture Esri shows at a spot: a fixed one.
    if (url.includes("World_Imagery/MapServer/identify")) return json({ results: [{ layerId: 0, attributes: { "DATE (YYYYMMDD)": "20260116", "RESOLUTION (M)": "0.34", MinMapLevel: "12", MaxMapLevel: "19" } }] });
    if (url.includes("/api/current")) return json({ at: 0 });
    // The quick-start guide opens by itself on a first start, the update log after an update: not over the tests (one
    // test opens the guide itself).
    if (url.endsWith("/api/settings") && (o.method || "GET") === "GET" && !window.__e2e.firstStart) return real(u, o).then((r) => r.json()).then((s) => json({ ...s, quickstartSeen: true, seenVersion: "99999.0.0" }));
    if (url.endsWith("/api/setup") && window.__e2e.setup) return json(window.__e2e.setup);
    if (url.endsWith("/api/trips") && window.__e2e.trips) return json(window.__e2e.trips);
    if (url.endsWith("/api/models") && window.__e2e.models) return json(window.__e2e.models);
    // Place lists: scripted by the test through window.__e2e.lists ({ name: places }); absent: the real (empty) ones.
    const lists = window.__e2e.lists;
    const listPath = url.split("?")[0].split("/api/lists")[1];
    if (lists && listPath === "") return json(Object.entries(lists).map(([name, places]) => ({ name, count: places.length, source: { type: "csv" } })));
    if (lists && listPath && listPath.lastIndexOf("/") === 0) { const name = decodeURIComponent(listPath.slice(1)); return json({ name, places: lists[name] || [], source: { type: "csv" } }); }
    if (url.includes("/api/stops")) { window.__e2e.stopsAsked = body(); return stream(window.__e2e.stops); }
    if (url.includes("/api/route-plan")) { window.__e2e.routeAsked = body(); return stream(window.__e2e.route); }
    if (url.includes("/api/journal")) { window.__e2e.journalAsked = body(); return stream(window.__e2e.journal); }
    if (url.includes("/api/companion/compact")) { window.__e2e.compactAsked = body(); return stream({ summary: "- They want Pedrocchi on the way." }); }
    if (url.includes("/api/companion")) { window.__e2e.companionAsked = body(); return stream(window.__e2e.companion || { answer: "On **day 2** you're in Padua:" + String.fromCharCode(10) + "- 10:00 Basilica" }); }
    if (url.includes("/api/itinerary")) {
      const b = body();
      window.__e2e.requests.push(b);
      const done = { type: "done", itinerary: window.__e2e.answer(b), reasoning: "test", engine: "test" };
      return new Promise((r) => setTimeout(() => r(new Response(JSON.stringify(done) + String.fromCharCode(10), { status: 200 })), window.__e2e.delay));
    }
    return real(u, o);
  };
})();`;

// Shared in-page helpers for building plans.
const HELPERS = `
  window.day = (date, city, items) => ({ date, city, title: city, estimatedCost: 0, items });
  window.stop = (time, place, extra = {}) => ({ time, place, description: "", ...extra });
`;

let page, stop;
before(async () => {
  ({ page, stop } = await launch());
  await page.addInitScript(STUBS + HELPERS);
});
after(() => stop?.());
/** The page loaded anew (after `before`, run in the old one first), and only once the new one is there: the old one
 *  answers "loaded" too for a moment after a reload is asked for, and on a slow machine a test went on in it, to be
 *  cut short by the reload a moment later. */
async function reload(before = "") {
  await page.eval(`window.__old = true; ${before}; location.reload()`).catch(() => { /* the page went while answering */ });
  await page.waitFor("!window.__old && document.readyState === 'complete' && !!window.planner", 20000, "the page loaded anew");
}
beforeEach(async () => {
  await page.goto();
  await reload("localStorage.clear(); sessionStorage.clear()");
});

/** Loads a trip into the page and waits for the stays to be located. */
/** The app's own question dialog (core/ask.ts) that just opened: confirmed as it is (an empty or prefilled answer), or
 *  with `text` typed in. */
async function answerAsk(text) {
  await page.waitFor(`!!document.querySelector(".ask-dialog[open]")`, 5000, "the app's dialog");
  if (text != null) await page.eval(`(() => { const f = document.querySelector(".ask-dialog[open] .ask-input"); f.value = ${JSON.stringify(text)}; f.dispatchEvent(new Event("input")); })()`);
  await page.eval(`document.querySelector(".ask-dialog[open] [type=submit]").click()`);
}

async function trip(state) {
  // (The page there and ready first: not caught in the middle of loading.)
  await page.waitFor(`document.readyState === "complete" && !!window.planner`, 20000, "the page");
  await page.eval(`planner.applyState(${JSON.stringify(state)})`);
  await page.waitFor(`document.querySelectorAll(".stay-geo").length >= ${state.stays.length} && ![...document.querySelectorAll(".stay-geo")].some((e) => /Locating/.test(e.textContent))`, 10000, "stays located");
}

const PADUA_MILANO = {
  stays: [{ city: "Padua", start: "2027-09-14", nights: 2, hotel: "" }, { city: "Milano", start: "2027-09-16", nights: 2, hotel: "", travel: "car" }],
  list: "", listChosen: true, autoFix: false,
  customPlaces: [{ title: "Caffe Pedrocchi", lat: 45.4078, lng: 11.8775, custom: true }],
};

test("a stop in the wrong town is offered for fixing, and only that day comes back", async () => {
  await trip(PADUA_MILANO);
  await page.eval(`window.__e2e.answer = (b) => b.fix
    ? { summary: "Swapped.", totalEstimatedCost: 0, days: [day("2027-09-17", "Milano", [stop("10:00", "Castello Sforzesco"), stop("13:00", "Luini")])] }
    : { summary: "Plan", totalEstimatedCost: 0, days: [
        day("2027-09-14", "Padua", [stop("15:00", "Cappella degli Scrovegni")]),
        day("2027-09-15", "Padua", [stop("10:00", "Basilica")]),
        day("2027-09-16", "Padua → Milano", [stop("17:00", "Duomo di Milano")]),
        day("2027-09-17", "Milano", [stop("10:00", "Castello Sforzesco"), stop("13:00", "Caffe Pedrocchi")]),
      ] }`);
  await page.eval(`document.querySelector("#generate").click()`);
  await page.waitFor(`!document.querySelector("#fixBar")?.hidden && /wrong town/.test(document.querySelector("#fixBar").textContent)`, 20000, "the fix bar");
  await page.eval(`document.querySelector("#fixBar [data-fix]").click()`);
  await page.waitFor(`window.__e2e.requests.length === 2`);
  const fix = await page.eval(`window.__e2e.requests[1].fix.problems`);
  assert.equal(fix.length, 1);
  assert.match(fix[0].text, /Caffe Pedrocchi/);
  assert.equal(fix[0].day, 3);
  await page.waitFor(`planner.state().itinerary.days[3].items[1]?.place === "Luini"`);
  assert.equal(await page.eval(`planner.state().itinerary.days[0].items[0].place`), "Cappella degli Scrovegni", "other days untouched");
  await page.waitFor(`document.querySelector("#fixBar")?.hidden === true`, 15000, "the fix bar to go");
});

test("with automatic fixing on, the plan comes back already fixed", async () => {
  await trip({ ...PADUA_MILANO, autoFix: true });
  await page.eval(`window.__e2e.answer = (b) => b.fix
    ? { summary: "Swapped.", totalEstimatedCost: 0, days: [day("2027-09-17", "Milano", [stop("13:00", "Luini")])] }
    : { summary: "Plan", totalEstimatedCost: 0, days: [day("2027-09-14", "Padua", [stop("15:00", "Cappella degli Scrovegni")]),
        day("2027-09-17", "Milano", [stop("13:00", "Caffe Pedrocchi")])] }`);
  await page.eval(`window.__seen = []; new MutationObserver(() => { if (document.querySelector("#output .day")) window.__seen.push([...document.querySelectorAll("#output .item .name")].map((e) => e.textContent.trim()).join()); }).observe(document.querySelector("#output"), { childList: true, subtree: true }); document.querySelector("#generate").click()`);
  await page.waitFor(`window.__e2e.requests.length === 2 && planner.state().itinerary?.days[1].items[0].place === "Luini" && !!document.querySelector("#output .day")`, 30000, "the fixed plan");
  // The wrong town, and what this short plan leaves out (meals, a thin full day), all in one round.
  const texts = await page.eval(`window.__e2e.requests[1].fix.problems.map((p) => p.text)`);
  const wrong = texts.filter((t) => !t.startsWith("Something is missing"));
  assert.equal(wrong.length, 1);
  assert.match(wrong[0], /Caffe Pedrocchi/);
  assert.ok(texts.length > wrong.length, "the missing meals go along");
  assert.equal(await page.eval(`window.__seen.some((t) => t.includes("Caffe Pedrocchi"))`), false, "the unfixed plan was never shown");
  await page.sleep(1500);
  assert.equal(await page.eval(`window.__e2e.requests.length`), 2, "no extra fix round after showing it");
});

test("a redraw while the plan is generated or fixed (weather, map lookups, an edit) doesn't break it", async () => {
  await trip({ ...PADUA_MILANO, autoFix: true });
  await page.eval(`window.__e2e.delay = 1200; window.__e2e.answer = (b) => b.fix
    ? { summary: "Swapped.", totalEstimatedCost: 0, days: [day("2027-09-17", "Milano", [stop("13:00", "Luini")])] }
    : { summary: "Plan", totalEstimatedCost: 0, days: [day("2027-09-14", "Padua", [stop("15:00", "Cappella degli Scrovegni")]),
        day("2027-09-17", "Milano", [stop("13:00", "Caffe Pedrocchi")])] }`);
  // Redraws of the itinerary area while it plans and while it checks (like weather or lookups arriving).
  const redraw = () => page.eval(`document.querySelector('.stay [data-k="hotel"]').dispatchEvent(new Event("change", { bubbles: true }))`);
  await page.eval(`document.querySelector("#generate").click()`);
  for (let i = 0; i < 3; i++) { await page.sleep(300); await redraw(); }
  await page.waitFor(`window.__e2e.requests.length === 1 && /Checking the plan/.test(document.querySelector("[data-gen-status]")?.textContent || "")`, 15000, "the checks");
  await redraw(); await page.sleep(200); await redraw();
  await page.waitFor(`window.__e2e.requests.length === 2 && !!document.querySelector("#output .loading")`, 30000, "the fix round, still showing progress");
  await redraw();
  await page.waitFor(`planner.state().itinerary?.days[1]?.items[0].place === "Luini" && !!document.querySelector("#output .day")`, 30000, "the fixed plan");
  assert.equal(await page.eval(`!!document.querySelector("#output .error")`), false, "no error instead of the plan");
  assert.equal(await page.eval(`JSON.parse(localStorage.getItem("trip-planner-v2")).itinerary.days[1].items[0].place`), "Luini", "and it's saved");
});

test("stops on the way are added between two stays, dates move, and Undo puts it back", async () => {
  await trip({ stays: [{ city: "Tunis", start: "2027-07-05", nights: 3, hotel: "" }, { city: "Cape Town", start: "2027-07-08", nights: 2, hotel: "", travel: "car", manualStart: true }],
    list: "", listChosen: true, autoFix: false });
  await page.eval(`window.__e2e.stops = { km: 12733, hours: 156, picked: "model", stops: [
    { city: "Cairo", country: "Egypt", nights: 2, why: "Pyramids" }, { city: "Nairobi", country: "Kenya", nights: 1, why: "Halfway" } ] }`);
  await page.waitFor(`!!document.querySelector('[data-stops="1"]')`);
  await page.eval(`document.querySelector('[data-stops="1"]').click()`);
  await page.eval(`(() => { const f = document.querySelector(".stops-form"); f.querySelector("select").value = "8"; f.querySelector("[data-go]").click(); })()`);
  await page.waitFor(`planner.state().stays.length === 4`);
  const stays = await page.eval(`planner.state().stays.map((s) => [s.city, s.start, s.nights, s.travel || ""])`);
  assert.deepEqual(stays, [
    ["Tunis", "2027-07-05", 3, ""], ["Cairo, Egypt", "2027-07-08", 2, "car"], ["Nairobi, Kenya", "2027-07-10", 1, "car"], ["Cape Town", "2027-07-11", 2, "car"],
  ]);
  const asked = await page.eval(`window.__e2e.stopsAsked`);
  assert.equal(asked.hoursPerDay, 8);
  assert.equal(asked.from.city, "Tunis");
  assert.equal(asked.to.city, "Cape Town");
  await page.eval(`document.querySelector("#toast button").click()`);
  assert.equal(await page.eval(`planner.state().stays.length`), 2, "Undo restores the two stays");
});

test("after an update downloads and the app restarts at once, the page reloads into it", async () => {
  await page.eval(`window.__e2e.update = {
    info: { newer: true, current: "1.0.0", latest: "1.0.1", mode: "portable", notesUrl: "https://example.com" },
    // Downloading, then straight back as the new version saying "idle" (the quick restart that used to hang at "0 MB of 0 MB").
    statuses: [{ phase: "downloading", received: 5e6, total: 3e7 }, { phase: "downloading", received: 3e7, total: 3e7 }, { phase: "idle", received: 0, total: 0 }],
  }; window.__beforeReload = true`);
  await page.eval(`localStorage.removeItem("trip-planner-update-dismissed")`);
  // The page checks for updates a few seconds after it loads.
  await page.waitFor(`!!document.querySelector("#updateBar [data-update]")`, 10000, "the update bar");
  await page.eval(`document.querySelector("#updateBar [data-update]").click()`);
  await page.waitFor(`window.__beforeReload !== true`, 15000, "the page to reload");
});

test("plan a route: describe the trip, see the stays and leg times, use them, Undo", async () => {
  await trip({ stays: [{ city: "Padua", start: "2027-09-01", nights: 2, hotel: "" }], list: "", listChosen: true, autoFix: false,
    customPlaces: [{ title: "Caffe Pedrocchi", lat: 45.4078, lng: 11.8775, custom: true }], marks: { "Caffe Pedrocchi": "must" }, how: { "Caffe Pedrocchi": "stay" } });
  await page.eval(`window.__e2e.route = { title: "Lakes and old towns", summary: "A loop.", start: "Padua", end: "Padua", startDate: "2027-09-01", nights: 4,
    stays: [{ city: "Milano", country: "Italy", nights: 2, travel: "car", why: "Duomo" }, { city: "Lucerne", country: "Switzerland", nights: 2, travel: "car", why: "Lake", dayTrips: [{ place: "Vaduz", why: "Liechtenstein" }] }],
    legs: [{ from: "Padua", to: "Milano", km: 245, hours: 2.6, tooLong: false }, { from: "Milano", to: "Lucerne", km: 230, hours: 2.9, tooLong: false, via: [{ place: "Lugano", why: "Lake town", lat: 46.0, lng: 8.95 }] },
      { from: "Lucerne", to: "Padua", km: 480, hours: 5.4, tooLong: true }] }`);
  await page.eval(`document.querySelector("#planRoute").click()`);
  assert.equal(await page.eval(`document.querySelector("#rpStart").value`), "Padua", "starts from the first stay");
  await page.eval(`(() => { document.querySelector("#rpDays").value = "5"; document.querySelector("#rpWhat").value = "lakes and old towns";
    document.querySelector("#rpStays").value = "cosy B&Bs"; document.querySelector("#rpGo").click(); })()`);
  await page.waitFor(`!document.querySelector("#rpUse").hidden`);
  const asked = await page.eval(`window.__e2e.routeAsked`);
  assert.equal(asked.days, 5);
  assert.deepEqual(asked.mustSee, [{ name: "Caffe Pedrocchi", lat: 45.408, lng: 11.877, how: "stay" }], "plans around the must-see places");
  assert.equal(asked.description, "lakes and old towns");
  assert.match(await page.eval(`document.querySelector("#routeResult").textContent`), /longer than your daily limit/);
  assert.match(await page.eval(`document.querySelector("#routeResult").textContent`), /Day trip: Vaduz/);
  assert.match(await page.eval(`document.querySelector("#routeResult").textContent`), /On the way: Lugano/);
  assert.match(await page.eval(`document.querySelector("#rpChat .rc-msg.ai").textContent`), /Lakes first, then the loop home\./, "the chat shows the route with what the model says about it");
  assert.ok(!(await page.eval(`document.querySelector("#rpSend").classList.contains("stop")`)), "the stop button only while planning");
  assert.equal(await page.eval(`document.querySelector("#rpGo").textContent`), "New route");
  // Replies in the chat change the route on screen: the model gets each route and what was said about it.
  // Typed like a person: the send button only works once there's text; Enter sends too.
  const type = (text) => page.eval(`(() => { const t = document.querySelector("#rpWhy"); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event("input")); })()`);
  const reply = async (text) => { await type(text); await page.eval(`document.querySelector("#rpSend").click()`); };
  assert.ok(await page.eval(`document.querySelector("#rpSend").disabled`), "nothing to send yet");
  await type("less driving");
  assert.equal(await page.eval(`document.querySelector("#rpSend").disabled`), false);
  await page.eval(`document.querySelector("#rpWhy").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))`);
  await page.waitFor(`window.__e2e.routeAsked.conversation.length === 1 && !document.querySelector("#rpUse").hidden`);
  let again = await page.eval(`window.__e2e.routeAsked.conversation`);
  assert.match(again[0].route, /Milano \(2 nights\) → Lucerne \(2 nights; day trips: Vaduz; on the way there: Lugano\)/);
  assert.equal(again[0].said, "less driving");
  await reply("a night by a lake");
  await page.waitFor(`window.__e2e.routeAsked.conversation.length === 2 && !document.querySelector("#rpUse").hidden`);
  again = await page.eval(`window.__e2e.routeAsked.conversation`);
  assert.deepEqual(again.map((t) => t.said), ["less driving", "a night by a lake"], "the whole conversation goes along");
  assert.deepEqual(await page.eval(`[...document.querySelectorAll("#rpChat .rc-msg.me")].map((e) => e.textContent)`), ["less driving", "a night by a lake"]);
  assert.equal(await page.eval(`document.querySelectorAll("#rpChat .rc-msg.ai").length`), 3);
  // A question is answered in the chat; the route stays as it is.
  const route = await page.eval(`window.__e2e.route`);
  await page.eval(`window.__e2e.route = { answer: "Yes, **about** two and a half hours." }`);
  await reply("is the first drive long?");
  await page.waitFor(`/two and a half hours/.test(document.querySelector("#rpChat").textContent) && !document.querySelector("#rpUse").hidden`);
  assert.ok(await page.eval(`!!document.querySelector("#routeResult .route-result")`), "the route is still there");
  assert.equal(await page.eval(`document.querySelectorAll("#rpChat .rc-msg.me").length`), 3);
  await page.eval(`window.__e2e.route = ${JSON.stringify(route)}`);
  // New route: a fresh one, without the conversation.
  await page.eval(`document.querySelector("#rpGo").click()`);
  await page.waitFor(`document.querySelectorAll("#rpChat .rc-msg.ai").length === 5 && !document.querySelector("#rpUse").hidden`);
  assert.equal(await page.eval(`window.__e2e.routeAsked.conversation.length`), 0, "a new route starts the conversation again");
  assert.ok(await page.eval(`!!document.querySelector("#rpChat .rc-new")`), "marked in the chat");
  await reply("fewer stays");
  await page.waitFor(`document.querySelectorAll("#rpChat .rc-msg.ai").length === 6 && !document.querySelector("#rpUse").hidden`);
  assert.deepEqual(await page.eval(`window.__e2e.routeAsked.conversation.map((t) => t.said)`), ["fewer stays"], "only the chat since the new route goes along");
  await page.eval(`document.querySelector("#rpUse").click()`);
  const stays = await page.eval(`planner.state().stays.map((s) => [s.city, s.start, s.nights])`);
  assert.deepEqual(stays, [["Padua", "2027-09-01", 0], ["Milano, Italy", "2027-09-01", 2], ["Lucerne, Switzerland", "2027-09-03", 2], ["Padua", "2027-09-05", 0]]);
  assert.deepEqual(await page.eval(`planner.state().stays[2].dayTrips`), [{ place: "Vaduz", mode: "car" }]);
  assert.match(await page.eval(`planner.state().notes`), /Stays: cosy B&Bs/);
  assert.equal(await page.eval(`planner.state().wishes`), "lakes and old towns\nFrom the route plan: Milano: Duomo; Lucerne: Lake", "the description fills What you want to see");
  assert.equal(await page.eval(`document.querySelector("#wishes").value`), "lakes and old towns\nFrom the route plan: Milano: Duomo; Lucerne: Lake");
  assert.deepEqual(await page.eval(`[planner.state().marks.Lugano, planner.state().how.Lugano]`), ["must", "way"], "a stop on the way becomes a must-see on the way");
  await page.eval(`document.querySelector("#toast button").click()`);
  assert.deepEqual(await page.eval(`planner.state().stays.map((s) => s.city)`), ["Padua"], "Undo restores the stays");
  assert.equal(await page.eval(`planner.state().wishes || ""`), "", "and what they wanted to see");
  assert.equal(await page.eval(`planner.state().marks.Lugano || ""`), "", "and takes the stop on the way back out");
  // It's kept with this trip: another trip has none, and coming back shows it again.
  const kept = await page.eval(`JSON.stringify(planner.state().routePlan)`);
  await trip({ stays: [{ city: "Graz", start: "2027-10-01", nights: 1, hotel: "" }], list: "", listChosen: true, autoFix: false });
  await page.eval(`document.querySelector("#planRoute").click()`);
  assert.equal(await page.eval(`document.querySelectorAll("#rpChat .rc-msg").length + "|" + !!document.querySelector("#routeResult .route-result")`), "0|false", "another trip has no route");
  assert.equal(await page.eval(`document.querySelector("#rpWhat").value`), "", "and an empty form");
  await page.eval(`document.querySelector("#routeDialog").close()`);
  await trip({ stays: [{ city: "Padua", start: "2027-09-01", nights: 2, hotel: "" }], list: "", listChosen: true, autoFix: false, routePlan: JSON.parse(kept) });
  // Reopening after using the route still shows it and the chat; Start over clears them.
  await page.eval(`document.querySelector("#planRoute").click()`);
  assert.ok(await page.eval(`!!document.querySelector("#routeResult .route-result") && !document.querySelector("#rpUse").hidden`), "the route is still there");
  assert.equal(await page.eval(`document.querySelector("#rpGo").textContent`), "New route");
  assert.equal(await page.eval(`document.querySelectorAll("#rpChat .rc-msg.me").length`), 4, "the chat is still there");
  await page.eval(`document.querySelector("#routeResult [data-fresh]").click()`);
  assert.equal(await page.eval(`document.querySelector("#rpGo").textContent + "|" + document.querySelectorAll("#rpChat .rc-msg").length + "|" + !!planner.state().routePlan + "|" + document.querySelector("#rpWhy").disabled`), "Plan the route|0|false|true");
});

test("the route planner asks first when the route hangs on something: answers to pick from, and the one picked goes with the plan", async () => {
  await trip({ stays: [{ city: "Padua", start: "2027-09-01", nights: 2, hotel: "" }], list: "", listChosen: true, autoFix: false });
  await page.eval(`window.__e2e.route = { answer: "Both would fit five days.", ask: { q: "Mountains or the sea?", options: ["Mountains", "The sea", "A bit of both"] } }`);
  await page.eval(`document.querySelector("#planRoute").click()`);
  await page.eval(`(() => { document.querySelector("#rpDays").value = "5"; document.querySelector("#rpWhat").value = "somewhere nice"; document.querySelector("#rpGo").click(); })()`);
  // The question is in the chat, its answers (and "Other") in the message box, which can be written in though there is no route yet.
  await page.waitFor(`document.querySelectorAll("#rpAsk [data-opt]").length === 4`, 10000, "the answers to pick from");
  assert.match(await page.eval(`document.querySelector("#rpChat").textContent`), /Both would fit five days\.\s*Mountains or the sea\?/);
  assert.deepEqual(await page.eval(`[document.querySelector("#rpWhy").disabled, document.querySelector("#rpUse").hidden, document.querySelector("#routeResult").textContent.trim()]`), [false, true, ""]);
  // An answer picked: the route is planned with it.
  await page.eval(`window.__e2e.route = { title: "By the sea", summary: "A loop.", start: "Padua", end: "Padua", startDate: "2027-09-01", nights: 4,
    stays: [{ city: "Trieste", country: "Italy", nights: 4, travel: "car", why: "The coast" }],
    legs: [{ from: "Padua", to: "Trieste", km: 190, hours: 2, tooLong: false }, { from: "Trieste", to: "Padua", km: 190, hours: 2, tooLong: false }] }`);
  await page.eval(`document.querySelector('#rpAsk [data-opt="1"]').click()`);
  await page.waitFor(`!document.querySelector("#rpUse").hidden`, 10000, "the route planned after the answer");
  assert.deepEqual((await page.eval(`window.__e2e.routeAsked`)).clarified, [{ q: "Mountains or the sea?", a: "The sea" }], "the answer goes with the request");
  assert.match(await page.eval(`document.querySelector("#rpChat").textContent`), /Mountains or the sea\?\s*The sea/, "the question and the answer stay in the chat, above the route");
  await page.waitFor(`document.querySelector("#rpAsk").hidden`, 5000, "the answers gone from the message box");
});

test("a route saved before the chat existed can still be changed; an empty form says so instead of doing nothing", async () => {
  await trip({ stays: [{ city: "Padua", start: "2027-09-01", nights: 2, hotel: "" }], list: "", listChosen: true, autoFix: false,
    routePlan: { plan: { title: "Old one", summary: "", start: "Padua", end: "Padua", startDate: "2027-09-01", nights: 2, stays: [{ city: "Milano", country: "Italy", nights: 2, travel: "car", why: "" }],
      legs: [{ from: "Padua", to: "Milano", tooLong: false }, { from: "Milano", to: "Padua", tooLong: false }] }, chat: [], form: {} } });
  await page.eval(`window.__e2e.route = { title: "Changed", summary: "", start: "Padua", end: "Padua", startDate: "2027-09-01", nights: 2,
    stays: [{ city: "Lucerne", country: "Switzerland", nights: 2, travel: "car", why: "" }], legs: [{ from: "Padua", to: "Lucerne", tooLong: false }, { from: "Lucerne", to: "Padua", tooLong: false }] }`);
  await page.eval(`document.querySelector("#planRoute").click()`);
  assert.equal(await page.eval(`document.querySelectorAll("#rpChat .rc-msg.ai").length`), 1, "the old route is the chat's first message");
  const send = (text) => page.eval(`(() => { const t = document.querySelector("#rpWhy"); t.value = ${JSON.stringify(text)}; t.dispatchEvent(new Event("input")); document.querySelector("#rpSend").click(); })()`);
  await send("more lakes");
  assert.match(await page.eval(`document.querySelector("#rpLive").textContent`), /Fill in the form/, "says what's missing");
  await page.eval(`document.querySelector("#rpWhat").value = "lakes"`);
  await page.eval(`document.querySelector("#rpSend").click()`);
  await page.waitFor(`document.querySelectorAll("#rpChat .rc-msg.ai").length === 2`);
  assert.deepEqual(await page.eval(`window.__e2e.routeAsked.conversation.map((t) => [t.route, t.said])`), [["Milano (2 nights)", "more lakes"]]);
  assert.equal(await page.eval(`planner.state().routePlan.form.rpWhat`), "lakes", "the form is saved with the route");
});

test("trains follow the tracks: a train leg and a train day trip ask for train routes; stays link to Google Maps", async () => {
  await trip({ stays: [{ city: "Padua", start: "2027-09-14", nights: 3, hotel: "", dayTrips: [{ place: "Venice", mode: "train" }] },
    { city: "Milano", start: "2027-09-17", nights: 2, hotel: "", travel: "train" }], list: "", listChosen: true, autoFix: false });
  await page.waitFor(`(window.__e2e.routeModes || []).filter((m) => m === "train").length >= 2`, 10000, "train routes asked for");
  const link = await page.eval(`(() => { const a = document.querySelector(".stay a.stay-geo"); return a && [a.href, a.target]; })()`);
  assert.ok(link, "the location line is a link");
  assert.match(link[0], /^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=Padua/);
  assert.equal(link[1], "_blank");
});

test("a must-see that isn't from a place list can be removed with its x, and Undo brings it back", async () => {
  await trip({ ...PADUA_MILANO, marks: { "Caffe Pedrocchi": "must" } });
  assert.ok(await page.eval(`!!document.querySelector('.place-row[data-t="Caffe Pedrocchi"] [data-remove]')`), "the x is there");
  await page.eval(`document.querySelector('.place-row[data-t="Caffe Pedrocchi"] [data-remove]').click()`);
  assert.equal(await page.eval(`!!document.querySelector('.place-row[data-t="Caffe Pedrocchi"]')`), false, "the row is gone");
  assert.equal(await page.eval(`planner.state().customPlaces.length + "|" + (planner.state().marks["Caffe Pedrocchi"] || "")`), "0|");
  await page.eval(`document.querySelector("#toast button").click()`);
  assert.equal(await page.eval(`planner.state().marks["Caffe Pedrocchi"]`), "must", "Undo puts it back");
});

test("setting a must-see to 'on the way' takes it off the stays' day trips", async () => {
  await trip({ stays: [{ city: "Padua", start: "2027-09-14", nights: 3, hotel: "", dayTrips: [{ place: "Caffe Pedrocchi, Italy", mode: "car" }] }],
    list: "", listChosen: true, autoFix: false, customPlaces: [{ title: "Caffe Pedrocchi", lat: 45.4078, lng: 11.8775, custom: true }], marks: { "Caffe Pedrocchi": "must" } });
  await page.eval(`(() => { const s = document.querySelector('.place-row[data-t="Caffe Pedrocchi"] select[data-how]'); s.value = "way"; s.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  assert.equal(await page.eval(`planner.state().how["Caffe Pedrocchi"]`), "way");
  assert.deepEqual(await page.eval(`planner.state().stays[0].dayTrips`), [], "no longer a day trip");
  assert.match(await page.eval(`document.querySelector("#toast").textContent`), /no longer a day trip from Padua/);
});

test("a must-see kept from a list that isn't selected has an x too", async () => {
  await trip({ ...PADUA_MILANO, customPlaces: [], marks: { "Rifugio Lagazuoi": "must" }, kept: [{ title: "Rifugio Lagazuoi", lat: 46.53, lng: 12.0 }] });
  assert.ok(await page.eval(`!!document.querySelector('.place-row[data-t="Rifugio Lagazuoi"] [data-remove]')`), "the x is there");
  await page.eval(`document.querySelector('.place-row[data-t="Rifugio Lagazuoi"] [data-remove]').click()`);
  assert.equal(await page.eval(`(planner.state().kept || []).length + "|" + (planner.state().marks["Rifugio Lagazuoi"] || "")`), "0|");
  await page.eval(`document.querySelector("#toast button").click()`);
  assert.equal(await page.eval(`planner.state().kept.length`), 1, "Undo keeps it again");
});

test("re-planning a day shows its progress in that day, keeps the rest, and says when it's done", async () => {
  await trip(PADUA_MILANO);
  await page.eval(`planner.applyState({ ...planner.state(), itinerary: { summary: "", totalEstimatedCost: 0, days: [
    day("2027-09-14", "Padua", [stop("15:00", "Cappella degli Scrovegni")]), day("2027-09-15", "Padua", [stop("10:00", "Basilica")]) ] } })`);
  await page.eval(`window.__e2e.delay = 1500; window.__e2e.answer = () => ({ summary: "New", totalEstimatedCost: 0, days: [day("2027-09-15", "Padua", [stop("09:00", "Orto Botanico")])] })`);
  await page.eval(`document.querySelector('[data-redo="1"]').click()`);
  await answerAsk();
  await page.waitFor(`!!document.querySelector("#day-1 .inline-progress")`);
  assert.equal(await page.eval(`document.querySelectorAll("#day-0 .item").length`), 1, "the other day stays visible");
  assert.equal(await page.eval(`!!document.querySelector("#output > .empty.loading")`), false, "no full-page progress");
  await page.waitFor(`[...document.querySelectorAll("#day-1 .item .name")].map((e) => e.textContent.trim()).join() === "Orto Botanico"`);
  assert.match(await page.eval(`document.querySelector("#toast").textContent`), /re-planned/);
  assert.equal(await page.eval(`window.__e2e.requests[0].redoDay.day`), 1);
});

test("a stop's name shows it on the map with its place panel; its link is the place in the maps app by name and town, not a bare pin", async () => {
  await trip(PADUA_MILANO);
  await page.eval(`planner.applyState({ ...planner.state(), itinerary: { summary: "", totalEstimatedCost: 0, days: [
    day("2027-09-14", "Padua", [stop("15:00", "Cappella degli Scrovegni", { lat: 45.4115, lng: 11.8796 })]) ] } })`);
  const href = await page.eval(`document.querySelector("#day-0 .item a[href*='maps']")?.href || ""`);
  assert.match(decodeURIComponent(href.replace(/\+/g, " ")), /Cappella degli Scrovegni, Padua/);
  assert.doesNotMatch(href, /45\.41/, "no coordinates");
  // A click: the place panel opens in the map's sidebar (nothing to add: it's in the plan), with that link as its Maps button.
  assert.equal(await page.eval(`document.querySelectorAll("#day-0 .item [data-show]").length`), 0, "no separate show-on-map button");
  await page.eval(`window.__e2e.open.length = 0; document.querySelector("#day-0 .item .name a").click()`);
  await page.waitFor(`document.querySelector("#mapSearch .plc [data-title]")?.textContent === "Cappella degli Scrovegni"`, 5000, "the stop's place panel");
  assert.deepEqual(await page.eval(`[!document.querySelector("#mapSearch .plc .add-form"), document.querySelector("#mapSearch .plc [data-to-add]").hidden, document.querySelector("#mapSearch .plc [data-maps]").href === ${JSON.stringify("HREF")}, window.__e2e.open.length]`.replace('"HREF"', "document.querySelector('#day-0 .item .name a').href")), [true, true, true, 0]);
});

test("re-planning a stay shows its progress in the stay (unfolded), not up in the fix bar", async () => {
  await trip(PADUA_MILANO);
  await page.eval(`planner.applyState({ ...planner.state(), itinerary: { summary: "", totalEstimatedCost: 0, days: [
    day("2027-09-14", "Padua", [stop("15:00", "Cappella degli Scrovegni")]), day("2027-09-15", "Padua", [stop("10:00", "Basilica")]) ] } })`);
  await page.eval(`document.querySelector('[data-fold-stay="0"]').click()`);
  await page.eval(`window.__e2e.delay = 1500; window.__e2e.answer = () => ({ summary: "New", totalEstimatedCost: 0, days: [
    day("2027-09-14", "Padua", [stop("15:00", "Palazzo della Ragione")]), day("2027-09-15", "Padua", [stop("09:00", "Orto Botanico")])] })`);
  await page.eval(`document.querySelector('[data-replan-stay="0"]').click()`);
  await answerAsk();
  await page.waitFor(`!!document.querySelector("#day-0 .inline-progress")`);
  assert.equal(await page.eval(`document.querySelector('[data-stay-group="0"]').classList.contains("folded")`), false, "the stay unfolds");
  assert.equal(await page.eval(`document.querySelector("#day-1 .items").hidden`), true, "its other day is greyed out");
  assert.match(await page.eval(`document.querySelector("#day-1 .inline-wait")?.textContent || ""`), /Being changed together with/, "and says so");
  assert.equal(await page.eval(`document.querySelector("#fixBar").hidden`), true, "nothing up in the fix bar");
  await page.waitFor(`[...document.querySelectorAll("#day-1 .item .name")].map((e) => e.textContent.trim()).join() === "Orto Botanico"`);
  assert.equal(await page.eval(`window.__e2e.requests[0].edit.days.join()`), "0,1");
});

test("a travel day draws the drive once: a pin only where a transfer's arrival is known, no long day legs", async () => {
  await trip({
    stays: [{ city: "Lucerne", start: "2027-09-18", nights: 2, hotel: "" }, { city: "Bregenz", start: "2027-09-20", nights: 3, hotel: "", travel: "car" }],
    list: "", listChosen: true, autoFix: false,
    customPlaces: [
      { title: "Cafe Luzern", lat: 47.0505, lng: 8.3093, custom: true }, { title: "Gaflei", lat: 47.144, lng: 9.5446, custom: true },
      { title: "Schattenburg", lat: 47.2378, lng: 9.6008, custom: true }, { title: "Seebuehne", lat: 47.5052, lng: 9.738, custom: true },
    ],
  });
  await page.eval(`planner.applyState({ ...planner.state(), itinerary: { summary: "", totalEstimatedCost: 0, days: [
    day("2027-09-20", "Lucerne", [stop("08:00", "Cafe Luzern"), stop("09:00", "Lucerne → Gaflei (car)", { kind: "transfer" }), stop("11:00", "Gaflei"),
      stop("13:30", "Schattenburg", { transport: "Walk from the parking area, 5 min" }), stop("16:00", "Feldkirch → Bregenz"), stop("18:00", "Seebuehne", { transport: "Walk" })]) ] } })`);
  await page.waitFor(`document.querySelectorAll(".num-pin").length > 0`);
  const legs = await page.eval(`planner.dayLegs(planner.state().itinerary.days[0], planner.byTitleMap()).map((l) => [l.fromXi, l.xi, l.mode])`);
  assert.deepEqual(legs, [[4, 5, "foot"]], "only the walk on from where the drive arrives; the drive and the walk between stops on the way aren't day legs");
  // The four stops, and the transfer arriving in Bregenz (a stay); where "Gaflei" is as a destination isn't known.
  assert.equal(await page.eval(`document.querySelectorAll(".num-pin").length`), 5);
  // The trip's lines are what the map is for: the map's own place markers lie under them, and photos lie over the numbered pins, except the pin of the stop pointed at in the itinerary.
  const z = (pane) => page.eval(`+getComputedStyle(document.querySelector("#map .leaflet-${pane}-pane")).zIndex`);
  assert.ok(await z("stopPins") < await z("photos") && await z("photos") < await z("hotPin"), "pins under photos, the pointed-at pin over them");
  assert.ok(await page.eval(`!document.querySelector("#map .leaflet-places-pane") || +getComputedStyle(document.querySelector("#map .leaflet-places-pane")).zIndex < 400`), "place markers under the trip's lines");
  // The quiet map is a switch in Layers, off unless picked.
  assert.equal(await page.eval(`document.querySelector("#map").classList.contains("quiet")`), false);
  await page.eval(`document.querySelector(".layer-picker .lp-btn").click()`);
  await page.waitFor(`!!document.querySelector('.layer-picker [data-pick="quiet"]')`, 3000, "the Layers panel");
  await page.eval(`document.querySelector('.layer-picker [data-pick="quiet"]').click()`);
  assert.equal(await page.eval(`document.querySelector("#map").classList.contains("quiet") && document.querySelector('.layer-picker [data-pick="quiet"]').classList.contains("on")`), true);
  await page.eval(`document.querySelector('.layer-picker [data-pick="quiet"]').click()`);
  assert.equal(await page.eval(`document.querySelector("#map").classList.contains("quiet")`), false);
  const paneOf = () => page.eval(`[...document.querySelectorAll("#map .num-pin")].map((p) => p.closest(".leaflet-pane").className.match(/leaflet-(\\w+)-pane/)[1]).sort().join()`);
  assert.equal(await paneOf(), "stopPins,stopPins,stopPins,stopPins,stopPins");
  await page.eval(`document.querySelector('#output .item[data-k="0-0"]').dispatchEvent(new MouseEvent("mouseover", { bubbles: true }))`);
  assert.equal(await paneOf(), "hotPin,stopPins,stopPins,stopPins,stopPins", "the pointed-at stop's pin comes in front");
  await page.eval(`document.querySelector('#output .item[data-k="0-2"]').dispatchEvent(new MouseEvent("mouseover", { bubbles: true }))`);
  assert.equal(await paneOf(), "hotPin,stopPins,stopPins,stopPins,stopPins", "and only that one");
  await page.eval(`document.querySelector("#output").dispatchEvent(new MouseEvent("mouseleave"))`);
  assert.equal(await paneOf(), "stopPins,stopPins,stopPins,stopPins,stopPins");
});

test("a travel day's rides are one journey card; without them, the stays' way is offered and Use this adds it", async () => {
  await trip({
    stays: [{ city: "Osaka", start: "2027-04-01", nights: 2, hotel: "around the Garden Court Hotel" }, { city: "Hakone", start: "2027-04-03", nights: 2, hotel: "Maple Stay Hakone", travel: "train" }],
    list: "", listChosen: true, autoFix: false,
  });
  await page.eval(`planner.applyState({ ...planner.state(), itinerary: { summary: "", totalEstimatedCost: 0, days: [
    day("2027-04-02", "Osaka", [stop("10:00", "Osaka Castle")]),
    day("2027-04-03", "Osaka → Hakone", [stop("09:00", "Check out & Osaka Metro to Shin-Osaka", { kind: "transfer", cost: 6 }),
      stop("12:15", "Shinkansen Shin-Osaka to Odawara", { kind: "sight", cost: 282 }), stop("14:30", "Uber Odawara → Maple Stay Hakone", { kind: "transfer", cost: 125 }),
      stop("16:13", "Arrive Maple Stay Hakone – check in"), stop("17:00", "Rest at the hotel")]) ] } })`);
  await page.waitFor(`!!document.querySelector(".journey")`);
  const card = await page.eval(`(() => { const j = document.querySelector(".journey"); return { head: j.querySelector(".journey-head").textContent.replace(/\\s+/g, " ").trim(),
    ends: [...j.querySelectorAll(".journey-end")].map((e) => e.textContent.trim()), stops: [...j.querySelectorAll(".item .name a")].map((a) => a.textContent) }; })()`);
  assert.match(card.head, /Osaka → Hakone/);
  assert.match(card.head, /09:00 → 16:13/);
  assert.deepEqual(card.ends, ["Leave Garden Court Hotel", "Arrive at Maple Stay Hakone"]);
  assert.equal(card.stops.length, 4, "check-out, Shinkansen, Uber and check-in are in the card; resting at the hotel isn't");
  assert.equal(await page.eval(`document.querySelector('[data-i="1"] > .items > .item .name a').textContent`), "Rest at the hotel");
  // "Rest at the hotel" after the journey is at the new stay (Hakone), not the one they left that morning.
  const rest = await page.eval(`(() => { const d = planner.state().itinerary.days[1]; const l = planner.itemLoc(d.items[4], d, planner.byTitleMap()); return l && [l.lat, l.lng]; })()`);
  assert.ok(rest && Math.abs(rest[0] - 35.2324) < 0.05 && Math.abs(rest[1] - 139.1069) < 0.05, `at Hakone, not Osaka: ${JSON.stringify(rest)}`);
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/journey.png`, ".journey");

  // The same day with no rides written in: the way between the stays is suggested, and Use this puts it in the day.
  // (The way is kept under the two stays' spots. On a slow machine a stay's spot can still change after it was read,
  // when its lookup finishes, and the way put in under the old spots is then never found: so it is put in for the
  // spots as they are at each look, until the suggestion shows.)
  await page.waitFor(`(() => {
    if (document.querySelector(".journey.suggested [data-journey-use]")) return true;
    const [a, b] = planner.state().stays.map((s) => planner.stayLoc(s));
    if (!a || !b) return false;
    const at = (l) => [l.lat, l.lng].map((n) => n.toFixed(5)).join(","), key = "train:" + at(a) + ">" + at(b);
    if (planner.routes[key]?.rides) return false;
    planner.routes[key] = { d: 452000, t: 11220, c: [[a.lat, a.lng], [b.lat, b.lng]],
      rides: [{ mode: "HIGHSPEED_RAIL", line: "Hikari 650", on: { n: "Shin-Osaka", lat: 34.733, lng: 135.5 }, off: { n: "Odawara", lat: 35.256, lng: 139.155 }, stops: [], dep: "11:15", to: "Tokyo" },
        { mode: "BUS", line: "H", on: { n: "Odawara", lat: 35.256, lng: 139.155 }, off: { n: "Moto-Hakone", lat: 35.2, lng: 139.03 }, stops: [], dep: "13:40", to: "Moto-Hakone" }] };
    const s = planner.state(); s.itinerary.days[1].items = [stop("17:00", "Rest at the hotel")]; planner.applyState(s);
    return false;
  })()`, 20000, "the stays' way suggested");
  assert.match(await page.eval(`document.querySelector(".journey.suggested").textContent`), /Hikari 650: Shin-Osaka → Odawara/);
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/journey-suggested.png`, ".journey.suggested");
  await page.eval(`document.querySelector("[data-journey-use]").click()`);
  await page.waitFor(`!document.querySelector(".journey.suggested") && !!document.querySelector(".journey")`);
  assert.deepEqual(await page.eval(`planner.state().itinerary.days[1].items.map((x) => x.time + " " + x.place)`),
    ["11:15 High-speed train Hikari 650 Shin-Osaka → Odawara", "13:40 Bus H Odawara → Moto-Hakone", "17:00 Rest at the hotel"]);

  // A drive with a stop on the way: the map routes it through that stop in two pieces, and the card adds them up
  // (it used to wait for a direct route that is never looked up).
  const via = [35.0394, 135.7292];
  const key = await page.eval(`(() => { const [a, b] = planner.state().stays.map((s) => planner.stayLoc(s)); return { a: [a.lat, a.lng], b: [b.lat, b.lng] }; })()`);
  await page.eval(`(() => { const k = (a, b) => "car:" + a.map((n) => n.toFixed(5)).join(",") + ">" + b.map((n) => n.toFixed(5)).join(",");
    const a = ${JSON.stringify(key.a)}, v = ${JSON.stringify(via)}, b = ${JSON.stringify(key.b)};
    planner.routes[k(a, v)] = { d: 50000, t: 3600, c: [a, v] }; planner.routes[k(v, b)] = { d: 380000, t: 16200, c: [v, b] };
    const s = planner.state(); s.stays[1].travel = "car";
    s.itinerary.days[1].items = [stop("11:00", "Golden Pavilion", { lat: v[0], lng: v[1], pinned: true }), stop("17:00", "Rest at the hotel")]; planner.applyState(s); })()`);
  await page.waitFor(`/430 km/.test(document.querySelector(".journey.suggested")?.textContent || "")`, 5000, "the drive through the stop on the way");
  assert.match(await page.eval(`document.querySelector(".journey.suggested").textContent`), /430 km, about 5 h 30, via Golden Pavilion/);
});

test("the map can show satellite pictures, picked in the Layers panel and kept for the next start", async () => {
  await page.waitFor(`!!document.querySelector(".lp-btn")`);
  await page.eval(`document.querySelector(".lp-btn").click()`);
  await page.waitFor(`!!document.querySelector('.lp-panel [data-pick="satellite"]')`);
  // A first start: the flat map, blank, with the place markers. The map's filters are one group, the names among them.
  const picked = `[...document.querySelectorAll(".lp-panel [data-pick]")].filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.dataset.pick).join(" ")`;
  assert.equal(await page.eval(picked), "flat blank markers stays routes places");
  assert.deepEqual(await page.eval(`[...document.querySelectorAll(".lp-panel h4")].map((h) => h.textContent)`), ["Map", "Map filters", "Photos", "Transport lines"]);
  assert.deepEqual(await page.eval(`[...[...document.querySelectorAll(".lp-panel h4")][1].nextElementSibling.querySelectorAll(".lp-label")].map((l) => l.textContent)`), ["Blank", "Quiet", "Place markers", "English names", "Elevation", "Stay lines", "Day routes", "Saved places"]);
  // English names is a switch of its own, kept for the next start; Blank off with the local names is OpenStreetMap's own map.
  await page.eval(`document.querySelector('[data-pick="english"]').click()`);
  assert.equal(await page.eval(`document.querySelector('[data-pick="english"]').getAttribute("aria-pressed") + localStorage.getItem("trip-planner-map-names")`), "trueenglish");
  await page.eval(`document.querySelector('[data-pick="english"]').click(); document.querySelector('[data-pick="blank"]').click()`);
  await page.waitFor(`[...document.querySelectorAll("#map .leaflet-tile-pane img")].some((i) => /tile\\.openstreetmap\\.org/.test(i.src))`, 5000, "OpenStreetMap's own map without Blank");
  await page.eval(`document.querySelector('[data-pick="blank"]').click()`);
  await page.waitFor(`![...document.querySelectorAll("#map .leaflet-tile-pane img")].some((i) => /tile\\.openstreetmap\\.org/.test(i.src))`, 5000, "the blank map again");
  // The flat map has the 3D button too: its own drawing tilted, taking the flat map's place and giving it back.
  await page.waitFor(`document.querySelector(".sat3d-btn")?.textContent === "3D"`, 8000, "the flat map's 3D button");
  await page.eval(`document.querySelector(".sat3d-btn").click()`);
  if (await page.eval(`!document.querySelector(".sat3d-ctl").hidden`)) {
    await page.waitFor(`!!document.querySelector('#map.sat3d .sat3d-view[data-base="flat"]:not(.opening)')`, 10000, "the flat map in 3D");
    await page.eval(`document.querySelector(".sat3d-btn").click()`);
    await page.waitFor(`!document.querySelector(".sat3d-view") && !document.querySelector("#map").classList.contains("sat3d") && !!document.querySelector("#map .leaflet-tile-pane canvas")`, 8000, "the flat map back");
  }
  // (A click outside it closed the panel.)
  if (await page.eval(`!document.querySelector(".lp-panel")`)) await page.eval(`document.querySelector(".lp-btn").click()`);
  await page.waitFor(`!!document.querySelector('.lp-panel [data-pick="satellite"]')`);
  await page.eval(`document.querySelector('[data-pick="satellite"]').click()`);
  // (Further out, Sentinel-2's pictures by EOX.)
  const sat =`document.querySelector("#map").classList.contains("satellite") && [...document.querySelectorAll("#map .leaflet-tile-pane img")].some((i) => /tiles\.maps\.eox\.at/.test(i.src))`;
  await page.waitFor(sat, 5000, "the satellite tiles");
  assert.equal(await page.eval(`[...document.querySelectorAll("#map .leaflet-tile-pane img")].some((i) => /tile\\.openstreetmap\\.org/.test(i.src))`), false, "the street map is gone");
  // Blank: the pictures without their own names; with Blank off they're written over them.
  const named = `[...document.querySelectorAll("#map .leaflet-tile-pane img")].some((i) => /World_Boundaries_and_Places/.test(i.src))`;
  assert.equal(await page.eval(named), false, "no names on the blank satellite map");
  // The countries' borders are drawn there as lines of their own (where the browser can draw them), and credited.
  const webgl = await page.eval(`(() => { const c = document.createElement("canvas"); return !!(c.getContext("webgl2") || c.getContext("webgl")); })()`);
  const borders = `!!document.querySelector("#map .leaflet-borders-pane canvas")`;
  if (webgl) await page.waitFor(`${borders} && /OpenFreeMap/.test(document.querySelector("#map .leaflet-control-attribution").textContent)`, 8000, "the borders on the blank satellite map");
  await page.eval(`document.querySelector('[data-pick="blank"]').click()`);
  await page.waitFor(named, 5000, "the pictures' names without Blank");
  assert.equal(await page.eval(borders), false, "the pictures' own borders then, not these");
  await page.eval(`document.querySelector('[data-pick="blank"]').click()`);
  await page.waitFor(`!(${named})`, 5000, "the names gone again");
  if (webgl) await page.waitFor(borders, 5000, "the borders back");
  assert.equal(await page.eval(`document.querySelector('[data-pick="satellite"]').getAttribute("aria-pressed")`), "true");
  assert.match(await page.eval(`document.querySelector(".lp-live img").src`), /World_Imagery/, "the button shows it too");
  // Its 3D button (flat until asked): a tilting map over the flat one, with a compass; the button goes back to the
  // flat map. (Where the browser can't draw it, the buttons are hidden.)
  await page.waitFor(`!!document.querySelector(".sat3d-btn")`, 5000, "the 3D button");
  assert.equal(await page.eval(`document.querySelector(".sat3d-btn").textContent + !!document.querySelector(".sat3d-view") + document.querySelector(".sat3d-compass").hidden`), "3Dfalsetrue", "flat to begin with");
  // (Close up over land 1000 m high: where a camera that took the land for sea level would be much too near.)
  await page.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); planner.map().setView([46.5, 9.8], 14, { animate: false }); 0`);
  await page.eval(`document.querySelector(".sat3d-btn").click()`);
  if (await page.eval(`!document.querySelector(".sat3d-ctl").hidden`)) {
    assert.equal(await page.eval(`document.querySelector(".sat3d-btn").textContent + localStorage.getItem("trip-planner-sat-3d")`), "2D1");
    // It takes the flat map's place once it shows the same, as large (the point looked at on the land, not at sea
    // level), then tilts around that point: the zoom stays the flat map's.
    const gl = `document.querySelector(".sat3d-view").gl`;
    await page.waitFor(`!!document.querySelector("#map.sat3d .sat3d-view:not(.opening) canvas") && !document.querySelector(".sat3d-compass").hidden`, 8000, "the 3D view over the map, with the compass");
    await page.waitFor(`Math.round(${gl}.getPitch()) === 55`, 5000, "tilted");
    assert.deepEqual(await page.eval(`[+${gl}.getZoom().toFixed(2), Math.round(${gl}.getCenterElevation()), +${gl}.getCenter().lat.toFixed(4)]`), [13, 1000, 46.5], "as large as the flat map, around the same point");
    // Blank: none of the pictures' own names here either.
    assert.equal(await page.eval(`${gl}.getLayoutProperty("names", "visibility")`), "none");
    // (The countries' borders instead, as lines.)
    assert.equal(await page.eval(`${gl}.getLayoutProperty("borders", "visibility")`), "visible");
    // The compass's arrow points the way the view looks; a click on it turns the map north up.
    assert.equal(await page.eval(`document.querySelector(".sat3d-compass").dataset.way`), "0");
    // (Once the tilting has come to rest: turned while it still runs, its last step turns the view back.)
    await page.waitFor(`!${gl}.isMoving()`, 5000, "the tilt at rest");
    await page.eval(`${gl}.jumpTo({ bearing: 90, elevation: ${gl}.getCenterElevation() }); 0`);
    await page.waitFor(`document.querySelector(".sat3d-compass").dataset.way === "90"`, 3000, "the compass turned east");
    assert.equal(await page.eval(`document.querySelector(".sat3d-compass").dataset.way + " " + document.querySelector(".sat3d-needle").style.transform + " " + document.querySelector(".sat3d-compass").title`), "90 rotate(90deg) Looking east. Click to turn the map north up");
    if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/map-satellite-3d.png`, ".map-wrap");
    await page.eval(`document.querySelector(".sat3d-compass").click()`);
    await page.waitFor(`document.querySelector(".sat3d-compass").dataset.way === "0"`, 5000, "north up again");
    // Dragged across the land: the camera stays where the drag left it (no jump when it comes to rest).
    const at = await page.eval(`(() => { const r = document.querySelector(".sat3d-view canvas").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await page.mouse("mousePressed", at.x, at.y);
    for (let i = 1; i <= 10; i++) await page.mouse("mouseMoved", at.x + i * 8, at.y + i * 6);
    const cam = `(() => { const t = ${gl}.transform, c = t.getCameraLngLat(); return [Math.round(t.getCameraAltitude() / 10), +c.lat.toFixed(3), +c.lng.toFixed(3)]; })()`;
    const dragged = await page.eval(cam);
    await page.mouse("mouseReleased", at.x + 80, at.y + 60);
    await page.sleep(1200);
    assert.notEqual(await page.eval(`+${gl}.getCenter().lat.toFixed(4)`), 46.5, "the drag moved the view");
    await page.waitFor(`!${gl}.isMoving()`, 5000, "at rest");
    const rested = await page.eval(cam);
    assert.ok(Math.abs(rested[0] - dragged[0]) <= 30 && Math.abs(rested[1] - dragged[1]) < 0.02 && Math.abs(rested[2] - dragged[2]) < 0.02, `the camera where the drag left it, give or take its glide: ${JSON.stringify([dragged, rested])}`);
    // Back to 2D: it flattens to the flat map's view, then makes way for it.
    await page.eval(`document.querySelector(".sat3d-btn").click()`);
    await page.waitFor(`!document.querySelector(".sat3d-view") && !document.querySelector("#map").classList.contains("sat3d")`, 5000, "the flat map again");
    assert.equal(await page.eval(`document.querySelector(".sat3d-btn").textContent + localStorage.getItem("trip-planner-sat-3d") + planner.map().getZoom()`), "3D014");
  }
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/map-satellite.png`, ".map-wrap");
  // Zoomed in somewhere with no photos of its own: when Esri's picture there was taken.
  await page.sleep(500);
  await page.eval(`window.__e2e.tiles = []; document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); planner.map().setView([30.0444, 31.2357], 16, { animate: false }); 0`);
  await page.waitFor(`/January 2026 · 34 cm per pixel/.test(document.querySelector(".sat-note")?.textContent || "")`, 5000, "the picture's date");
  assert.deepEqual(await page.eval(`[...new Set(window.__e2e.tiles)].filter((t) => t !== "eox")`), ["esri"], "only Esri's pictures asked for there");
  // In a country that publishes its own photos: those and not Esri's as well (each tile from one source), credited
  // while it's in view.
  await page.eval(`window.__e2e.tiles = []; planner.map().setView([35.0116, 135.7681], 16, { animate: false }); 0`);
  await page.waitFor(`/Aerial photos of Japan · GSI Japan/.test(document.querySelector(".sat-note")?.textContent || "")`, 5000, "Japan's photos");
  assert.deepEqual(await page.eval(`[...new Set(window.__e2e.tiles)].filter((t) => t !== "eox")`), ["gsi"], "Japan's photos only, not Esri's underneath");
  assert.match(await page.eval(`document.querySelector("#map .leaflet-control-attribution").textContent`), /GSI Japan/);
  // Settings → Map → Satellite pictures → Newest: Esri's pictures there too, with their date, at once.
  try {
    await page.eval(`window.__e2e.tiles = []; document.querySelector("#settingsBtn").click()`);
    await page.waitFor(`!!document.querySelector('.set-tab[data-tab="map"]')`, 10000, "the settings");
    await page.eval(`document.querySelector('.set-tab[data-tab="map"]').click()`);
    await page.waitFor(`!!document.querySelector('[data-app="satPhotos"][data-v="new"]')`, 10000, "the satellite setting");
    await page.eval(`document.querySelector('[data-app="satPhotos"][data-v="new"]').click()`);
    await page.waitFor(`/January 2026 · 34 cm per pixel/.test(document.querySelector(".sat-note")?.textContent || "")`, 5000, "the newest pictures in Japan");
    assert.deepEqual(await page.eval(`[...new Set(window.__e2e.tiles)].filter((t) => t !== "eox")`), ["esri"], "Japan's photos not asked for any more");
    assert.doesNotMatch(await page.eval(`document.querySelector("#map .leaflet-control-attribution").textContent`), /GSI Japan/);
    await page.eval(`document.querySelector("#settingsDialog").close()`);
  } finally {
    await page.eval(`fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ app: { satPhotos: "sharp" } }) })`);
  }
  // Zoomed out: one worldwide picture, no line and no country's credit.
  await page.eval(`planner.map().setView([35.0116, 135.7681], 6, { animate: false }); 0`);
  await page.waitFor(`document.querySelector(".sat-note").hidden && !/GSI/.test(document.querySelector("#map .leaflet-control-attribution").textContent)`, 5000, "the line gone when zoomed out");
  await reload();
  await page.waitFor(sat, 5000, "satellite again after a reload");
  // And back to the street map.
  await page.eval(`document.querySelector(".lp-btn").click()`);
  await page.waitFor(`!!document.querySelector('.lp-panel [data-pick="flat"]')`);
  await page.eval(`document.querySelector('[data-pick="flat"]').click()`);
  await page.waitFor(`!document.querySelector("#map").classList.contains("satellite") && ![...document.querySelectorAll("#map .leaflet-tile-pane img")].some((i) => /World_Imagery/.test(i.src))`);
  assert.equal(await page.eval(`document.querySelector('[data-pick="flat"]').getAttribute("aria-pressed") + localStorage.getItem("trip-planner-map-kind")`), "trueflat");
});

test("a stay can be put on its exact spot by hand, and back on its address", async () => {
  await trip({
    stays: [{ city: "Osaka", start: "2027-04-01", nights: 2, hotel: "" }, { city: "Hakone", start: "2027-04-03", nights: 2, hotel: "Maple Stay Hakone", travel: "train" }],
    list: "", listChosen: true, autoFix: false,
  });
  await page.waitFor(`!!document.querySelector('.stay[data-i="1"] [data-act="pin"]')`);
  assert.match(await page.eval(`document.querySelector('.stay[data-i="1"] [data-act="pin"]').textContent`), /Set on the map/);
  // As if picked: the stay is there from now on (its pin, the journey, the planner).
  await page.eval(`(() => { const s = planner.state(); s.stays[1].pin = { lat: 35.2001, lng: 139.0298, label: "Maple STAY Hakone, Route 1" }; planner.applyState(s); })()`);
  await page.waitFor(`/set by hand/.test(document.querySelector('.stay[data-i="1"] .stay-where').textContent)`);
  assert.deepEqual(await page.eval(`(() => { const l = planner.stayLoc(planner.state().stays[1]); return [l.lat, l.lng, l.cc]; })()`), [35.2001, 139.0298, "jp"]);
  await page.eval(`document.querySelector('.stay[data-i="1"] [data-act="pin"]').click()`);
  await page.waitFor(`!!document.querySelector('.stay[data-i="1"] .pin-panel [data-pin-extra]')`);
  assert.match(await page.eval(`document.querySelector('.stay[data-i="1"] .pin-panel input').value`), /^Maple Stay Hakone$/);
  // (The panel sits in the stay's row, and a lookup that finishes meanwhile draws the row again without it, which
  // happens on slow machines: then it is opened again. Found and clicked in one step, so nothing comes between.)
  await page.waitFor(`(() => {
    const row = document.querySelector('.stay[data-i="1"]'), back = row?.querySelector(".pin-panel [data-pin-extra]");
    if (back) { back.click(); return true; }
    row?.querySelector('[data-act="pin"]')?.click();
    return false;
  })()`, 10000, "the way back to the address");
  await page.waitFor(`!planner.state().stays[1].pin`);
  assert.deepEqual(await page.eval(`(() => { const l = planner.stayLoc(planner.state().stays[1]); return [l.lat, l.lng]; })()`), [35.2324, 139.1069], "back to the town's spot");
});

test("setting a stop's location: the map waits for a click from the start, next to the search", async () => {
  await trip(PADUA_MILANO);
  await page.eval(`planner.applyState({ ...planner.state(), itinerary: { summary: "", totalEstimatedCost: 0, days: [day("2027-09-14", "Padua", [stop("10:00", "Somewhere in Padua")])] } })`);
  await page.waitFor(`!!document.querySelector('[data-pin="0-0"]')`);
  await page.eval(`document.querySelector('[data-pin="0-0"]').click()`);
  await page.waitFor(`!!document.querySelector(".pin-panel") && document.querySelector("#map").classList.contains("picking")`, 5000, "the panel and the map picking");
  // A click on the map: the stop goes there, the panel closes and the map stops waiting.
  await page.eval(`(() => { const m = planner.map(); m.fire("click", { latlng: { lat: 45.41, lng: 11.88 } }); })()`);
  await page.waitFor(`planner.state().itinerary.days[0].items[0].pinned === true`, 5000, "the stop pinned");
  assert.deepEqual(await page.eval(`[planner.state().itinerary.days[0].items[0].lat, !!document.querySelector(".pin-panel"), document.querySelector("#map").classList.contains("picking")]`), [45.41, false, false]);
  // Closing the panel stops the map waiting.
  await page.eval(`document.querySelector('[data-pin="0-0"]').click()`);
  await page.waitFor(`document.querySelector("#map").classList.contains("picking") && !!document.querySelector(".pin-panel [data-pin-close]")`);
  await page.eval(`document.querySelector(".pin-panel [data-pin-close]").click()`);
  assert.equal(await page.eval(`document.querySelector("#map").classList.contains("picking")`), false);
});

test("your taste: thumbs on the day as it went once switched on, why a place was liked, kept on this computer and shown in Settings", async () => {
  const taste = () => page.eval(`fetch("/api/taste").then((r) => r.json())`);
  const setApp = (app) => page.eval(`fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ app: ${JSON.stringify(app)} }) })`);
  try {
    await trip(PADUA_MILANO);
    // A plan of two days; the first is worked out from the journal ("as it went"), the second is still as planned.
    await page.eval(`(() => { const went = day("2027-09-14", "Padua", [stop("10:00", "Cappella degli Scrovegni", { lat: 45.4115, lng: 11.8795, pinned: true, kind: "sight" }), stop("13:00", "Lunch", { kind: "meal" })]);
      planner.applyState({ ...planner.state(), itinerary: { summary: "", totalEstimatedCost: 0, days: [went, day("2027-09-15", "Padua", [stop("10:00", "Palazzo della Ragione", { kind: "sight" })])] }, actual: { "2027-09-14": { ...went, from: 1 } } }); })()`);
    await page.waitFor(`document.querySelectorAll("#output .item").length === 3`, 10000, "the plan");
    // The plan has no thumbs: it isn't what happened.
    assert.equal(await page.eval(`document.querySelectorAll("#output [data-thumbs]").length`), 0);
    await page.eval(`document.querySelector('[data-actual="1"]').click()`);
    await page.waitFor(`document.querySelectorAll("#output .actual-day").length === 2`, 5000, "the days as they went");
    // Off until switched on: the thumbs are there but hidden. Only on the day that's worked out, and only for a real place (not "Lunch").
    assert.deepEqual(await page.eval(`[document.querySelectorAll("#output [data-thumbs]").length, document.querySelector("#output [data-thumbs]").hidden, !!document.querySelector("#output .as-planned [data-thumbs]")]`), [1, true, false]);
    // Settings → Plan style → Your taste → On.
    await page.eval(`document.querySelector("#settingsBtn").click()`);
    await page.waitFor(`!!document.querySelector('[data-tab="planning"]')`, 10000, "the settings");
    await page.eval(`document.querySelector('[data-tab="planning"]').click()`);
    await page.waitFor(`!!document.querySelector('[data-app="taste"][data-v="true"]')`, 10000, "the taste switch");
    await page.eval(`document.querySelector('[data-app="taste"][data-v="true"]').click()`);
    await page.waitFor(`!!document.querySelector("#tasteProfile") && document.querySelector("#output [data-thumbs]").hidden === false`, 5000, "the card and the thumbs");
    assert.match(await page.eval(`document.querySelector(".taste-row").textContent`), /None yet/);
    assert.equal(await page.eval(`document.querySelector("#tasteWrite").disabled`), true);
    // A model that isn't on this computer isn't sent the ratings; the card offers to allow that, behind a warning.
    assert.match(await page.eval(`fetch("/api/taste/write", { method: "POST", body: JSON.stringify({ model: "claude-x" }) }).then((r) => r.text())`), /only go to a model on this computer/);
    // The card has its own menu for the model that writes the profile: the planning model unless another is picked.
    assert.deepEqual(await page.eval(`[document.querySelector("#tasteModel").value, /^Same as planning/.test(document.querySelector("#tasteModel").options[0].textContent)]`), ["", true]);
    if (await page.eval(`!planner.state().model.startsWith("local|")`)) {
      assert.deepEqual(await page.eval(`[!!document.querySelector(".taste-warn"), document.querySelector('[data-taste-cloud="0"]').classList.contains("on")]`), [false, true]);
      await page.eval(`document.querySelector('[data-taste-cloud="1"]').click()`);
      await page.waitFor(`/Send your taste to other companies/.test(document.querySelector(".ask-dialog[open] h3")?.textContent || "")`, 5000, "the warning before it's allowed");
      await page.eval(`document.querySelector(".ask-dialog[open] button[type=submit]").click()`);
      await page.waitFor(`!!document.querySelector(".taste-warn") && document.querySelector('[data-taste-cloud="1"]').classList.contains("on")`, 5000, "the warning on the card");
      assert.match(await page.eval(`document.querySelector(".taste-warn").textContent`), /Risky: .* doesn't run on this computer/);
      if (process.env.E2E_SHOTS) { await page.eval(`document.querySelector(".taste-card").scrollIntoView({ block: "start" })`); await page.screenshot(`${process.env.E2E_SHOTS}/taste-warning.png`); }
      await page.eval(`document.querySelector('[data-taste-cloud="0"]').click()`);
      await page.waitFor(`!document.querySelector(".taste-warn")`, 5000, "local only again");
    }
    await page.eval(`document.querySelector("#settingsDialog").close()`);
    // Thumbs up: kept with what the stop is and where, and a box asks why.
    await page.eval(`document.querySelector('#output [data-thumb="up"]').click()`);
    await page.waitFor(`!!document.querySelector('#output .thumb.up.set') && !!document.querySelector(".thumb-why")`, 5000, "the thumb set and the why box");
    await page.eval(`document.querySelector('.thumb-why [data-why="The atmosphere"]').click()`);
    await page.waitFor(`fetch("/api/taste").then((r) => r.json()).then((t) => t.ratings[0]?.why?.[0] === "The atmosphere")`, 5000, "the reason kept");
    const { at, ...kept } = (await taste()).ratings[0];
    assert.deepEqual(kept, { name: "Cappella degli Scrovegni", like: true, why: ["The atmosphere"], kind: "sight", city: "Padua", lat: 45.4115, lng: 11.8795, group: 1 });
    assert.match(at, /^\d{4}-\d{2}-\d{2}$/);
    if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/taste-why.png`);
    // Escape puts the box away. Thumbs down instead: the rating changes; the same thumb again takes it back.
    await page.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    assert.equal(await page.eval(`!!document.querySelector(".thumb-why")`), false);
    await page.eval(`document.querySelector('#output [data-thumb="down"]').click()`);
    await page.waitFor(`!!document.querySelector('#output .thumb.down.set') && !document.querySelector('#output .thumb.up.set')`, 5000, "the other thumb");
    assert.deepEqual((await taste()).ratings.map((r) => [r.like, r.why]), [[false, undefined]]);
    // Between the two: it was alright (fine, but not to seek out again), with reasons of its own.
    await page.eval(`document.querySelector('#output [data-thumb="ok"]').click()`);
    await page.waitFor(`!!document.querySelector('#output .thumb.ok.set') && !document.querySelector('#output .thumb.down.set') && !!document.querySelector('.thumb-why [data-why="Good once, not twice"]')`, 5000, "alright, and why");
    assert.deepEqual((await taste()).ratings.map((r) => [r.like, r.ok]), [[false, true]]);
    if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/taste-alright.png`);
    await page.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))`);
    await page.eval(`document.querySelector('#output [data-thumb="down"]').click()`);
    await page.waitFor(`!!document.querySelector('#output .thumb.down.set') && !document.querySelector('#output .thumb.ok.set')`, 5000, "thumbs down again");
    await page.eval(`document.querySelector('#output [data-thumb="down"]').click()`);
    await page.waitFor(`!document.querySelector('#output .thumb.set')`, 5000, "the rating taken back");
    assert.deepEqual((await taste()).ratings, []);
    // The profile can be written by hand; it's what the planner would be told.
    await page.eval(`document.querySelector("#settingsBtn").click()`);
    await page.waitFor(`!!document.querySelector("#tasteProfile")`, 10000, "the card again");
    await page.eval(`(() => { const a = document.querySelector("#tasteProfile"); a.value = "- Likes small chapels"; a.dispatchEvent(new Event("change")); })()`);
    await page.waitFor(`fetch("/api/taste").then((r) => r.json()).then((t) => t.profile === "- Likes small chapels")`, 5000, "the profile saved");
    if (process.env.E2E_SHOTS) { await page.eval(`document.querySelector(".taste-card").scrollIntoView({ block: "start" })`); await page.screenshot(`${process.env.E2E_SHOTS}/taste-settings.png`); }
    // Other models allowed, and something to send: every plan asks first. "Without it" plans without; "Send my taste" says so in the request.
    if (await page.eval(`!planner.state().model.startsWith("local|")`)) {
      await page.eval(`document.querySelector('[data-taste-cloud="1"]').click()`);
      await page.waitFor(`!!document.querySelector(".ask-dialog[open] button[type=submit]")`, 5000, "the warning");
      await page.eval(`document.querySelector(".ask-dialog[open] button[type=submit]").click()`);
      await page.waitFor(`!!document.querySelector(".taste-warn")`, 5000, "allowed");
      await page.eval(`document.querySelector("#settingsDialog").close()`);
      for (const [button, sent] of [["[data-no]", undefined], ["button[type=submit]", true]]) {
        const before = await page.eval(`window.__e2e.requests.length`);
        await page.eval(`document.querySelector("#generate").click()`);
        await page.waitFor(`/Send your taste to/.test(document.querySelector(".ask-dialog[open] h3")?.textContent || "")`, 5000, "the question before the plan");
        if (process.env.E2E_SHOTS && sent) await page.screenshot(`${process.env.E2E_SHOTS}/taste-ask.png`);
        await page.eval(`document.querySelector(".ask-dialog[open] ${button}").click()`);
        await page.waitFor(`window.__e2e.requests.length > ${before}`, 5000, "the plan asked for");
        assert.equal(await page.eval(`window.__e2e.requests.at(-1).tasteOk`), sent);
        await page.waitFor(`!document.querySelector("#generate").disabled`, 10000, "the plan made");
      }
    }
    await page.eval(`document.querySelector("#settingsDialog").close()`);
  } finally {
    await page.eval(`document.querySelector('[data-actual="0"]')?.click()`);
    await page.eval(`fetch("/api/taste/forget", { method: "POST", body: "{}" })`);
    await setApp({ taste: false, tasteCloud: false, tasteModel: "" });
    await page.eval(`document.querySelectorAll("dialog[open]").forEach((d) => d.close())`);
  }
});

test("a day split by name: in time order, a meet-up as one card, whoever is away noted", async () => {
  await trip({ ...PADUA_MILANO, travelers: 4 });
  await page.eval(`planner.applyState({ ...planner.state(), people: ["Me", "Anna", "Ben", "Cara"], itinerary: { summary: "", totalEstimatedCost: 0, days: [day("2027-09-14", "Padua", [
    stop("09:00", "Rest at the hotel", { who: ["Ben"], lat: 45.4, lng: 11.87, pinned: true }), stop("09:00", "Side quest", { who: ["Cara"], lat: 45.42, lng: 11.9, pinned: true }), stop("12:00", "Cappella degli Scrovegni", { who: ["Me", "Anna"], lat: 45.4115, lng: 11.8795, pinned: true }),
    stop("18:00", "Back to the hotel", { who: ["Me"], lat: 45.4, lng: 11.87, pinned: true }), stop("17:00", "Caffè Pedrocchi", { who: ["Me", "Anna", "Ben"], lat: 45.4077, lng: 11.8766, pinned: true }),
    stop("19:00", "Palazzo della Ragione", { who: ["Anna", "Ben"], lat: 45.4072, lng: 11.875, pinned: true })])] } })`);
  await page.waitFor(`document.querySelectorAll("#output .split").length === 3`);
  // In time order, though "Back to the hotel" came before the cafe.
  assert.deepEqual(await page.eval(`planner.state().itinerary.days[0].items.map((x) => x.time)`), ["09:00", "09:00", "12:00", "17:00", "18:00", "19:00"]);
  assert.deepEqual(await page.eval(`[...document.querySelectorAll("#output .split")].map((s) => [...s.querySelectorAll(":scope > .tracks > .track")].map((t) => t.dataset.g))`),
    [["Ben", "Cara", "Me + Anna"], ["Me + Anna + Ben"], ["Me", "Anna + Ben"]]);
  assert.match(await page.eval(`document.querySelectorAll("#output .meanwhile")[0].textContent`), /Cara: Side quest/);
  // Each person's way on the map: the cafe is reached by the two from the chapel and by Ben from the hotel.
  const legs = await page.eval(`planner.dayLegs(planner.state().itinerary.days[0], planner.byTitleMap()).map((l) => [l.fromXi, l.xi, l.group])`);
  assert.ok(legs.some((l) => l[0] === 2 && l[1] === 3 && l[2] === "Me + Anna"), JSON.stringify(legs));
  assert.ok(legs.some((l) => l[0] === 3 && l[1] === 4 && l[2] === "Me"), JSON.stringify(legs));
  // The names are in the sidebar.
  assert.equal(await page.eval(`document.querySelector("#people").value`), "Me, Anna, Ben, Cara");
});

test("a split day's groups sit side by side with room, and become tabs without; a shared trip keeps each stop's edit button", async () => {
  await trip({ ...PADUA_MILANO, travelers: 4 });
  const A = `{ group: "Group A", people: 1 }`, B = `{ group: "Group B", people: 3 }`;
  await page.eval(`planner.applyState({ ...planner.state(), sync: { id: "t1", owner: "x", mode: "edit" }, itinerary: { summary: "", totalEstimatedCost: 0, days: [day("2027-09-14", "Padua", [
    stop("09:00", "Caffè Pedrocchi"), stop("10:00", "Rest at the hotel", ${A}),
    stop("10:00", "Cappella degli Scrovegni", ${B}), stop("12:00", "Palazzo della Ragione", ${B}), stop("14:00", "Basilica di Sant'Antonio", ${B}),
    stop("19:00", "Dinner together")])] } })`);
  await page.waitFor(`!!document.querySelector(".split")`);
  try {
    // Wide: side by side, the hotel group slim.
    await page.setViewport(2400, 950);
    await page.waitFor(`!document.querySelector(".split").classList.contains("tabbed")`, 5000, "side by side");
    assert.ok(await page.eval(`document.querySelector('.track[data-g="Group A"]').classList.contains("slim")`));
    // Narrow: tabs, the busiest group open; another tab opens that one.
    await page.setViewport(390, 844);
    await page.waitFor(`document.querySelector(".split").classList.contains("tabbed")`, 5000, "tabs");
    assert.equal(await page.eval(`document.querySelector(".split > .tracks > .track.on").dataset.g`), "Group B");
    await page.eval(`document.querySelector('[data-split-tab="Group A"]').click()`);
    assert.equal(await page.eval(`[...document.querySelectorAll(".split > .tracks > .track")].filter((t) => getComputedStyle(t).display !== "none").map((t) => t.dataset.g).join()`), "Group A");
    // Still open after a redraw.
    await page.eval(`planner.renderItinerary()`);
    await page.waitFor(`document.querySelector(".split > .tracks > .track.on")?.dataset.g === "Group A"`, 5000, "the tab kept");
    // (The who-changed-it marks don't empty the edit buttons.)
    assert.ok(await page.eval(`!!document.querySelector('[data-stop-edit="0-0"] svg')`));
  } finally { await page.setViewport(1500, 950); }
});

test("a stop's edit window changes everything about it at once; Cancel changes nothing", async () => {
  await trip({ ...PADUA_MILANO, travelers: 2 });
  await page.eval(`planner.applyState({ ...planner.state(), itinerary: { summary: "", totalEstimatedCost: 0, days: [day("2027-09-14", "Padua", [
    stop("09:00", "Caffè Pedrocchi", { kind: "meal", cost: 12, lat: 45.4077, lng: 11.8766, pinned: true }), stop("10:30", "Cappella degli Scrovegni", { kind: "sight", cost: 30, transport: "Walk 10 min", lat: 45.4115, lng: 11.8795, pinned: true })])] } })`);
  await page.waitFor(`!!document.querySelector('[data-stop-edit="0-1"]')`);
  await page.eval(`document.querySelector('[data-stop-edit="0-1"]').click()`);
  await page.waitFor(`!!document.querySelector("dialog.stop-edit[open]")`);
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/stop-edit.png`, "dialog.stop-edit");
  // Cancel: nothing changes.
  await page.eval(`(() => { const d = document.querySelector("dialog.stop-edit"); d.querySelector('[data-f="place"]').value = "Changed"; d.querySelector("[data-se-cancel]").click(); })()`);
  await page.waitFor(`!document.querySelector("dialog.stop-edit")`);
  assert.equal(await page.eval(`planner.state().itinerary.days[0].items[1].place`), "Cappella degli Scrovegni");
  // The route button opens it too, at how they get here; set by hand to a train, with everything else changed.
  await page.eval(`document.querySelector('[data-leg-edit="0-1"]').click()`);
  await page.waitFor(`!!document.querySelector("dialog.stop-edit[open] .lp-how")`);
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/stop-edit-leg.png`, "dialog.stop-edit .se-section");
  await page.eval(`(() => { const d = document.querySelector("dialog.stop-edit"), f = (k, v) => { const e = d.querySelector('[data-f="' + k + '"]'); e.value = v; };
    f("time", "11:15"); f("place", "Scrovegni Chapel"); f("description", "Giotto's frescoes."); f("cost", "34"); f("costPer", "person");
    f("booking", "essential"); f("bookAhead", "1 week before"); f("transport", "Tram to Eremitani"); f("group", "Group A"); f("people", "1");
    const hand = d.querySelector('.lp-how input[value="hand"]'); hand.checked = true; hand.dispatchEvent(new Event("change")); })()`);
  await page.waitFor(`!document.querySelector("dialog.stop-edit .lp-hand").hidden`);
  await page.eval(`(() => { const s = document.querySelector('dialog.stop-edit [data-mode="0"]'); s.value = "transit"; s.dispatchEvent(new Event("change")); document.querySelector("dialog.stop-edit [data-se-save]").click(); })()`);
  await page.waitFor(`!document.querySelector("dialog.stop-edit")`);
  const x = await page.eval(`planner.state().itinerary.days[0].items[1]`);
  assert.deepEqual([x.time, x.place, x.description, x.cost, x.costPer, x.booking, x.bookAhead, x.transport, x.group, x.people, x.leg.modes],
    ["11:15", "Scrovegni Chapel", "Giotto's frescoes.", 34, "person", "essential", "1 week before", "Tram to Eremitani", "Group A", 1, ["transit"]]);
  assert.equal(await page.eval(`planner.state().itinerary.days[0].estimatedCost`), 46, "the day's cost follows");
  // Back to automatic: the hand-set way goes.
  await page.eval(`document.querySelector('[data-stop-edit="0-1"]').click()`);
  await page.waitFor(`!!document.querySelector("dialog.stop-edit[open]")`);
  await page.eval(`(() => { const a = document.querySelector('dialog.stop-edit .lp-how input[value="auto"]'); a.checked = true; a.dispatchEvent(new Event("change")); document.querySelector("dialog.stop-edit [data-se-save]").click(); })()`);
  await page.waitFor(`!document.querySelector("dialog.stop-edit")`);
  assert.equal(await page.eval(`planner.state().itinerary.days[0].items[1].leg`), undefined);
});

test("links in the app's own window go to the default browser", async () => {
  await reload(`sessionStorage.setItem("trip-planner-app-window", "1")`);
  await trip(PADUA_MILANO);
  await page.eval(`planner.applyState({ ...planner.state(), itinerary: { summary: "", totalEstimatedCost: 0, days: [day("2027-09-14", "Padua", [stop("15:00", "Cappella degli Scrovegni")])] } })`);
  // (A stop that isn't on the map: its name is the link into the maps app.)
  await page.eval(`document.querySelector(".item .name a").click()`);
  await page.waitFor(`window.__e2e.open.length === 1`);
  assert.match(await page.eval(`window.__e2e.open[0]`), /^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=Cappella/);
});

test("book ahead links hotels and transport; the packing list fits the countries (each in its window from the toolbar)", async () => {
  await trip({
    stays: [{ city: "Osaka", start: "2027-04-01", nights: 3, hotel: "around the Garden Court Hotel" }, { city: "Kyoto", start: "2027-04-04", nights: 2, hotel: "", travel: "train" }],
    list: "", listChosen: true, travelers: 2, autoFix: false,
  });
  await page.eval(`planner.applyState({ ...planner.state(), itinerary: { summary: "", totalEstimatedCost: 0, days: [
    day("2027-04-01", "Osaka", [stop("15:00", "Osaka Castle")]), day("2027-04-02", "Osaka", [stop("10:00", "Onsen Spa World")]) ] } })`);
  await page.waitFor(`!!document.querySelector('[data-section="ahead"]')`);
  await page.eval(`document.querySelector('[data-section="ahead"]').click()`);
  await page.waitFor(`document.querySelector("#sectionDialog").open && !!document.querySelector('#sectionBody .book-ahead')`);
  const links = await page.eval(`[...document.querySelectorAll('#sectionBody .book-ahead li.trip a')].map((a) => a.href)`);
  assert.equal(links.length, 3, "two hotels and one transfer");
  const hotel = new URL(links[0]);
  assert.equal(hotel.hostname, "www.booking.com");
  assert.equal(hotel.searchParams.get("ss"), "Garden Court Hotel, Osaka");
  assert.equal(hotel.searchParams.get("checkin"), "2027-04-01");
  assert.equal(hotel.searchParams.get("checkout"), "2027-04-04");
  assert.equal(hotel.searchParams.get("group_adults"), "2");
  assert.equal(hotel.searchParams.get("dest_type"), "latlong", "Booking needs a position; text alone finds nothing");
  assert.equal(Number(hotel.searchParams.get("latitude")).toFixed(2), "34.69");
  assert.ok(links.includes("https://www.rome2rio.com/map/Osaka/Kyoto"));
  await page.eval(`document.querySelector("#sectionDialog").close(); document.querySelector('[data-section="packing"]').click()`);
  const packing = await page.eval(`document.querySelector('#sectionBody .packing').textContent`);
  await page.eval(`document.querySelector("#sectionDialog").close()`);
  assert.match(packing, /Cash in yen/);
  assert.match(packing, /Japan A\/B/);
  assert.match(packing, /Swimwear/, "the spa in the plan");
});

test("the theme is chosen in Settings (light, dark, system), and the header only has the settings button", async () => {
  assert.equal(await page.eval(`!!document.querySelector("#themeBtn") || !!document.querySelector("header .window-mode")`), false, "no theme button or window switch in the header");
  await page.eval(`document.querySelector("#settingsBtn").click()`);
  await page.waitFor(`!!document.querySelector('[data-theme-choice="light"]')`);
  const pick = async (c) => { await page.eval(`document.querySelector('[data-theme-choice="${c}"]').click()`); return page.eval(`(localStorage.getItem("trip-planner-theme") || "system") + ":" + document.documentElement.dataset.theme`); };
  assert.equal(await pick("light"), "light:light");
  assert.equal(await pick("dark"), "dark:dark");
  assert.match(await pick("system"), /^system:(light|dark)$/);
  await page.eval(`document.querySelector("#settingsDialog").close()`);
});

test("Settings → Planning saves the options, and fix rounds take effect in the page", async () => {
  await page.eval(`document.querySelector("#settingsBtn").click()`);
  await page.waitFor(`!!document.querySelector('[data-tab="planning"]')`);
  await page.eval(`document.querySelector('[data-tab="planning"]').click()`);
  await page.waitFor(`!!document.querySelector('[data-tune="detail"]')`, 10000, "planning tab");
  await page.eval(`document.querySelector('[data-tune="detail"][data-v="brief"]').click()`);
  await page.waitFor(`document.querySelector('[data-tune="detail"][data-v="brief"]').classList.contains("on")`);
  await page.eval(`document.querySelector('[data-tune="fixRounds"][data-v="2"]').click()`);
  await page.waitFor(`document.querySelector('[data-tune="fixRounds"][data-v="2"]').classList.contains("on")`);
  // The standard planner (the whole trip in one request) is the default; the checked one can be chosen.
  assert.ok(await page.eval(`document.querySelector('[data-tune="planner"][data-v="legacy"]').classList.contains("on")`), "standard by default");
  await page.eval(`document.querySelector('[data-tune="planner"][data-v="checked"]').click()`);
  await page.waitFor(`document.querySelector('[data-tune="planner"][data-v="checked"]').classList.contains("on")`);
  await page.eval(`(() => { const l = document.querySelector("#tuneLang"); l.value = "Deutsch"; l.dispatchEvent(new Event("change")); })()`);
  await page.sleep(400);
  const s = await page.eval(`fetch("/api/settings").then((r) => r.json())`);
  assert.deepEqual([s.tune.detail, s.tune.fixRounds, s.tune.language, s.tune.planner], ["brief", 2, "Deutsch", "checked"]);
  // Back to the defaults for the other tests.
  await page.eval(`fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tune: { detail: "normal", fixRounds: 1, language: "", planner: "legacy" } }) })`);
  await page.eval(`document.querySelector("#settingsDialog").close()`);
});

test("'doesn't match your stays' only when the stays changed since the plan (not for 'Padua, Italy' vs 'Padua')", async () => {
  await trip({ stays: [{ city: "Padua, Italy", start: "2027-09-14", nights: 2, hotel: "" }], list: "", listChosen: true, autoFix: false });
  await page.eval(`window.__e2e.answer = () => ({ summary: "Plan", totalEstimatedCost: 0, days: [day("2027-09-14", "Padua", [stop("10:00", "Basilica")]),
    day("2027-09-15", "Padua", [stop("10:00", "Orto Botanico")]), day("2027-09-16", "Padua", [stop("10:00", "Caffe Pedrocchi")])] })`);
  await page.eval(`document.querySelector("#generate").click()`);
  await page.waitFor(`!!document.querySelector("#output .day")`, 20000, "the plan");
  assert.equal(await page.eval(`!!document.querySelector("#output .stale")`), false, "no warning for the stays it was made for");
  await page.eval(`(() => { const n = document.querySelector('.stay [data-k="nights"]'); n.value = "3"; n.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  assert.ok(await page.eval(`!!document.querySelector("#output .stale")`), "the warning once the stays change");
});

test("settings open with their tabs: general, local models, phone", async () => {
  await page.eval(`document.querySelector("#settingsBtn").click()`);
  await page.waitFor(`document.querySelector("#settingsDialog").open && /Theme/.test(document.querySelector("#setMain").textContent)`, 10000, "general tab");
  await page.eval(`document.querySelector('[data-theme-choice="dark"]').click()`);
  assert.equal(await page.eval(`document.documentElement.dataset.theme`), "dark");
  await page.eval(`document.querySelector('[data-tab="phone"]').click()`);
  assert.match(await page.eval(`document.querySelector("#setMain").textContent`), /Phone access is off/);
  await page.eval(`document.querySelector('[data-tab="models"]').click()`);
  // Local models is a list (Ollama, Strata, how they plan); a row opens its own page, with the way back above it.
  await page.waitFor(`document.querySelectorAll("#setMain [data-local]").length === 3`, 20000, "local models: a row each");
  await page.eval(`document.querySelector('[data-local="ollama"]').click()`);
  await page.waitFor(`/Ollama/.test(document.querySelector("#setMain .status")?.textContent || "")`, 20000, "Ollama's page");
  await page.eval(`document.querySelector("#setMain .ai-back").click()`);
  await page.eval(`document.querySelector('[data-local="strata"]').click()`);
  await page.waitFor(`/Strata/.test(document.querySelector("#setMain .status")?.textContent || "")`, 20000, "Strata's page");
  await page.eval(`document.querySelector("#setMain .ai-back").click()`);
  await page.eval(`document.querySelector('[data-local="plan"]').click()`);
  await page.waitFor(`!!document.querySelector("#setMain #setCtx")`, 20000, "how local models plan, with the context size");
  await page.eval(`document.querySelector('[data-theme-choice="system"]')?.click(); localStorage.removeItem("trip-planner-theme")`);
});

test("settings group their tabs; AI models opens a page per provider; Gemini's has the key, guide and free-tier notes", async () => {
  await page.eval(`document.querySelector("#settingsBtn").click()`);
  await page.waitFor(`document.querySelectorAll("#setNav .set-group-name").length === 4`, 10000, "the tab groups");
  assert.deepEqual(await page.eval(`[...document.querySelectorAll("#setNav .set-group-name")].map((e) => e.textContent)`), ["App", "Planning", "Your files", "About"]);
  await page.eval(`document.querySelector('[data-tab="ai"]').click()`);
  await page.waitFor(`document.querySelectorAll("#setMain .ai-row").length === 5`, 20000, "a row per provider");
  await page.eval(`document.querySelector('.ai-row[data-provider="gemini"]').click()`);
  await page.waitFor(`!!document.querySelector('#aiPage [data-kf="gemini"]')`, 20000, "Gemini's page");
  // No key yet: the step-by-step guide is open, and what to know about a free key is shown.
  assert.ok(await page.eval(`document.querySelector("#gmGuide").open`), "the guide is open without a key");
  assert.match(await page.eval(`document.querySelector(".gm-warn").textContent`), /Model access and rate limits.*Data privacy/s);
  await page.eval(`document.querySelector(".ai-back").click()`);
  await page.waitFor(`document.querySelectorAll("#setMain .ai-row").length === 5`, 5000, "back to the list");
  await page.eval(`document.querySelector('[data-tab="search"]').click()`);
  assert.equal(await page.eval(`document.querySelectorAll("#setMain [data-kf]").length`), 2, "Brave and Geoapify");
  await page.eval(`document.querySelector('[data-tab="photos"]').click()`);
  assert.equal(await page.eval(`document.querySelectorAll("#setMain [data-kf]").length`), 1, "the Google API key");
  await page.eval(`document.querySelector('[data-tab="accounts"]').click()`);
  await page.waitFor(`document.querySelectorAll("#setMain [data-account]").length === 3`, 10000, "Google, Gmail and Dropbox");
  // Connect opens the steps, one at a time.
  await page.eval(`document.querySelector('[data-account="google"] [data-connect]').click()`);
  await page.waitFor(`!!document.querySelector('.wz-dialog [data-mode="guided"]')`, 10000, "the two ways through");
  await page.eval(`document.querySelector('.wz-dialog [data-mode="guided"]').click()`);
  await page.waitFor(`/step 1 of/.test(document.querySelector(".wz-dialog .wz-for")?.textContent || "")`, 5000, "the first step");
  await page.eval(`document.querySelector(".wz-dialog [data-next]").click()`);
  await page.waitFor(`/step 2 of/.test(document.querySelector(".wz-dialog .wz-for").textContent)`, 5000, "the next step");
  await page.eval(`document.querySelector(".wz-dialog").close(); localStorage.removeItem("trip-planner-connect-drive"); localStorage.removeItem("trip-planner-connect-mode")`);
  // The search finds Gemini on its tab.
  await page.eval(`(() => { const i = document.querySelector("#setFind"); i.value = "gemini"; i.dispatchEvent(new Event("input")); })()`);
  assert.match(await page.eval(`document.querySelector("#setMain .set-hit")?.textContent || ""`), /AI models.*Google Gemini/s);
  await page.eval(`(() => { const i = document.querySelector("#setFind"); i.value = ""; i.dispatchEvent(new Event("input")); })()`);
  await page.eval(`document.querySelector("#settingsDialog").close()`);
});

test("the trip chat answers from the trip, keeps the conversation, and reads the ideas notes", async () => {
  await trip({ ...PADUA_MILANO, itinerary: { summary: "Plan", totalEstimatedCost: 0, days: [
    { date: "2027-09-14", city: "Padua", title: "Padua", estimatedCost: 0, items: [{ time: "15:00", place: "Cappella degli Scrovegni", description: "Giotto frescoes" }] },
    { date: "2027-09-15", city: "Padua", title: "Padua", estimatedCost: 0, items: [{ time: "10:00", place: "Basilica", description: "" }] }] } });
  await page.eval(`(() => { const t = document.querySelector("#ideas"); t.value = "Maybe a boat on the Brenta?"; t.dispatchEvent(new Event("input")); })()`);
  await page.eval(`document.querySelector("#chatBtn").click()`);
  assert.ok(await page.eval(`!document.querySelector("#chatPanel").hidden && document.body.classList.contains("chat-open")`));
  await page.eval(`document.querySelector("#cpLog [data-q]").click()`);
  await page.waitFor(`document.querySelectorAll("#cpLog .rc-msg.ai:not(.pending)").length === 1`, 10000, "the answer");
  const asked = await page.eval(`window.__e2e.companionAsked`);
  assert.match(asked.context, /Day 1 .*Padua/);
  assert.match(asked.context, /Cappella degli Scrovegni: Giotto frescoes/);
  assert.match(asked.context, /boat on the Brenta/);
  assert.match(await page.eval(`document.querySelector("#cpLog .rc-msg.ai").innerHTML`), /<b>day 2<\/b>/);
  // A follow-up carries the conversation.
  await page.eval(`(() => { const q = document.querySelector("#cpQ"); q.value = "And day 3?"; q.dispatchEvent(new Event("input")); document.querySelector("#cpSend").click(); })()`);
  await page.waitFor(`document.querySelectorAll("#cpLog .rc-msg.ai:not(.pending)").length === 2`, 10000, "the second answer");
  assert.equal((await page.eval(`window.__e2e.companionAsked.history`)).length, 2);
  assert.equal(await page.eval(`planner.state().chat.length`), 4);
  assert.equal(await page.eval(`planner.state().ideas`), "Maybe a boat on the Brenta?");
});

test("asking the chat for a change offers it; Apply changes only that day, Undo puts the plan back", async () => {
  const plan = { summary: "Plan", totalEstimatedCost: 0, days: [
    { date: "2027-09-14", city: "Padua", title: "Padua", estimatedCost: 0, items: [{ time: "10:00", place: "Basilica", description: "" }] },
    { date: "2027-09-15", city: "Padua", title: "Padua", estimatedCost: 0, items: [{ time: "10:00", place: "Orto Botanico", description: "" }] }] };
  await trip({ ...PADUA_MILANO, itinerary: plan });
  await page.eval(`window.__e2e.companion = { answer: "I'll swap the botanical garden for a market morning.", change: { days: [2], request: "Day 2: replace Orto Botanico with a morning at the market" } };
    window.__e2e.answer = (b) => ({ summary: "Day", totalEstimatedCost: 0, days: [day("2027-09-15", "Padua", [stop("09:00", "Mercato")])] })`);
  // "Ask for changes" under the plan opens the chat.
  await page.eval(`document.querySelector("#refineBtn").click()`);
  assert.equal(await page.eval(`document.activeElement.id`), "cpQ");
  await page.eval(`(() => { const q = document.querySelector("#cpQ"); q.value = "Less garden, more food on day 2"; q.dispatchEvent(new Event("input")); document.querySelector("#cpSend").click(); })()`);
  await page.waitFor(`!!document.querySelector("#cpLog [data-apply]")`, 10000, "the offered change");
  assert.equal(await page.eval(`window.__e2e.companionAsked.days`), 2);
  assert.match(await page.eval(`document.querySelector(".cp-change").textContent`), /Changes day 2 only/);
  await page.eval(`document.querySelector("#cpLog [data-apply]").click()`);
  await page.waitFor(`!!document.querySelector("#cpLog [data-undo]")`, 15000, "the change applied");
  const sent = await page.eval(`window.__e2e.requests.at(-1)`);
  assert.deepEqual(sent.edit.days, [1], "only day 2 is sent to be changed");
  assert.match(sent.edit.request, /morning at the market/);
  assert.equal(sent.research, false);
  assert.equal(await page.eval(`planner.state().itinerary.days[1].items[0].place`), "Mercato");
  assert.equal(await page.eval(`planner.state().itinerary.days[0].items[0].place`), "Basilica", "the other day stays");
  await page.eval(`document.querySelector("#cpLog [data-undo]").click()`);
  assert.equal(await page.eval(`planner.state().itinerary.days[1].items[0].place`), "Orto Botanico");
  assert.match(await page.eval(`document.querySelector(".cp-change").textContent`), /Undone/);
  await page.eval(`document.querySelector("#cpClose").click(); window.__e2e.companion = null`);
});

test("place lists: ticked ones show on the map; suggested ones go to the planner, from the others only the stars", async () => {
  await page.eval(`window.__e2e.lists = {
    "Italy": [{ title: "Basilica di Sant'Antonio", lat: 45.401, lng: 11.881 }, { title: "Caffe Pedrocchi", lat: 45.4078, lng: 11.8775 }],
    "Food": [{ title: "Caffe Pedrocchi", lat: 45.4078, lng: 11.8775 }, { title: "Mercato sotto il Salone", lat: 45.407, lng: 11.875 }],
  }`);
  await trip({ stays: [{ city: "Padua", start: "2027-09-14", nights: 2, hotel: "" }], lists: ["Italy"], listChosen: true, autoFix: false });
  await page.waitFor(`document.querySelectorAll("#listPicker .list-row").length === 2`, 5000, "the lists");
  await page.waitFor(`document.querySelectorAll("#chips .place-row").length === 2`, 5000, "one list's places");
  // (The map moved by hand, close up: a list switched on leaves it there.)
  await page.sleep(900);
  await page.eval(`document.querySelector("#map").dispatchEvent(new Event("pointerdown")); planner.map().setView([45.405, 11.878], 16, { animate: false }); 0`);
  await page.eval(`(() => { const b = document.querySelector('[data-list="Food"]'); b.checked = true; b.dispatchEvent(new Event("change")); })()`);
  await page.waitFor(`document.querySelectorAll("#chips .place-row").length === 3`, 5000, "both lists' places (Caffe Pedrocchi once)");
  await page.sleep(900);
  assert.deepEqual(await page.eval(`[planner.map().getZoom(), +planner.map().getCenter().lat.toFixed(3)]`), [16, 45.405], "the map where it was");
  assert.deepEqual(await page.eval(`planner.state().lists`), ["Italy", "Food"]);
  assert.equal(await page.eval(`document.querySelector("#listMeta").textContent`), "2 lists on the map · 2 suggested to the planner");
  await page.eval(`window.__e2e.answer = () => ({ summary: "Plan", totalEstimatedCost: 0, days: [day("2027-09-14", "Padua", [stop("10:00", "Basilica")])] })`);
  await page.eval(`document.querySelector("#generate").click()`);
  await page.waitFor(`window.__e2e.requests.length === 1`, 10000, "the request");
  assert.deepEqual(await page.eval(`window.__e2e.requests[0].lists`), ["Italy", "Food"]);
  // Suggestions off: the list's places still show on the map, but only the starred ones go to the planner.
  await page.waitFor(`!document.querySelector("#generate").disabled`, 10000, "generation done");
  await page.eval(`document.querySelector("#openPlaces").click()`);
  assert.ok(await page.eval(`document.querySelector("#placesDialog").open`), "Manage places opens the Places dialog");
  await page.eval(`document.querySelector('[data-suggest="Food"]').click()`);
  await page.waitFor(`document.querySelector('[data-suggest="Food"]').getAttribute("aria-pressed") === "false"`, 5000, "suggestions off for the list");
  assert.equal(await page.eval(`document.querySelectorAll("#chips .place-row").length`), 3, "its places still show");
  await page.eval(`document.querySelector('#chips .place-row[data-t="Mercato sotto il Salone"] [data-star]').click()`);
  assert.equal(await page.eval(`planner.state().marks["Mercato sotto il Salone"]`), "must");
  await page.eval(`document.querySelector("#placesDialog").close(); document.querySelector("#generate").click()`);
  await page.waitFor(`window.__e2e.requests.length === 2`, 10000, "the second request");
  const req = await page.eval(`window.__e2e.requests[1]`);
  assert.deepEqual(req.lists, ["Italy"]);
  assert.deepEqual(req.extraPlaces.map((p) => p.title), ["Mercato sotto il Salone"], "only the starred place of the list without suggestions");
  assert.match(await page.eval(`document.querySelector("#placesSummary").textContent`), /2 lists on the map \(1 suggested[\s\S]*Mercato sotto il Salone/);
  await page.eval(`document.querySelector("#placesDialog").close()`);
  await page.eval(`window.__e2e.lists = null`);
});

test("a place clicked in a list (the Places table, the must-sees) opens its place panel on the map", async () => {
  await trip({ stays: [{ city: "Padua", start: "2027-09-14", nights: 2, hotel: "" }], list: "", listChosen: true, autoFix: false,
    customPlaces: [{ title: "Caffe Pedrocchi", lat: 45.4078, lng: 11.8775, custom: true }, { title: "Orto Botanico", lat: 45.3995, lng: 11.8805, custom: true }],
    marks: { "Orto Botanico": "must" } });
  await page.eval(`document.querySelector("#openPlaces").click()`);
  await page.waitFor(`!!document.querySelector('#chips [data-go="Caffe Pedrocchi"]')`, 5000, "the place's row");
  await page.eval(`document.querySelector('#chips [data-go="Caffe Pedrocchi"]').click()`);
  await page.waitFor(`document.querySelector("#mapSearch .plc [data-title]")?.textContent === "Caffe Pedrocchi"`, 5000, "the place panel from the table");
  assert.ok(!(await page.eval(`document.querySelector("#placesDialog").open`)), "the Places dialog closes out of the way");
  await page.eval(`document.querySelector('#placesSummary [data-go="Orto Botanico"]').click()`);
  await page.waitFor(`document.querySelector("#mapSearch .plc [data-title]")?.textContent === "Orto Botanico"`, 5000, "the place panel from the must-sees");
});

test("a saved place's dot on the map opens its place panel: star, skip, rename and remove there, kept through redraws", async () => {
  await trip({ stays: [{ city: "Padua", start: "2027-09-14", nights: 2, hotel: "" }], list: "", listChosen: true, autoFix: false,
    customPlaces: [{ title: "Caffe Pedrocchi", lat: 45.4078, lng: 11.8775, custom: true }] });
  await page.waitFor(`!!document.querySelector(".leaflet-overlay-pane path.leaflet-interactive")`, 5000, "the place's dot");
  await page.eval(`document.querySelector(".leaflet-overlay-pane path.leaflet-interactive").dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 1, clientY: 1 }))`);
  await page.waitFor(`document.querySelector("#mapSearch .plc [data-title]")?.textContent === "Caffe Pedrocchi"`, 5000, "the place panel");
  assert.equal(await page.eval(`document.querySelectorAll(".leaflet-popup").length`), 0, "no popup any more");
  assert.match(await page.eval(`document.querySelector(".plc [data-saved]").textContent`), /Picked on the map/);
  assert.ok(await page.eval(`document.querySelector(".plc [data-to-add]").hidden`), "no plan yet: not offered for adding a second time");
  await page.eval(`planner.drawMap(); planner.drawMap()`);
  assert.equal(await page.eval(`document.querySelector("#mapSearch .plc [data-title]")?.textContent`), "Caffe Pedrocchi", "still open after redraws");
  await page.eval(`document.querySelector(".plc [data-saved-must]").click()`);
  assert.equal(await page.eval(`planner.state().marks["Caffe Pedrocchi"]`), "must");
  assert.equal(await page.eval(`document.querySelector(".plc [data-saved-must]").getAttribute("aria-pressed")`), "true");
  await page.eval(`document.querySelector(".plc [data-saved] [data-skip]").click()`);
  assert.equal(await page.eval(`planner.state().marks["Caffe Pedrocchi"]`), "skip");
  await page.eval(`document.querySelector(".plc [data-saved] [data-remove]").click()`);
  assert.deepEqual(await page.eval(`planner.state().customPlaces`), [], "removed");
  assert.ok(!(await page.eval(`!!document.querySelector("#mapSearch .plc")`)), "and the panel closed");
});

test("the chat can move a stop to where it really is (its address looked up), and Undo puts it back", async () => {
  const plan = { summary: "Plan", totalEstimatedCost: 0, days: [
    { date: "2027-09-14", city: "Padua", title: "Padua", estimatedCost: 0, items: [{ time: "10:00", place: "Basilica", description: "", lat: 45.40, lng: 11.88 }] }] };
  await trip({ stays: [{ city: "Padua", start: "2027-09-14", nights: 1, hotel: "" }], list: "", listChosen: true, autoFix: false, itinerary: plan });
  // (The server looked the address up: the page gets the spot with the change.)
  await page.eval(`window.__e2e.companion = { answer: "Moved it to the address you gave.", change: { days: [], request: "", stops: [{ op: "where", day: 1, place: "Basilica", where: "Piazza del Santo, Padova", lat: 45.4013, lng: 11.8809 }] } }`);
  await page.eval(`document.querySelector("#chatBtn").click(); (() => { const q = document.querySelector("#cpQ"); q.value = "the basilica is at Piazza del Santo"; q.dispatchEvent(new Event("input")); document.querySelector("#cpSend").click(); })()`);
  await page.waitFor(`!!document.querySelector("#cpLog [data-apply]")`, 10000, "the offered change");
  assert.match(await page.eval(`document.querySelector(".cp-change").textContent`), /Basilica is at Piazza del Santo/);
  await page.eval(`document.querySelector("#cpLog [data-apply]").click()`);
  await page.waitFor(`!!document.querySelector("#cpLog [data-undo]")`, 10000, "applied");
  const x = await page.eval(`planner.state().itinerary.days[0].items[0]`);
  assert.deepEqual([x.lat, x.lng, x.pinned, x.time], [45.4013, 11.8809, true, "10:00"], "moved, trusted, nothing else changed");
  assert.equal(await page.eval(`window.__e2e.requests.length`), 0, "no new plan asked for");
  await page.eval(`document.querySelector("#cpLog [data-undo]").click()`);
  assert.deepEqual(await page.eval(`(({ lat, lng }) => [lat, lng])(planner.state().itinerary.days[0].items[0])`), [45.40, 11.88], "Undo puts it back");
  await page.eval(`document.querySelector("#cpClose").click(); window.__e2e.companion = null`);
});

test("a setup change from the chat (travelers, budget) shows in the sidebar's fields at once, and Undo puts them back", async () => {
  await trip({ stays: [{ city: "Padua", start: "2027-09-14", nights: 1, hotel: "" }], list: "", listChosen: true, autoFix: false, travelers: 1, dailyBudget: 100 });
  await page.eval(`window.__e2e.companion = { answer: "Two of you on 80.", change: { days: [], request: "", edits: [{ op: "set", field: "travelers", value: 2 }, { op: "set", field: "dailyBudget", value: 80 }] } }`);
  await page.eval(`document.querySelector("#chatBtn").click(); (() => { const q = document.querySelector("#cpQ"); q.value = "we are two, 80 a day"; q.dispatchEvent(new Event("input")); document.querySelector("#cpSend").click(); })()`);
  await page.waitFor(`!!document.querySelector("#cpLog [data-apply]")`, 10000, "the offered change");
  assert.match(await page.eval(`document.querySelector(".cp-change").textContent`), /Travelers: 2/);
  await page.eval(`document.querySelector("#cpLog [data-apply]").click()`);
  await page.waitFor(`!!document.querySelector("#cpLog [data-undo]")`, 10000, "applied");
  const fields = `[document.querySelector("#travelers").value, document.querySelector("#dailyBudget").value]`;
  assert.deepEqual(await page.eval(fields), ["2", "80"]);
  await page.eval(`document.querySelector("#cpLog [data-undo]").click()`);
  assert.deepEqual(await page.eval(fields), ["1", "100"], "Undo puts them back");
  await page.eval(`document.querySelector("#cpClose").click(); window.__e2e.companion = null`);
});

test("the chat can set a place on the way (taking it off the stay's day trips); Undo puts it back; old cards lose their buttons", async () => {
  const plan = { summary: "Plan", totalEstimatedCost: 0, days: [
    { date: "2027-09-14", city: "Padua", title: "Padua", estimatedCost: 0, items: [{ time: "10:00", place: "Basilica", description: "" }] }] };
  await trip({ stays: [{ city: "Padua", start: "2027-09-14", nights: 3, hotel: "", dayTrips: [{ place: "Caffe Pedrocchi, Italy", mode: "car" }] }],
    list: "", listChosen: true, autoFix: false, itinerary: plan, customPlaces: [{ title: "Caffe Pedrocchi", lat: 45.4078, lng: 11.8775, custom: true }] });
  await page.eval(`window.__e2e.companion = { answer: "It'll be a stop on the way instead.", change: { days: [], request: "", trip: { onTheWay: ["Caffe Pedrocchi"] } } }`);
  await page.eval(`document.querySelector("#chatBtn").click(); (() => { const q = document.querySelector("#cpQ"); q.value = "Pedrocchi on the way please"; q.dispatchEvent(new Event("input")); document.querySelector("#cpSend").click(); })()`);
  await page.waitFor(`!!document.querySelector("#cpLog [data-apply]")`, 10000, "the offered change");
  assert.match(await page.eval(`document.querySelector(".cp-change").textContent`), /Caffe Pedrocchi: on the way between stays/);
  await page.eval(`document.querySelector("#cpLog [data-apply]").click()`);
  await page.waitFor(`!!document.querySelector("#cpLog [data-undo]")`, 10000, "applied");
  assert.deepEqual(await page.eval(`planner.state().stays[0].dayTrips`), [], "no longer a day trip");
  assert.equal(await page.eval(`planner.state().how["Caffe Pedrocchi"]`), "way");
  assert.equal(await page.eval(`planner.state().marks["Caffe Pedrocchi"]`), "must");
  assert.equal(await page.eval(`window.__e2e.requests.length`), 0, "the days were already right: no new plan asked for");
  // Writing again: the old card shows how it went, without buttons.
  await page.eval(`window.__e2e.companion = { answer: "Sure, noted." }; (() => { const q = document.querySelector("#cpQ"); q.value = "thanks"; q.dispatchEvent(new Event("input")); document.querySelector("#cpSend").click(); })()`);
  await page.waitFor(`document.querySelectorAll("#cpLog .rc-msg.ai:not(.pending)").length === 2`, 10000, "the second answer");
  assert.equal(await page.eval(`document.querySelectorAll("#cpLog [data-undo], #cpLog [data-apply]").length`), 0, "no buttons on the old card");
  assert.match(await page.eval(`document.querySelector(".cp-change").textContent`), /Applied/);
  assert.match(await page.eval(`JSON.stringify(window.__e2e.companionAsked.history)`), /Change applied: Caffe Pedrocchi: on the way/);
  // A further change carries the series: its Undo puts back both.
  await page.eval(`window.__e2e.companion = { answer: "And a day trip to Venice.", change: { days: [], request: "", trip: { addDayTrips: [{ stay: "Padua", place: "Venice", mode: "train" }] } } };
    (() => { const q = document.querySelector("#cpQ"); q.value = "add venice as a day trip"; q.dispatchEvent(new Event("input")); document.querySelector("#cpSend").click(); })()`);
  await page.waitFor(`!!document.querySelector("#cpLog [data-apply]")`, 10000, "the second change");
  await page.eval(`document.querySelector("#cpLog [data-apply]").click()`);
  await page.waitFor(`/Undo all 2 changes/.test(document.querySelector("#cpLog [data-undo]")?.textContent || "")`, 10000, "undo for both");
  assert.equal(await page.eval(`planner.state().stays[0].dayTrips[0].place`), "Venice");
  await page.eval(`document.querySelector("#cpLog [data-undo]").click()`);
  assert.equal(await page.eval(`planner.state().stays[0].dayTrips[0].place`), "Caffe Pedrocchi, Italy", "back to before the first change");
  assert.equal(await page.eval(`planner.state().how?.["Caffe Pedrocchi"] || ""`), "");
  await page.eval(`document.querySelector("#cpClose").click(); window.__e2e.companion = null`);
});

test("a long chat is compacted: the older messages are summarized and the summary is sent instead", async () => {
  // Compacting goes by size: 18 messages of ~900 tokens are over the 12,000 (18 short ones aren't).
  const chat = Array.from({ length: 18 }, (_, k) => ({ role: k % 2 ? "ai" : "me", text: `message ${k} ${"lorem ipsum ".repeat(300)}` }));
  await trip({ stays: [{ city: "Padua", start: "2027-09-14", nights: 2, hotel: "" }], list: "", listChosen: true, autoFix: false, chat });
  await page.eval(`window.__e2e.companion = { answer: "Noted." }; document.querySelector("#chatBtn").click();
    (() => { const q = document.querySelector("#cpQ"); q.value = "one more"; q.dispatchEvent(new Event("input")); document.querySelector("#cpSend").click(); })()`);
  await page.waitFor(`planner.state().chat.length === 20`, 10000, "the answer");
  const asked = await page.eval(`window.__e2e.compactAsked`);
  assert.equal(asked.turns.length, 12, "the 18 messages minus the 6 most recent");
  assert.equal(await page.eval(`planner.state().chatSummarized`), 12);
  const sent = await page.eval(`window.__e2e.companionAsked`);
  assert.equal(sent.summary, "- They want Pedrocchi on the way.");
  assert.match(sent.history[0].text, /^message 12 /, "only what came after the summary");
  assert.ok(await page.eval(`!!document.querySelector("#cpLog .cp-summary")`), "a marker where the summary ends");
  await page.eval(`document.querySelector("#cpClose").click(); window.__e2e.companion = null`);
});

test("Retry asks the last message again, replacing its answer", async () => {
  await trip({ stays: [{ city: "Padua", start: "2027-09-14", nights: 2, hotel: "" }], list: "", listChosen: true, autoFix: false, chat: [] });
  await page.eval(`window.__e2e.companion = { answer: "First answer." }; document.querySelector("#chatBtn").click();
    (() => { const q = document.querySelector("#cpQ"); q.value = "where to eat?"; q.dispatchEvent(new Event("input")); document.querySelector("#cpSend").click(); })()`);
  await page.waitFor(`planner.state().chat.length === 2`, 10000, "the answer");
  await page.eval(`window.__e2e.companion = { answer: "Second answer." }; window.__e2e.companionAsked = null; document.querySelector("#cpLog [data-retry]").click()`);
  await page.waitFor(`planner.state().chat.at(-1)?.text === "Second answer."`, 10000, "the new answer");
  assert.equal(await page.eval(`planner.state().chat.length`), 2, "replaced, not added");
  assert.equal(await page.eval(`window.__e2e.companionAsked.question`), "where to eat?");
  await page.eval(`document.querySelector("#cpClose").click(); window.__e2e.companion = null`);
});

test("a leg left to the planner shows (and draws) the mode the plan picked", async () => {
  const transfer = { time: "10:00", place: "Padua → Milano (train)", description: "", cost: 20, kind: "transfer", transport: "Frecciarossa, 2 h" };
  await trip({ ...PADUA_MILANO, stays: [PADUA_MILANO.stays[0], { ...PADUA_MILANO.stays[1], travel: "" }], itinerary: {
    summary: "", totalEstimatedCost: 20, days: [{ date: "2027-09-16", city: "Padua → Milano", title: "", estimatedCost: 20, items: [transfer] }] } });
  await page.waitFor(`/Planner decides \\(train\\)/.test(document.querySelector(".stay-leg select").selectedOptions[0].textContent)`, 5000, "the planned mode in the menu");
  assert.equal(await page.eval(`planner.state().stays[1].travel`), "", "the choice stays with the planner");
});

test("export a trip to a file and import it again (replacing the trip on screen)", async () => {
  await trip({ ...PADUA_MILANO, ideas: "Brenta boat", marks: { "Caffe Pedrocchi": "must" } });
  await page.eval(`window.__exported = null; HTMLAnchorElement.prototype.click = function () { if (this.download) window.__exported = { name: this.download, href: this.href }; }`);
  await page.eval(`document.querySelector("#exportTrip").click()`);
  await page.waitFor(`!!window.__exported`, 5000, "the exported file");
  const file = await page.eval(`(async () => ({ name: window.__exported.name, text: await (await fetch(window.__exported.href)).text() }))()`);
  assert.match(file.name, /Padua-Milano\.trip\.json$/);
  const data = JSON.parse(file.text);
  assert.equal(data.format, "trip-planner-trip");
  assert.equal(data.trip.ideas, "Brenta boat");
  await page.eval(`planner.applyState({ stays: [{ city: "Kyoto", start: "2027-04-01", nights: 2, hotel: "" }], listChosen: true })`);
  await page.eval(`void planner.importTrip(new File([${JSON.stringify(file.text)}], "shared.trip.json"))`);
  await answerAsk();
  await page.waitFor(`planner.state().stays[0].city === "Padua"`, 10000, "the imported trip");
  assert.equal(await page.eval(`document.querySelector("#ideas").value`), "Brenta boat");
  assert.equal(await page.eval(`planner.state().marks["Caffe Pedrocchi"]`), "must");
  await page.waitFor(`document.querySelector("#saveList").value === "shared"`, 5000, "the import in the saved trips");
  // Importing the same file again keeps the first copy and saves a second one.
  await page.eval(`void planner.importTrip(new File([${JSON.stringify(file.text)}], "shared.trip.json"))`);
  await answerAsk();
  await page.waitFor(`document.querySelector("#saveList").value === "shared 2"`, 5000, "a second copy, not an overwrite");
  await page.eval(`planner.importTrip(new File(["not json"], "bad.json"))`);
  await page.waitFor(`/isn't a trip file/.test(document.querySelector("#saveStatus").textContent)`, 5000, "the error");
  assert.equal(await page.eval(`planner.state().stays[0].city`), "Padua", "a bad file changes nothing");
});

test("an imported trip brings its place lists along", async () => {
  const file = { format: "trip-planner-trip", trip: { ...PADUA_MILANO, lists: ["Shared ideas"], list: "Shared ideas" },
    lists: [{ name: "Shared ideas", title: "Shared ideas", places: [{ title: "Orto Botanico di Padova", lat: 45.3994, lng: 11.8807 }] }] };
  await page.eval(`void planner.importTrip(new File([${JSON.stringify(JSON.stringify(file))}], "with-list.trip.json"))`);
  await answerAsk();
  await page.waitFor(`(planner.state().lists || []).includes("Shared ideas")`, 10000, "the list ticked");
  const list = await page.eval(`fetch("/api/lists/Shared%20ideas").then((r) => r.json())`);
  assert.equal(list.places[0].title, "Orto Botanico di Padova");
  await page.eval(`fetch("/api/lists/Shared%20ideas", { method: "DELETE" })`);
});

test("Settings → General: formats, new trips' defaults, saving new plans by themselves, starting with a new trip", async () => {
  const setApp = (app) => page.eval(`fetch("/api/settings", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ app: ${JSON.stringify(app)} }) })`);
  try {
    await page.eval(`planner.applyState({ ...${JSON.stringify(PADUA_MILANO)}, itinerary: { summary: "", totalEstimatedCost: 0, days: [day("2027-09-14", "Padua", [stop("14:30", "Cappella degli Scrovegni")])] } })`);
    await page.waitFor(`document.querySelector(".day time")?.textContent === "14:30"`, 10000, "the plan");
    await page.eval(`document.querySelector("#settingsBtn").click()`);
    await page.waitFor(`!!document.querySelector('[data-app="clock"]')`, 10000, "the general settings");
    await page.eval(`document.querySelector('[data-app="clock"][data-v="12"]').click()`);
    await page.waitFor(`document.querySelector(".day time")?.textContent === "2:30 pm"`, 5000, "12-hour times in the plan");
    await page.waitFor(`!!document.querySelector('[data-app="dates"][data-v="dmy"]')`);
    await page.eval(`document.querySelector('[data-app="dates"][data-v="dmy"]').click()`);
    await page.waitFor(`/14 Sept?/.test(document.querySelector("#day-0 .date").textContent)`, 5000, "day-first dates");
    await page.waitFor(`!!document.querySelector("#ntTravelers")`);
    await page.eval(`(() => { const t = document.querySelector("#ntTravelers"); t.value = "4"; t.dispatchEvent(new Event("change")); })()`);
    await page.waitFor(`fetch("/api/settings").then((r) => r.json()).then((s) => s.app.newTrip.travelers === 4)`, 5000, "the new-trip default saved");
    await page.eval(`document.querySelector("#settingsDialog").close()`);
    await page.eval(`document.querySelector("#newTrip").click()`);
    // A new trip asks for its name, and is saved under it.
    await answerAsk(`E2E new trip ${Date.now()}`);
    await page.waitFor(`planner.state().travelers === 4 && !planner.state().itinerary && /^E2E new trip/.test(planner.state().saveName || "")`, 5000, "a new trip with 4 travelers");

    // A new plan is saved by itself, under its cities' names.
    await setApp({ autoSave: true });
    await reload();
    await trip(PADUA_MILANO);
    await page.eval(`window.__e2e.answer = () => ({ summary: "Plan", totalEstimatedCost: 0, days: [day("2027-09-14", "Padua", [stop("15:00", "Cappella degli Scrovegni")])] })`);
    await page.eval(`document.querySelector("#generate").click()`);
    await page.waitFor(`fetch("/api/saves").then((r) => r.json()).then((l) => l.some((x) => x.name === "Padua-Milano"))`, 20000, "the plan in Saved trips");
    assert.equal(await page.eval(`planner.state().saveName`), "Padua-Milano");

    // Starting with a new trip keeps the open one in Saved trips.
    await setApp({ autoSave: false, startWith: "new" });
    await reload("sessionStorage.clear()");
    await page.waitFor(`!planner.state().stays[0].city && !planner.state().itinerary`, 10000, "a new trip on start");
  } finally {
    await setApp({ units: "km", clock: "24", dates: "auto", startWith: "last", autoSave: false, newTrip: { travelers: 1 } });
    await page.eval(`fetch("/api/saves/Padua-Milano", { method: "DELETE" })`);
  }
});

test("a booked ride has a place it leaves from and one it arrives at, and goes to the planner as a ride", async () => {
  await trip(PADUA_MILANO);
  await page.eval(`document.querySelector("[data-bk-add]").click()`);
  await page.waitFor(`!!document.querySelector('.booking [data-bk="name"]')`);
  const set = (k, v) => page.eval(`(() => { const el = document.querySelector('.booking [data-bk="${k}"]'); if (el.type === "checkbox") el.checked = ${JSON.stringify(v)}; else el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  // A place has one "where"; named like a ride, the form shows where it leaves and where it arrives.
  assert.equal(await page.eval(`!!document.querySelector('.booking [data-bk="toWhere"]')`), false);
  await set("name", "Train from Padua to Milano");
  await page.waitFor(`!!document.querySelector('.booking [data-bk="toWhere"]') && document.querySelector('.booking [data-bk="ride"]').checked`, 5000, "the ride's two places");
  assert.match(await page.eval(`document.querySelector('.booking [data-bk="where"]').placeholder`), /^From/);
  await set("date", "2027-09-16");
  await set("from", "12:18");
  await set("toWhere", "Milano Centrale");
  assert.deepEqual(await page.eval(`planner.state().bookings`), [{ name: "Train from Padua to Milano", date: "2027-09-16", from: "12:18", countCost: true, toWhere: "Milano Centrale" }]);
  // Unticked, it is a place again (one field); ticked, a ride whatever its name.
  await set("ride", false);
  await page.waitFor(`!document.querySelector('.booking [data-bk="toWhere"]')`, 5000, "one place again");
  await set("ride", true);
  await page.waitFor(`!!document.querySelector('.booking [data-bk="toWhere"]')`, 5000, "two places again");
  assert.equal(await page.eval(`planner.state().bookings[0].ride`), true);
  // The planner gets it as a ride with where it arrives (what the server does with it: tests/bookings.test.ts).
  await page.eval(`window.__e2e.answer = () => ({ summary: "Plan", totalEstimatedCost: 0, days: [
    day("2027-09-14", "Padua", [stop("15:00", "Cappella degli Scrovegni")]), day("2027-09-15", "Padua", [stop("10:00", "Basilica")]),
    day("2027-09-16", "Padua → Milano", [stop("12:18", "Padua → Milano (train)"), stop("17:00", "Duomo di Milano")]), day("2027-09-17", "Milano", [stop("10:00", "Castello Sforzesco")]) ] })`);
  await page.eval(`document.querySelector("#generate").click()`);
  await page.waitFor(`planner.state().itinerary?.days?.length === 4`, 20000, "the plan");
  assert.deepEqual(await page.eval(`window.__e2e.requests.at(-1).bookings`), [{ name: "Train from Padua to Milano", date: "2027-09-16", from: "12:18", countCost: true, toWhere: "Milano Centrale", ride: true }]);
  await page.eval(`(() => { planner.state().bookings = []; })()`);
});

test("a booking added in the sidebar goes to the planner and onto its day; Re-plan this stay sends all its days", async () => {
  await trip(PADUA_MILANO);
  await page.eval(`document.querySelector("[data-bk-add]").click()`);
  await page.waitFor(`!!document.querySelector('.booking [data-bk="name"]')`);
  const set = (k, v) => page.eval(`(() => { const el = document.querySelector('.booking [data-bk="${k}"]'); if (el.type === "checkbox") el.checked = ${JSON.stringify(v)}; else el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event("change", { bubbles: true })); })()`);
  await set("name", "Opera at La Scala");
  await set("date", "2027-09-17");
  await set("from", "20:00");
  await set("cost", "180");
  assert.deepEqual(await page.eval(`planner.state().bookings`), [{ name: "Opera at La Scala", date: "2027-09-17", from: "20:00", cost: 180, countCost: true }]);
  await page.eval(`window.__e2e.answer = () => ({ summary: "Plan", totalEstimatedCost: 0, days: [
    day("2027-09-14", "Padua", [stop("15:00", "Cappella degli Scrovegni")]), day("2027-09-15", "Padua", [stop("10:00", "Basilica")]),
    day("2027-09-16", "Padua → Milano", [stop("17:00", "Duomo di Milano")]), day("2027-09-17", "Milano", [stop("10:00", "Castello Sforzesco")]) ] })`);
  await page.eval(`document.querySelector("#generate").click()`);
  await page.waitFor(`planner.state().itinerary?.days?.length === 4`, 20000, "the plan");
  const asked = await page.eval(`window.__e2e.requests.at(-1)`);
  assert.deepEqual(asked.bookings, [{ name: "Opera at La Scala", date: "2027-09-17", from: "20:00", cost: 180, countCost: true }], "the planner gets the booking");
  // Re-planning the Milano stay sends all its days (arrival to departure) as one change.
  await page.waitFor(`!!document.querySelector('[data-replan-stay="1"]')`, 5000, "the stay's re-plan button");
  await page.eval(`document.querySelector('[data-replan-stay="1"]').click()`);
  await answerAsk();
  await page.waitFor(`window.__e2e.requests.at(-1)?.edit?.days?.length === 2`, 10000, "the re-plan request");
  const edit = await page.eval(`window.__e2e.requests.at(-1).edit`);
  assert.deepEqual(edit.days, [2, 3]);
  assert.match(edit.request, /Re-plan these 2 days of the stay in Milano together/);
  // Let the re-plan finish before the next test sets up its own trip (its answer would land in that one).
  await page.waitFor(`!document.querySelector(".day.replanning, .inline-progress") && !document.querySelector("#output").dataset.generating`, 20000, "the re-plan done");
});

test("the Costs window: estimates changed in place, what was paid and by whom, other expenses, and who owes whom", async () => {
  await page.eval(`planner.applyState({ ...${JSON.stringify(PADUA_MILANO)}, travelers: 2, people: ["Mia", "Tom"], dailyBudget: 50, currency: "EUR",
    bookings: [{ name: "Opera at La Scala", date: "2027-09-17", from: "20:00", cost: 180, countCost: false }],
    itinerary: { summary: "", totalEstimatedCost: 70, days: [
      { date: "2027-09-14", city: "Padua", title: "", estimatedCost: 30, items: [{ time: "10:00", place: "Cappella degli Scrovegni", description: "", cost: 30, kind: "sight" }] },
      { date: "2027-09-15", city: "Padua", title: "", estimatedCost: 40, items: [{ time: "12:00", place: "Lunch at Pedrocchi", description: "", cost: 40, kind: "meal" }] } ] } })`);
  await page.waitFor(`!!document.querySelector("[data-costs]")`, 10000, "the summary");
  await page.eval(`document.querySelector("[data-costs]").click()`);
  await page.waitFor(`document.querySelector("#costsDialog").open`, 5000, "the window");
  const text = await page.eval(`document.querySelector("#costsBody").textContent`);
  for (const want of ["the plan's estimate", "really spent", "under the budget", "bookings already paid", "Sights & activities", "Food & drink"]) assert.ok(text.includes(want), want);
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/costs-overview.png`, "#costsDialog");
  const tab = (k) => page.eval(`document.querySelector('[data-cx-tab="${k}"]').click()`);
  const change = (sel, v) => page.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); el.value = ${JSON.stringify(v)}; el.dispatchEvent(new Event("change")); })()`);
  // Plan: an estimate changed in place updates the day and the plan; the lunch paid as estimated by Tom.
  await tab("plan");
  await change('[data-est="0-0"]', "36");
  assert.equal(await page.eval(`planner.state().itinerary.days[0].estimatedCost`), 36);
  assert.equal(await page.eval(`planner.state().itinerary.totalEstimatedCost`), 76);
  await page.waitFor(`!!document.querySelector('[data-payer="stop:2027-09-15|Lunch at Pedrocchi"]')`, 3000, "the lunch's row");
  await change('[data-payer="stop:2027-09-15|Lunch at Pedrocchi"]', "Tom");
  await page.eval(`document.querySelector('[data-paid-est="stop:2027-09-15|Lunch at Pedrocchi"]').click()`);
  await page.waitFor(`Object.values(planner.state().expenses || {}).length === 1`, 3000, "the lunch as paid");
  assert.deepEqual(await page.eval(`(({ what, amount, paidBy, kind }) => ({ what, amount, paidBy, kind }))(Object.values(planner.state().expenses)[0])`), { what: "Lunch at Pedrocchi", amount: 40, paidBy: "Tom", kind: "food" });
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/costs-plan.png`, "#costsDialog");
  // The plan's search keeps only what matches.
  await page.eval(`(() => { const i = document.querySelector("[data-plan-q]"); i.value = "pedrocchi"; i.dispatchEvent(new Event("input")); })()`);
  assert.equal(await page.eval(`[...document.querySelectorAll(".cx-plan tr[data-q]")].filter((r) => !r.hidden).length`), 1);
  await page.eval(`(() => { const i = document.querySelector("[data-plan-q]"); i.value = ""; i.dispatchEvent(new Event("input")); })()`);
  // A paid row's "For": who it was for, with covering for everyone but the payer.
  await page.eval(`document.querySelector("[data-split-pop]").click()`);
  await page.waitFor(`document.querySelector(".cx-pop")?.matches(":popover-open")`, 3000, "the split window");
  assert.ok(await page.eval(`!!document.querySelector('.cx-pop [data-stand="Mia"]') && !document.querySelector('.cx-pop [data-stand="Tom"]')`), "only Mia can be covered by Tom");
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/costs-split-pop.png`);
  // Its button again closes it.
  await page.eval(`document.querySelector("[data-split-pop]").click()`);
  assert.equal(await page.eval(`!!document.querySelector(".cx-pop")?.matches(":popover-open")`), false, "closed by its button");
  // Expenses: one that isn't in the plan, paid by Mia for both.
  await tab("spent");
  assert.equal(await page.eval(`!!document.querySelector("[data-ex-form]")`), false, "folded away at first");
  await page.eval(`document.querySelector("[data-ex-open]").click()`);
  await page.waitFor(`!!document.querySelector("[data-ex-form]")`, 3000, "the form");
  await page.eval(`(() => { const f = document.querySelector("[data-ex-form]"), x = (k) => f.querySelector('[data-x="' + k + '"]');
    x("what").value = "Gelato"; x("amount").value = "8"; x("paidBy").value = "Mia"; f.requestSubmit(); })()`);
  await page.waitFor(`Object.values(planner.state().expenses || {}).length === 2`, 3000, "the gelato");
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/costs-expenses.png`, "#costsDialog");
  // Who owes: Tom paid 40, Mia 8, half each: Mia owes Tom 16; marked as paid, everyone is even.
  await tab("owe");
  await page.waitFor(`!!document.querySelector("[data-settle]")`, 3000, "the payment to settle");
  assert.match(await page.eval(`document.querySelector(".cx-pay li").textContent`), /Mia.*Tom/);
  assert.equal(await page.eval(`document.querySelector("[data-settle-amt]").value`), "16.00");
  // A person's share opened is as wide as the balances above it (not squeezed by the split box's styles).
  await page.eval(`document.querySelector('[data-share-of="Mia"]').open = true`);
  assert.ok(await page.eval(`(() => { const d = document.querySelector('[data-share-of="Mia"]'), b = document.querySelector(".cx-bal"); return d.getBoundingClientRect().width >= b.getBoundingClientRect().width - 1; })()`), "the share list fills the window");
  if (process.env.E2E_SHOTS) { await page.eval(`document.querySelector('[data-share-of="Mia"]').scrollIntoView({ block: "center" })`); await page.screenshot(`${process.env.E2E_SHOTS}/costs-owe.png`, "#costsDialog"); }
  // Part of it first (6 of 16): 10 stays open; then the rest.
  await page.eval(`(() => { const i = document.querySelector("[data-settle-amt]"); i.value = "6"; i.dispatchEvent(new Event("input")); document.querySelector("[data-settle]").click(); })()`);
  await page.waitFor(`/10\.00/.test(document.querySelector(".cx-pay li")?.textContent || "") || document.querySelector("[data-settle-amt]")?.value === "10.00"`, 3000, "10 left to pay");
  await page.eval(`document.querySelector("[data-settle]").click()`);
  await page.waitFor(`document.querySelector("#costsBody").textContent.includes("Everyone is even")`, 3000, "everyone even");
  // An expense picked from the plan: what, day and kind filled in, and it's that stop's payment in the Plan tab.
  await tab("spent");
  if (!(await page.eval(`!!document.querySelector("[data-ex-form]")`))) await page.eval(`document.querySelector("[data-ex-open]").click()`);
  await page.waitFor(`!!document.querySelector("[data-from-pick] input")`, 3000, "the plan's stops in the form");
  // Searched for by part of the name: only that stop is left, and Enter picks it.
  await page.eval(`(() => { const i = document.querySelector("[data-from-pick] input"); i.focus(); i.value = "scrov"; i.dispatchEvent(new Event("input")); })()`);
  assert.deepEqual(await page.eval(`[...document.querySelectorAll("[data-from-pick] .pk-item .pk-label")].map((e) => e.textContent)`), ["Cappella degli Scrovegni"]);
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/costs-pick.png`, "#costsDialog");
  await page.eval(`document.querySelector("[data-from-pick] input").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))`);
  assert.equal(await page.eval(`document.querySelector('[data-ex-form] [data-x="date"]').value`), "2027-09-14");
  await page.eval(`(() => { const f = document.querySelector("[data-ex-form]"); f.querySelector('[data-x="amount"]').value = "28"; f.requestSubmit(); })()`);
  await page.waitFor(`Object.values(planner.state().expenses || {}).some((e) => e.link)`, 3000, "the chapel's payment");
  assert.deepEqual(await page.eval(`(({ what, date, kind, amount, link }) => ({ what, date, kind, amount, link }))(Object.values(planner.state().expenses).find((e) => e.link === "stop:2027-09-14|Cappella degli Scrovegni"))`),
    { what: "Cappella degli Scrovegni", date: "2027-09-14", kind: "sights", amount: 28, link: "stop:2027-09-14|Cappella degli Scrovegni" });
  await tab("plan");
  assert.equal(await page.eval(`document.querySelector('[data-paid="stop:2027-09-14|Cappella degli Scrovegni"]').value`), "28");
  // Paid for both, Tom covered: he owes nothing for it, and the balances stay even.
  await tab("spent");
  if (!(await page.eval(`!!document.querySelector("[data-ex-form]")`))) await page.eval(`document.querySelector("[data-ex-open]").click()`);
  // (The window draws itself again just after a save: wait for the fresh, empty form.)
  await page.waitFor(`document.querySelector('[data-ex-form] [data-x="what"]')?.value === "" && !!document.querySelector('[data-ex-form] [data-stand="Tom"][value="covered"]')`, 3000, "a fresh form");
  await page.eval(`(() => { const f = document.querySelector("[data-ex-form]"), x = (k) => f.querySelector('[data-x="' + k + '"]');
    x("what").value = "Wine"; x("amount").value = "30"; x("amount").dispatchEvent(new Event("input")); x("paidBy").value = "Mia"; x("paidBy").dispatchEvent(new Event("change"));
    const c = f.querySelector('[data-stand="Tom"][value="covered"]'); c.checked = true; c.dispatchEvent(new Event("change")); })()`);
  assert.deepEqual(await page.eval(`[document.querySelector('[data-share="Tom"]').placeholder, document.querySelector('[data-part="Tom"]').textContent]`), ["15", "covered"]);
  // Who had what, when it wasn't the same: Mia's typed, Tom takes the rest; amounts that don't add up are said.
  await page.eval(`(() => { const i = document.querySelector('[data-share="Mia"]'); i.value = "20"; i.dispatchEvent(new Event("input")); })()`);
  assert.equal(await page.eval(`document.querySelector('[data-share="Tom"]').placeholder`), "10");
  await page.eval(`(() => { const i = document.querySelector('[data-share="Tom"]'); i.value = "5"; i.dispatchEvent(new Event("input")); })()`);
  assert.equal(await page.eval(`document.querySelector("[data-split-warn]").hidden`), false, "25 of 30");
  await page.eval(`document.querySelector("[data-split-even]").click()`);
  assert.equal(await page.eval(`document.querySelector('[data-share="Mia"]').value + document.querySelector("[data-split-warn]").hidden`), "true", "back to even");
  assert.equal(await page.eval(`document.querySelector('[data-person="Mia"]').classList.contains("payer")`), true, "no covering yourself");
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/costs-cover.png`, "#costsDialog");
  await page.eval(`document.querySelector("[data-ex-form]").requestSubmit()`);
  await page.waitFor(`Object.values(planner.state().expenses || {}).some((e) => e.what === "Wine")`, 3000, "the wine");
  assert.deepEqual(await page.eval(`Object.values(planner.state().expenses).find((e) => e.what === "Wine").covered`), ["Tom"]);
  await page.eval(`document.querySelector("#costsDialog").close()`);
  // The summary shows what was spent.
  await page.waitFor(`!!document.querySelector('[data-costs="spent"]')`, 3000, "the spent stat");
  // In the plan, what was paid replaces the estimate (marked), and the day's total follows it.
  // (All of it, in the same drawing: the plan draws itself again just after the window closes, and a slow machine can
  // be caught between the one and the next.)
  const paid = `document.querySelector('.item[data-k="1-0"] .cost.actual') && document.querySelector('.item[data-k="0-0"] .cost.actual') && document.querySelector('#day-0 .budget-pill.actual')`;
  await page.waitFor(`!!(${paid})`, 5000, "the lunch and the chapel as paid in the plan, and the day's total");
  assert.deepEqual(await page.eval(`[document.querySelector('.item[data-k="1-0"] .cost.actual')?.textContent, document.querySelector('.item[data-k="0-0"] .cost.actual')?.textContent]`).then(([a, b]) => [/40/.test(a), /28/.test(b)]), [true, true]);
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/day-paid.png`, "#day-0");
});

test("the phone file: a Today page with ticks and what was paid per stop, an expense sheet like the app's, and back into the app", async () => {
  const today = new Date().toLocaleDateString("sv");
  await page.eval(`planner.applyState({ ...${JSON.stringify(PADUA_MILANO)}, travelers: 2, people: ["Mia", "Tom"], currency: "EUR", expenses: undefined,
    itinerary: { summary: "", destination: "Padua", totalEstimatedCost: 12, days: [
      { date: "${today}", city: "Padua", title: "Chapels", estimatedCost: 12, items: [{ time: "00:00", place: "Cappella degli Scrovegni", description: "" }, { time: "23:59", place: "Caffè Pedrocchi", description: "", cost: 12, kind: "meal" }] } ] } })`);
  await page.waitFor(`!!document.querySelector(".item")`, 10000, "the plan");
  // The file in a frame, as a phone would open it (its own storage cleared first).
  // (Its clock at noon today: the first stop, at 00:00, long past and the café, at 23:59, still to come, whatever the
  // time of day the test runs at. In the first hour after midnight, the first stop was still "next".)
  const noon = `<script>(() => { const R = Date, t = new R(); t.setHours(12, 0, 0, 0); const off = t - R.now();
    window.Date = class extends R { constructor(...a) { super(...(a.length ? a : [R.now() + off])); } static now() { return R.now() + off; } }; })()</script>`;
  await page.eval(`(() => { Object.keys(localStorage).filter((k) => k.startsWith("trip-phone:")).forEach((k) => localStorage.removeItem(k)); const f = document.createElement("iframe"); f.id = "phoneFile"; f.style.cssText = "width:400px;height:820px"; f.srcdoc = planner.offlineHtml().replace("<head>", "<head>" + ${JSON.stringify(noon)}); document.body.append(f); })()`);
  const doc = `document.getElementById("phoneFile").contentDocument`;
  // During the trip it opens on Today: just the day, no plan or map.
  await page.waitFor(`${doc}?.querySelector("#vToday:not([hidden]) .ph-stop")`, 5000, "the Today page");
  assert.equal(await page.eval(`${doc}.getElementById("vPlan").hidden`), true);
  assert.equal(await page.eval(`${doc}.querySelectorAll(".ph-stop").length`), 2);
  assert.match(await page.eval(`${doc}.querySelector(".ph-stop.next").textContent`), /Pedrocchi/, "the first stop is long past: the next is the café");
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/phone-today.png`, "#phoneFile");
  // Ticking a stop off greys it in the plan too.
  await page.eval(`(() => { const b = ${doc}.querySelector('#vToday [data-done="0"]'); b.checked = true; b.dispatchEvent(new Event("change")); })()`);
  assert.ok(await page.eval(`${doc}.querySelector('.item[data-k="0-0"]').classList.contains("done")`));
  // Paid at the café: prefilled from the stop (and its estimate); Mia paid, Tom covered.
  await page.eval(`${doc}.querySelector('#vToday [data-stop="1"]').click()`);
  await page.waitFor(`${doc}.querySelector(".ph-sheet[open] form")`, 3000, "the expense sheet");
  assert.equal(await page.eval(`${doc}.querySelector(".ph-sheet form").what.value`), "Caffè Pedrocchi");
  assert.equal(await page.eval(`${doc}.querySelector(".ph-sheet form").amount.value`), "12");
  await page.eval(`(() => { const f = ${doc}.querySelector(".ph-sheet form"); f.paidBy.value = "Mia"; f.paidBy.dispatchEvent(new Event("change")); const r = f.querySelector("input[name='st-Tom'][value='covered']"); r.checked = true; r.dispatchEvent(new Event("change")); })()`);
  assert.match(await page.eval(`${doc}.querySelector('[data-person="Tom"] [data-amt]').textContent`), /covered/);
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/phone-sheet.png`, "#phoneFile");
  await page.eval(`${doc}.querySelector(".ph-sheet form").requestSubmit()`);
  await page.waitFor(`/✓/.test(${doc}.querySelector('#vToday .ph-stop:nth-child(2) .ph-btn.paid')?.textContent || "")`, 3000, "the café as paid");
  // Expenses: covered, so nobody owes anybody; one change to send.
  await page.eval(`${doc}.querySelector('.ph-tabs [data-view="money"]').click()`);
  assert.match(await page.eval(`${doc}.querySelector("#vMoney .ph-stats").textContent`), /Even/);
  assert.match(await page.eval(`${doc}.querySelector("#vMoney .ph-send").textContent`), /1 change not in the app yet/);
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/phone-money.png`, "#phoneFile");
  // What "Send to the app" carries, imported in the app: the café is paid in the plan.
  const sent = await page.eval(`(() => { const k = Object.keys(localStorage).find((x) => x.startsWith("trip-phone:")); const s = JSON.parse(localStorage.getItem(k)); return JSON.stringify({ kind: "trip-planner-expenses", base: s.base, expenses: s.expenses }); })()`);
  await page.eval(`document.getElementById("phoneFile").remove()`);
  await page.eval(`document.querySelector("[data-costs]").click()`);
  await page.waitFor(`document.querySelector("#costsDialog").open`, 5000, "the Costs window");
  await page.eval(`document.querySelector('[data-cx-tab="spent"]').click()`);
  await page.eval(`(() => { const i = document.querySelector("[data-ex-import]"), dt = new DataTransfer(); dt.items.add(new File([${JSON.stringify(sent)}], "phone.json", { type: "application/json" })); i.files = dt.files; i.dispatchEvent(new Event("change")); })()`);
  await page.waitFor(`Object.values(planner.state().expenses || {}).length === 1`, 3000, "the phone's expense in the app");
  assert.deepEqual(await page.eval(`(({ what, amount, paidBy, covered, link }) => ({ what, amount, paidBy, covered, link }))(Object.values(planner.state().expenses)[0])`),
    { what: "Caffè Pedrocchi", amount: 12, paidBy: "Mia", covered: ["Tom"], link: `stop:${today}|Caffè Pedrocchi` });
  await page.eval(`document.querySelector("#costsDialog").close()`);
  await page.waitFor(`!!document.querySelector('.item[data-k="0-1"] .cost.actual')`, 3000, "the café as paid in the plan");
});

test("the phone file before the trip: it opens on the plan, and Today goes from day to day", async () => {
  await page.eval(`planner.applyState({ ...${JSON.stringify(PADUA_MILANO)}, itinerary: { summary: "", destination: "Padua", totalEstimatedCost: 0, days: [
      { date: "2027-09-14", city: "Padua", title: "Chapels", estimatedCost: 0, items: [{ time: "10:00", place: "Cappella degli Scrovegni", description: "" }] },
      { date: "2027-09-15", city: "Padua", title: "Markets", estimatedCost: 0, items: [{ time: "09:00", place: "Piazza delle Erbe", description: "" }] } ] } })`);
  await page.waitFor(`!!document.querySelector(".item")`, 10000, "the plan");
  await page.eval(`(() => { Object.keys(localStorage).filter((k) => k.startsWith("trip-phone:")).forEach((k) => localStorage.removeItem(k)); const f = document.createElement("iframe"); f.id = "phoneFile"; f.style.cssText = "width:400px;height:800px"; f.srcdoc = planner.offlineHtml(); document.body.append(f); })()`);
  const doc = `document.getElementById("phoneFile").contentDocument`;
  await page.waitFor(`!!${doc}?.querySelector(".ph-tabs")`, 5000, "the file");
  assert.equal(await page.eval(`${doc}.getElementById("vPlan").hidden`), false, "not a day of the trip: the plan");
  await page.eval(`${doc}.querySelector('.ph-tabs [data-view="today"]').click()`);
  assert.match(await page.eval(`${doc}.querySelector("#vToday h2").textContent`), /^Day 1/);
  await page.eval(`${doc}.querySelector('#vToday [data-day="1"]').click()`);
  assert.match(await page.eval(`${doc}.querySelector("#vToday h2").textContent`), /^Day 2/);
  assert.match(await page.eval(`${doc}.querySelector("#vToday .ph-stop").textContent`), /Piazza delle Erbe/);
  assert.equal(await page.eval(`!!${doc}.querySelector("#vToday .ph-stop.next")`), false, "no Next on another day");
  await page.eval(`document.getElementById("phoneFile").remove()`);
});

test("estimates are marked as not checked, prices can show in another currency, and Export has a KML and a GPX map file", async () => {
  await page.eval(`localStorage.removeItem("trip-planner-show-currency")`);
  await page.eval(`planner.applyState({ ...${JSON.stringify(PADUA_MILANO)}, saveName: "Currency test", expenses: undefined, itinerary: { summary: "", totalEstimatedCost: 18, days: [
      { date: "2027-09-14", city: "Padua", title: "Chapels", estimatedCost: 18, items: [{ time: "10:00", place: "Cappella degli Scrovegni", description: "", cost: 18 }] } ] } })`);
  await page.waitFor(`!!document.querySelector('.item[data-k="0-0"] .cost')`, 10000, "the stop's cost");
  assert.equal(await page.eval(`document.querySelector('.item[data-k="0-0"] .cost').textContent.trim()`).then((t) => t.startsWith("~")), true, "an estimate shows as ~");
  assert.match(await page.eval(`document.querySelector('.item[data-k="0-0"] .cost').title`), /not checked/);
  // Show prices in yen: the figures converted (18 EUR at 160), the amounts kept in euros, the choice kept on this
  // computer for this trip (not in the trip); then back.
  await page.eval(`document.querySelector("[data-show-cur]").click()`);
  await page.eval(`document.querySelector('.cur-pop [data-cur="JPY"]').click()`);
  await page.waitFor(`/2,880/.test(document.querySelector('.item[data-k="0-0"] .cost')?.textContent || "")`, 5000, "the cost in yen");
  assert.equal(await page.eval(`planner.state().itinerary.days[0].items[0].cost`), 18);
  assert.equal(await page.eval(`JSON.parse(localStorage.getItem("trip-planner-show-currency"))["Currency test"]`), "JPY");
  assert.equal(await page.eval(`"displayCurrency" in planner.state()`), false, "not in the trip");
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/show-cur.png`, ".summary");
  await page.eval(`document.querySelector("[data-show-cur]").click()`);
  await page.eval(`document.querySelector('.cur-pop [data-cur="EUR"]').click()`);
  await page.waitFor(`/18/.test(document.querySelector('.item[data-k="0-0"] .cost')?.textContent || "")`, 5000, "back in euros");
  // Export: one menu, with a map file of each kind that saves straight away.
  await page.eval(`document.querySelector("[data-export]").click()`);
  await page.waitFor(`document.querySelector(".menu-pop")?.matches(":popover-open")`, 3000, "the Export menu");
  assert.deepEqual(await page.eval(`[...document.querySelectorAll(".menu-pop .menu-item")].map((b) => b.dataset.menuItem).filter((x) => x !== "share")`), ["phone", "iphone", "ics", "kml", "gpx", "print", "json"]);
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/export-menu.png`);
  await page.eval(`document.querySelector('.menu-pop [data-menu-item="kml"]').click()`);
  assert.equal(await page.eval(`!!document.querySelector(".menu-pop") || !!document.querySelector("dialog.ask-dialog[open]")`), false, "saved without a question");
  await page.eval(`localStorage.removeItem("trip-planner-show-currency")`);
});

test("a booking confirmation in the chat: offered as a booking, never applied by itself, and kept in a docs folder", async () => {
  await page.eval(`planner.applyState({ ...${JSON.stringify(PADUA_MILANO)}, saveName: "Docs test", chat: [], chatMode: "auto", bookings: [], expenses: undefined, itinerary: { summary: "", totalEstimatedCost: 0, days: [
      { date: "2027-09-14", city: "Padua", title: "Chapels", estimatedCost: 0, items: [{ time: "10:00", place: "Cappella degli Scrovegni", description: "" }] } ] } })`);
  await page.waitFor(`!!document.querySelector(".item")`, 10000, "the plan");
  await page.eval(`fetch("/api/saves/Docs%20test", { method: "PUT", body: JSON.stringify(planner.state()) }).then((r) => r.ok)`);
  await page.eval(`window.__e2e.companion = { answer: "A table at Caffè Pedrocchi, and the hotel.", change: { days: [], request: "", edits: [{ op: "addBooking", name: "Caffè Pedrocchi", date: "2027-09-14", from: "20:00" },
    { op: "stayHotel", stay: "Padua", value: "Hotel Example, Via Roma 1" }, { op: "addBooking", name: "Check-in: Hotel Example", date: "2027-09-14", from: "15:00", where: "Via Roma 1, Padua", cost: 300, paid: true }, { op: "addBooking", name: "Caffè Pedrocchi", date: "2027-09-14", from: "20:00", cost: 40 }, { op: "stayDates", stay: "Padua", checkIn: "2027-09-14", checkOut: "2027-09-17" }, { op: "paid", what: "Hotel Example", amount: 300, currency: "EUR", stay: "Padua", kind: "stay" }] } }`);
  await page.eval(`if (document.querySelector("#chatPanel").hidden) document.querySelector("#chatBtn").click()`);
  await page.eval(`(() => { const d = new DataTransfer(); d.items.add(new File(["Table for two"], "table.txt", { type: "text/plain" })); const i = document.querySelector("#cpFile"); i.files = d.files; i.dispatchEvent(new Event("change")); })()`);
  await page.waitFor(`!!document.querySelector("#cpAttach .cp-file")`, 3000, "the file by the message box");
  // A model that isn't on this computer: a warning that the file goes to its company.
  await page.eval(`(() => { const m = document.querySelector("#cpModel"); m.value = [...m.options].find((o) => !o.value.startsWith("local|"))?.value || m.value; m.dispatchEvent(new Event("change")); })()`);
  if (!(await page.eval(`document.querySelector("#cpModel").value.startsWith("local|")`))) assert.match(await page.eval(`document.querySelector("#cpPrivacy").hidden ? "" : document.querySelector("#cpPrivacy").textContent`), /go to/);
  await page.eval(`document.querySelector("#cpSend").click()`);
  await page.waitFor(`!!document.querySelector("[data-docs-keep]")`, 8000, "the question about the docs folder");
  assert.deepEqual(await page.eval(`window.__e2e.companionAsked.files.map((f) => f.name)`), ["table.txt"]);
  assert.equal(await page.eval(`(planner.state().bookings || []).length`), 0, "waits for Apply, also in Auto");
  await page.eval(`document.querySelector("[data-apply]").click()`);
  await page.waitFor(`(planner.state().bookings || []).length === 2`, 5000, "the bookings, the café once (its cost added to it)");
  assert.deepEqual(await page.eval(`planner.state().bookings.map((b) => [b.name, b.from, b.cost, b.countCost])`), [["Caffè Pedrocchi", "20:00", 40, true], ["Check-in: Hotel Example", "15:00", 300, false]]);
  assert.equal(await page.eval(`document.querySelectorAll("#bookings .booking").length`), 2, "in the sidebar's bookings");
  assert.deepEqual(await page.eval(`(() => { const s = planner.state(); return [s.stays[0].hotel, s.stays[0].nights, Object.values(s.expenses || {}).map((x) => [x.amount, x.kind, x.link])]; })()`),
    ["Hotel Example, Via Roma 1", 3, [[300, "stay", "stay:Padua|2027-09-14"]]], "the hotel, its nights and what was paid for it");
  assert.equal(await page.eval(`document.querySelector("#cpPrivacy").hidden`), true, "no warning once sent");
  await page.eval(`document.querySelector("[data-docs-keep]").click()`);
  await page.waitFor(`!!planner.state().bookings[0].docs`, 5000, "the file linked to the booking");
  assert.equal(await page.eval(`fetch(document.querySelector(".bk-docs a").href).then((r) => r.text())`), "Table for two");
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/chat-docs.png`);
  await page.eval(`window.__e2e.companion = null; document.querySelector("#cpClose").click()`);
});

test("Add from Gmail in the chat: browse two accounts, read an email as sent (safely), tick two and add them", async () => {
  await page.eval(`(() => { const real = window.fetch; window.__e2e.unGmail = () => { window.fetch = real; };
    const json = (o) => Promise.resolve(new Response(JSON.stringify(o), { status: 200 }));
    const mail = (id, subject) => ({ id, threadId: id, subject, from: "Caffè Pedrocchi", fromEmail: "book@example.com", date: new Date().toISOString(), snippet: "See you at 20:00", unread: true, attachment: true });
    window.fetch = (u, o) => {
      const url = new URL(String(u), location.origin), q = url.searchParams;
      if (url.pathname === "/api/sync/gmail/list") { (window.__e2e.listed ||= []).push([q.get("account"), q.get("view"), q.get("page") || "", q.get("q") || ""]);
        return json(q.get("page") ? { mails: [mail("older1234", "Older booking")], next: "" } : { mails: [mail("abc123def", "Your table (" + q.get("account") + ")")], next: "p2" }); }
      if (url.pathname === "/api/sync/gmail/message") return json({ name: q.get("id") + ".eml", data: btoa("Subject: Your table"), threadId: "t1", subject: "Your table", from: "Caffè Pedrocchi", fromEmail: "book@example.com", to: "me", date: "",
        html: '<p>See you at <b>20:00</b></p><img src="https://track.example/x.png"><a href="https://example.com/booking">Your booking</a>', remote: true, attachments: ["voucher.pdf"] });
      return url.pathname === "/api/sync" ? real(u, o).then((r) => r.json()).then((s) => json({ ...s, configured: true, gmail: [{ email: "one@example.com" }, { email: "two@example.com" }] })) : real(u, o);
    }; })()`);
  await page.eval(`localStorage.removeItem("trip-planner-gmail"); localStorage.removeItem("trip-planner-gmail-filters"); if (document.querySelector("#chatPanel").hidden) document.querySelector("#chatBtn").click()`);
  await page.eval(`document.querySelector("#cpGmail").click()`);
  await page.waitFor(`!!document.querySelector(".mbx-row")`, 5000, "the inbox");
  // The account is switched from its menu.
  await page.eval(`document.querySelector("[data-mbx-account-btn]").click()`);
  await page.waitFor(`!!document.querySelector('.mbx-acc-pop [data-mbx-account="two@example.com"]')`, 3000, "the accounts menu");
  await page.eval(`document.querySelector('.mbx-acc-pop [data-mbx-account="two@example.com"]').click()`);
  await page.waitFor(`/two@/.test(document.querySelector(".mbx-row")?.textContent || "") && document.querySelectorAll(".mbx-row").length === 2`, 5000, "the other account's mail, and older mail as it scrolls");
  await page.eval(`document.querySelector(".mbx-row").click()`);
  await page.waitFor(`!!document.querySelector(".mbx-paper iframe")?.contentDocument?.body?.textContent.includes("20:00")`, 5000, "the email in its frame");
  assert.equal(await page.eval(`document.querySelector(".mbx-paper iframe").sandbox.contains("allow-scripts")`), false, "no scripts");
  assert.match(await page.eval(`document.querySelector(".mbx-paper iframe").srcdoc`), /img-src data:;/, "pictures from the web blocked");
  assert.equal(await page.eval(`!!document.querySelector("[data-mbx-images]")`), true, "offered to load them");
  // A link in the email opens outside the app.
  await page.eval(`document.querySelector(".mbx-paper iframe").contentDocument.querySelector("a").click()`);
  await page.waitFor(`window.__e2e.open.includes("https://example.com/booking")`, 3000, "the link opened outside");
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/gmail.png`);
  await page.eval(`document.querySelectorAll(".mbx-row [data-mbx-check]")[1].click()`);
  await page.waitFor(`!document.querySelector(".mbx-picked").hidden && /Add with 1 ticked/.test(document.querySelector("[data-mbx-add]").textContent)`, 3000, "one more ticked");
  await page.eval(`document.querySelector("[data-mbx-add]").click()`);
  await page.waitFor(`document.querySelectorAll("#cpAttach .cp-file").length === 2 && !document.querySelector(".mbx")`, 5000, "both attached");
  // An attached email opens to read when it's clicked.
  await page.eval(`window.__e2e.viewed = 0; const real2 = window.fetch; window.fetch = (u, o) => String(u).includes("/api/mail/view") ? (window.__e2e.viewed++, Promise.resolve(new Response(JSON.stringify({ name: "x.eml", subject: "Your table", from: "Caffè Pedrocchi", fromEmail: "", to: "", date: "", html: "<p>Table for two at 20:00</p>", remote: false, attachments: [] }), { status: 200 }))) : real2(u, o);`);
  await page.eval(`document.querySelector("#cpAttach .cp-file.open").click()`);
  await page.waitFor(`!!document.querySelector(".mail-view iframe")?.contentDocument?.body?.textContent.includes("Table for two")`, 5000, "the email opened");
  await page.eval(`document.querySelector(".mail-view form[method=dialog] button").click()`);
  assert.ok(await page.eval(`window.__e2e.listed.some((x) => x[0] === "two@example.com" && x[2] === "p2")`), "older mail of the account picked");
  // Sorting: oldest of the emails loaded first.
  await page.eval(`localStorage.removeItem("trip-planner-gmail")`);
  // A search saved as a filter: listed on the left, and one click searches it again.
  await page.eval(`document.querySelector("#cpGmail").click()`);
  await page.waitFor(`!!document.querySelector(".mbx-row")`, 5000, "the inbox again");
  await page.eval(`(() => { const i = document.querySelector(".mbx-search input"); i.value = "from:booking.com"; i.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); })()`);
  await page.waitFor(`!document.querySelector("[data-mbx-save]").hidden`, 3000, "Save as filter");
  await page.eval(`document.querySelector("[data-mbx-save]").click(); document.querySelector('[data-mbx-view="bookings"]').click()`);
  await page.waitFor(`document.querySelector("[data-mbx-filter]")?.textContent.includes("from:booking.com")`, 3000, "the filter on the left");
  await page.eval(`document.querySelector("[data-mbx-filter]").click()`);
  await page.eval(`document.querySelector("[data-mbx-sort]").click()`);
  await page.waitFor(`!!document.querySelector('.mbx-sort-pop [data-sort="from"]')`, 3000, "the sort menu");
  await page.eval(`document.querySelector('.mbx-sort-pop [data-sort="from"]').click()`);
  await page.waitFor(`/Sender A–Z/.test(document.querySelector("[data-mbx-sort]").textContent)`, 3000, "sorted by sender");
  await page.waitFor(`window.__e2e.listed.at(-1)[3] === "from:booking.com" && document.querySelector("[data-mbx-filter]").getAttribute("aria-current") === "true"`, 3000, "searched again");
  assert.deepEqual(await page.eval(`JSON.parse(localStorage.getItem("trip-planner-gmail-filters"))`), ["from:booking.com"]);
  assert.equal(await page.eval(`JSON.parse(localStorage.getItem("trip-planner-gmail")).sort`), "from", "the sort is remembered");
  await page.eval(`document.querySelector(".mbx form[method=dialog] button").click()`);
  await page.eval(`window.__e2e.unGmail(); document.querySelectorAll("[data-unfile]").forEach(() => document.querySelector("[data-unfile]").click()); document.querySelector("#cpClose").click()`);
});

test("the chat shows the documents and emails it found, and asks before searching Gmail", async () => {
  await page.eval(`planner.applyState({ ...${JSON.stringify(PADUA_MILANO)}, saveName: "Find test", chat: [], chatMode: "auto", bookings: [] })`);
  await page.eval(`if (document.querySelector("#chatPanel").hidden) document.querySelector("#chatBtn").click()`);
  await page.eval(`window.__e2e.companion = { answer: "To find that, I'd search your Gmail.", searchAsk: { searches: [{ kind: "gmail", args: ["ferry"] }] } }`);
  await page.eval(`(() => { const q = document.querySelector("#cpQ"); q.value = "find the ferry email"; q.dispatchEvent(new Event("input")); document.querySelector("#cpSend").click(); })()`);
  await page.waitFor(`!!document.querySelector("[data-search-ok]")`, 5000, "the question before searching");
  assert.equal(await page.eval(`window.__e2e.companionAsked.searches || null`), null);
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/search-ask.png`);
  await page.eval(`window.__e2e.companion = { answer: "Two of them.", read: true, found: [{ kind: "mail", ref: "mail1", account: "one@example.com", id: "abc123def", subject: "Your ferry", from: "Example Ferries", date: "2027-05-01T10:00:00Z" }, { kind: "doc", ref: "doc1", name: "ferry.pdf", note: "Ferry, 2027-09-15" }] }; document.querySelector("[data-search-ok]").click()`);
  await page.waitFor(`document.querySelectorAll(".cp-found-item").length === 2`, 5000, "what was found");
  assert.deepEqual(await page.eval(`[window.__e2e.companionAsked.searches[0].args[0], window.__e2e.companionAsked.question, window.__e2e.companionAsked.history.length]`), ["ferry", "find the ferry email", 0]);
  assert.match(await page.eval(`document.querySelector(".cp-found a.cp-file").href`), /file=ferry\.pdf/);
  await page.eval(`(() => { const real = window.fetch; window.fetch = (u, o) => String(u).includes("/api/sync/gmail/message") ? (window.fetch = real, Promise.resolve(new Response(JSON.stringify({ name: "Your ferry.eml", data: btoa("Subject: Your ferry") }), { status: 200 }))) : real(u, o); })()`);
  await page.eval(`document.querySelector("[data-found-attach]").click()`);
  await page.waitFor(`document.querySelector("#cpAttach .cp-file")?.textContent.includes("Your ferry.eml")`, 5000, "the email attached");
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/chat-found.png`);
  await page.eval(`window.__e2e.companion = null; document.querySelector("[data-unfile]").click(); document.querySelector("#cpClose").click()`);
});

test("planning by hand: an empty plan from the stays, and stops added under each day", async () => {
  await page.eval(`planner.applyState({ ...${JSON.stringify(PADUA_MILANO)}, itinerary: null })`);
  await page.waitFor(`!!document.querySelector("[data-empty-plan]")`, 5000, "the empty-plan button");
  await page.eval(`document.querySelector("[data-empty-plan]").click()`);
  await page.waitFor(`planner.state().itinerary?.days.length === 5`, 5000, "a day per date, and the departure day");
  assert.deepEqual(await page.eval(`planner.state().itinerary.days.map((d) => [d.date, d.city, d.items.length])`),
    [["2027-09-14", "Padua", 0], ["2027-09-15", "Padua", 0], ["2027-09-16", "Milano", 0], ["2027-09-17", "Milano", 0], ["2027-09-18", "Milano", 0]]);
  await page.eval(`document.querySelector('[data-add-open="0"]').click()`);
  await page.eval(`(() => { const f = document.querySelector('[data-add-stop="0"] form'); f.querySelector('[name="place"]').value = "Cappella degli Scrovegni"; f.querySelector('[name="time"]').value = "10:00"; f.requestSubmit(); })()`);
  await page.waitFor(`planner.state().itinerary.days[0].items[0]?.place === "Cappella degli Scrovegni"`, 3000, "the stop");
  assert.equal(await page.eval(`!!document.querySelector('[data-add-stop="0"] form [name="place"]')`), true, "the form stays open for the next one");
  await page.eval(`(() => { const f = document.querySelector('[data-add-stop="0"] form'); f.querySelector('[name="place"]').value = "Caffè Pedrocchi"; f.requestSubmit(); })()`);
  await page.waitFor(`planner.state().itinerary.days[0].items[1]?.place === "Caffè Pedrocchi"`, 3000, "the next one, after it");
  assert.equal(await page.eval(`planner.state().itinerary.days[0].items[1].time`), "11:30");
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/manual.png`, "#day-0");
});

test("a stop moves to another day from its edit window, and two days swap", async () => {
  await page.eval(`planner.applyState({ ...${JSON.stringify(PADUA_MILANO)}, itinerary: { summary: "", totalEstimatedCost: 0, days: [
      { date: "2027-09-14", city: "Padua", title: "Chapels", estimatedCost: 0, items: [{ time: "10:00", place: "Cappella degli Scrovegni", description: "" }, { time: "15:00", place: "Palazzo della Ragione", description: "", cost: 6 }] },
      { date: "2027-09-15", city: "Padua", title: "Markets", estimatedCost: 0, items: [{ time: "09:00", place: "Piazza delle Erbe", description: "" }, { time: "18:00", place: "Caffè Pedrocchi", description: "" }] } ] } })`);
  await page.waitFor(`!!document.querySelector('[data-stop-edit="0-1"]')`, 10000, "the stops");
  await page.eval(`document.querySelector('[data-stop-edit="0-1"]').click()`);
  await page.waitFor(`!!document.querySelector('dialog.stop-edit [data-f="day"]')`, 3000, "the edit window");
  await page.eval(`(() => { const d = document.querySelector('dialog.stop-edit'); d.querySelector('[data-f="day"]').value = "1"; d.querySelector("[data-se-save]").click(); })()`);
  await page.waitFor(`planner.state().itinerary.days[1].items.length === 3`, 3000, "the stop on day 2");
  assert.deepEqual(await page.eval(`planner.state().itinerary.days[1].items.map((x) => x.place)`), ["Piazza delle Erbe", "Palazzo della Ragione", "Caffè Pedrocchi"], "in time order");
  assert.equal(await page.eval(`planner.state().itinerary.days[1].estimatedCost`), 6);
  assert.equal(await page.eval(`planner.state().itinerary.days[0].estimatedCost`), 0);
  // Swap: the days trade what they do; the dates stay.
  await page.eval(`document.querySelector('[data-swap="0"]').click()`);
  await page.waitFor(`!!document.querySelector("dialog.ask-dialog select")`, 3000, "the swap question");
  await page.eval(`document.querySelector("dialog.ask-dialog form").requestSubmit()`);
  await page.waitFor(`planner.state().itinerary.days[0].title === "Markets"`, 3000, "the swapped days");
  assert.deepEqual(await page.eval(`planner.state().itinerary.days.map((d) => d.date + " " + d.title)`), ["2027-09-14 Markets", "2027-09-15 Chapels"]);
});

const NO_KEYS = { anthropic: { set: false }, openai: { set: false }, openrouter: { set: false }, gemini: { set: false } };
const SX_NONE = { installed: false, linked: false, running: false, container: "", docker: "missing", busy: false, platform: "win32", job: null };

test("the quick start shows what's there and what's missing; without Claude Code the model menu has no Claude", async () => {
  await page.eval(`window.__e2e.setup = { claude: false, keys: ${JSON.stringify(NO_KEYS)}, ollama: { installed: true, running: true }, localModels: 0,
    search: "auto", braveKey: false, searxngUrl: "", searxng: ${JSON.stringify(SX_NONE)} }; document.querySelector("#quickstartBtn").click()`);
  await page.waitFor(`/Ready to plan by hand/.test(document.querySelector(".qs-hero h2")?.textContent || "")`, 5000, "the checks");
  // Four steps, one page at a time. Without a model (plans can still be made by hand) it opens on the model, which says there's none yet.
  assert.deepEqual(await page.eval(`[...document.querySelectorAll(".qs-step")].map((b) => b.textContent.replace(/\\s+/g, " ").trim())`),
    ["1 A model to plan withNone yet", "2 Your first tripFour steps to a plan", "3 Web researchOnly for local models", "4 Make it yoursOptional"]);
  assert.deepEqual(await page.eval(`[document.querySelector(".qs-pane").dataset.pane, document.querySelector(".qs-step.on").dataset.step, document.querySelector("#qsBack").hidden, document.querySelector("#qsNext").hidden]`), ["model", "model", true, false]);
  const opts = await page.eval(`[...document.querySelectorAll(".qs-opt-head")].map((h) => h.textContent.replace(/\\s+/g, " ").trim())`);
  assert.match(opts[0], /Claude Code.*Not found/);
  assert.match(opts[1], /Local models \(Ollama, Strata\).*Running, no model yet/);
  assert.deepEqual(await page.eval(`[document.querySelectorAll("#qsKeys [data-kf]").length, document.querySelector(".qs-fold").open]`), [4, true], "the API key inputs (Gemini, Anthropic, OpenAI, OpenRouter), unfolded while there's nothing to plan with");
  // Next: the first trip's four steps, and what to do with a plan.
  await page.eval(`document.querySelector("#qsNext").click()`);
  assert.deepEqual(await page.eval(`[document.querySelector(".qs-pane").dataset.pane, document.querySelectorAll(".qs-trip-step").length, document.querySelectorAll(".qs-more-item").length, document.querySelector("#qsBack").hidden]`), ["trip", 4, 4, false]);
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/quickstart.png`);
  // Web research; choosing SearXNG shows its steps (Docker first).
  await page.eval(`document.querySelector('[data-step="research"]').click()`);
  await page.eval(`document.querySelector('[data-search="searxng"]').click()`);
  await page.waitFor(`document.querySelectorAll("#qsSearxng .sx-step").length === 5`, 5000, "the SearXNG steps");
  assert.match(await page.eval(`document.querySelector("#qsSearxng .sx-step").textContent`), /Docker installed/);
  await page.eval(`fetch("/api/settings", { method: "POST", body: JSON.stringify({ tune: { search: "auto" } }) })`);
  // The last step has no Next: "Start planning" closes the guide (from any step).
  await page.eval(`document.querySelector('[data-step="extras"]').click()`);
  assert.deepEqual(await page.eval(`[document.querySelector("#qsNext").hidden, document.querySelector("#qsDone").classList.contains("solid")]`), [true, true]);
  await page.eval(`document.querySelector("#qsDone").click()`);
  assert.equal(await page.eval(`document.querySelector("#quickstartDialog").open`), false);
  // A model with no Claude Code: no Claude in the menu, and the trip switches to a model that's there.
  await page.eval(`window.__e2e.models = { claude: false, local: [{ id: "local|ollama|http://x|qwen3:8b", name: "qwen3:8b", server: "Ollama" }], cloud: [], keys: ${JSON.stringify(NO_KEYS)}, errors: {}, ollama: { installed: true, running: true } };
    document.querySelector("#refreshModels").click()`);
  await page.waitFor(`![...document.querySelectorAll("#model option")].some((o) => o.value === "opus")`, 5000, "no Claude");
  assert.equal(await page.eval(`planner.state().model`), "local|ollama|http://x|qwen3:8b");
  await page.eval(`window.__e2e.models = null; window.__e2e.setup = null; planner.state().model = "default"; document.querySelector("#refreshModels").click()`);
});

test("Your trips: cards with a route sketch, grouped coming up / past by year, filtered, searched, and as a table", async () => {
  const card = (name, start, end, extra = {}) => ({ name, savedAt: "2026-01-01T00:00:00Z", title: "", cities: ["Padua", "Milano"], start, end, nights: 4, travelers: 2, days: 0, cost: 0, currency: "EUR",
    countries: [{ cc: "it", country: "Italy" }], route: [[45.4, 11.88], [45.46, 9.19]], dots: [], bookings: 0, mustSees: 0, ...extra });
  await page.eval(`window.__e2e.trips = ${JSON.stringify([
    card("Italy 2099", "2099-05-01", "2099-05-05", { days: 5 }),
    card("Lakes 2024", "2024-06-01", "2024-06-05", { cities: ["Lucerne", "Bregenz"], countries: [{ cc: "ch", country: "Switzerland" }, { cc: "at", country: "Austria" }] }),
    card("Someday", "", "", { route: [], nights: 0 }),
  ])}; document.querySelector("#openTrips").click()`);
  await page.waitFor(`document.querySelectorAll("#tripsBody .trip-card").length === 3`, 5000, "the cards");
  assert.deepEqual(await page.eval(`[...document.querySelectorAll(".trips-group")].map((g) => g.firstChild.textContent)`), ["Coming up", "2024", "No dates yet"]);
  assert.ok(await page.eval(`!!document.querySelector('.trip-card[data-name="Italy 2099"] .pv-route')`), "the route is drawn");
  assert.match(await page.eval(`document.querySelector('.trip-card[data-name="Lakes 2024"] .tc-when').textContent`), /years? ago/);
  assert.match(await page.eval(`document.querySelector("#tripsMeta").textContent`), /3 trips · 3 countries/);
  await page.eval(`document.querySelector('[data-filter="past"]').click()`);
  assert.deepEqual(await page.eval(`[...document.querySelectorAll("#tripsBody .trip-card")].map((c) => c.dataset.name)`), ["Lakes 2024"]);
  await page.eval(`document.querySelector('[data-filter="all"]').click(); (() => { const s = document.querySelector("#tripsSearch"); s.value = "austria"; s.dispatchEvent(new Event("input")); })()`);
  assert.deepEqual(await page.eval(`[...document.querySelectorAll("#tripsBody .trip-card")].map((c) => c.dataset.name)`), ["Lakes 2024"], "found by country");
  await page.eval(`(() => { const s = document.querySelector("#tripsSearch"); s.value = ""; s.dispatchEvent(new Event("input")); })(); document.querySelector('[data-view="table"]').click()`);
  assert.equal(await page.eval(`document.querySelectorAll("#tripsBody .trip-row").length`), 3, "the table");
  await page.eval(`document.querySelector('[data-view="grid"]').click(); document.querySelector("#tripsDialog").close(); window.__e2e.trips = null`);
});

test("columns can be hidden and the map can fill the window; a phone shows one section at a time, with a bar of days", async () => {
  // Long enough to scroll on a phone (the bar of days shows once the days come up).
  const days = Array.from({ length: 4 }, (_, i) => ({ date: `2027-09-1${4 + i}`, city: i < 2 ? "Padua" : "Milano", title: "", estimatedCost: 0,
    items: ["Cappella degli Scrovegni", "Basilica", "Caffe Pedrocchi", "Palazzo della Ragione"].map((place, k) => ({ time: `1${k}:00`, place, description: "A while there, with a longer note about it to fill the line.", kind: "sight" })) }));
  await page.eval(`planner.applyState({ ...${JSON.stringify(PADUA_MILANO)}, itinerary: { summary: "", totalEstimatedCost: 0, days: ${JSON.stringify(days)} } })`);
  const shown = (sel) => `getComputedStyle(document.querySelector(${JSON.stringify(sel)})).display !== "none"`;
  await page.eval(`document.querySelector('[data-pane="settings"]').click()`);
  assert.equal(await page.eval(shown(".settings")), false, "the trip column is hidden");
  await page.eval(`document.querySelector("#mapFullBtn").click()`);
  assert.deepEqual(await page.eval(`[${shown(".settings")}, ${shown("#output")}, ${shown(".map-panel")}]`), [false, false, true], "only the map");
  await page.eval(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))`);
  assert.deepEqual(await page.eval(`[${shown(".settings")}, ${shown("#output")}]`), [false, true], "back to how it was");
  await page.eval(`document.querySelector('[data-pane="settings"]').click()`);
  assert.equal(await page.eval(`document.querySelector("main").style.gridTemplateColumns`), "", "all columns: the page's own layout");
  await page.setViewport(390, 844);
  try {
    await page.waitFor(`${shown(".m-tabs")} && ${shown("#output")} && !(${shown(".settings")})`, 5000, "the phone's plan tab");
    await page.eval(`window.scrollTo(0, document.body.scrollHeight)`);
    await page.waitFor(`!document.querySelector("#mDayBar").hidden && document.querySelectorAll("#mDayBar [data-day]").length === 4`, 5000, "the bar of days");
    await page.eval(`document.querySelector('[data-tab="map"]').click()`);
    assert.deepEqual(await page.eval(`[${shown(".map-panel")}, ${shown("#output")}, document.querySelector("#mDayBar").hidden]`), [true, false, true]);
    // The chat is a tab of its own: in place of the others, with the tabs still there to leave it.
    await page.eval(`document.querySelector("[data-tab-chat]").click()`);
    await page.waitFor(`document.querySelector("[data-tab-chat]").classList.contains("on") && !(${shown(".map-panel")})`, 5000, "the chat's tab");
    assert.deepEqual(await page.eval(`[${shown(".settings")}, ${shown("#output")}, document.querySelectorAll(".m-tabs .on").length,
      document.querySelector("#chatPanel").getBoundingClientRect().bottom <= document.querySelector(".m-tabs").getBoundingClientRect().top]`), [false, false, 1, true]);
    await page.eval(`document.querySelector('[data-tab="output"]').click()`);
    await page.waitFor(`document.querySelector("#chatPanel").hidden && ${shown("#output")}`, 5000, "back from the chat");
  } finally { await page.setViewport(1500, 950); }
});

test("the chat can ask with answers to pick from; the one picked is sent as the next message", async () => {
  await page.eval(`planner.applyState({ ...${JSON.stringify(PADUA_MILANO)}, chat: [] })`);
  await page.eval(`if (document.querySelector("#chatPanel").hidden) document.querySelector("#chatBtn").click()`);
  await page.eval(`window.__e2e.companion = { answer: "To bring the transport up to date I need to know one thing.", question: { q: "How do you get around?", options: ["Public transport and the odd taxi", "By car"] } };
    (() => { const q = document.querySelector("#cpQ"); q.value = "bring my trip up to date"; q.dispatchEvent(new Event("input")); document.querySelector("#cpSend").click(); })()`);
  // Two answers and "Other" last, as radio rows at the top of the message box.
  await page.waitFor(`document.querySelectorAll("#cpBox .cp-ask .cp-opt[role=radio]").length === 3`, 10000, "the question's answers");
  assert.match(await page.eval(`document.querySelector(".cp-ask").textContent`), /How do you get around\?/);
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/question.png`, ".cp-ask");
  await page.eval(`window.__e2e.companion = { answer: "Got it, by car." }; document.querySelectorAll(".cp-ask .cp-opt")[1].click()`);
  await page.waitFor(`window.__e2e.companionAsked.question === "By car"`, 10000, "the answer sent");
  await page.waitFor(`document.querySelectorAll("#cpLog .rc-msg.ai:not(.pending)").length === 2`, 10000, "the reply");
  assert.match(await page.eval(`document.querySelector("#cpLog .cp-ask-done").textContent`), /By car/, "the card says what they answered");
  assert.equal(await page.eval(`document.querySelectorAll(".cp-ask:not(.closing) .cp-opt").length`), 0, "no answers to pick any more");
  assert.match(await page.eval(`JSON.stringify(window.__e2e.companionAsked.history)`), /Asked: How do you get around\?/);
  await page.eval(`document.querySelector("#cpClose").click(); window.__e2e.companion = null`);
});

test("the map's search: nearby suggestions, a kind of place in view as pins and a list in the sidebar, and the last searches", async () => {
  await page.eval(`planner.map().setView([53.8655, 10.6866], 14, { animate: false }); 0`);
  const hall = { lat: 53.8653, lng: 10.6855, name: "Stadtverwaltung", label: "Stadtverwaltung, Lübeck, Germany", country: "Germany", cc: "de", kind: "townhall", type: "Town hall", address: "Marktplatz 1", id: "N1" };
  const office = { lat: 53.8600, lng: 10.6810, name: "Kreisverwaltung", label: "Kreisverwaltung, Lübeck, Germany", country: "Germany", cc: "de", kind: "townhall", type: "Town hall", id: "N2" };
  const full = { ...hall, hours: "Mo,We 08:00-18:00", open: { now: false, until: "08:00", day: "Mon" }, website: "https://example.com/hall", facts: ["Wheelchair access"] };
  await page.eval(`window.__e2e.suggest = [{ lat: 53.88, lng: 10.76, name: "Rathaus", label: "Rathaus, Nordhof, Germany", country: "Germany", cc: "de", kind: "building" }];
    window.__e2e.area = (what, q, ids) => what === "kinds" ? ${JSON.stringify([hall, office])} : what === "details" ? [${JSON.stringify(full)}] : [];
    window.__e2e.place = { hit: ${JSON.stringify(full)}, pictures: "on", about: { text: "The town hall on the main square.", url: "https://en.wikipedia.org/wiki/Example", title: "Town hall" },
      picture: { url: "data:image/gif;base64,R0lGODlhAQABAAAAACw=", page: "https://commons.wikimedia.org/wiki/File:Example.jpg", title: "Town hall", author: "Someone", licence: "CC BY-SA 4.0" }, photos: [] }`);
  const type = (t) => page.eval(`(() => { const i = document.querySelector("#mapSearch input"); i.focus(); i.value = ${JSON.stringify(t)}; i.dispatchEvent(new Event("input")); })()`);
  const key = (k) => page.eval(`document.querySelector("#mapSearch input").dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(k)}, bubbles: true }))`);
  // The map has no zoom buttons: the search is at its left edge.
  assert.equal(await page.eval(`document.querySelectorAll("#map .leaflet-control-zoom").length`), 0);
  // As they type: the kind of place it means first, then the places of that name with how far they are.
  await type("rathaus");
  await page.waitFor(`!!document.querySelector("#mapSearch ul li[data-r]")`, 5000, "the suggestions");
  assert.match(await page.eval(`document.querySelector("#mapSearch li[data-area]").textContent`), /Town halls.*search in this area/);
  assert.match(await page.eval(`document.querySelector("#mapSearch li[data-r] small").textContent`), /^\d+(\.\d)? km$/);
  // Enter: the town halls in view, as red dots and as a list in the sidebar that stays open; their details come after.
  await key("Enter");
  await page.waitFor(`document.querySelectorAll("#mapSearch .ps-cards li").length === 2 && !!document.querySelector("#mapSearch .ps-hours")`, 5000, "the results with their details");
  assert.equal(await page.eval(`document.querySelectorAll("#map .ps-pin .ps-dot").length`), 2);
  assert.match(await page.eval(`document.querySelector("#mapSearch .ps-count").textContent`), /2 · Town halls/);
  const first = await page.eval(`document.querySelector("#mapSearch .ps-cards li").textContent.replace(/\\s+/g, " ")`);
  assert.match(first, /Stadtverwaltung\s*Town hall · Marktplatz 1\s*Closed · Opens 08:00 Mon\s*Wheelchair access/);
  assert.equal(await page.eval(`document.querySelector("#mapSearch .ps-cards li a.ps-act").href`), "https://example.com/hall");
  assert.deepEqual(await page.eval(`[document.querySelector("#mapSearch .ps-panel").hidden, document.querySelector("#mapSearch").classList.contains("open")]`), [false, true]);
  // A card pointed at lights its pin (the dot becomes a drop pin).
  await page.eval(`document.querySelector("#mapSearch .ps-cards li").dispatchEvent(new MouseEvent("mouseover", { bubbles: true }))`);
  assert.equal(await page.eval(`document.querySelectorAll("#map .ps-pin.on").length`), 1);
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/map-search.png`);
  // Clicked: the place panel takes the list's place, with what's known about the place, its picture and the add form.
  await page.eval(`document.querySelector("#mapSearch .ps-cards li").click()`);
  await page.waitFor(`!!document.querySelector("#mapSearch .plc [data-to-add]") && !!document.querySelector("#mapSearch .plc [data-hero] img")`, 5000, "the place panel with its picture");
  assert.deepEqual(await page.eval(`[document.querySelector(".plc [data-title]").textContent, document.querySelector(".plc [data-sub]").textContent, document.querySelector(".plc [data-open]").textContent, document.querySelector(".plc [data-site]").href,
    document.querySelector(".plc [data-about]").textContent.includes("main square"), document.querySelector(".plc [data-hero] a").textContent, document.querySelector("#mapSearch .ps-panel").hidden, window.__e2e.placeAsked.at(-1).id]`),
  ["Stadtverwaltung", "Town hall · Marktplatz 1", "Closed · Opens 08:00 Mon", "https://example.com/hall", true, "Someone · CC BY-SA 4.0", true, "N1"]);
  assert.deepEqual(await page.eval(`[document.querySelectorAll("#map .ps-pin.picked").length, document.querySelectorAll("#map .ps-pin").length, document.querySelectorAll(".leaflet-popup").length]`), [1, 2, 0]);
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/map-place.png`);
  // Back: the list again, nothing picked.
  // (The place's name is in the field meanwhile; the arrow at its left goes back.)
  assert.equal(await page.eval(`document.querySelector("#mapSearch input").value`), "Stadtverwaltung");
  await page.eval(`document.querySelector("#mapSearch .ps-backbtn").click()`);
  assert.equal(await page.eval(`document.querySelector("#mapSearch input").value`), "rathaus");
  assert.deepEqual(await page.eval(`[document.querySelector("#mapSearch .ps-panel").hidden, document.querySelector("#mapSearch .ps-place").hidden, document.querySelectorAll("#map .ps-pin.picked").length]`), [false, true, 0]);
  // A click on the map opens the panel for that spot, with its own pin; adding it makes it a must-see place and closes the panel.
  await page.eval(`window.__e2e.reverse = { name: "Old Tower", label: "Old Tower, Turmgasse, Lübeck, Germany", short: "Turmgasse, Lübeck, Germany", city: "Lübeck", cc: "de", id: "W7", kind: "attraction",
      options: [{ name: "Old Tower", level: "place", id: "W7", kind: "attraction" }, { name: "Lübeck", level: "town" }] };
    window.__e2e.place = { photos: [], pictures: "off" };
    planner.map().setZoom(17, { animate: false }); planner.map().fire("click", { latlng: planner.map().getCenter() }); 0`);
  await page.waitFor(`document.querySelector(".plc [data-title]")?.textContent === "Old Tower"`, 5000, "the clicked spot's panel");
  assert.deepEqual(await page.eval(`[document.querySelectorAll("#map .ps-pin.picked").length, document.querySelectorAll(".plc [data-options] button").length, !document.querySelector(".plc [data-pics-on]").hidden, window.__e2e.placeAsked.at(-1).id]`), [1, 2, true, "W7"]);
  await page.eval(`document.querySelector(".plc [data-to-add]").click()`);
  assert.equal(await page.eval(`document.querySelector(".add-dialog[open] [name=placeName]").value`), "Old Tower");
  await page.eval(`document.querySelector(".add-dialog[open] .add-form").requestSubmit()`);
  await page.waitFor(`planner.state().customPlaces.some((p) => p.title === "Old Tower")`, 5000, "the place added");
  assert.deepEqual(await page.eval(`[document.querySelector("#mapSearch .ps-place").hidden, document.querySelector("#mapSearch .ps-panel").hidden]`), [true, false]);
  // Cleared: the pins go; the empty field offers the search again, and the common kinds of place.
  await page.eval(`document.querySelector("#mapSearch .ps-clear").click(); document.querySelector("#mapSearch input").dispatchEvent(new Event("focus")); 0`);
  assert.deepEqual(await page.eval(`[document.querySelectorAll("#map .ps-pin").length, document.querySelector("#mapSearch li[data-recent] b").textContent, document.querySelectorAll("#mapSearch .ps-kinds button").length > 4, document.querySelector("#mapSearch").classList.contains("open")]`), [0, "rathaus", true, false]);
  await page.eval(`document.querySelector("#mapSearch li[data-recent]").click()`);
  await page.waitFor(`document.querySelectorAll("#map .ps-pin").length === 2`, 5000, "the search done again");
});

test("no errors in the page", () => {
  assert.deepEqual(page.errors, []);
});

test("the games window: start, pause, game over keeps the best score in the browser, not in the trip", async () => {
  await page.eval(`document.querySelector("#gamesBtn").click()`);
  await page.waitFor(`!document.querySelector(".games").hidden && /Start/.test(document.querySelector("#gmGo")?.textContent)`, 5000, "the start screen");
  await page.eval(`document.querySelector("#gmGo").click()`);
  assert.equal(await page.eval(`document.querySelector("#gmOver").hidden`), true);
  // Space pauses, and the button says Resume.
  await page.eval(`document.body.dispatchEvent(new KeyboardEvent("keydown", { code: "Space", key: " ", bubbles: true }))`);
  await page.waitFor(`/Resume/.test(document.querySelector("#gmPause").textContent) && /Paused/.test(document.querySelector("#gmOver").textContent)`, 3000, "paused");
  // The snake runs into the wall: game over, and the best score goes to localStorage.
  await page.eval(`document.querySelector("#gmPause").click()`);
  await page.waitFor(`/Game over/.test(document.querySelector("#gmOver").textContent)`, 8000, "game over");
  assert.equal(await page.eval(`JSON.parse(localStorage.getItem("trip-planner-game-best") || "{}").snake ?? 0`), 0);
  assert.ok(!JSON.stringify(await page.eval(`planner.state()`)).includes("game"));
  // Another game, and the window closes.
  await page.eval(`document.querySelector('.gm-tab[data-game="blocks"]').click()`);
  await page.waitFor(`/Blocks/.test(document.querySelector("#gmOver").textContent)`, 3000, "blocks start screen");
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/games.png`, ".games");
  await page.eval(`document.querySelector("#gmClose").click()`);
  assert.equal(await page.eval(`document.querySelector(".games").hidden`), true);
});

test("Changes: one change is put back as it was before (asked first), and the rest of the trip stays", async () => {
  const name = "Put back test";
  try {
    const first = { ...PADUA_MILANO, saveName: name, itinerary: { summary: "Plan", totalEstimatedCost: 0, days: [
      { date: "2027-09-14", city: "Padua", title: "Padua", estimatedCost: 0, items: [{ time: "15:00", place: "Cappella degli Scrovegni", description: "" }] },
      { date: "2027-09-15", city: "Padua", title: "Padua", estimatedCost: 0, items: [{ time: "10:00", place: "Basilica", description: "" }] },
    ] } };
    const second = structuredClone(first);
    second.itinerary.days[1].items = [{ time: "11:00", place: "Prato della Valle", description: "" }];
    second.itinerary.days[0].items[0].time = "16:00";
    const put = (t) => page.eval(`fetch("/api/saves/${encodeURIComponent(name)}", { method: "PUT", body: JSON.stringify(${JSON.stringify(t)}) }).then((r) => r.json())`);
    await put(first);
    const saved = await put(second);
    assert.equal(saved.log.length, 2, "both days' changes are in the history");
    await trip({ ...second, log: saved.log, edits: saved.edits });
    await page.waitFor(`!document.querySelector("#historyBtn").hidden`, 5000, "the Changes button");
    await page.eval(`document.querySelector("#historyBtn").click()`);
    await page.waitFor(`document.querySelectorAll(".collab-history [data-ch-back]").length === 2`, 5000, "Put back on each change");
    // Each change says exactly what it did, and the button that goes to the part says so.
    await page.waitFor(`document.querySelectorAll(".collab-history .chd-new").length >= 2`, 5000, "the changes line by line");
    const lines = await page.eval(`[...document.querySelectorAll(".collab-history .ch-row")].map((li) => li.querySelector(".ch-detail").textContent)`);
    assert.ok(lines.some((t) => /Added\s*11:00 Prato della Valle/.test(t) && /Removed\s*10:00 Basilica/.test(t)), lines.join(" | "));
    assert.ok(lines.some((t) => /Cappella degli Scrovegni: time\s*15:00\s*→\s*16:00/.test(t)), lines.join(" | "));
    assert.match(await page.eval(`document.querySelector(".collab-history [data-ch-show]").textContent`), /Go to/);
    if (process.env.SHOT) await page.screenshot(process.env.SHOT, ".collab-history");
    // Day 2's change goes back; the question says what that does.
    await page.eval(`[...document.querySelectorAll(".collab-history .ch-list li")].find((li) => /Day 2/.test(li.textContent)).querySelector("[data-ch-back]").click()`);
    await page.waitFor(`!!document.querySelector(".ask-dialog[open]")`, 5000, "the question");
    assert.match(await page.eval(`document.querySelector(".ask-dialog[open]").textContent`), /Put Day 2 · Padua back\?[\s\S]*added Basilica; removed Prato della Valle/);
    await answerAsk();
    await page.waitFor(`planner.state().itinerary.days[1].items[0]?.place === "Basilica"`, 5000, "day 2 as it was");
    assert.equal(await page.eval(`planner.state().itinerary.days[0].items[0].time`), "16:00", "day 1 keeps its change");
    // (Taken away when its "close" event comes, a moment after: on a slow machine not yet when the day is back.)
    await page.waitFor(`!document.querySelector(".collab-history")`, 5000, "the history closed");
  } finally {
    await page.eval(`fetch("/api/saves/${encodeURIComponent(name)}", { method: "DELETE" })`);
  }
});

test("Balance: every day's load side by side, the heavy day marked, and a click goes to the day", async () => {
  await trip({ ...PADUA_MILANO, pace: "relaxed (2-3 main stops per day, late starts)", dailyBudget: 50, travelers: 1, itinerary: { summary: "Plan", totalEstimatedCost: 240, days: [
    { date: "2027-09-14", city: "Padua", title: "Padua", estimatedCost: 40, items: [{ time: "15:00", place: "Cappella degli Scrovegni", description: "" }, { time: "19:00", place: "Dinner", kind: "meal", description: "" }] },
    { date: "2027-09-15", city: "Padua", title: "Padua", estimatedCost: 200, items: ["09:00", "10:00", "11:00", "12:00", "14:00", "15:00", "16:00"].map((time, i) => ({ time, place: "Stop " + (i + 1), description: "" })) },
  ] } });
  await page.waitFor(`!!document.querySelector('[data-section="balance"]')`, 5000, "the Balance button");
  await page.eval(`document.querySelector('[data-section="balance"]').click()`);
  await page.waitFor(`document.querySelectorAll("#sectionDialog[open] .bal-table tbody tr").length === 2`, 5000, "a row per day");
  assert.deepEqual(await page.eval(`[...document.querySelectorAll(".bal-table tbody tr")].map((r) => [r.classList.contains("heavy"), [...r.querySelectorAll(".bal-cell.over")].length])`), [[false, 0], [true, 2]], "day 2 has too many stops and costs too much");
  assert.match(await page.eval(`document.querySelector("#sectionMeta").textContent`), /1 day stands out/);
  if (process.env.SHOT) await page.screenshot(process.env.SHOT, "#sectionDialog");
  await page.eval(`document.querySelectorAll(".bal-table tbody tr")[1].click()`);
  await page.waitFor(`!document.querySelector("#sectionDialog").open && document.querySelector("#day-1").classList.contains("selected")`, 5000, "day 2 picked");
});

test("the journal: written in the phone file (travelers named and parts set there), brought into the app, worked out into the day as it went, and shown under Actual", async () => {
  const today = new Date().toLocaleDateString("sv");
  await page.eval(`planner.applyState({ ...${JSON.stringify(PADUA_MILANO)}, travelers: 2, people: undefined, currency: "EUR", expenses: undefined, journal: undefined, actual: undefined,
    itinerary: { summary: "", destination: "Padua", totalEstimatedCost: 12, days: [
      { date: "${today}", city: "Padua", title: "Chapels", estimatedCost: 12, items: [{ time: "10:00", place: "Cappella degli Scrovegni", description: "" }, { time: "13:00", place: "Caffè Pedrocchi", description: "", cost: 12, kind: "meal" }] } ] } })`);
  await page.waitFor(`!!document.querySelector(".item")`, 10000, "the plan");
  await page.eval(`(() => { Object.keys(localStorage).filter((k) => k.startsWith("trip-phone:")).forEach((k) => localStorage.removeItem(k)); const f = document.createElement("iframe"); f.id = "phoneFile"; f.style.cssText = "width:400px;height:820px"; f.srcdoc = planner.offlineHtml(); document.body.append(f); })()`);
  const doc = `document.getElementById("phoneFile").contentDocument`, win = `document.getElementById("phoneFile").contentWindow`;
  await page.waitFor(`${doc}?.querySelector("#vToday:not([hidden]) [data-journal]")`, 5000, "the journal box under Today");
  // The day's entry, in their own words; and the castle ticked.
  await page.eval(`(() => { const t = ${doc}.querySelector("[data-journal]"); t.value = "Skipped the chapel. Went to the market, I paid 30 for lunch."; t.dispatchEvent(new Event("input")); const b = ${doc}.querySelector('#vToday [data-done="1"]'); b.checked = true; b.dispatchEvent(new Event("change")); })()`);
  assert.equal(await page.eval(`${doc}.querySelector("[data-journal]").value`), "Skipped the chapel. Went to the market, I paid 30 for lunch.", "the entry stays when the day is drawn again");
  assert.equal(await page.eval(`${doc}.querySelector("[data-journal-send]").hidden`), false, "not in the app yet");
  // An expense: the trip has no names, so the sheet asks for them first; then who paid and each one's part.
  await page.eval(`${doc}.querySelector("#vToday [data-other]").click()`);
  await page.waitFor(`${doc}.querySelectorAll(".ph-sheet[open] [data-name]").length === 1`, 3000, "the names field");
  assert.equal(await page.eval(`!!${doc}.querySelector(".ph-sheet form").paidBy`), false);
  await page.eval(`(() => { ${doc}.querySelector(".ph-sheet [data-name]").value = "Mia, Tom";${doc}.querySelector(".ph-sheet [data-names]").click(); })()`);
  await page.waitFor(`!!${doc}.querySelector(".ph-sheet[open] form")?.paidBy`, 3000, "who paid, once they have names");
  await page.eval(`(() => { const f = ${doc}.querySelector(".ph-sheet form"); f.what.value = "Lunch"; f.amount.value = "30"; f.amount.dispatchEvent(new Event("input")); f.paidBy.value = "Mia"; f.paidBy.dispatchEvent(new Event("change"));
    const s = f.querySelector('[data-share="Tom"]'); s.value = "10"; s.dispatchEvent(new Event("input")); })()`);
  assert.match(await page.eval(`${doc}.querySelector('[data-person="Tom"] [data-amt]').textContent`), /10\.00.*owes Mia/, "Tom's part as typed");
  assert.match(await page.eval(`${doc}.querySelector('[data-person="Mia"] [data-amt]').textContent`), /20\.00/, "Mia has the rest");
  if (process.env.SHOT) await page.screenshot(process.env.SHOT.replace(".png", "-phone.png"), "#phoneFile");
  await page.eval(`${doc}.querySelector(".ph-sheet form").requestSubmit()`);
  // Send: one file with the journal, the ticks, the expense and the names.
  await page.eval(`(() => { const w = ${win}; Object.defineProperty(w.navigator, "canShare", { value: undefined, configurable: true }); const make = w.URL.createObjectURL.bind(w.URL); w.URL.createObjectURL = (f) => { w.__sent = f; return make(f); }; ${doc}.querySelector("#vToday [data-send]").click(); })()`);
  await page.waitFor(`!!${win}.__sent`, 3000, "the file to send");
  const sent = await page.eval(`${win}.__sent.text()`);
  assert.deepEqual(JSON.parse(sent).journal[today].done, ["Caffè Pedrocchi"]);
  assert.equal(await page.eval(`${doc}.querySelector("[data-journal-send]").hidden`), true, "sent");
  await page.eval(`document.getElementById("phoneFile").remove()`);

  // In the app: Journal → Import from phone.
  await page.eval(`document.querySelector("[data-journal]").click()`);
  await page.waitFor(`document.querySelector(".journal-dialog")?.open && !!document.querySelector("[data-jr-import]")`, 5000, "the Journal window");
  await page.eval(`(() => { const i = document.querySelector("[data-jr-import]"), dt = new DataTransfer(); dt.items.add(new File([${JSON.stringify(sent)}], "phone.json", { type: "application/json" })); i.files = dt.files; i.dispatchEvent(new Event("change")); })()`);
  await page.waitFor(`!!planner.state().journal?.["${today}"]`, 3000, "the entry in the app");
  assert.deepEqual(await page.eval(`planner.state().people`), ["Mia", "Tom"], "the names given on the phone");
  assert.deepEqual(await page.eval(`(({ what, amount, paidBy, shares }) => ({ what, amount, paidBy, shares }))(Object.values(planner.state().expenses)[0])`), { what: "Lunch", amount: 30, paidBy: "Mia", shares: { Tom: 10 } });
  assert.match(await page.eval(`document.querySelector(".jr-day .jr-plan").textContent`), /Ticked on the phone: Caffè Pedrocchi/);

  // Work out the day: the entry and the plan go to the model; what comes back is the day as it went.
  await page.eval(`window.__e2e.journal = { day: { date: "${today}", city: "Padua", title: "Market day", estimatedCost: 30, from: planner.state().journal["${today}"].at, notes: "They skipped the chapel.",
    items: [{ time: "11:00", place: "Market", description: "Looked around.", kind: "activity" }, { time: "13:00", place: "Lunch at the market", description: "Mia paid.", kind: "meal", cost: 30 }],
    expenses: [{ what: "Souvenir", amount: 8, currency: "EUR", paidBy: "Tom", split: ["Tom"], kind: "shopping" }], unclear: ["what Tom had"] } }`);
  await page.eval(`document.querySelector("[data-jr-work]").click()`);
  await page.waitFor(`!!planner.state().actual?.["${today}"]`, 5000, "the day as it went");
  const asked = await page.eval(`window.__e2e.journalAsked`);
  assert.match(asked.text, /Skipped the chapel/);
  assert.deepEqual([asked.planned.items.length, asked.done, asked.people], [2, ["Caffè Pedrocchi"], ["Mia", "Tom"]]);
  assert.match(await page.eval(`document.querySelector(".jr-actual").textContent`), /Market day[\s\S]*Lunch at the market[\s\S]*Left open: what Tom had[\s\S]*Souvenir/);
  if (process.env.SHOT) await page.screenshot(process.env.SHOT, ".journal-dialog");
  // The expense it mentions goes to Costs only when they say so, once.
  await page.eval(`document.querySelector("[data-jr-add]").click()`);
  await page.waitFor(`Object.keys(planner.state().expenses).length === 2 && !document.querySelector("[data-jr-add]")`, 3000, "the souvenir in Costs");
  // An entry changed afterwards says so.
  await page.eval(`(() => { const t = document.querySelector("[data-jr-text]"); t.value += " Then gelato."; t.dispatchEvent(new Event("input")); t.dispatchEvent(new Event("change")); })()`);
  await page.waitFor(`!!document.querySelector(".jr-stale")`, 3000, "the entry changed since");
  await page.eval(`document.querySelector(".journal-dialog").close()`);

  // The itinerary: the plan as it was, and Actual shows the day as it went.
  assert.equal(await page.eval(`planner.state().itinerary.days[0].items[0].place`), "Cappella degli Scrovegni", "the plan is untouched");
  await page.waitFor(`!!document.querySelector('[data-actual="1"]')`, 3000, "the Planned / Actual switch");
  await page.eval(`document.querySelector('[data-actual="1"]').click()`);
  await page.waitFor(`!!document.querySelector(".actual-day .actual-tag.real")`, 3000, "the actual day");
  assert.match(await page.eval(`document.querySelector(".actual-day").textContent`), /Market day[\s\S]*Lunch at the market/);
  await page.eval(`document.querySelector('[data-actual="0"]').click()`);
  await page.waitFor(`!!document.querySelector('.item[data-k="0-0"]')`, 3000, "the plan again");
});

test("Actual: a day that has come went as planned, one still to come is only the plan, and a day changed by hand", async () => {
  await trip(PADUA_MILANO);
  const past = await page.eval(`(() => { const d = new Date(); d.setDate(d.getDate() - 1); return d.toLocaleDateString("sv"); })()`);
  await page.eval(`planner.applyState({ ...planner.state(), journal: undefined, actual: undefined, itinerary: { summary: "", totalEstimatedCost: 0, days: [
    day("${past}", "Padua", [stop("10:00", "Cappella degli Scrovegni", { kind: "sight", cost: 15 }), stop("13:00", "Lunch", { kind: "meal" })]),
    day("2099-09-15", "Padua", [stop("10:00", "Palazzo della Ragione", { kind: "sight" })]) ] } })`);
  await page.waitFor(`document.querySelectorAll("#output .item").length === 3`, 10000, "the plan");
  await page.eval(`document.querySelector('[data-actual="1"]').click()`);
  await page.waitFor(`document.querySelectorAll("#output .actual-day").length === 2`, 5000, "the days as they went");
  // The day gone by counts as it went (its places can be rated); the one to come is only the plan.
  assert.deepEqual(await page.eval(`[document.querySelector("#day-0").classList.contains("as-planned"), document.querySelector("#day-0 .actual-tag").textContent.trim(), document.querySelectorAll("#day-0 [data-thumbs]").length,
    document.querySelector("#day-1").classList.contains("as-planned"), document.querySelector("#day-1 .actual-tag").textContent.trim(), document.querySelectorAll("#day-1 [data-thumbs]").length]`),
    [false, "went as planned", 1, true, "still to come", 0]);
  // Changed by hand: lunch was somewhere else and cost 24, and a stop was added; the plan stays as it was.
  await page.eval(`document.querySelector('[data-act-edit="${past}"]').click()`);
  await page.waitFor(`document.querySelectorAll(".act-edit [data-act-row]").length === 2`, 3000, "the day's editor");
  const type = (sel, v) => page.eval(`(() => { const i = document.querySelector(${JSON.stringify(sel)}); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event("input")); })()`);
  await type('[data-act-row="1"] [data-act-f="place"]', "Caffè Pedrocchi");
  await type('[data-act-row="1"] [data-act-f="cost"]', "24");
  await page.eval(`document.querySelector("[data-act-add]").click()`);
  await page.waitFor(`document.querySelectorAll(".act-edit [data-act-row]").length === 3`, 3000, "the new row");
  assert.equal(await page.eval(`document.querySelector('[data-act-row="1"] [data-act-f="place"]').value`), "Caffè Pedrocchi", "what was typed stays");
  await type('[data-act-row="2"] [data-act-f="place"]', "Prato della Valle");
  await type('[data-act-row="2"] [data-act-f="time"]', "16:00");
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/actual-edit.png`, "#day-0");
  await page.eval(`document.querySelector("[data-act-save]").click()`);
  await page.waitFor(`!!planner.state().actual?.["${past}"]`, 3000, "the day as it went");
  assert.deepEqual(await page.eval(`(({ items, byHand, kept, estimatedCost }) => ({ places: items.map((x) => x.place), byHand, kept, estimatedCost }))(planner.state().actual["${past}"])`),
    { places: ["Cappella degli Scrovegni", "Caffè Pedrocchi", "Prato della Valle"], byHand: true, kept: [0], estimatedCost: 39 });
  assert.equal(await page.eval(`planner.state().itinerary.days[0].items[1].place`), "Lunch", "the plan is untouched");
  await page.waitFor(`/changed by hand/.test(document.querySelector("#day-0 .actual-tag")?.textContent || "")`, 3000, "marked as changed by hand");
  // Back to the plan (asked first).
  await page.eval(`document.querySelector('[data-act-edit="${past}"]').click()`);
  await page.waitFor(`!!document.querySelector("[data-act-reset]")`, 3000, "Back to the plan");
  await page.eval(`document.querySelector("[data-act-reset]").click()`);
  await page.waitFor(`!!document.querySelector(".ask-dialog[open] button[type=submit]")`, 3000, "the question");
  await page.eval(`document.querySelector(".ask-dialog[open] button[type=submit]").click()`);
  await page.waitFor(`!planner.state().actual`, 3000, "the day as planned again");
  await page.eval(`document.querySelector('[data-actual="0"]').click()`);
  await page.waitFor(`!!document.querySelector('.item[data-k="0-0"]')`, 3000, "the plan again");
});

test("a split day's groups by hand: a stop dragged into a group and out again, and who was in which group", async () => {
  await trip(PADUA_MILANO);
  await page.eval(`planner.applyState({ ...planner.state(), travelers: 4, people: undefined, journal: undefined, actual: undefined, itinerary: { summary: "", totalEstimatedCost: 0, days: [
    day("2027-09-14", "Padua", [stop("09:00", "Cappella degli Scrovegni"),
      stop("11:00", "Palazzo della Ragione", { group: "Group A", people: 2 }), stop("13:00", "Orto Botanico", { group: "Group A", people: 2 }),
      stop("11:00", "Prato della Valle", { group: "Group B", people: 2 }),
      stop("15:00", "Caffe Pedrocchi"), stop("19:00", "Dinner")]) ] } })`);
  await page.waitFor(`document.querySelectorAll("#output .track[data-g]").length === 2`, 10000, "the two groups");
  const stops = () => page.eval(`planner.state().itinerary.days[0].items.map((x) => [x.place, x.group || (x.who || []).join("+") || ""])`);
  // A stop's number dropped on something in the plan (the browser's own drag can't be driven from here).
  const drop = (place, onto) => page.eval(`(() => { const k = [...document.querySelectorAll("#output .item")].find((li) => li.querySelector(".name").textContent.includes(${JSON.stringify(place)})).dataset.k;
    const dt = new DataTransfer(); dt.setData("application/x-trip-stop", k);
    document.querySelector(${JSON.stringify(onto)}).dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt })); })()`);
  // Into Group B's column: Group B's stop now, after that group's last one; onto the day itself: everyone's again.
  await drop("Caffe Pedrocchi", '#output .track[data-g="Group B"] .item');
  assert.deepEqual(await stops(), [["Cappella degli Scrovegni", ""], ["Palazzo della Ragione", "Group A"], ["Orto Botanico", "Group A"], ["Prato della Valle", "Group B"], ["Caffe Pedrocchi", "Group B"], ["Dinner", ""]]);
  assert.equal(await page.eval(`planner.state().itinerary.days[0].items[4].people`), 2, "as many as the group");
  await drop("Caffe Pedrocchi", "#output .day .day-head");
  assert.deepEqual((await stops())[4], ["Caffe Pedrocchi", ""]);
  // Who was in which group: the travelers are named first, then everyone gets a group; none left empty.
  await page.eval(`document.querySelector('#output .track[data-g="Group A"] [data-track-who]').click()`);
  await page.waitFor(`!!document.querySelector(".group-people [data-gp-names]")`, 3000, "the names are asked for");
  await page.eval(`(() => { document.querySelector(".group-people [data-gp-names]").value = "Mia, Tom, Ava, Leo"; document.querySelector(".group-people [data-gp-named]").click(); })()`);
  await page.waitFor(`document.querySelectorAll(".group-people [data-gp-in]").length === 8`, 3000, "each group with the travelers to pick");
  const pick = (who, g) => page.eval(`document.querySelector('.group-people [data-gp-in="${g}"][data-gp-n="${who}"]').click()`);
  await pick("Mia", "Group A"); await pick("Tom", "Group A");
  await page.eval(`document.querySelector(".group-people [data-gp-save]").click()`);
  await page.waitFor(`/Nobody is in Group B/.test(document.querySelector(".group-people .cx-error")?.textContent || "")`, 3000, "a group without people is refused");
  await pick("Ava", "Group B"); await pick("Leo", "Group B");
  assert.equal(await page.eval(`!!document.querySelector(".group-people .cx-error")`), false, "said no longer once changed");
  assert.equal(await page.eval(`[...document.querySelectorAll('.group-people [data-gp-in].on')].map((b) => b.dataset.gpIn[6] + b.dataset.gpN).join()`), "AMia,ATom,BAva,BLeo");
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/group-people.png`, ".group-people");
  await page.eval(`document.querySelector(".group-people [data-gp-save]").click()`);
  await page.waitFor(`!document.querySelector(".group-people") && !!document.querySelector('#output .track[data-g="Mia + Tom"]')`, 5000, "the groups by name");
  assert.deepEqual(await stops(), [["Cappella degli Scrovegni", ""], ["Palazzo della Ragione", "Mia+Tom"], ["Prato della Valle", "Ava+Leo"], ["Orto Botanico", "Mia+Tom"], ["Caffe Pedrocchi", ""], ["Dinner", ""]]);
  // By name now: a stop dragged into a column is those people's; a column's people are ticked.
  await drop("Caffe Pedrocchi", '#output .track[data-g="Ava + Leo"] .track-head');
  assert.deepEqual((await stops()).find((s) => s[0] === "Caffe Pedrocchi"), ["Caffe Pedrocchi", "Ava+Leo"]);
  await page.eval(`document.querySelector('#output .track[data-g="Mia + Tom"] [data-track-who]').click()`);
  await page.waitFor(`document.querySelectorAll(".group-people [data-gp-tick]:checked").length === 2`, 3000, "the column's people ticked");
  await page.eval(`(() => { const c = document.querySelector('.group-people [data-gp-tick="Tom"]'); c.checked = false; c.dispatchEvent(new Event("change")); document.querySelector(".group-people [data-gp-save]").click(); })()`);
  await page.waitFor(`!document.querySelector(".group-people")`, 3000, "saved");
  assert.deepEqual((await stops()).filter((s) => s[1] === "Mia").map((s) => s[0]), ["Palazzo della Ragione", "Orto Botanico"]);
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/groups-by-name.png`, "#day-0");
  // More groups than people: one stays behind, three go out together and then each their own way. Picked for the
  // group they end up in, a person is in the group it came from too; taken out of that one, out of both.
  await page.eval(`planner.applyState({ ...planner.state(), itinerary: { summary: "", totalEstimatedCost: 0, days: [
    day("2027-09-14", "Padua", [stop("09:00", "Cappella degli Scrovegni"),
      stop("13:00", "Rest at the hotel", { group: "Group A", people: 1 }), stop("14:00", "Prato della Valle", { group: "Group B", people: 3 }),
      stop("17:00", "Back to hotel", { group: "Group B1", people: 1 }), stop("17:00", "Orto Botanico", { group: "Group B2", people: 1 }), stop("17:00", "Caffe Pedrocchi", { group: "Group B3", people: 1 })]) ] } })`);
  await page.waitFor(`document.querySelectorAll("#output .track[data-g]").length === 5`, 10000, "five groups of four people");
  await page.eval(`document.querySelector('#output .track[data-g="Group A"] [data-track-who]').click()`);
  await page.waitFor(`document.querySelectorAll(".group-people [data-gp-in]").length === 20`, 3000, "all five groups");
  await pick("Mia", "Group A"); await pick("Tom", "Group B1"); await pick("Ava", "Group B2"); await pick("Leo", "Group B3");
  const inB = () => page.eval(`[...document.querySelectorAll('.group-people [data-gp-in="Group B"].on')].map((b) => b.dataset.gpN).join()`);
  assert.equal(await inB(), "Tom,Ava,Leo", "in the group they came from too");
  await pick("Leo", "Group B");
  assert.equal(await page.eval(`${JSON.stringify("")} + document.querySelectorAll('.group-people [data-gp-in="Group B3"].on').length + " " + [...document.querySelectorAll('.group-people [data-gp-in="Group B"].on')].length`), "0 2", "out of the group, out of what it splits into");
  await pick("Leo", "Group B3");
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/group-people-nested.png`, ".group-people");
  await page.eval(`document.querySelector(".group-people [data-gp-save]").click()`);
  await page.waitFor(`!document.querySelector(".group-people")`, 3000, "saved");
  assert.deepEqual(await stops(), [["Cappella degli Scrovegni", ""], ["Rest at the hotel", "Mia"], ["Prato della Valle", "Tom+Ava+Leo"], ["Back to hotel", "Tom"], ["Orto Botanico", "Ava"], ["Caffe Pedrocchi", "Leo"]]);
  // By name it still reads as it happened: the three who went out are one column, and their own ways are inside it.
  await page.waitFor(`!!document.querySelector('#output .track[data-g="Tom + Ava + Leo"]')`, 5000, "the groups by name");
  assert.deepEqual(await page.eval(`[document.querySelectorAll("#output .fork").length, [...document.querySelectorAll('#output .track[data-g="Tom + Ava + Leo"] .track[data-g]')].map((t) => t.dataset.g).join(), !!document.querySelector('#output .track[data-g="Mia"] .track')]`), [1, "Tom,Ava,Leo", false]);
  if (process.env.E2E_SHOTS) await page.screenshot(`${process.env.E2E_SHOTS}/groups-nested-by-name.png`, "#day-0");
});

test("the phone viewer (for iPhones): a trip file is picked, kept on the phone and runs with its storage; Export shows how", async () => {
  const fs = await import("node:fs");
  const viewer = fs.readFileSync(new URL("../../site/phone/index.html", import.meta.url), "utf8");
  const today = new Date().toLocaleDateString("sv");
  await page.eval(`planner.applyState({ ...${JSON.stringify(PADUA_MILANO)}, saveName: "Viewer trip", travelers: 1, currency: "EUR", expenses: undefined, journal: undefined,
    itinerary: { summary: "", destination: "Padua", totalEstimatedCost: 0, days: [{ date: "${today}", city: "Padua", title: "Chapels", estimatedCost: 0, items: [{ time: "10:00", place: "Cappella degli Scrovegni", description: "" }] }] } })`);
  await page.waitFor(`!!document.querySelector(".item")`, 10000, "the plan");
  // Export → For iPhone: the steps, a QR code for the viewer page, and the file.
  await page.eval(`document.querySelector("[data-export]").click()`);
  await page.waitFor(`[...document.querySelectorAll("button")].some((b) => /For iPhone/.test(b.textContent))`, 3000, "For iPhone in the Export menu");
  await page.eval(`[...document.querySelectorAll("button")].find((b) => /For iPhone/.test(b.textContent)).click()`);
  await page.waitFor(`!!document.querySelector(".iphone-dialog[open] .qr svg")`, 3000, "the guide with its QR code");
  assert.match(await page.eval(`document.querySelector(".iphone-dialog").textContent`), /Add to Home Screen[\s\S]*Open a trip file/);
  if (process.env.SHOT) await page.screenshot(process.env.SHOT.replace(".png", "-guide.png"), ".iphone-dialog");
  await page.eval(`document.querySelector(".iphone-dialog").close()`);

  // The viewer page, as the phone's browser would have it (in a frame here; its own storage cleared first).
  const file = await page.eval(`planner.offlineHtml()`);
  await page.eval(`(async () => { indexedDB.deleteDatabase("trip-phone-viewer"); Object.keys(localStorage).filter((k) => k.startsWith("trip-phone")).forEach((k) => localStorage.removeItem(k));
    const f = document.createElement("iframe"); f.id = "viewer"; f.style.cssText = "width:400px;height:800px"; f.srcdoc = ${JSON.stringify(viewer)}; document.body.append(f); })()`);
  const v = `document.getElementById("viewer").contentDocument`;
  await page.waitFor(`!!${v}?.getElementById("pick") && !${v}.getElementById("main").hidden`, 5000, "the viewer's first page");
  // Something that isn't a trip file is said so.
  const pick = (text) => page.eval(`(() => { const i = ${v}.getElementById("file"), dt = new DataTransfer(); dt.items.add(new File([${JSON.stringify(text)}], "x.html", { type: "text/html" })); i.files = dt.files; i.dispatchEvent(new Event("change")); })()`);
  await pick("<p>hello</p>");
  await page.waitFor(`/isn't a trip file/.test(${v}.getElementById("err").textContent)`, 3000, "not a trip file");
  // The trip file: shown at once, with Today working (its scripts run and it has storage).
  await pick(file);
  const t = `${v}.getElementById("frame").contentDocument`;
  await page.waitFor(`!${v}.getElementById("view").hidden && !!${t}?.querySelector("#vToday:not([hidden]) [data-journal]")`, 8000, "the trip, on Today");
  assert.equal(await page.eval(`${v}.getElementById("tripName").textContent`), "Viewer trip");
  await page.eval(`(() => { const j = ${t}.querySelector("[data-journal]"); j.value = "Rain all day."; j.dispatchEvent(new Event("input")); })()`);
  await page.waitFor(`Object.keys(localStorage).some((k) => k.startsWith("trip-phone:") && /Rain all day/.test(localStorage.getItem(k)))`, 3000, "the entry kept on the phone");
  if (process.env.SHOT) await page.screenshot(process.env.SHOT.replace(".png", "-viewer.png"), "#viewer");
  // Back to the list: the trip is there to open again.
  await page.eval(`${v}.getElementById("back").click()`);
  await page.waitFor(`${v}.querySelectorAll(".trip").length === 1 && !${v}.getElementById("home").hidden`, 3000, "the trip in the list");
  assert.match(await page.eval(`${v}.querySelector(".trip").textContent`), /Viewer trip[\s\S]*1 day/);
  // Opened again later (the page loaded afresh, the trip picked from the list): the entry is still there.
  await page.eval(`document.getElementById("viewer").srcdoc = ${JSON.stringify(viewer)} + "<!-- again -->"`);
  await page.waitFor(`${v}?.querySelectorAll(".trip").length === 1`, 5000, "the kept trip after a reload");
  await page.eval(`${v}.querySelector("[data-open]").click()`);
  await page.waitFor(`${t}?.querySelector("[data-journal]")?.value === "Rain all day."`, 8000, "what was written, still there");
  await page.eval(`document.getElementById("viewer").remove()`);
});
