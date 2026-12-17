// App settings kept in the data folder (settings.json): how the app opens, phone access on the home network, and the
// context size for local models.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./config";
import { portal } from "./portal";

export type WindowMode = "app" | "browser";
export interface GoogleUse { sync: boolean; photos: boolean; quotas: boolean; project: string }
const cleanGoogle = (g: any, now: GoogleUse = { sync: false, photos: false, quotas: false, project: "" }): GoogleUse => ({
  sync: typeof g?.sync === "boolean" ? g.sync : now.sync,
  photos: typeof g?.photos === "boolean" ? g.photos : now.photos,
  quotas: typeof g?.quotas === "boolean" ? g.quotas : now.quotas,
  // A project ID (letters, digits, hyphens) or number.
  project: typeof g?.project === "string" && /^([a-z][a-z0-9-]{4,28}[a-z0-9]|\d{6,20}|)$/.test(g.project.trim()) ? g.project.trim() : now.project,
});

export interface Settings {
  window: WindowMode;
  /** Phone access: the planner also answers on the home network (started with the app when on). */
  lan: boolean;
  /** The secret in the phone link; a new one locks out phones that had the old link. */
  lanToken: string;
  /** Context size for local models (tokens); 0 = decide per trip. */
  numCtx: number;
  /** Look for a new version by itself (every hour); off: only Settings → Updates → Check now asks. */
  checkUpdates: boolean;
  /** Research for local models: a Brave Search API key, and a SearXNG server's address (Settings → Search & places). */
  braveKey: string;
  searxngUrl: string;
  /** A free Geoapify key: a third, fast service for place lookups (Settings → Search & places). */
  geoapifyKey: string;
  /** A Google API key with the Drive API on: lists the photos of a shared Drive folder for the map (Settings → Photos). */
  googleKey: string;
  /** What the person's own Google client is used for, set by the Connect steps (Settings → Accounts): sign-in asks
   *  for read-only Cloud access only with `quotas`), and the Google Cloud project whose Gemini quotas are read (""
   *  = the client's own project, from the number its ID starts with). */
  google: GoogleUse;
  /** The quick-start guide was shown (it opens by itself only the first time the app starts). */
  quickstartSeen: boolean;
  /** The newest version whose update log was shown, or that a first start began with ("" = none yet): the first start
   *  of a newer one opens the log, once. */
  seenVersion: string;
  /** Where the map's downloaded transport lines are kept ("" = in the app's cache folder; Settings → General → Map). */
  linesDir: string;
  /** Local model programs (Settings → Local models): which are started by themselves when they're installed and not
   *  running. Ollama: whenever models are looked for. Strata: with the app, the model it ran last. */
  autoStart: { ollama: boolean; strata: boolean };
  /** The model Strata ran last, as "family/size" ("" = none yet). */
  strataModel: string;
  /** The context a Strata model is started with, in tokens (Settings → Local models → Strata). */
  strataCtx: number;
  tune: Tune;
  app: AppPrefs;
}

/** Settings → General: how the page shows things and what a new trip starts with. */
export interface AppPrefs {
  /** Distances in kilometres or miles; times as 24-hour or 12-hour; dates as the system does, day first or month first. */
  units: "km" | "mi";
  temp: "c" | "f";
  clock: "24" | "12";
  dates: "auto" | "dmy" | "mdy";
  /** The map's start: place names in the local language or English; saved places and routes shown. */
  mapNames: "local" | "english";
  /** The satellite map close up: a country's own aerial photos where it publishes them (sharper, may be older), or always the newest pictures (may be blurrier). */
  satPhotos: "sharp" | "new";
  showPlaces: boolean;
  showRoutes: boolean;
  /** Where place and directions links open. */
  mapsApp: "google" | "apple" | "bing";
  /** On start: the trip that was open, or a new one (the open one is kept in Saved trips first). */
  startWith: "last" | "new";
  /** Save each newly generated plan to Saved trips by itself. */
  autoSave: boolean;
  /** A saved trip that's open is kept up to date by itself, a few seconds after each change (Settings → General). */
  liveSave: boolean;
  /** Look the plan's places up on Wikimedia for the trip preview's pictures (off unless switched on). */
  placePictures: boolean;
  /** Your taste (experimental): thumbs on stops and places, and the profile from them given to the planner. */
  taste: boolean;
  /** Your taste may also go to models that don't run on this computer (off unless they said so, past a warning). */
  tasteCloud: boolean;
  /** The model that writes the profile from the ratings; "" for the one that plans. */
  tasteModel: string;
  /** Download the transport lines (for the map's Layers) around the trip's stays in the background, and how far around
   *  each stay (km). */
  /** The map's transport lines from OpenStreetMap (the Layers panel's lines, and the areas downloaded for them): off
   *  unless switched on (downloading them from the public servers is slow). */
  transitLines: boolean;
  linesDownload: boolean;
  linesRadius: number;
  /** What a new trip starts with. */
  /** What prices are shown in, unless a trip says otherwise: "" the trip's currency, "local" the local one, or a currency. */
  displayCurrency: string;
  newTrip: { currency: string; travelers: number; dailyBudget: number; pace: string };
}

