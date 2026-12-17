// All /api routes. Used by the production server (main.ts) and mounted into Vite's dev server (vite.config.ts).
import fs from "node:fs";
import { nameForms } from "./geo/name-forms";
import { cloudModels } from "./ai/cloud-models";
import { detectLocalModels } from "./ai/local-models";
import { ensureOllama, gpuInfo, ollamaInstalled } from "./ai/ollama-start";
import { findClaude } from "./ai/claude-bin";
import { SAVES_DIR, VERSION, errMsg } from "./config";
import { geocodeBatch, geocodeStatus } from "./geo/geocode";
import { routeBatch } from "./geo/routing";
import { cellStatus, clearLines, linesFor, linesLocation, linesOnDisk, linesProgress, prefetchLines, cancelLines, localLine, routeStops, routesStops, setLinesDir } from "./geo/transit-lines";
import { localThumb } from "./geo/local-photos";
import { dropboxPhotoFolder } from "./geo/dropbox-photos";
import { archmarshalUpload } from "./geo/archmarshal-photos";
import { deletePhoto, driveThumb, folderPhotos, photoFile } from "./geo/photos";
import { placePictures } from "./geo/wiki-photos";
import { pickFolder } from "./util/pick-folder";
import { fsCheck, fsList, fsMkdir, fsPlaces } from "./util/fs-browse";
import { reverseGeocode, searchPlaces } from "./geo/search";
import { placeInfo } from "./geo/place-info";
import { lineDetails, linesAt, reach } from "./geo/station-lines";
import { boundaryOf } from "./geo/boundary";
import { type Box, searchAreaDetails, searchAreaKinds, searchAreaNames } from "./geo/area-search";
import { adoptCsvFiles, listSummaries } from "./lists/store";
import { isProvider, keyStatus, loadEnvFile, setKey } from "./keys";
import { checkTier, geminiKeyChanged, geminiStatus } from "./ai/gemini";
import { usageInfo } from "./ai/usage-notices";
import { openFolder, openInBrowser } from "./launcher";
import { handleItinerary } from "./routes/itinerary";
import { handleLists } from "./routes/lists";
import { handleHistory, handleRescue, handleSaves } from "./routes/saves";
import { tripCards } from "./routes/trips";
import { handleLan, handleSettings } from "./routes/settings";
import { handleOllama } from "./routes/ollama";
import { ensureStrata, handleStrata, strataState } from "./routes/strata";
import { handleSearxng, searxngInfo, startSearxngIfChosen } from "./routes/searxng";
import { readSettings } from "./settings";
import { handleCurrent } from "./routes/current";
import { handleMoney } from "./routes/money";
import { handleTripInfo } from "./routes/trip-info";
import { handleDocs } from "./routes/docs";
import { mailView } from "./sync/gmail";
import { handleSync } from "./routes/sync";
import { startSyncTimer } from "./sync/sync";
import { handleUpdate } from "./routes/update";
import { handleMaps, startMaps } from "./maps";
import { checkHours } from "./trip/hours";
import { lookupHours } from "./trip/hours-online";
import { eurRates, fuelPrices } from "./trip/fuel";
import { warmNearby } from "./trip/nearby";
import { suggestStops } from "./trip/stops";
import { planRoute } from "./trip/route-plan";
import { askCompanion, compactChat } from "./trip/companion";
import { reviewJournalDay } from "./trip/journal";
import { forgetTaste, rate, readTaste, setProfile, writeProfile } from "./taste";
import { streamProgress } from "./util/progress-stream";
import { busyWhile, goodbye, openWindows, ping, touch } from "./util/activity";
import { refuse } from "./util/guard";
import { portal, portalClaude, withPortal } from "./portal";
import { handlePortalApp } from "./portal-app";
import { type Req, type Res, readJson, sendJson } from "./util/http";

/** Runs once when the server starts. */
export function startup() {
  loadEnvFile();
  adoptCsvFiles();
  console.log(`Place lists: ${listSummaries().map((l) => `${l.name} (${l.count})`).join(", ") || "none yet"}`);
  // Looking for the CLI starts a process, so it's done after the server is up rather than delaying it.
  setTimeout(() => console.log(`Claude CLI: ${findClaude() || "NOT FOUND (set CLAUDE_BIN)"}`), 1500);
  // Strata, when Settings → Local models says it starts by itself: the model it ran last.
  setTimeout(() => { if (readSettings().autoStart.strata) void ensureStrata(); }, 2500);
  // Research goes to SearXNG on this computer: have Docker and it running by the time it's needed.
  setTimeout(startSearxngIfChosen, 4000);
  // Settings → Map data: downloads under way go on, and search (Photon) runs again if it ran.
  setTimeout(startMaps, 5000);
  // Trips synced with Drive folders (only when signed in): a look a little after start, then every few minutes.
  startSyncTimer();
}

/** Handles an /api request; returns false for anything else. A request that came through a portal is handled with
 *  the portal's API keys and local model servers (portal.ts). */
export async function handleApi(req: Req, res: Res): Promise<boolean> {
  if (!(req.url || "").startsWith("/api/")) return false;
  return withPortal(req, () => handle(req, res));
}