export const APP_DEFAULTS: AppPrefs = {
  units: "km", temp: "c", clock: "24", dates: "auto", mapNames: "local", satPhotos: "sharp", showPlaces: true, showRoutes: true, mapsApp: "google", startWith: "last", autoSave: false, liveSave: true, placePictures: false, taste: false, tasteCloud: false, tasteModel: "",
  transitLines: false, linesDownload: true, linesRadius: 10, displayCurrency: "",
  newTrip: { currency: "EUR", travelers: 1, dailyBudget: 100, pace: "balanced (3-5 stops per day)" },
};
const PACES = ["relaxed (2-3 main stops per day, late starts)", "balanced (3-5 stops per day)", "packed (as much as possible, early starts)"];

function cleanApp(a: Partial<AppPrefs> = {}, base: AppPrefs = APP_DEFAULTS): AppPrefs {
  const pick = <K extends keyof AppPrefs>(k: K, ok: (v: unknown) => boolean) => (a[k] !== undefined && ok(a[k]) ? a[k]! : base[k]);
  const t: Partial<AppPrefs["newTrip"]> = a.newTrip && typeof a.newTrip === "object" ? a.newTrip : {};
  return {
    units: pick("units", (v) => v === "km" || v === "mi"),
    temp: pick("temp", (v) => v === "c" || v === "f"),
    clock: pick("clock", (v) => v === "24" || v === "12"),
    dates: pick("dates", (v) => ["auto", "dmy", "mdy"].includes(v as string)),
    mapNames: pick("mapNames", (v) => v === "local" || v === "english"),
    satPhotos: pick("satPhotos", (v) => v === "sharp" || v === "new"),
    showPlaces: pick("showPlaces", (v) => typeof v === "boolean"),
    showRoutes: pick("showRoutes", (v) => typeof v === "boolean"),
    mapsApp: pick("mapsApp", (v) => v === "google" || v === "apple" || v === "bing"),
    startWith: pick("startWith", (v) => v === "last" || v === "new"),
    autoSave: pick("autoSave", (v) => typeof v === "boolean"),
    liveSave: pick("liveSave", (v) => typeof v === "boolean"),
    placePictures: pick("placePictures", (v) => typeof v === "boolean"),
    taste: pick("taste", (v) => typeof v === "boolean"),
    tasteCloud: pick("tasteCloud", (v) => typeof v === "boolean"),
    tasteModel: pick("tasteModel", (v) => typeof v === "string" && v.length <= 200),
    transitLines: pick("transitLines", (v) => typeof v === "boolean"),
    linesDownload: pick("linesDownload", (v) => typeof v === "boolean"),
    linesRadius: Number(pick("linesRadius", (v) => [5, 10, 20].includes(Number(v)))),
    displayCurrency: pick("displayCurrency", (v) => v === "" || v === "local" || (typeof v === "string" && /^[A-Z]{3}$/.test(v))),
    newTrip: {
      currency: typeof t.currency === "string" && /^[A-Z]{3}$/.test(t.currency) ? t.currency : base.newTrip.currency,
      travelers: Number.isInteger(Number(t.travelers)) && Number(t.travelers) >= 1 && Number(t.travelers) <= 30 ? Number(t.travelers) : base.newTrip.travelers,
      dailyBudget: Number.isFinite(Number(t.dailyBudget)) && Number(t.dailyBudget) >= 0 && Number(t.dailyBudget) <= 100000 && t.dailyBudget !== undefined ? Math.round(Number(t.dailyBudget)) : base.newTrip.dailyBudget,
      pace: typeof t.pace === "string" && PACES.includes(t.pace) ? t.pace : base.newTrip.pace,
    },
  };
}