async function handle(req: Req, res: Res): Promise<boolean> {
  const url = new URL(req.url || "/", `http://${req.headers.host}`);
  if (!url.pathname.startsWith("/api/")) return false;
  const { method } = req, path = url.pathname;
  const refused = refuse(req);
  if (refused) { sendJson(res, 403, { error: refused }); return true; }
  touch();
  try {
    if (path === "/api/health") { sendJson(res, 200, { app: "trip-planner", version: VERSION, windows: openWindows() }); return true; }
    // Open windows check in (and say goodbye when closed), so the packaged app knows when to quit.
    if (path === "/api/ping") { ping(url.searchParams.get("id") || ""); sendJson(res, 200, { ok: true }); return true; }
    if (path.startsWith("/api/update")) { await handleUpdate(req, res, path); return true; }
    // The app's own window sends external links here, to open in the default browser.
    if (method === "POST" && path === "/api/open") {
      const body = await readJson(req);
      sendJson(res, openInBrowser(String(body?.url || "")) ? 200 : 400, { ok: true }); return true;
    }
    // Your trips → Open folder: where the saved trips are on this computer (never from a phone: lan.ts).
    if (method === "POST" && path === "/api/open/saves") {
      fs.mkdirSync(SAVES_DIR, { recursive: true });
      openFolder(SAVES_DIR);
      sendJson(res, 200, { ok: true }); return true;
    }
    // The planner as an app of a portal: its manifest, its tools for the portal's chat (portal-app.ts).
    if (path.startsWith("/api/portal/")) { await handlePortalApp(req, res, path, url.searchParams); return true; }
    if (path === "/api/settings") { await handleSettings(req, res); return true; }
    if (path === "/api/lan" || path.startsWith("/api/lan/")) { await handleLan(req, res, path); return true; }
    // Inside a portal its models are used, and started, stopped and installed there: nothing of it is done from here.
    if (method !== "GET" && portal()?.models && /^\/api\/(ollama|strata)(\/|$)/.test(path)) { sendJson(res, 409, { error: `Local models are set up in ${portal()!.name} while the planner is open inside it.` }); return true; }
    if (path === "/api/ollama" || path.startsWith("/api/ollama/")) { await handleOllama(req, res, path); return true; }
    if (path === "/api/strata" || path.startsWith("/api/strata/")) { await handleStrata(req, res, path); return true; }
    if (path === "/api/searxng" || path.startsWith("/api/searxng/")) { await handleSearxng(req, res, path); return true; }
    if (path === "/api/maps" || path.startsWith("/api/maps/")) {
      if (await handleMaps(req, res, path, url.searchParams, async () => (await readJson(req)) || {}, (status, body) => sendJson(res, status, body))) return true;
      sendJson(res, 404, { error: "There's no such map data route." }); return true;
    }
    // An email attached in the chat (or kept with the trip), made ready to show: { data } (base64 of the .eml).
    if (method === "POST" && path === "/api/mail/view") {
      const data = String((await readJson(req))?.data || "");
      if (!data || data.length > 14_000_000) { sendJson(res, 400, { error: "That email can't be shown (10 MB at most)." }); return true; }
      sendJson(res, 200, mailView(Buffer.from(data, "base64"))); return true;
    }
    if (path === "/api/docs" || path === "/api/docs/file") { await handleDocs(req, res, url); return true; }
    if (path === "/api/current") { await handleCurrent(req, res); return true; }
    if (path === "/api/sync" || path.startsWith("/api/sync/")) { await handleSync(req, res, path); return true; }
    if (path === "/api/trips" && method === "GET") { sendJson(res, 200, tripCards()); return true; }
    if (path === "/api/bye") { goodbye(url.searchParams.get("id") || ""); sendJson(res, 200, { ok: true }); return true; }
    // Earlier versions of a saved trip, and copies of the open trip from before it was replaced.
    const histMatch = path.match(/^\/api\/saves\/([^/]+)\/history(?:\/(\d+|before))?$/), rescueMatch = path.match(/^\/api\/rescue(?:\/(\d+))?$/);
    if (histMatch) { await handleHistory(req, res, decodeURIComponent(histMatch[1]), histMatch[2], url.searchParams); return true; }
    if (rescueMatch) { await handleRescue(req, res, rescueMatch[1]); return true; }
    // A saved trip's money (the summary, a change to an expense, the expenses as CSV): routes/money.ts.
    const moneyMatch = path.match(/^\/api\/saves\/([^/]+)\/(money|expenses|expenses\.csv)$/);
    if (moneyMatch) { await handleMoney(req, res, decodeURIComponent(moneyMatch[1]), moneyMatch[2]); return true; }
    // A saved trip to answer questions from, and one of its kept files as text: routes/trip-info.ts.
    const infoMatch = path.match(/^\/api\/saves\/([^/]+)\/(info|doc)$/);
    if (infoMatch) { await handleTripInfo(req, res, decodeURIComponent(infoMatch[1]), infoMatch[2], url.searchParams); return true; }
    const saveMatch = path.match(/^\/api\/saves(?:\/(.+))?$/);
    const listMatch = path.match(/^\/api\/lists(?:\/([^/]+))?(?:\/(sync))?$/);
    if (saveMatch) await handleSaves(req, res, saveMatch[1] && decodeURIComponent(saveMatch[1]));
    else if (listMatch) await handleLists(req, res, listMatch[1] && decodeURIComponent(listMatch[1]), listMatch[2]);
    else if (method === "GET" && path === "/api/geocode/status") sendJson(res, 200, geocodeStatus());
    else if (method === "POST" && path === "/api/geocode") {
      const body = await readJson(req);
      sendJson(res, 200, geocodeBatch(Array.isArray(body?.queries) ? body.queries : []));
    }
    else if (method === "POST" && path === "/api/routes") {
      const body = await readJson(req);
      sendJson(res, 200, routeBatch(Array.isArray(body?.legs) ? body.legs : []));
    }
    // The photos of a shared Google Drive folder, for the map's Photos layer ("?folder=<link or id>[&refresh=1]").
    else if (method === "GET" && path === "/api/photos") {
      try {
        const list = await folderPhotos(url.searchParams.get("folder") || "", url.searchParams.get("refresh") === "1");
        // Deleting stays on this computer (lan.ts): a phone isn't offered it.
        sendJson(res, 200, (req as Req & { lan?: boolean }).lan ? { ...list, photos: list.photos.map(({ del: _, ...p }) => p) } : list);
      }
      catch (e) { sendJson(res, 400, { error: errMsg(e) }); }
    }
    // A Dropbox folder chosen or pasted for photos, as what the trip keeps ("dropbox:<id>"): { link }.
    else if (method === "POST" && path === "/api/photos/dropbox-folder") {
      const body = await readJson(req);
      try { sendJson(res, 200, { link: await dropboxPhotoFolder(String(body?.link || "")) }); }
      catch (e) { sendJson(res, 400, { error: errMsg(e) }); }
    }
    // A photo or video put into an Archmarshal folder whose link allows uploads: "?folder=<link>&name=<file name>", the
    // file as the body (with its Content-Length). Answers { name } as it was saved.
    else if (method === "POST" && path === "/api/photos/upload") {
      try { sendJson(res, 200, await archmarshalUpload(url.searchParams.get("folder") || "", url.searchParams.get("name") || "", req)); }
      catch (e) { if (!res.headersSent) sendJson(res, (e as { status?: number }).status || 400, { error: errMsg(e) }); else res.destroy(); }
    }
    // Deletes a photo's file, or removes it from its folder: { folder, id, how } (how: what was agreed to).
    else if (method === "POST" && path === "/api/photos/delete") {
      const body = await readJson(req);
      const how = body?.how === "permanent" || body?.how === "remove" ? body.how : "trash";
      try { await deletePhoto(String(body?.folder || ""), String(body?.id || ""), how); sendJson(res, 200, { ok: true }); }
      catch (e) { sendJson(res, 400, { error: errMsg(e) }); }
    }
    // A photo's original file (the viewer swaps it in for the thumbnail): "?folder=<link or id>&id=<file id>".
    else if (method === "GET" && path === "/api/photos/image") {
      try { await photoFile(url.searchParams.get("folder") || "", url.searchParams.get("id") || "", res, String(req.headers.range || "")); }
      catch (e) { if (!res.headersSent) sendJson(res, 502, { error: errMsg(e) }); else res.destroy(); }
    }
    // A small picture of a photo or video from a folder on this computer: "?folder=local:<path>&id=<file>&px=s220".
    else if (method === "GET" && path === "/api/photos/thumb") {
      const folder = url.searchParams.get("folder") || "";
      // A Dropbox photo, or a Drive one read as the signed-in account (its thumbnail only shows for that account).
      if (!/^local:/i.test(folder)) { try { await driveThumb(folder, url.searchParams.get("id") || "", Number((url.searchParams.get("px") || "").replace(/^s/, "")) || 220, res); } catch (e) { if (!res.headersSent) sendJson(res, 502, { error: errMsg(e) }); else res.destroy(); } }
      else try { await localThumb(url.searchParams.get("folder") || "", url.searchParams.get("id") || "", Number((url.searchParams.get("px") || "").replace(/^s/, "")) || 220, res); }
      catch (e) { if (!res.headersSent) sendJson(res, 502, { error: errMsg(e) }); else res.destroy(); }
    }
    // Pictures of places from Wikimedia, for the trip preview; only when switched on.
    else if (method === "POST" && path === "/api/place-pictures") {
      if (!readSettings().app.placePictures) sendJson(res, 403, { error: "Pictures from Wikimedia are switched off" });
      else {
        const body = await readJson(req);
        const places = (Array.isArray(body?.places) ? body.places : []).slice(0, 20)
          .filter((p: any) => p && typeof p.name === "string" && p.name.trim() && Number.isFinite(p.lat) && Number.isFinite(p.lng))
          .map((p: any) => ({ id: String(p.id), name: p.name.slice(0, 120), city: String(p.city || "").slice(0, 80), cc: String(p.cc || "").slice(0, 2), lat: p.lat, lng: p.lng }));
        sendJson(res, 200, await busyWhile(() => placePictures(places, !!body?.quick)));
      }
    }
    // The system's folder dialog on this computer, to pick the folder with the photos ("" when it's closed without one).
    // The app's folder browser, on this computer: the usual places and drives, what's in a folder, a new folder, a pasted path.
    else if (method === "GET" && path === "/api/fs/places") sendJson(res, 200, { entries: fsPlaces() });
    else if (method === "GET" && path === "/api/fs/list") {
      try { sendJson(res, 200, fsList(url.searchParams.get("path") || "")); } catch (e) { sendJson(res, 400, { error: errMsg(e) }); }
    }
    else if (method === "POST" && path === "/api/fs/mkdir") {
      const body = await readJson(req);
      try { sendJson(res, 200, fsMkdir(String(body?.parent || ""), String(body?.name || ""))); } catch (e) { sendJson(res, 400, { error: errMsg(e) }); }
    }
    else if (method === "GET" && path === "/api/fs/check") {
      try { sendJson(res, 200, fsCheck(url.searchParams.get("path") || "")); } catch (e) { sendJson(res, 400, { error: errMsg(e) }); }
    }
    else if (method === "POST" && path === "/api/pick-folder") {
      try { sendJson(res, 200, { path: await busyWhile(() => pickFolder("Choose the folder with your photos")) }); }
      catch (e) { sendJson(res, 400, { error: errMsg(e) }); }
    }
    // The map's transport line overlays, by grid cell ("?cells=940_166,940_167").
    // (Transport lines switched off in Settings → Map: nothing is fetched.)
    else if (method === "GET" && path === "/api/lines") sendJson(res, 200, readSettings().app.transitLines ? linesFor((url.searchParams.get("cells") || "").split(",")) : { cells: {}, pending: 0 });
    // Downloading the trip's areas ahead, in the background (the list replaces the last one); and what's on disk.
    else if (method === "POST" && path === "/api/lines/prefetch") {
      const body = await readJson(req);
      const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
      const on = readSettings().app.transitLines;
      sendJson(res, 200, { ...prefetchLines(on ? list(body?.cells) : [], on ? list(body?.first) : [], list(body?.again)), disk: linesOnDisk() });
    }
    // Stopping the download of some areas (the × on the map's grid, Cancel in the Layers panel).
    else if (method === "POST" && path === "/api/lines/cancel") {
      const body = await readJson(req);
      sendJson(res, 200, cancelLines(Array.isArray(body?.cells) ? body.cells.map(String) : []));
    }
    // For the map's area grid: which cells are downloaded, being fetched, waiting or failed.
    else if (method === "POST" && path === "/api/lines/status") {
      const body = await readJson(req);
      sendJson(res, 200, cellStatus(Array.isArray(body?.cells) ? body.cells.map(String) : []));
    }
    else if (method === "GET" && path === "/api/lines/disk") sendJson(res, 200, { ...linesOnDisk(), location: linesLocation() });
    // Keeping the downloads in another folder (what's there is moved across); "" = back to the app's cache folder.
    else if (method === "POST" && path === "/api/lines/location") {
      const body = await readJson(req);
      try { sendJson(res, 200, { location: await setLinesDir(String(body?.dir ?? "")), ...linesOnDisk() }); }
      catch (e) { sendJson(res, 400, { error: errMsg(e) }); }
    }
    else if (method === "GET" && path === "/api/lines/progress") sendJson(res, 200, linesProgress());
    // A line's stops in order (the map's stop card), fetched once and kept.
    // A line's stops in order from the downloaded areas, at once ("?ids=<its routes>&at=<lat>,<lng>").
    else if (method === "GET" && path === "/api/lines/local") {
      const [lat, lng] = (url.searchParams.get("at") || "").split(",").map(Number);
      const r = localLine((url.searchParams.get("ids") || "").split(",").map(Number), lat, lng);
      sendJson(res, r ? 200 : 404, r || { error: "No downloaded area has this line" });
    }
    // The stops of all the lines at a stop, fetched in one go when its card opens ("?ids=1,2,3").
    else if (method === "GET" && path === "/api/lines/routes") {
      try { sendJson(res, 200, await routesStops((url.searchParams.get("ids") || "").split(",").map(Number))); }
      catch (e) { sendJson(res, 502, { error: `Couldn't get the lines' stops: ${errMsg(e)}` }); }
    }
    else if (method === "GET" && path === "/api/lines/route") {
      try {
        const r = await routeStops(Number(url.searchParams.get("id")));
        sendJson(res, r ? 200 : 404, r || { error: "No such line" });
      } catch (e) { sendJson(res, 502, { error: `Couldn't get the line's stops: ${errMsg(e)}` }); }
    }
    else if (method === "DELETE" && path === "/api/lines") { clearLines(); sendJson(res, 200, linesOnDisk()); }
    // Start fetching real places for the trip's stays in the background, so generating doesn't have to wait.
    else if (method === "POST" && path === "/api/nearby/warm") {
      const body = await readJson(req);
      sendJson(res, 202, { warming: warmNearby(Array.isArray(body?.stays) ? body.stays : []) });
    }
    else if (method === "GET" && path === "/api/models") {
      const ollamaUp = await ensureOllama(true); // starts an installed Ollama that isn't running (unless Settings says not to)
      const [local, cloud, claudeModels] = await Promise.all([detectLocalModels(), cloudModels(), portalClaude()]);
      sendJson(res, 200, { claude: !!findClaude(), ...(claudeModels?.length ? { claudeModels } : {}), local, cloud: cloud.models, errors: cloud.errors, keys: keyStatus(),
        ollama: { installed: ollamaInstalled(), running: ollamaUp } });
    }
    // The quick-start guide: what's there to plan with (Claude Code, API keys, Ollama and its models) and to research
    // with (the search engine, a Brave key, Docker and SearXNG).
    else if (method === "GET" && path === "/api/setup") {
      const s = readSettings(), ollamaUp = await ensureOllama(true);
      const [local, searxng, strata] = await Promise.all([detectLocalModels(), searxngInfo(), strataState()]);
      sendJson(res, 200, {
        claude: !!findClaude(), keys: keyStatus(),
        ollama: { installed: ollamaInstalled(), running: ollamaUp }, strata, localModels: local.length,
        search: s.tune.search, braveKey: !!(s.braveKey || process.env.BRAVE_API_KEY), searxngUrl: s.searxngUrl, searxng,
        // (Inside a portal with SearXNG set up, research searches through the portal's.)
        portalSearxng: portal()?.searxngUrl ? portal()!.name : "",
      });
    }
    else if (method === "GET" && path === "/api/gpu") {
      sendJson(res, 200, await gpuInfo());
    }
    else if (method === "PUT" && path.startsWith("/api/keys/")) {
      const provider = path.slice("/api/keys/".length), body = await readJson(req);
      if (!isProvider(provider)) sendJson(res, 404, { error: "Unknown provider" });
      // Inside a portal the keys are the portal's: they're changed there, and the planner's own are left alone.
      else if (portal()?.models) sendJson(res, 409, { error: `API keys are set in ${portal()!.name} while the planner is open inside it.` });
      else {
        setKey(provider, String(body?.key || ""));
        if (provider === "gemini") geminiKeyChanged();
        sendJson(res, 200, keyStatus());
      }
    }
    // A warning that the model's usage is critical (above the chat's message box), and Claude's limits.
    else if (method === "GET" && path === "/api/usage") {
      sendJson(res, 200, await usageInfo(new URL(req.url || "", "http://localhost").searchParams.get("model") || ""));
    }
    // The Gemini key: its tier, today's requests per model and the limits Google named; check checks the tier again.
    else if (method === "GET" && path === "/api/gemini") {
      sendJson(res, 200, await geminiStatus());
    }
    else if (method === "POST" && path === "/api/gemini/check") {
      await checkTier();
      sendJson(res, 200, await geminiStatus());
    }
    // Overnight stops between two stays on a long drive (route + the selected model).
    else if (method === "POST" && path === "/api/stops") {
      const body = await readJson(req);
      if (!body?.from || !body?.to || !body?.model) sendJson(res, 400, { error: "from, to and model are needed" });
      else await busyWhile(() => streamProgress(res, (report, signal) => suggestStops(body, report, signal)));
    }
    // Plan the stays of a trip from a description (the selected model, then real road checks).
    else if (method === "POST" && path === "/api/route-plan") {
      const body = await readJson(req);
      if (!body?.start || !body?.model) sendJson(res, 400, { error: "A start and a model are needed" });
      else await busyWhile(() => streamProgress(res, (report, signal) => planRoute(body, report, signal)));
    }
    // The trip chat: a question about the trip on screen, answered by the selected model.
    else if (method === "POST" && path === "/api/companion/compact") {
      const body = await readJson(req);
      if (!body?.model) sendJson(res, 400, { error: "A model is needed" });
      else await busyWhile(() => streamProgress(res, (report, signal) => compactChat(body, report, signal)));
    }
    // The journal: a day's entry and its plan, worked out into the day as it really went.
    else if (method === "POST" && path === "/api/journal") {
      const body = await readJson(req);
      if (!body?.model || !body?.text) sendJson(res, 400, { error: "A model and a journal entry are needed" });
      else await busyWhile(() => streamProgress(res, (report, signal) => reviewJournalDay(body, report, signal)));
    }
    // Your taste (server/taste.ts): the ratings and the profile, on this computer only.
    else if (path === "/api/taste" || path.startsWith("/api/taste/")) {
      if ((req as Req & { lan?: boolean }).lan) sendJson(res, 403, { error: "That's only available on the computer the planner runs on." });
      else if (method === "GET" && path === "/api/taste") sendJson(res, 200, readTaste());
      else if (method !== "POST") sendJson(res, 405, { error: "Not that way" });
      else if (path === "/api/taste/rate") sendJson(res, 200, rate(await readJson(req)));
      else if (path === "/api/taste/profile") sendJson(res, 200, setProfile((await readJson(req))?.profile));
      else if (path === "/api/taste/forget") sendJson(res, 200, forgetTaste());
      else if (path === "/api/taste/write") {
        const body = await readJson(req);
        if (!body?.model) sendJson(res, 400, { error: "A model is needed" });
        else await busyWhile(() => streamProgress(res, (report, signal) => writeProfile(String(body.model), report, signal)));
      }
      else sendJson(res, 404, { error: "No such thing" });
    }
    else if (method === "POST" && path === "/api/companion") {
      const body = await readJson(req);
      if (!body?.question || !body?.model) sendJson(res, 400, { error: "A question and a model are needed" });
      else await busyWhile(() => streamProgress(res, (report, signal) => askCompanion(body, report, signal)));
    }
    // Opening hours from the web for stops OpenStreetMap has none for ("Check opening hours online").
    else if (method === "POST" && path === "/api/hours/online") {
      const body = await readJson(req);
      await busyWhile(() => streamProgress(res, (report) => lookupHours(body || {}, report)));
    }
    else if (method === "POST" && path === "/api/hours") {
      const body = await readJson(req);
      sendJson(res, 200, (Array.isArray(body?.checks) ? body.checks : []).slice(0, 500).map(checkHours));
    }
    // A chain or a kind of place in the map's view: by name (what=names) and by kind (what=kinds) at once, then what's
    // known about those found (what=details&ids=N1,W2: opening hours, phone, website), when it comes.
    else if (method === "GET" && path === "/api/search/area") {
      const q = (url.searchParams.get("q") || "").trim();
      const box = ["s", "w", "n", "e"].map((k) => Number(url.searchParams.get(k))) as Box;
      const what = url.searchParams.get("what");
      try {
        sendJson(res, 200, what === "details" ? await searchAreaDetails(q, box, (url.searchParams.get("ids") || "").split(",").filter(Boolean))
          : await (what === "kinds" ? searchAreaKinds : searchAreaNames)(q, box));
      }
      catch (e) { sendJson(res, 400, { error: errMsg(e) }); }
    }
    // One place for the map's place panel: its details, and (when switched on in Settings) words and pictures from Wikimedia.
    else if (method === "GET" && path === "/api/place") {
      const p = url.searchParams, lat = Number(p.get("lat")), lng = Number(p.get("lng")), id = p.get("id") || "";
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) sendJson(res, 400, { error: "Not a place on the map" });
      else sendJson(res, 200, await placeInfo({ ...(/^[NWR]\d+$/.test(id) ? { id } : {}), name: (p.get("name") || "").slice(0, 120), lat, lng, cc: (p.get("cc") || "").slice(0, 2), city: (p.get("city") || "").slice(0, 80), find: p.get("find") === "1", wide: p.get("wide") === "1", km: Math.min(4000, Number(p.get("km")) || 0) }, !!readSettings().app.placePictures));
    }
    // The outline of a country, state or town whose name was clicked on the map ({} when there's none).
    else if (method === "GET" && path === "/api/boundary") {
      const p = url.searchParams;
      try { sendJson(res, 200, (await boundaryOf((p.get("name") || "").slice(0, 120), Number(p.get("lat")), Number(p.get("lng")), (p.get("kind") || "").slice(0, 20))) || {}); }
      catch (e) { sendJson(res, 502, { error: errMsg(e) }); }
    }
    // A station's lines, and one line with all its stops, for the map's place panel (asked of OpenStreetMap as it's looked at).
    else if (method === "GET" && path === "/api/station/lines") {
      try { sendJson(res, 200, await linesAt(Number(url.searchParams.get("lat")), Number(url.searchParams.get("lng")), reach(url.searchParams.get("kind") || ""))); }
      catch (e) { sendJson(res, 502, { error: errMsg(e) }); }
    }
    else if (method === "GET" && path === "/api/station/line") {
      try { sendJson(res, 200, await lineDetails(Number(url.searchParams.get("id")))); }
      catch (e) { sendJson(res, 502, { error: errMsg(e) }); }
    }
    else if (method === "GET" && path === "/api/search") {
      const q = (url.searchParams.get("q") || "").trim();
      const num = (k: string) => (url.searchParams.has(k) ? +url.searchParams.get(k)! : NaN);
      if (!q) sendJson(res, 400, { error: "Type a place name" });
      else {
        // (The map's view, where the page sends it: what's in it or near it comes first.)
        const view = ["s", "w", "n", "e"].map(num), quick = url.searchParams.get("quick") === "1";
        const find = (text: string) => searchPlaces(text, num("lat"), num("lng"), url.searchParams.get("cc") || "", quick, view.every(Number.isFinite) ? { box: view as Box, zoom: num("z") } : undefined);
        let hits = await find(q);
        // Nothing by that name, and it reads as more than one ("Salzkammergut: Mondsee & St. Gilgen, Austria", a day
        // trip as a model names it): the parts are looked for, the first that is found. Not while they're still typing.
        if (!hits.length && !quick) for (const simpler of nameForms(q).slice(1, 5)) { hits = await find(simpler); if (hits.length) break; }
        sendJson(res, 200, hits);
      }
    }
    // The fuel estimate: fuel prices per country (?cc=DE,AT) and euro exchange rates.
    else if (method === "GET" && path === "/api/fuel") sendJson(res, 200, await fuelPrices((url.searchParams.get("cc") || "").split(",")));
    else if (method === "GET" && path === "/api/fx") sendJson(res, 200, await eurRates());
    else if (method === "GET" && path === "/api/reverse") {
      const lat = +url.searchParams.get("lat")!, lng = +url.searchParams.get("lng")!;
      if (!isFinite(lat) || !isFinite(lng)) sendJson(res, 400, { error: "lat and lng required" });
      else sendJson(res, 200, (await reverseGeocode(lat, lng)) || {});
    }
    else if (method === "POST" && path === "/api/itinerary") await busyWhile(() => handleItinerary(req, res));
    else sendJson(res, 404, { error: "Not found" });
  } catch (e) {
    console.error(errMsg(e));
    if (!res.headersSent) sendJson(res, 500, { error: errMsg(e) });
    else res.end();
  }
  return true;
}