/** How plans are made (Settings → Planning). */
export interface Tune {
  /** The language the plan is written in ("" = English). */
  language: string;
  /** How much the descriptions say. */
  detail: "brief" | "normal" | "detailed";
  /** How many real places around each stay go into the prompt. */
  places: "fewer" | "normal" | "more";
  /** Most web lookups while researching. */
  lookups: number;
  /** Rounds of fixing what the map and opening-hours checks find, before the plan is shown (when that's on). */
  fixRounds: number;
  /** Local models: how much they think before answering, or "off" to answer straight away (faster). Strata follows
   *  the level; a model from Ollama thinks or doesn't. ("on", its name before there were levels, reads as "medium".) */
  thinking: "off" | "low" | "medium" | "high";
  /** Local models: how varied the answers are (0 = always the most likely, 1 = more creative). */
  temperature: number;
  /** Local models: how long Ollama keeps the model loaded after a plan ("5m", "30m", "2h", "-1" = until Ollama stops). */
  keepAlive: string;
  /** Research: which pages may be opened: only ones found (searches, links on pages read), those plus a few the model
   *  knows itself, or any public page. */
  pages: "found" | "known" | "any";
  /** Research: the search engine (automatic: Brave or SearXNG when set up, else DuckDuckGo, then Wikipedia). */
  search: "auto" | "brave" | "searxng";
  /** Local models: plan in one go (one big prompt) or step by step (outline, research, then each day on its own). */
  localPlan: "whole" | "steps";
  /** Every model: the standard planner ("legacy": the whole trip in one request, the default), or the checked one
   *  (experimental; server/ai/checked): the days allocated first, then written in small batches with real drive times,
   *  checked in code and only the broken days sent back. "standard", the legacy planner's old name, reads as "legacy". */
  planner: "legacy" | "checked";
  /** Research: the model that looks things up before planning (a Gemini or local model id); "" = the planning model
   *  does (on Gemini's free tier, a Flash Lite model for it). */
  researchModel: string;
}

export const TUNE_DEFAULTS: Tune = { language: "", detail: "normal", places: "normal", lookups: 30, fixRounds: 1, thinking: "medium", temperature: 0.4, keepAlive: "5m", pages: "known", search: "auto", localPlan: "whole", planner: "legacy", researchModel: "" };

/** Only valid values; anything else falls back to what it was (or the default). */
function cleanTune(t: Partial<Tune> = {}, base: Tune = TUNE_DEFAULTS): Tune {
  const pick = <K extends keyof Tune>(k: K, ok: (v: unknown) => boolean) => (t[k] !== undefined && ok(t[k]) ? t[k]! : base[k]);
  return {
    language: pick("language", (v) => typeof v === "string" && v.length <= 40 && /^[\p{L} ()-]*$/u.test(v)),
    detail: pick("detail", (v) => ["brief", "normal", "detailed"].includes(v as string)),
    places: pick("places", (v) => ["fewer", "normal", "more"].includes(v as string)),
    lookups: Number(pick("lookups", (v) => [5, 10, 20, 30, 45].includes(Number(v)))),
    fixRounds: Number(pick("fixRounds", (v) => [0, 1, 2].includes(Number(v)))),
    thinking: (t.thinking as string) === "on" ? "medium" : pick("thinking", (v) => ["off", "low", "medium", "high"].includes(v as string)),
    temperature: Math.round(Number(pick("temperature", (v) => v !== "" && Number.isFinite(Number(v)) && Number(v) >= 0 && Number(v) <= 1)) * 100) / 100,
    keepAlive: pick("keepAlive", (v) => ["5m", "30m", "2h", "-1"].includes(v as string)),
    pages: pick("pages", (v) => ["found", "known", "any"].includes(v as string)),
    search: pick("search", (v) => ["auto", "brave", "searxng"].includes(v as string)),
    localPlan: pick("localPlan", (v) => ["whole", "steps"].includes(v as string)),
    planner: t.planner === ("standard" as string) ? "legacy" : pick("planner", (v) => ["legacy", "checked"].includes(v as string)),
    researchModel: pick("researchModel", (v) => typeof v === "string" && v.length <= 300 && /^$|^(api\|gemini|local)\|/.test(v)),
  };
}

const FILE = path.join(ROOT, "settings.json");
const CTX = [0, 16384, 32768, 65536, 131072, 196608, 262144];
/** The contexts a Strata model can be started with; 256k is the most Qwen4 was trained on. 128k unless chosen. */
const STRATA_CTX = [32768, 65536, 131072, 262144], STRATA_CTX_DEFAULT = 131072;
const isStrataModel = (v: unknown): v is string => typeof v === "string" && /^[\w.\-]{0,60}\/[\w.\-]{1,60}$/.test(v);
const isVersion = (v: unknown): v is string => typeof v === "string" && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(v);
export const newToken = () => crypto.randomBytes(18).toString("base64url");

export function readSettings(): Settings {
  let saved: Partial<Settings> = {};
  try { saved = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch { /* none yet */ }
  return {
    window: saved.window === "browser" ? "browser" : "app",
    lan: saved.lan === true,
    lanToken: typeof saved.lanToken === "string" && saved.lanToken.length >= 16 ? saved.lanToken : "",
    numCtx: CTX.includes(Number(saved.numCtx)) ? Number(saved.numCtx) : 0,
    checkUpdates: saved.checkUpdates !== false,
    braveKey: typeof saved.braveKey === "string" ? saved.braveKey : "",
    searxngUrl: typeof saved.searxngUrl === "string" ? saved.searxngUrl : "",
    geoapifyKey: typeof saved.geoapifyKey === "string" ? saved.geoapifyKey : "",
    googleKey: typeof saved.googleKey === "string" ? saved.googleKey : "",
    google: cleanGoogle(saved.google),
    quickstartSeen: saved.quickstartSeen === true,
    seenVersion: isVersion(saved.seenVersion) ? saved.seenVersion : "",
    linesDir: typeof saved.linesDir === "string" ? saved.linesDir : "",
    // (Ollama was always started when it wasn't running, so that stays on until it's switched off.)
    autoStart: { ollama: saved.autoStart?.ollama !== false, strata: saved.autoStart?.strata === true },
    strataModel: isStrataModel(saved.strataModel) ? saved.strataModel : "",
    strataCtx: STRATA_CTX.includes(Number(saved.strataCtx)) ? Number(saved.strataCtx) : STRATA_CTX_DEFAULT,
    tune: cleanTune(saved.tune),
    app: cleanApp(saved.app),
  };
}

/** The planning options in effect. */
export function tune(): Tune {
  const t = readSettings().tune, p = portal();
  // (Inside a portal, how much a local model thinks is the portal's setting.)
  return p?.models && p.thinking ? { ...t, thinking: p.thinking } : t;
}

export function writeSettings(next: Partial<Omit<Settings, "tune" | "app" | "autoStart">> & { autoStart?: Partial<Settings["autoStart"]>; tune?: Partial<Tune>; app?: Partial<AppPrefs> }) {
  const now = readSettings();
  const s: Settings = {
    window: next.window === "app" || next.window === "browser" ? next.window : now.window,
    lan: typeof next.lan === "boolean" ? next.lan : now.lan,
    lanToken: typeof next.lanToken === "string" ? next.lanToken : now.lanToken,
    numCtx: next.numCtx != null && CTX.includes(Number(next.numCtx)) ? Number(next.numCtx) : now.numCtx,
    checkUpdates: typeof next.checkUpdates === "boolean" ? next.checkUpdates : now.checkUpdates,
    braveKey: typeof next.braveKey === "string" ? next.braveKey.trim().slice(0, 200) : now.braveKey,
    searxngUrl: typeof next.searxngUrl === "string" && (next.searxngUrl === "" || /^https?:\/\/[^\s]+$/.test(next.searxngUrl.trim())) ? next.searxngUrl.trim().replace(/\/+$/, "") : now.searxngUrl,
    geoapifyKey: typeof next.geoapifyKey === "string" ? next.geoapifyKey.trim().slice(0, 100) : now.geoapifyKey,
    googleKey: typeof next.googleKey === "string" ? next.googleKey.trim().slice(0, 100) : now.googleKey,
    google: next.google ? cleanGoogle(next.google, now.google) : now.google,
    quickstartSeen: typeof next.quickstartSeen === "boolean" ? next.quickstartSeen : now.quickstartSeen,
    seenVersion: isVersion(next.seenVersion) ? next.seenVersion : now.seenVersion,
    // Set only through the lines' own call (it moves what's there first), never from the settings form.
    linesDir: typeof next.linesDir === "string" ? next.linesDir : now.linesDir,
    autoStart: { ollama: typeof next.autoStart?.ollama === "boolean" ? next.autoStart.ollama : now.autoStart.ollama, strata: typeof next.autoStart?.strata === "boolean" ? next.autoStart.strata : now.autoStart.strata },
    strataModel: isStrataModel(next.strataModel) ? next.strataModel : now.strataModel,
    strataCtx: STRATA_CTX.includes(Number(next.strataCtx)) ? Number(next.strataCtx) : now.strataCtx,
    tune: next.tune ? cleanTune(next.tune, now.tune) : now.tune,
    app: next.app ? cleanApp({ ...now.app, ...next.app, newTrip: { ...now.app.newTrip, ...(next.app.newTrip || {}) } }, now.app) : now.app,
  };
  fs.mkdirSync(ROOT, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(s, null, 2));
  return s;
}

/** The phone link's secret, made the first time it's needed. */
export function lanToken() {
  const s = readSettings();
  return s.lanToken || writeSettings({ lanToken: newToken() }).lanToken;
}

/** Ollama's keep_alive: "-1" (until Ollama stops) is the number -1 there. */
export const keepAlive = (v: string) => (v === "-1" ? -1 : v);
