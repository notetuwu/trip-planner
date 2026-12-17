// Settings, in tabs grouped in the side bar, with a search over all of them. Each thing has one home.
// App: General (how the app opens, theme, start-up and saving, units, what a new trip starts with, where the data is),
//   Map (place names, the maps app, downloading transport lines), Phone (the planner on the home network: start/stop,
//   status, the link and its QR code).
// Planning: Plan style (planner: standard or checked, language, detail, how many real places, fix rounds), AI models (a row per provider that opens its
//   own page: Claude Code, Google Gemini with its tier, usage, limits and guide, Anthropic, OpenAI, OpenRouter), Local
//   models (Ollama: status, the graphics card, models from ollama.com that fit it, a search of the library, installs with
//   download progress, installed models, how they plan, the context size), Search & places (the search engine, Brave,
//   SearXNG, how much is looked up, Geoapify).
// Your files: Sync (the folders), Photos (where they can come from, the Google API key), Accounts (Google, Dropbox).
// About: Updates and Credits.
import qrcode from "qrcode-generator";
import { thinkingChanged } from "../trip/thinking-menu";
import type { CloudProvider, GpuInfo, KeyStatus, ModelsResponse } from "../../../shared/types";
import { $, $$, api, esc, toast } from "../core/dom";
import { ext, icon } from "../core/icons";
import { type AppPrefs, prefs, setPrefs } from "../core/prefs";
import { CURRENCIES } from "../core/format";
import { type Choice, choice, setTheme } from "../core/theme";
import { openPortalSettings, portal } from "../core/portal";
import { type UpdateInfo, install } from "../core/update";
import { engineText, switchWindowMode } from "../core/window-mode";
import { loadKeys, renderKeyRows } from "../generate/keys";
import { mountGemini } from "./gemini-panel";
import { MODELS, suggestion } from "../generate/local-guide";
import { copyModelMenu, refreshModels } from "../generate/models";
import { mountSearxng } from "./searxng-panel";
import { creditsHtml } from "./credits";
import { keyFieldHtml, wireKeyFields } from "./key-field";
import { clearDownloaded, downloadText, onDownloadChange } from "../map/lines-download";
import { SEARXNG_LOCAL } from "./searxng-local";
import { renderSync } from "./sync-tab";
import { renderAccounts } from "./accounts-tab";
import { renderPhotos, photosHtml } from "./photos-tab";
import { leaveMaps, renderMaps } from "./maps-tab";
import { loadSyncStatus } from "../saves/sync-client";
import { askConfirm } from "../core/ask";
import { tasteCardHtml, wireTasteCard } from "./taste-card";
import { onTaste } from "../taste/taste";
import { markNewSince, setRollback, updateLog } from "./update-log";

interface Tune { language: string; detail: string; places: string; lookups: number; fixRounds: number; thinking: string; temperature: number; keepAlive: string; pages: string; search: string; localPlan: string; planner: string; researchModel: string }
export type ServiceKey = "brave" | "geoapify" | "google";
interface Settings { window: "app" | "browser"; numCtx: number; checkUpdates: boolean; serviceKeys?: Record<ServiceKey, KeyStatus>; braveKeySet: boolean; geoapifyKeySet: boolean; googleKeySet: boolean; searxngUrl: string; /** Open inside a portal that has SearXNG set up: research searches through that one. */ portalSearxng?: { name: string; url: string } | null; lan: boolean; /** Which local model programs start by themselves, and the model Strata ran last ("family/size"). */ autoStart: { ollama: boolean; strata: boolean }; strataModel: string; strataCtx: number; packaged: boolean; appWindow: boolean; dataDir: string; version: string; tune: Tune; app?: AppPrefs }
interface Pull { name: string; status: string; total: number; completed: number; error?: string; done: boolean; started: number }
interface OllamaModel { name: string; size: number; params: string; quant: string; loaded: boolean }
interface OllamaInfo { installed: boolean; running: boolean; version: string; gpu: GpuInfo | null; models: OllamaModel[]; pulls: Pull[] }
interface OllamaInstall { phase: "idle" | "running" | "done" | "error"; log: string[]; error: string; started: number; command: string; canRun: boolean }
interface StrataModel { family: string; familyTitle: string; model: string; id: string; about: string; sizeGb: number; /** Strata's word for this computer: fits, tight, slower, disk. */ fit: string; fitWords: string; installed: boolean; recommended: boolean; experimental: boolean }
interface StrataJob { family: string; model: string; phase: "running" | "paused" | "done" | "error"; line: string; pct: number | null; /** The file downloading now, its bytes here and in all, and bytes a second. */ file: string; done: number; total: number; rate: number; /** Which of the model's files this is, the bytes of all of them here, and the whole download (0: not known). */ nth?: number; allDone?: number; allTotal?: number; log: string[]; error: string }
interface StrataInfo {
  installed: boolean; version: string; running: boolean; serving: string[]; url: string; managed: boolean; gpu: GpuInfo | null; last: string;
  /** The context the running model was started with (0: none running), and the one the settings ask for. */
  context: number; wanted: number;
  models: { id: string; problem: string; family: string; model: string }[];
  /** Strata's catalog, sized up for this computer; catalogWhole false: it couldn't be read, only Qwen4's builds are here. */
  catalog: StrataModel[]; catalogWhole: boolean;
  job: StrataJob | null; install: OllamaInstall;
}
interface StrataPlan { family: string; model: string; title: string; sizeGb: number; download: string; warnings: string[] }
interface LanStatus { running: boolean; port: number; since: number; error: string; urls: string[]; awayUrls?: string[]; tailscale?: boolean; platform?: string }
interface LibModel { name: string; description: string; caps: string[]; sizes: string[]; downloads: number; context: string; updated: string; cloudOnly: boolean }
interface LibTag { name: string; sizeGb: number; context: string; inputs: string }
interface Rec { model: string; tag: string; sizeGb: number; context: string; caps: string[]; description: string; downloads: number }

interface UpdateState { info: (UpdateInfo & { checkedAt: number }) | null; error: string; waitUntil: number; auto: boolean; available: boolean; mode?: UpdateInfo["mode"] }

type Tab = "general" | "map" | "mapdata" | "phone" | "planning" | "ai" | "models" | "search" | "sync" | "photos" | "accounts" | "updates" | "credits";
/** The tabs in groups; each group's name shows above its tabs in the side bar. */
const GROUPS: [string, [Tab, Parameters<typeof icon>[0], string][]][] = [
  ["App", [["general", "settings", "General"], ["map", "map", "Map"], ["mapdata", "drive", "Map data"], ["phone", "phone", "Phone"]]],
  ["Planning", [["planning", "sliders", "Plan style"], ["ai", "sparkles", "AI models"], ["models", "cpu", "Local models"], ["search", "search", "Search & places"]]],
  ["Your files", [["sync", "cloud", "Sync"], ["photos", "images", "Photos"], ["accounts", "key", "Accounts"]]],
  ["About", [["updates", "refresh", "Updates"], ["credits", "heart", "Credits"]]],
];
const TABS = GROUPS.flatMap(([, tabs]) => tabs);
const tabName = (t: Tab) => TABS.find((x) => x[0] === t)![2];
/** Inside a portal (core/portal.ts) the models and API keys are the portal's: AI models isn't offered here, and what
 *  would open it opens the portal's settings instead. */
const offered = (t: Tab) => !(portal?.models && (t === "ai" || t === "models"));
/** Tabs with keys on them: the search finds them for "key", "api" and "token". */
const KEY_TABS: Tab[] = ["ai", "search", "photos"];
/** AI models: the provider whose page is open ("" = the list of them). */
type Provider = CloudProvider | "claude";
let aiOpen: Provider | "" = "";
/** Local models: the page that's open ("" = the list): a program that runs them, or how they plan. */
type LocalPage = "ollama" | "strata" | "plan";
let localOpen: LocalPage | "" = "";
let tab: Tab = "general", settings: Settings | null = null, ollama: OllamaInfo | null = null, lan: LanStatus | null = null;
/** The search box's text; while it has some, the page shows the settings that match instead of a tab. */
let find = "";
/** A key was added or removed while Settings was open: the Model menu lists the models again when it closes. */
let keysChanged = false, onKeysClosed: (() => void) | null = null;
let poll: number | undefined, loadError = "";
// The library: recommendations, the last search and its results, and the sizes of models opened in the results.
let recs: Rec[] | null = null, recsError = "", query = "", cap = "tools", results: LibModel[] | null = null, searching = false, searchError = "";
const tagsOf = new Map<string, LibTag[] | "loading" | "error">();
const opened = new Set<string>();
let allVariants = false;
let updates: UpdateState | null = null, checking = false;
/** Set while Settings shows what an update brought: the version it came from ("" = not known). */
let updatedFrom: string | null = null;
let setup: OllamaInstall | null = null, setupPoll: number | undefined;
// Strata (the card under Ollama's): how it stands, the name typed for another model and what Strata said about it.
/** What's typed into Strata's model browser, and the families open in it. */
let strataFilter = "";
const strataOpen = new Set<string>(["qwen4-35b-a3b"]);
let strata: StrataInfo | null = null, strataPoll: number | undefined, strataQuery = "", strataPlan: StrataPlan | "loading" | null = null, strataNote = "";

const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(bytes > 10 * 1024 ** 3 ? 0 : 1)} GB`;
const count = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}K` : String(n));
const dialog = () => $<HTMLDialogElement>("#settingsDialog");

/** Opens Settings at a tab; onKeyChange runs when it closes, if an AI key was added or removed meanwhile. */
export async function openSettings(which: Tab = tab, onKeyChange?: () => void, provider: Provider | "" = "") {
  if (!offered(which)) { openPortalSettings(); return; }
  tab = which; find = ""; aiOpen = ""; localOpen = "";
  updatedFrom = null;
  keysChanged = false; onKeysClosed = onKeyChange || null;
  aiOpen = provider; aiModels = null;
  if (!dialog().open) dialog().showModal();
  render();
  await load();
}

/** The first start after an update: Settings opens at Updates, with the versions newer than `from` marked. */
export function showUpdated(from: string) {
  openSettings("updates");
  updatedFrom = from;
  markNewSince(from);
  renderUpdates();
  $("#setMain").scrollTop = 0;
}

async function load() {
  loadError = "";
  try {
    [settings, lan] = await Promise.all([api<Settings>("/api/settings"), api<LanStatus>("/api/lan")]);
  } catch (e) {
    // A phone on the home network can't change the computer's settings (the theme is its own, though).
    loadError = (e as Error).message;
  }
  render();
  if (tab === "models") loadModelsTab();
  if (tab === "updates") loadUpdates();
  loadAccountTab();
}

async function loadUpdates() {
  updates = await api<UpdateState>("/api/update/state").catch(() => updates);
  if (tab === "updates" && !find) renderUpdates();
}

function loadModelsTab() {
  loadOllama();
  loadStrata();
  if (!recs && !recsError) loadRecs();
  if (!results && !searching) search();
}

async function loadOllama() {
  try { ollama = await api<OllamaInfo>("/api/ollama"); } catch { ollama = null; }
  if (ollama && !ollama.installed && !setup) setup = await api<OllamaInstall>("/api/ollama/install").catch(() => null);
  renderModels();
  watchPulls();
}

/** Strata's state; while it installs, or gets or starts a model (and the settings are open), looked at every second. */
async function loadStrata() {
  const was = strata?.job?.phase === "running" || strata?.install.phase === "running";
  strata = await api<StrataInfo>("/api/strata").catch(() => strata);
  const busy = strata?.job?.phase === "running" || strata?.install.phase === "running";
  if (was && !busy) refreshModels(); // a model started (or stopped): the model menu shows it too
  // While a download goes on, only its figures are changed where they stand: drawing the page again every second
  // would start the bar's and the arrow's animations over each time, and take the cursor out of a field. Ollama's
  // page isn't touched at all by Strata's progress.
  const box = document.querySelector<HTMLElement>("#setMain [data-strata-job]"), job = strata?.job;
  if (was && busy && job && box?.dataset.strataJob === `${job.family}/${job.model}`) {
    const p = strataProgress(job), bar = box.querySelector<HTMLElement>(".bar")!;
    box.querySelector<HTMLElement>("[data-sj=status]")!.textContent = p.status;
    box.querySelector<HTMLElement>("[data-sj=pct]")!.textContent = p.pct;
    box.querySelector<HTMLElement>("[data-sj=foot]")!.textContent = p.foot;
    box.querySelector<HTMLElement>(".pull-status")!.title = p.title;
    bar.classList.toggle("indeterminate", p.bar == null);
    bar.querySelector<HTMLElement>("i")!.style.width = `${p.bar != null ? Math.max(p.bar, 1) : 35}%`;
  } else if (!(was && busy && localOpen === "ollama") && localOpen !== "plan") renderModels();
  clearTimeout(strataPoll);
  if (busy && dialog().open) strataPoll = window.setTimeout(loadStrata, 1000);
}

/** A job's progress in words: what it's doing, how far, and of what. */
function strataProgress(job: StrataJob) {
  const gbs = (n: number) => (n / 1e9).toFixed(n >= 1e10 ? 1 : 2);
  // A model is several files, got one after the other (Qwen4: the model itself, then a lookup table about as big). So
  // the bar is the whole download where Strata's list gives its size, with the file it's on named beside it: a bar
  // per file would fill up and start over. Otherwise it is the file's own.
  const all = job.file && job.allTotal && job.allDone != null ? { done: job.allDone, total: job.allTotal } : null;
  const of = all || { done: job.done, total: job.total }, bar = job.file ? Math.min(100, (of.done / of.total) * 100) : job.pct;
  const speed = job.rate ? ` · ${(job.rate / 1e6).toFixed(0)} MB/s · ${strataLeft((of.total - of.done) / job.rate)} left` : "";
  return {
    bar,
    status: job.file ? `Downloading${job.nth ? ` file ${job.nth}` : ""}…` : /download/i.test(job.line) ? "Downloading…" : /load|start/i.test(job.line) ? "Starting the model…" : job.line.replace(/[.…]+$/, "").slice(0, 44) + "…",
    pct: bar != null ? `${bar < 10 ? bar.toFixed(1) : Math.round(bar)}%` : "",
    foot: job.file ? `${gbs(of.done)} of ${gbs(of.total)} GB${all ? " in all" : ""}${speed}${all ? ` · this file: ${gbs(job.done)} of ${gbs(job.total)} GB` : ""}` : job.line.match(/[\d.]+ of [\d.]+ GB/)?.[0] || "",
    title: job.file ? `${job.file}. ${job.line}` : job.line,
  };
}
const strataLeft = (secs: number) => (secs >= 5400 ? `${Math.floor(secs / 3600)} h ${Math.round((secs % 3600) / 60)} min` : secs >= 90 ? `${Math.round(secs / 60)} min` : "about a minute");

async function strataDo(path: string, body: object = {}) {
  strataNote = "";
  try { await api(path, { method: "POST", body: JSON.stringify(body) }); }
  catch (e) { strataNote = (e as Error).message; }
  await loadStrata();
  refreshModels();
}

async function loadRecs() {
  try {
    const r = await api<{ gpu: GpuInfo | null; models: Rec[] }>("/api/ollama/recommend");
    recs = r.models; recsError = "";
  } catch (e) { recs = null; recsError = (e as Error).message; }
  renderModels();
}

async function search() {
  searching = true; searchError = ""; renderModels();
  try { results = await api<LibModel[]>(`/api/ollama/library?q=${encodeURIComponent(query)}&cap=${cap}`); }
  catch (e) { results = null; searchError = (e as Error).message; }
  searching = false;
  renderModels();
}

async function loadTags(model: string) {
  tagsOf.set(model, "loading"); renderModels();
  try { tagsOf.set(model, await api<LibTag[]>(`/api/ollama/tags?model=${encodeURIComponent(model)}`)); } catch { tagsOf.set(model, "error"); }
  renderModels();
}

/** While something downloads (and the settings are open), check its progress every second. */
function watchPulls() {
  clearInterval(poll);
  if (!ollama?.pulls.some((p) => !p.done)) return;
  poll = window.setInterval(async () => {
    if (!dialog().open) return clearInterval(poll);
    const pulls = await api<Pull[]>("/api/ollama/pulls").catch(() => null);
    if (!pulls || !ollama) return;
    const finished = ollama.pulls.filter((p) => !p.done).some((p) => pulls.find((q) => q.name === p.name)?.done);
    ollama.pulls = pulls;
    if (finished) { await loadOllama(); refreshModels(); return; } // new model: the model menu shows it too
    renderModels();
  }, 1000);
}

async function saveTune(part: Partial<Tune>) {
  settings = await api<Settings>("/api/settings", { method: "POST", body: JSON.stringify({ tune: part }) });
  prefs.fixRounds = settings.tune.fixRounds;
  toast("Saved: used for the next plan");
}

// ---- Rendering ----

function render() {
  const nav = ([t, ico, label]: (typeof TABS)[number]) =>
    `<button type="button" class="set-tab${tab === t && !find ? " on" : ""}" data-tab="${t}">${icon(ico)}<span>${label}</span></button>`;
  // The search box stays put (and keeps its focus) while the rest redraws.
  if (!document.querySelector("#setFind")) {
    $("#settingsBody").innerHTML = `
      <div class="set-side">
        <label class="set-find"><span class="set-find-icon">${icon("search")}</span><input id="setFind" type="search" placeholder="Search settings" autocomplete="off" spellcheck="false"></label>
        <nav class="set-nav" id="setNav"></nav>
        <p class="set-engine" title="What the planner is shown in">${esc(engineText())}</p>
      </div>
      <div class="set-main" id="setMain"></div>`;
    const input = $<HTMLInputElement>("#setFind");
    input.oninput = () => { find = input.value.trim(); render(); };
    input.onkeydown = (e) => {
      // Escape empties the search first (and only closes Settings when it's empty); Enter opens the first match.
      if (e.key === "Escape" && input.value) { e.preventDefault(); input.value = ""; find = ""; render(); }
      if (e.key === "Enter") document.querySelector<HTMLButtonElement>("#setMain [data-hit]")?.click();
    };
  }
  const input = $<HTMLInputElement>("#setFind");
  if (input.value.trim() !== find) input.value = find;
  $("#setNav").innerHTML = GROUPS.map(([name, tabs]) => `<div class="set-group"><span class="set-group-name">${name}</span>${tabs.filter(([t]) => offered(t)).map(nav).join("")}</div>`).join("")
    + (portal?.models ? `<div class="set-group"><span class="set-group-name">${esc(portal.name)}</span><button type="button" class="set-tab" id="setPortal" title="Models and API keys are set in ${esc(portal.name)} while the planner is open inside it">${icon("sparkles")}<span>AI models</span></button></div>` : "");
  $$<HTMLButtonElement>("#setNav [data-tab]").forEach((b) => { b.onclick = () => showTab(b.dataset.tab as Tab); });
  const toPortal = document.querySelector<HTMLButtonElement>("#setPortal");
  if (toPortal) toPortal.onclick = () => { dialog().close(); openPortalSettings(); };
  if (find) renderFind();
  else if (tab === "general") renderGeneral();
  else if (tab === "credits") $("#setMain").innerHTML = creditsHtml();
  else if (loadError && tab === "updates") $("#setMain").replaceChildren(updateLog());
  else if (loadError) $("#setMain").innerHTML = `<p class="hint">${esc(loadError)}</p>`;
  else if (tab === "map") renderMap();
  else if (tab === "mapdata") { const main = mainOf("mapdata"); if (main) renderMaps(main); }
  else if (tab === "planning") renderPlanning();
  else if (tab === "ai") renderAi();
  else if (tab === "search") renderSearch();
  else if (tab === "models") renderModels();
  else if (tab === "updates") renderUpdates();
  else if (tab === "sync") renderSyncTab();
  else if (tab === "photos") renderPhotosTab();
  else if (tab === "accounts") renderAccountsTab();
  else renderPhone();
}

/** Buttons that open another tab (data-to-tab). */
function wireTabLinks(root: ParentNode) {
  root.querySelectorAll<HTMLButtonElement>("[data-to-tab]").forEach((b) => { b.onclick = () => showTab(b.dataset.toTab as Tab); });
}

/** The main area, while the tab `t` is the one shown. */
const mainOf = (t: Tab) => (tab === t && !find ? document.querySelector<HTMLElement>("#setMain") : null);

function renderSyncTab() {
  const main = mainOf("sync");
  if (main) { renderSync(main, renderSyncTab); wireTabLinks(main); }
}

function renderAccountsTab() {
  const main = mainOf("accounts");
  if (main) renderAccounts(main, renderAccountsTab);
}

function renderPhotosTab() {
  const main = mainOf("photos");
  if (!main) return;
  renderPhotos(main, serviceKeyField("google", settings?.serviceKeys?.google), renderPhotosTab);
  wireServiceKeys(main, (s) => { settings = s; renderPhotosTab(); });
}

/** The tabs that show whether an account is connected: asked fresh each time they're opened. */
function loadAccountTab() {
  if (tab === "sync") loadSyncStatus().then(renderSyncTab);
  if (tab === "accounts") loadSyncStatus().then(renderAccountsTab);
  if (tab === "photos") loadSyncStatus().then(renderPhotosTab);
}

function showTab(t: Tab) {
  if (!offered(t)) { dialog().close(); openPortalSettings(); return; }
  if (t !== "mapdata") leaveMaps();
  tab = t; find = ""; aiOpen = ""; localOpen = "";
  render();
  $("#setMain").scrollTop = 0;
  if (tab === "models") loadModelsTab();
  if (tab === "updates") loadUpdates();
  loadAccountTab();
}

// ---- Search ----

/** more: the rest of the row's words (its choices, "Miles, °F"), searched but not shown. */
interface Hit { tab: Tab; title: string; hint: string; more?: string; open?: Provider; /** The page of Local models it's on. */ local?: LocalPage }

/** Settings on the tabs that are drawn from live state (models, phone, updates), so the search finds them too. */
const LIVE_HITS: Hit[] = [
  { tab: "models", title: "Ollama", hint: "Install or start Ollama, which runs AI models on your own computer." },
  { tab: "models", local: "ollama", title: "Start Ollama by itself", hint: "Whether Ollama is started without you asking when it isn't running." },
  { tab: "models", title: "Graphics card", hint: "The GPU the models run on, and how much memory it has." },
  { tab: "models", local: "ollama", title: "Installed", hint: "The models on this computer; delete one to free space." },
  { tab: "models", local: "ollama", title: "Recommended", hint: "Models from ollama.com that fit your graphics card." },
  { tab: "models", local: "ollama", title: "Find models", hint: "Search the ollama.com library, or install a model by its exact name." },
  { tab: "models", title: "Strata", hint: "Install Strata, another way to run models on your own computer (it runs Qwen4), get a model and run it." },
  { tab: "models", local: "strata", title: "Start its last model with the planner", hint: "Whether Strata's last model is started without you asking when the planner starts." },
  { tab: "models", title: "How local models plan", hint: "In one go or step by step, thinking, creativity, how long a model stays loaded, and the context size." },
  { tab: "models", local: "plan", title: "Context size", hint: "How much a local model can read and write at once." },
  { tab: "ai", open: "gemini", title: "Tier", hint: "Whether the Gemini key is on Google's free tier or has billing on." },
  { tab: "ai", open: "gemini", title: "Today", hint: "Gemini requests sent today per model, against their daily limits, and when they reset." },
  { tab: "ai", open: "gemini", title: "Your project's limits", hint: "Exact limits: read the Gemini key's limits from its Google Cloud project: no test requests spent." },
  { tab: "sync", title: "Sync folders", hint: "Keep trips in step between your computers and with friends, through folders in Google Drive, Dropbox or on this computer." },
  { tab: "accounts", title: "Google", hint: "Connect Google for Drive sync, photos from Drive and Gemini's exact limits: your own client, step by step." },
  { tab: "accounts", title: "Dropbox", hint: "Connect Dropbox to sync trips through its folders: your own app key, step by step." },
  { tab: "phone", title: "Phone access", hint: "Use the planner on your phone over Wi-Fi: a link and a QR code." },
  { tab: "phone", title: "Away from home", hint: "Use the planner anywhere with Tailscale, a free private network." },
  { tab: "updates", title: "Version", hint: "Which version you have, and what's new." },
  { tab: "updates", title: "Update log", hint: "What changed in every version: the release notes, changelog and version history." },
  { tab: "updates", title: "Check now", hint: "Look for a new version of Trip Planner." },
  { tab: "updates", title: "Check automatically", hint: "Look for updates every hour while the app runs." },
  { tab: "mapdata", title: "Map data", hint: "The map of the whole planet on a drive of this computer: street map, height map and search, used instead of the public servers." },
  { tab: "mapdata", title: "Search on this computer", hint: "Photon, set up in one click: Java, then Photon, run on this computer only." },
  { tab: "credits", title: "Credits", hint: "The maps, data and open-source software the planner uses." },
];

/** Every setting's title and description, read from the tabs' own markup (so the search can't drift from them). */
function hits(): Hit[] { return allHits().filter((h) => offered(h.tab)); }

function allHits(): Hit[] {
  if (!settings) return LIVE_HITS;
  const out: Hit[] = [];
  const read = (t: Tab, html: string) => {
    const box = document.createElement("div");
    box.innerHTML = html;
    for (const row of $$<HTMLElement>(".set-row, .kf", box)) {
      const title = row.querySelector("b")?.textContent?.trim();
      const hint = row.querySelector(".hint")?.textContent?.trim() || "";
      const more = [...row.querySelectorAll("button, option, label")].map((e) => e.textContent?.trim()).join(" ");
      if (title && !out.some((h) => h.tab === t && h.title === title)) out.push({ tab: t, title, hint, more, open: row.dataset.provider as Provider | undefined });
    }
  };
  read("general", generalHtml()); read("map", mapHtml()); read("planning", planningHtml()); read("ai", aiHtml()); read("search", searchHtml(true)); read("photos", photosHtml(serviceKeyField("google", settings.serviceKeys?.google))); read("models", localPlanHtml());
  return [...out, ...LIVE_HITS];
}

function renderFind() {
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const head = (h: Hit) => `${h.title} ${tabName(h.tab)}${KEY_TABS.includes(h.tab) ? " api key token" : ""}`.toLowerCase();
  const text = (h: Hit) => `${head(h)} ${h.hint} ${h.more || ""}`.toLowerCase();
  // Matches in the title (or the tab's name: every key for "key") first, then the ones only in the description.
  const top = (h: Hit) => Number(words.every((w) => head(h).includes(w)));
  const found = hits().filter((h) => words.every((w) => text(h).includes(w))).sort((a, b) => top(b) - top(a));
  const mark = (s: string) => {
    let out = esc(s);
    for (const w of words) out = out.replace(new RegExp(`(${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/&/g, "&amp;")})`, "gi"), "<mark>$1</mark>");
    return out;
  };
  const snip = (s: string) => {
    const at = Math.max(0, ...words.map((w) => s.toLowerCase().indexOf(w)));
    return s.length <= 160 ? s : `${at > 80 ? "…" : ""}${s.slice(Math.max(0, at - 60), Math.max(0, at - 60) + 160)}…`;
  };
  $("#setMain").innerHTML = `
    <h3>${found.length ? `${found.length} setting${found.length > 1 ? "s" : ""} match “${esc(find)}”` : `Nothing matches “${esc(find)}”`}</h3>
    ${found.length ? `<div class="set-hits">${found.map((h, i) => `<button type="button" class="set-hit" data-hit="${i}">
        <span class="set-hit-tab">${icon(TABS.find((t) => t[0] === h.tab)![1])} ${esc(tabName(h.tab))}</span>
        <b>${mark(h.title)}</b>${h.hint ? `<span class="hint">${mark(snip(h.hint))}</span>` : ""}</button>`).join("")}</div>`
      : `<p class="hint">Try another word: “key”, “miles”, “language”, “photos”, “phone”…</p>`}`;
  $$<HTMLButtonElement>("#setMain [data-hit]").forEach((b) => { b.onclick = () => jumpTo(found[+b.dataset.hit!]); });
  $("#setMain").scrollTop = 0;
}

/** Opens the setting's tab and shows it, lit up for a moment. */
function jumpTo(h: Hit) {
  showTab(h.tab);
  // Something on a provider's own page (Gemini's tier, usage or limits): open it. A provider's row stays in the list.
  if (h.open && !PROVIDER_ROWS.some((p) => p.name === h.title)) { aiOpen = h.open; render(); }
  if (h.local) { localOpen = h.local; render(); }
  // Some tabs draw after loading: look for the row a few times.
  let tries = 0;
  const look = () => {
    const row = $$<HTMLElement>("#setMain .set-row, #setMain .kf, #setMain .set-card").find((r) => r.querySelector("b")?.textContent?.trim() === h.title);
    if (!row) { if (++tries < 20) setTimeout(look, 150); return; }
    row.scrollIntoView({ block: "center", behavior: "smooth" });
    row.classList.remove("set-flash"); void row.offsetWidth; row.classList.add("set-flash");
  };
  look();
}

/** Saves part of Settings → General; the page redraws in the new units and formats (see prefs.ts). */
async function saveApp(part: Partial<AppPrefs>) {
  settings = await api<Settings>("/api/settings", { method: "POST", body: JSON.stringify({ app: part }) });
  setPrefs(settings);
  toast("Saved");
}

const appSeg = (a: AppPrefs) => (k: keyof AppPrefs, v: string | boolean, label: string) => `<button type="button" class="seg${String(a[k]) === String(v) ? " on" : ""}" data-app="${k}" data-v="${v}">${label}</button>`;

/** General: how it opens and looks, start-up and saving, units and formats, what a new trip starts with, the data. */
function generalHtml() {
  const s = settings, th = choice(), a = settings?.app || prefs.app, seg = appSeg(a);
  const themeSeg = (c: Choice, label: string) => `<button type="button" class="seg${th === c ? " on" : ""}" data-theme-choice="${c}">${label}</button>`;
  const opt = (v: string | number, label: string, now: string | number) => `<option value="${v}"${String(v) === String(now) ? " selected" : ""}>${label}</option>`;
  const t = a.newTrip;
  return `
    <h3>General</h3>
    <div class="set-card">
      <b class="card-title">Look &amp; feel</b>
      ${s?.packaged && s.appWindow ? `<div class="set-row"><div><b>Opens in</b><div class="hint">How the planner opens when you start it.</div></div>
        <select id="setWindow"><option value="app">Its own window</option><option value="browser">A browser tab</option></select></div>` : ""}
      <div class="set-row"><div><b>Theme</b><div class="hint">Light, dark, or following your system${loadError ? " (on this device)" : ""}.</div></div>
        ${portal ? `<span class="hint">Follows ${esc(portal.name)} while the planner is open inside it.</span>` : `<div class="segs">${themeSeg("system", "System")}${themeSeg("light", "Light")}${themeSeg("dark", "Dark")}</div>`}</div>
    </div>
    ${loadError ? `<p class="hint">The other settings are on the computer the planner runs on.</p>` : `
    <div class="set-card">
      <b class="card-title">Start-up &amp; saving</b>
      <div class="set-row"><div><b>On start</b><div class="hint">Open the trip you had open, or start a new one. With a new one, the trip that was open is kept in Saved trips first.</div></div>
        <div class="segs">${seg("startWith", "last", "Last trip")}${seg("startWith", "new", "New trip")}</div></div>
      <div class="set-row"><div><b>Save new plans by themselves</b><div class="hint">After each generated plan, the trip is saved to Saved trips (into its own save if it has one, otherwise under its cities' names).</div></div>
        <div class="segs">${seg("autoSave", true, "On")}${seg("autoSave", false, "Off")}</div></div>
      <div class="set-row"><div><b>Keep saved trips up to date by themselves</b><div class="hint">A trip that has a save is written back to it a few seconds after each change, so Save isn't needed and opening another trip can't lose work. The last 40 versions of each save are kept (Your trips → Recover), and a copy of the open trip is kept whenever it's replaced.</div></div>
        <div class="segs">${seg("liveSave", true, "On")}${seg("liveSave", false, "Off")}</div></div>
    </div>
    <div class="set-card">
      <b class="card-title">Pictures</b>
      <div class="set-row"><div><b>Pictures of places from Wikimedia</b><div class="hint">For the trip preview: each stop is looked up on Wikipedia (its name and town are sent) and shown with a freely licensed picture where one is found. Your own photos always come first.</div></div>
        <div class="segs">${seg("placePictures", true, "On")}${seg("placePictures", false, "Off")}</div></div>
    </div>
    <div class="set-card">
      <b class="card-title">Units &amp; formats</b>
      <div class="set-row"><div><b>Units</b><div class="hint">Distances on the map and in the plan, and temperatures in the forecast.</div></div>
        <div class="segs">${seg("units", "km", "Kilometres")}${seg("units", "mi", "Miles")}</div></div>
      <div class="set-row"><div><b>Temperature</b><div class="hint">For the weather on each day.</div></div>
        <div class="segs">${seg("temp", "c", "°C")}${seg("temp", "f", "°F")}</div></div>
      <div class="set-row"><div><b>Times</b><div class="hint">How the plan's times are shown (14:30 or 2:30 pm). Calendar files always use your calendar's own setting.</div></div>
        <div class="segs">${seg("clock", "24", "24-hour")}${seg("clock", "12", "12-hour")}</div></div>
      <div class="set-row"><div><b>Dates</b><div class="hint">As your system writes them, day first (Mon, 2 Nov) or month first (Mon, Nov 2).</div></div>
        <div class="segs">${seg("dates", "auto", "System")}${seg("dates", "dmy", "2 Nov")}${seg("dates", "mdy", "Nov 2")}</div></div>
      <div class="set-row"><div><b>Show prices in</b><div class="hint">What costs are shown in, converted at the day's exchange rate; you still enter them in the trip's currency. A trip can show another with the picker above its plan (kept on this computer).</div></div>
        <select id="setShowCur" class="set-select">${opt("", "The trip's currency", prefs.app.displayCurrency)}${opt("local", "The local currency", prefs.app.displayCurrency)}<optgroup label="Always">${CURRENCIES.map((c) => opt(c, c, prefs.app.displayCurrency)).join("")}</optgroup></select></div>
    </div>
    <div class="set-card">
      <b class="card-title">New trips start with</b>
      <div class="set-grid">
        <label>Travelers<input type="number" min="1" max="30" id="ntTravelers" value="${t.travelers}"></label>
        <label>Budget per person / day<input type="number" min="0" id="ntBudget" value="${t.dailyBudget}"></label>
        <label>Currency<select id="ntCurrency">${CURRENCIES.map((c) => opt(c, c, t.currency)).join("")}</select></label>
        <label>Pace<select id="ntPace">${opt("relaxed (2-3 main stops per day, late starts)", "Relaxed", t.pace)}${opt("balanced (3-5 stops per day)", "Balanced", t.pace)}${opt("packed (as much as possible, early starts)", "Packed", t.pace)}</select></label>
      </div>
      <p class="hint">New trips keep the model you plan with.</p>
    </div>
    <div class="set-card">
      <div class="set-row"><div><b>Your data</b><div class="hint">Saved trips, place lists, caches and settings live in this folder on your computer.</div>
        <code class="set-path">${esc(s?.dataDir || "")}</code></div>
        <button type="button" class="btn" id="setCopyPath">${icon("copy")} Copy</button></div>
    </div>`}`;
}

/** Map: what it starts with, where links open, and the transport lines downloaded for the Layers. */
function mapHtml() {
  const a = settings?.app || prefs.app, seg = appSeg(a);
  return `
    <h3>Map</h3>
    <div class="set-card">
      <b class="card-title">The map</b>
      <div class="set-row"><div><b>Place names</b><div class="hint">Names in the local language and script, or in English. The map's Layers button changes it too (English names); this browser remembers the last choice.</div></div>
        <div class="segs">${seg("mapNames", "local", "Local")}${seg("mapNames", "english", "English")}</div></div>
      <div class="set-row"><div><b>Satellite pictures</b><div class="hint">Close up, where a country publishes its own aerial photos (Japan, France, Spain, Belgium, most of Germany, Slovakia, Estonia, Taiwan and a few more): those photos, which are sharper but can be a few years old, or always the newest satellite pictures, which can be blurrier. Elsewhere there's one set of pictures.</div></div>
        <div class="segs">${seg("satPhotos", "sharp", "Sharpest")}${seg("satPhotos", "new", "Newest")}</div></div>
      <div class="set-row"><div><b>Show at start</b><div class="hint">Your saved places and the routes between stops; the boxes on the map turn them on and off for now.</div></div>
        <div class="set-checks"><label class="inline-check"><input type="checkbox" data-app-check="showPlaces"${a.showPlaces ? " checked" : ""}> Places</label><label class="inline-check"><input type="checkbox" data-app-check="showRoutes"${a.showRoutes ? " checked" : ""}> Routes</label></div></div>
      <div class="set-row"><div><b>Maps app</b><div class="hint">Where the links to places and directions open (also in the phone file and the calendar).</div></div>
        <div class="segs">${seg("mapsApp", "google", "Google")}${seg("mapsApp", "apple", "Apple")}${seg("mapsApp", "bing", "Bing")}</div></div>
    </div>
    <div class="set-card">
      <b class="card-title">Transport lines</b>
      <div class="set-row"><div><b>Transport lines from OpenStreetMap</b><div class="hint">Every bus, tram, metro, train, boat and cable car line and stop on the map (Layers), from OpenStreetMap's public servers. Slow to download: an area can take minutes when they're busy. The rides in your plan show their line and stops without this.</div></div>
        <div class="segs">${seg("transitLines", true, "On")}${seg("transitLines", false, "Off")}</div></div>
      ${a.transitLines ? `<div class="set-row"><div><b>Download transport lines</b><div class="hint">Fetches the bus, tram, metro, train, boat and cable car lines for the map's Layers around your stays and each day's stops, in the background, four areas per request (areas in and around Switzerland from the much quicker Swiss server), never while a plan is being made. Then they show straight away. Kept for 90 days.</div></div>
        <div class="segs">${seg("linesDownload", true, "On")}${seg("linesDownload", false, "Off")}</div></div>
      <div class="set-row"><div><b>Around each stay</b><div class="hint">How far around where you sleep. Further takes longer and more space (a city's area is up to about half a megabyte).</div></div>
        <div class="segs">${seg("linesRadius", "5", "5 km")}${seg("linesRadius", "10", "10 km")}${seg("linesRadius", "20", "20 km")}</div></div>
      <div class="set-row"><div><b>Downloaded lines</b><div class="hint" id="linesStatus">${esc(downloadText() || "Checking…")}</div></div>
        <button type="button" class="btn" id="linesClear" title="Delete every downloaded area (the trip's areas download again if it's on)">Clear</button></div>
      <div class="set-row set-row-wide"><div><b>Kept in</b><div class="hint">The folder the downloaded lines are kept in, on the computer the planner runs on. Changing it moves what's there now.</div></div>
        <div class="lines-dir">
          <input type="text" id="linesDir" spellcheck="false" autocomplete="off" placeholder="Loading…">
          <div class="lines-dir-btns"><button type="button" class="btn" id="linesDirSet">Move here</button><button type="button" class="link-btn" id="linesDirDefault" hidden>Back to default</button></div>
          <span class="hint" id="linesDirNote"></span>
        </div></div>` : ""}
    </div>`;
}

/** "Kept in": the downloads' folder, which can be typed in (what's there is moved across) or set back to the default. */
function wireLinesDir() {
  const input = document.querySelector<HTMLInputElement>("#linesDir");
  if (!input) return;
  const set = $<HTMLButtonElement>("#linesDirSet"), back = $<HTMLButtonElement>("#linesDirDefault"), note = $("#linesDirNote");
  type Loc = { dir: string; default: string; custom: boolean };
  const show = (loc: Loc) => {
    input.value = loc.dir; input.placeholder = loc.default; input.dataset.now = loc.dir;
    back.hidden = !loc.custom;
    note.textContent = loc.custom ? `Default: ${loc.default}` : "The app's own cache folder.";
  };
  api<{ location: Loc }>("/api/lines/disk").then((d) => show(d.location)).catch(() => { input.placeholder = "The planner isn't answering"; });
  const move = async (dir: string) => {
    set.disabled = true; back.disabled = true;
    note.textContent = "Moving the downloads…";
    try {
      const r = await api<{ location: Loc }>("/api/lines/location", { method: "POST", body: JSON.stringify({ dir }) });
      show(r.location);
      toast(r.location.custom ? "Downloads are kept in the new folder" : "Downloads are back in the app's folder");
      const el = document.getElementById("linesStatus");
      if (el) el.textContent = downloadText() || el.textContent;
    } catch (e) { note.textContent = (e as Error).message; }
    finally { set.disabled = false; back.disabled = false; }
  };
  set.onclick = () => { const v = input.value.trim(); if (v && v !== input.dataset.now) move(v); };
  input.onkeydown = (e) => { if (e.key === "Enter") set.click(); };
  back.onclick = () => move("");
}

/** The download's progress line is followed once (the section is redrawn often; the line is looked up each time). */
let linesHooked = false;
/** The on/off and choice buttons of General and Map: saved at once, then the tab is drawn again. */
function wireAppChoices(redraw: () => void) {
  $$<HTMLButtonElement>("#setMain [data-app]").forEach((b) => {
    b.onclick = async () => { const raw = b.dataset.v!; await saveApp({ [b.dataset.app!]: raw === "true" ? true : raw === "false" ? false : raw } as Partial<AppPrefs>); redraw(); };
  });
  $$<HTMLInputElement>("#setMain [data-app-check]").forEach((c) => { c.onchange = () => saveApp({ [c.dataset.appCheck!]: c.checked } as Partial<AppPrefs>); });
}

function wireGeneral() {
  wireAppChoices(renderGeneral);
  const trip = () => ({ newTrip: {
    travelers: Number($<HTMLInputElement>("#ntTravelers").value) || 1, dailyBudget: Number($<HTMLInputElement>("#ntBudget").value) || 0,
    currency: $<HTMLSelectElement>("#ntCurrency").value, pace: $<HTMLSelectElement>("#ntPace").value,
  } });
  for (const id of ["#ntTravelers", "#ntBudget", "#ntCurrency", "#ntPace"]) document.querySelector<HTMLElement>(id)?.addEventListener("change", () => saveApp(trip()));
  document.querySelector<HTMLSelectElement>("#setShowCur")?.addEventListener("change", (e) => saveApp({ displayCurrency: (e.target as HTMLSelectElement).value }));
}

function renderMap() {
  $("#setMain").innerHTML = mapHtml();
  wireAppChoices(renderMap);
  // The download's progress, as it goes; with nothing asked yet, just what's on disk.
  const status = () => { const el = document.getElementById("linesStatus"); if (el) el.textContent = downloadText() || el.textContent; };
  if (!linesHooked) { linesHooked = true; onDownloadChange(status); }
  if (!downloadText()) api<{ areas: number; bytes: number }>("/api/lines/disk").then((disk) => {
    const el = document.getElementById("linesStatus");
    if (el && !downloadText()) el.textContent = downloadText({ total: 0, ready: 0, left: 0, failed: 0, disk });
  }).catch(() => {});
  wireLinesDir();
  const clear = document.querySelector<HTMLButtonElement>("#linesClear");
  if (clear) clear.onclick = async () => {
    if (!await askConfirm({ title: "Delete all downloaded transport lines?", text: "They're downloaded again when the map needs them.", ok: "Delete", danger: true })) return;
    clear.disabled = true;
    try { await clearDownloaded(); toast("Downloaded lines deleted"); } finally { clear.disabled = false; status(); }
  };
}

function renderGeneral() {
  const s = settings;
  $("#setMain").innerHTML = generalHtml();
  const win = document.querySelector<HTMLSelectElement>("#setWindow");
  if (win && s) {
    win.value = s.window;
    win.onchange = async () => { if (!(await switchWindowMode(win.value as "app" | "browser"))) { s.window = win.value as "app" | "browser"; toast("Saved: it opens that way from the next start"); } };
  }
  $$<HTMLButtonElement>("[data-theme-choice]").forEach((b) => { b.onclick = () => { setTheme(b.dataset.themeChoice as Choice); renderGeneral(); }; });
  if (!loadError) wireGeneral();
  document.querySelector<HTMLButtonElement>("#setCopyPath")?.addEventListener("click", () => navigator.clipboard.writeText(s?.dataDir || "").then(() => toast("Copied the folder path")));
}

const LANGUAGES = ["", "Deutsch", "Français", "Español", "Italiano", "Português", "Nederlands", "Polski", "Čeština", "Svenska", "Dansk", "Norsk", "Suomi", "Türkçe", "日本語", "한국어", "中文"];

const tuneOpt = (v: string | number, label: string, now: string | number) => `<option value="${v}"${String(v) === String(now) ? " selected" : ""}>${label}</option>`;
const tuneSeg = (t: Tune) => (k: keyof Tune, v: string, label: string) => `<button type="button" class="seg${String(t[k]) === v ? " on" : ""}" data-tune="${k}" data-v="${v}">${label}</button>`;
/** Plan style: what the plan itself is like. */
function planningHtml() {
  const t = settings!.tune, seg = tuneSeg(t), opt = tuneOpt;
  return `
    <h3>Plan style</h3>
    <div class="set-card">
      <div class="set-row"><div><b>Planner</b><div class="hint">Standard: the whole trip in one request (or step by step for local models, below). Checked (experimental, any model): the same plan in one go, then checked in code. Every stop is found on the map by its name in the town the plan says it's in (not by the model's coordinates); places that aren't on the map or are planned twice, ways that can't be done in the time given, missing meals, your must-sees and what you asked for in your notes are checked, and only what is wrong is fixed: one stop at a time, a whole day only when a must-see or request is missing. A little slower; if planning in one go fails, it plans in steps instead.</div></div>
        <div class="segs">${seg("planner", "legacy", "Standard")}${seg("planner", "checked", "Checked (experimental)")}</div></div>
      <div class="set-row"><div><b>Language</b><div class="hint">What the plan is written in. Place names stay as they're known locally.</div></div>
        <select id="tuneLang">${LANGUAGES.map((l) => opt(l, l || "English", t.language)).join("")}${t.language && !LANGUAGES.includes(t.language) ? opt(t.language, t.language, t.language) : ""}</select></div>
      <div class="set-row"><div><b>Descriptions</b><div class="hint">How much each stop's description says. Brief is quicker to read and to write (faster with local models).</div></div>
        <div class="segs">${seg("detail", "brief", "Brief")}${seg("detail", "normal", "Normal")}${seg("detail", "detailed", "Detailed")}</div></div>
      <div class="set-row"><div><b>Real places per stay</b><div class="hint">How many sights and restaurants from OpenStreetMap the model gets for each stay. Fewer makes a shorter prompt (faster, fits small models); more gives more choice.</div></div>
        <div class="segs">${seg("places", "fewer", "Fewer")}${seg("places", "normal", "Normal")}${seg("places", "more", "More")}</div></div>
      <div class="set-row"><div><b>Fix rounds</b><div class="hint">With "Fix what the checks find" on: how many times stops in the wrong town or closed at the planned time, repeats, missing meals and thin days go back to the model before you see the plan. Each round checks again.</div></div>
        <div class="segs">${seg("fixRounds", "0", "None")}${seg("fixRounds", "1", "1")}${seg("fixRounds", "2", "2")}</div></div>
    </div>
    ${tasteCardHtml(settings?.app || prefs.app, appSeg(settings?.app || prefs.app))}`;
}

/** Search & places: how plans are researched online, and finding places. `all`: every row (for the search). */
function searchHtml(all = false) {
  const t = settings!.tune, seg = tuneSeg(t), opt = tuneOpt, k = settings?.serviceKeys, shared = settings?.portalSearxng;
  return `
    <h3>Search &amp; places</h3>
    <p class="hint set-intro">Used when the planner searches the web itself: for a research model chosen here, for local models, and for Gemini where Google Search isn't included. Otherwise Claude and the other cloud models use their own search. Keys here stay on this computer.</p>
    <div class="set-card">
      <b class="card-title">${icon("search")} Web search</b>
      <div class="set-row"><div><b>Research model</b><div class="hint">Which model looks things up before a plan, with "Research online" on. It gets the towns, dates, must-sees, interests and what you want to see, not your notes, names or start address; the planning model gets what it found. Automatic: the planning model researches (on Gemini's free tier, a Flash Lite model does it for Gemini).</div></div>
        <select id="tuneResearch"></select></div>
      <div class="set-row"><div><b>Search engine</b><div class="hint">Automatic uses Brave or SearXNG when set up, otherwise DuckDuckGo (which often shows a bot check after a few searches), then Wikipedia and Wikivoyage.</div></div>
        <div class="segs">${seg("search", "auto", "Automatic")}${seg("search", "brave", "Brave")}${seg("search", "searxng", "SearXNG")}</div></div>
      ${t.search !== "searxng" || all ? `<div class="kf-list kf-svc">${serviceKeyField("brave", k?.brave)}</div>` : ""}
      ${shared && (t.search !== "brave" || all) ? `<div class="set-row sx-row"><div><b>${icon("container")} SearXNG in ${esc(shared.name)}</b><div class="hint">${esc(shared.name)} has SearXNG set up on this computer. While the planner is open inside it, research searches through that one (<code>${esc(shared.url)}</code>), and ${esc(shared.name)} starts Docker and it whenever they're needed. Opened on its own, the planner uses what's set up in its own settings.</div>
          <div class="set-inline"><button type="button" class="btn" id="sxPortal">${icon("settings")} Open ${esc(shared.name)}'s settings</button></div></div></div>`
      : t.search === "searxng" || all ? `<div class="set-row sx-row"><div><b>${icon("container")} SearXNG on this computer</b><div class="hint">A free search engine that asks Google, Bing, DuckDuckGo and others at once and combines their results, with no account or key. It runs in Docker, only reachable from this computer; with SearXNG chosen here, the planner starts Docker and it whenever they're needed.</div>
          <div id="sxPanel"></div>
          <details class="sx-own"${settings?.searxngUrl && settings.searxngUrl !== SEARXNG_LOCAL ? " open" : ""}><summary>Use your own SearXNG server instead</summary>
            <div class="hint">On a home server, say: turn on its JSON format, then enter its address, e.g. http://192.168.1.20:8080.</div>
            <div class="set-inline"><input id="searxngUrl" type="url" autocomplete="off" placeholder="http://…" value="${esc(settings?.searxngUrl && settings.searxngUrl !== SEARXNG_LOCAL ? settings.searxngUrl : "")}"><button type="button" class="btn" id="searxngSave">Save</button></div></details></div></div>` : ""}
      <div class="set-row"><div><b>Web lookups</b><div class="hint">With "Research online" on: the most searches and page reads per plan. More finds more (opening hours, prices, events) but takes longer.</div></div>
        <select id="tuneLookups">${[5, 10, 20, 30, 45].map((n) => opt(n, `Up to ${n}`, t.lookups)).join("")}</select></div>
      <div class="set-row"><div><b>Opening web pages</b><div class="hint">Which pages the model may read. "Found" ones came up in a search or are linked from a page it read; letting it open pages it knows (an official site it remembers) helps when searches come back thin. Pages on this computer or your home network are never opened.</div></div>
        <select id="tunePages">${opt("found", "Only pages it found", t.pages)}${opt("known", "Found, plus up to 6 it knows", t.pages)}${opt("any", "Any public page", t.pages)}</select></div>
    </div>
    <div class="set-card kf-card">
      <b class="card-title">${icon("pin")} Finding places</b>
      <div class="kf-list kf-svc">${serviceKeyField("geoapify", k?.geoapify)}</div>
    </div>`;
}

/** How local models plan: in one go or step by step, thinking, creativity, how long they stay loaded. */
function localPlanHtml() {
  const t = settings?.tune;
  if (!t) return "";
  const seg = tuneSeg(t), opt = tuneOpt;
  return `<div class="set-card">
      <div class="set-row"><div><b>How they plan</b><div class="hint">In one go: the whole trip in one big request. Step by step: first an outline (which day goes where, with which of your places), then research for exactly those days, then each day on its own with only its places. Experimental: in tests with a 27B model, planning in one go gave better plans; try step by step if one go gets cut off or a smaller model can't manage the whole trip. Re-planning a day and fixes are always one request.</div></div>
        <div class="segs">${seg("localPlan", "whole", "In one go")}${seg("localPlan", "steps", "Step by step (experimental)")}</div></div>
      <div class="set-row"><div><b>Thinking</b><div class="hint">Models that can think first plan more carefully; off answers straight away (much faster, sometimes sloppier). Strata follows the level; a model from Ollama thinks or doesn't. The same choice is beside the message box of the chats.</div></div>
        <div class="segs">${seg("thinking", "off", "Off")}${seg("thinking", "low", "Low")}${seg("thinking", "medium", "Medium")}${seg("thinking", "high", "High")}</div></div>
      <div class="set-row"><div><b>Creativity</b> <span class="hint" id="tuneTempVal">${t.temperature.toFixed(1)}</span><div class="hint">Low sticks to the obvious choices and the format; high varies more (and slips more often). 0.4 suits most models.</div></div>
        <input type="range" id="tuneTemp" min="0" max="1" step="0.1" value="${t.temperature}" class="set-range"></div>
      <div class="set-row"><div><b>Keep the model loaded</b><div class="hint">After a plan, how long Ollama keeps the model in graphics memory, so the next plan or fix starts at once. Longer keeps the memory busy.</div></div>
        <select id="tuneKeep">${opt("5m", "5 minutes", t.keepAlive)}${opt("30m", "30 minutes", t.keepAlive)}${opt("2h", "2 hours", t.keepAlive)}${opt("-1", "Until Ollama stops", t.keepAlive)}</select></div>
    </div>`;
}

/** The tune buttons and lists on the tab that's open (Planning or Local models), saved at once. */
function wireTune(redraw: () => void) {
  $$<HTMLButtonElement>("#setMain [data-tune]").forEach((b) => {
    b.onclick = async () => { const k = b.dataset.tune as keyof Tune, raw = b.dataset.v!; await saveTune({ [k]: k === "fixRounds" ? Number(raw) : raw }); if (k === "thinking") thinkingChanged(raw); redraw(); };
  });
  const on = (id: string, f: (v: string) => Partial<Tune>) => { const el = document.querySelector<HTMLSelectElement>(id); if (el) el.onchange = () => saveTune(f(el.value)); };
  on("#tuneLang", (v) => ({ language: v }));
  on("#tuneLookups", (v) => ({ lookups: Number(v) }));
  on("#tunePages", (v) => ({ pages: v }));
  on("#tuneKeep", (v) => ({ keepAlive: v }));
  const temp = document.querySelector<HTMLInputElement>("#tuneTemp");
  if (temp) {
    temp.oninput = () => { $("#tuneTempVal").textContent = Number(temp.value).toFixed(1); };
    temp.onchange = () => saveTune({ temperature: Number(temp.value) });
  }
  wireTabLinks($("#setMain"));
}

// The ratings arrive a moment after the switch is turned on: the card then shows them.
onTaste(() => { const card = document.querySelector(".taste-card"); if (card && tab === "planning" && !card.querySelector("#tasteProfile")) renderPlanning(); });
function renderPlanning() {
  if (!settings?.tune) { $("#setMain").innerHTML = `<p class="hint">Loading…</p>`; return; }
  $("#setMain").innerHTML = planningHtml();
  wireTune(renderPlanning);
  wireAppChoices(renderPlanning);
  wireTasteCard(renderPlanning, saveApp, (settings?.app || prefs.app).tasteCloud);
}

/** The Gemini and local models of the planning menu, which can research for any planning model. */
function fillResearchModels() {
  const pick = document.querySelector<HTMLSelectElement>("#tuneResearch");
  if (!pick) return;
  const now = settings!.tune.researchModel;
  copyModelMenu(pick, now);
  pick.querySelectorAll("option").forEach((o) => { if (o.value && !/^(api\|gemini\||local\|)/.test(o.value)) o.remove(); });
  pick.querySelectorAll("optgroup").forEach((g) => { if (!g.children.length) g.remove(); });
  pick.options[0].textContent = "Automatic";
  // A chosen model that isn't offered right now (its server isn't running) stays chosen.
  if (now && pick.value !== now) { pick.add(new Option(`${now.split("|").at(-1)} (not available now)`, now)); pick.value = now; }
  delete pick.dataset.html;
  pick.onchange = () => saveTune({ researchModel: pick.value });
}

function renderSearch() {
  if (!settings?.tune) { $("#setMain").innerHTML = `<p class="hint">Loading…</p>`; return; }
  $("#setMain").innerHTML = searchHtml();
  wireTune(renderSearch);
  fillResearchModels();
  wireServiceKeys($("#setMain"), (s) => { settings = s; if (tab === "search" && !find) renderSearch(); });
  document.querySelector<HTMLButtonElement>("#searxngSave")?.addEventListener("click", async () => {
    settings = await api<Settings>("/api/settings", { method: "POST", body: JSON.stringify({ searxngUrl: $<HTMLInputElement>("#searxngUrl").value.trim() }) });
    toast("Saved the SearXNG address"); renderSearch();
  });
  document.querySelector<HTMLButtonElement>("#sxPortal")?.addEventListener("click", () => { dialog().close(); openPortalSettings(); });
  // SearXNG chosen: its steps, and Docker and it started if they're set up but stopped (unless research goes to
  // another SearXNG server).
  const sx = document.querySelector<HTMLElement>("#sxPanel");
  if (sx) mountSearxng(sx, {
    autoStart: !settings?.searxngUrl || settings.searxngUrl === SEARXNG_LOCAL,
    onChange: async () => { settings = await api<Settings>("/api/settings"); if (tab === "search" && !find) renderSearch(); },
  });
}

// ---- API keys ----

const SERVICE_KEYS: { id: ServiceKey; field: "braveKey" | "geoapifyKey" | "googleKey"; name: string; env: string; url: string; note: string }[] = [
  { id: "brave", field: "braveKey", name: "Brave Search API key", env: "BRAVE_API_KEY", url: "https://brave.com/search/api/",
    note: "Reliable web search for local models' research; the free plan covers a good number of searches a month. Used when the search engine is Brave (or Automatic)." },
  { id: "geoapify", field: "geoapifyKey", name: "Geoapify key", env: "GEOAPIFY_API_KEY", url: "https://www.geoapify.com/",
    note: "Finding hundreds of saved places takes a while with the free public services (Nominatim and Photon). A free Geoapify key adds a third, faster one that works alongside them (3,000 lookups a day). Without it nothing changes." },
  { id: "google", field: "googleKey", name: "Google API key", env: "GOOGLE_API_KEY", url: "https://console.cloud.google.com/apis/credentials",
    note: `To get a free key: open the <a href="https://console.cloud.google.com/apis/library/drive.googleapis.com" target="_blank" rel="noopener">Google Drive API page${ext()}</a>, choose or create a project and press <b>Enable</b>; then under <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noopener">Credentials${ext()}</a> choose <b>Create credentials → API key</b>.` },
];
/** A Brave, Geoapify or Google key field; `brief`: without the long explanation (the quick-start guide has its own). */
export const serviceKeyField = (k: ServiceKey, status?: KeyStatus, brief = false) => {
  const f = SERVICE_KEYS.find((x) => x.id === k)!;
  return keyFieldHtml({ id: f.id, name: f.name, status, env: f.env, url: f.url, note: brief ? "" : f.note });
};
/** Saves (or with "" removes) a Brave, Geoapify or Google key; what's set now comes back. */
export async function saveServiceKey(k: ServiceKey, key: string) {
  const f = SERVICE_KEYS.find((x) => x.id === k)!;
  const s = await api<Settings>("/api/settings", { method: "POST", body: JSON.stringify({ [f.field]: key }) });
  toast(key ? `Saved the ${f.name}` : `Removed the ${f.name}`);
  return s;
}

/** AI models: everything that can write a plan, a row each; a row opens that provider's own page. */
const PROVIDER_ROWS: { id: Provider; name: string; what: string }[] = [
  { id: "claude", name: "Claude Code", what: "Claude through Claude Code, on your Claude plan. No key needed." },
  { id: "gemini", name: "Google Gemini", what: "Gemini models with Google Search. A free key, with daily limits, or pay per use." },
  { id: "anthropic", name: "Anthropic", what: "Claude models with your own key, pay per use." },
  { id: "openai", name: "OpenAI", what: "GPT models with your own key, pay per use." },
  { id: "openrouter", name: "OpenRouter", what: "Many labs' models with one key, pay per use." },
];
let aiModels: ModelsResponse | null = null;

function aiHtml() {
  const m = aiModels;
  const state = (id: Provider): [string, string] => {
    if (!m) return ["", "Checking…"];
    if (id === "claude") return m.claude ? ["ok", "Ready"] : ["off", "Not found"];
    const k = m.keys[id];
    if (m.errors?.[id]) return ["warn", "Problem with the key"];
    return k?.set ? ["ok", `Key ${k.hint}`] : ["off", "Not set up"];
  };
  return `
    <h3>AI models</h3>
    <p class="hint set-intro">What writes your plans. Pick one in the Model menu under Planning; open a row here to set it up. Models running on your own graphics card are under <button type="button" class="link-btn" data-to-tab="models">Local models</button>.</p>
    <div class="set-card ai-list">${PROVIDER_ROWS.map((p) => { const [dot, text] = state(p.id); return `<button type="button" class="set-row ai-row" data-provider="${p.id}">
      <span><b>${p.name}</b><span class="hint">${p.what}</span></span><span class="ai-state"><span class="dot ${dot}"></span> ${esc(text)}</span><span class="ai-go">${icon("chevronDown")}</span></button>`; }).join("")}</div>`;
}

/** One provider's page, with the way back to the list. */
function renderProvider(id: Provider) {
  const main = $("#setMain"), row = PROVIDER_ROWS.find((p) => p.id === id)!;
  const changed = (keys: ModelsResponse["keys"]) => { if (aiModels) aiModels = { ...aiModels, keys, errors: {} }; keysChanged = true; refreshModels(); };
  // Breadcrumbs: where this page is, and the way back.
  main.innerHTML = `<h3 class="crumbs"><button type="button" class="ai-back">AI models</button><span class="crumb-sep" aria-hidden="true">›</span><span aria-current="page">${row.name}</span></h3>
    <div id="aiPage"></div>`;
  main.querySelector<HTMLButtonElement>(".ai-back")!.onclick = () => { aiOpen = ""; renderAi(); };
  const page = $("#aiPage");
  if (id === "claude") {
    page.innerHTML = `<div class="set-card"><div class="set-row"><div><b>${aiModels?.claude ? "Claude Code is on this computer" : "Claude Code wasn't found"}</b>
      <div class="hint">${aiModels?.claude ? "Pick a Claude model in the Model menu. Plans count toward your Claude plan, with no API charges." : "Install it, sign in once by running <code>claude</code> in a terminal, then come back here."}</div></div>
      ${aiModels?.claude ? "" : `<a class="btn solid" href="https://docs.claude.com/en/docs/claude-code/setup" target="_blank" rel="noopener">How to install${ext()}</a>`}</div></div>`;
  } else if (id === "gemini") {
    mountGemini(page, aiModels?.keys.gemini, changed);
  } else {
    page.innerHTML = `<p class="hint set-intro">You pay ${row.name} per use (a long trip with research on a top model can cost a euro or two; smaller models much less; the cost is shown after each plan where known). ${esc(aiModels?.errors?.[id] || "")}</p>
      <div class="set-card kf-card"><div id="aiKeys" class="kf-list"></div></div>
      <p class="hint">The key stays on this computer: only ever sent to ${row.name}, and never in saves or exports.</p>`;
    renderKeyRows($("#aiKeys"), changed, aiModels?.keys, [id as CloudProvider]);
  }
}

async function renderAi() {
  if (!mainOf("ai")) return;
  if (aiOpen && aiModels) return renderProvider(aiOpen);
  $("#setMain").innerHTML = aiHtml();
  wireAiList();
  aiModels = await api<ModelsResponse>("/api/models").catch(() => null);
  // The server couldn't be asked about models: the keys at least.
  if (!aiModels) { const keys = await loadKeys(); if (keys) aiModels = { claude: false, local: [], cloud: [], keys, errors: {}, ollama: { installed: false, running: false } }; }
  if (!mainOf("ai") || !aiModels) return;
  if (aiOpen) return renderProvider(aiOpen);
  $("#setMain").innerHTML = aiHtml();
  wireAiList();
}

function wireAiList() {
  const main = $("#setMain");
  wireTabLinks(main);
  main.querySelectorAll<HTMLButtonElement>(".ai-row").forEach((b) => { b.onclick = () => { aiOpen = b.dataset.provider as Provider; renderAi(); main.scrollTop = 0; }; });
}

/** Wires the Brave, Geoapify and Google key fields inside `root` (each in a .kf-svc box); after() gets the settings
 *  once one is saved or removed. */
export function wireServiceKeys(root: ParentNode, after: (s: Settings) => void) {
  const names = Object.fromEntries(SERVICE_KEYS.map((k) => [k.id, k.name.replace(/ (API )?key$/, "")]));
  for (const box of $$(".kf-svc", root)) wireKeyFields(box, async (id, key) => after(await saveServiceKey(id as ServiceKey, key)), names);
}

declare const __APP_VERSION__: string;
const time = (ms: number) => new Date(ms).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });

function renderUpdates() {
  const main = document.querySelector<HTMLElement>("#setMain");
  if (!main || tab !== "updates" || find) return;
  const u = updates, info = u?.info, s = settings;
  const waiting = !!u && u.waitUntil > Date.now();
  const status = !u ? `<span class="dot"></span> Loading…`
    : !u.available ? `<span class="dot off"></span> Only the installed app looks for updates (this copy runs from the source).`
    : checking ? `<span class="dot"></span> Asking GitHub…`
    : u.error ? `<span class="dot warn"></span> Couldn't check: ${esc(u.error)}`
    : info?.newer ? `<span class="dot ok"></span> Trip Planner <b>${esc(info.latest)}</b> is available`
    : info ? `<span class="dot ok"></span> Up to date`
    : `<span class="dot"></span> Not checked yet`;
  const auto = info?.newer && !!info.mode && info.mode !== "manual";
  main.innerHTML = `
    <h3>Updates</h3>
    ${updatedFrom === null ? "" : `<div class="log-hero"><span class="log-hero-icon">${icon("sparkles")}</span><div><b>Updated to ${esc(__APP_VERSION__)}</b>
      <div class="hint">${updatedFrom ? `You had ${esc(updatedFrom)}. ` : ""}What's new is marked below.</div></div></div>`}
    <div class="set-card">
      <div class="set-row"><div><b>Version</b><div class="hint">You have Trip Planner ${esc(s?.version || info?.current || "")}.</div></div>
        <a class="btn" href="https://github.com/notetuwu/trip-planner/releases" target="_blank" rel="noopener">All releases${ext()}</a></div>
      <div class="set-row"><div><b class="status">${status}</b>
          <div class="hint">${info?.checkedAt ? `Last checked ${time(info.checkedAt)}.` : ""}${waiting ? ` The next check can be after ${time(u!.waitUntil)}.` : ""}</div></div>
        <div class="m-act">
          ${info?.newer ? `<button type="button" class="btn solid" id="updInstall">${icon("download")} ${auto ? "Update now" : "Download"}</button>` : ""}
          ${u?.available ? `<button type="button" class="btn" id="updCheck" ${checking || waiting ? "disabled" : ""}>${icon("refresh")} Check now</button>` : ""}
        </div></div>
      ${u?.available ? `<div class="set-row"><div><label class="inline-check"><input type="checkbox" id="updAuto" ${u.auto ? "checked" : ""}> <b>Check automatically</b></label>
        <div class="hint">Every hour while the app runs (and when it starts), a bar at the top offers a new version. It backs off when GitHub says to wait, so your home connection never gets blocked.</div></div></div>` : ""}
    </div>
    <p class="hint">Update now downloads the new version (checked against GitHub's checksum), installs it and restarts; your data stays where it is. Where the app can't change itself (on a Mac, when it wasn't moved out of Downloads, or a folder it may not write to), it opens the download page instead.</p>`;
  setRollback(!u?.available ? null : u.mode !== "manual" ? "install" : "download");
  // The same element each time, so what's unfolded in it stays so when the status above redraws.
  main.append(updateLog());
  document.querySelector<HTMLButtonElement>("#updCheck")?.addEventListener("click", async () => {
    checking = true; renderUpdates();
    updates = await api<UpdateState>("/api/update/check", { method: "POST" }).catch((e) => ({ ...updates!, error: (e as Error).message }));
    checking = false; renderUpdates();
  });
  document.querySelector<HTMLButtonElement>("#updInstall")?.addEventListener("click", () => {
    if (!info) return;
    if (auto) { dialog().close(); install(info); } else window.open(info.notesUrl, "_blank", "noopener");
  });
  document.querySelector<HTMLInputElement>("#updAuto")?.addEventListener("change", async (e) => {
    const on = (e.target as HTMLInputElement).checked;
    settings = await api<Settings>("/api/settings", { method: "POST", body: JSON.stringify({ checkUpdates: on }) });
    if (updates) updates.auto = on;
    toast(on ? "It looks for updates by itself" : "Only Check now looks for updates");
  });
}

/** Installing Ollama: on Windows the planner runs ollama.com's command and shows what it prints; elsewhere the command
 *  is shown to run in a terminal (it asks for the administrator password there). */
function installRow(i: OllamaInstall) {
  if (!i.canRun) return `<div class="set-row"><div><b>Install from a terminal</b><div class="hint">Ollama's installer asks for your password, so run it in Terminal:</div>
      <code class="set-path">${esc(i.command)}</code></div>
      <button type="button" class="btn" id="setCopyCmd">${icon("copy")} Copy</button></div>`;
  if (i.phase === "running") return `<div class="set-row"><div class="pull"><div class="bar indeterminate"><i></i></div>
      <div class="hint">Installing Ollama… ${esc(i.log.at(-1) || "downloading the installer")}</div></div></div>`;
  if (i.phase === "error") return `<div class="set-row"><div class="pull err">${icon("warn")} ${esc(i.error)}${i.log.length ? `<div class="hint">${esc(i.log.slice(-3).join(" · "))}</div>` : ""}</div>
      <a class="btn" href="https://ollama.com/download" target="_blank" rel="noopener">Download instead${ext()}</a></div>`;
  return `<div class="set-row"><div class="hint">Runs Ollama's own install command (<code>${esc(i.command)}</code>), which downloads and installs it from ollama.com.</div></div>`;
}

async function installOllama() {
  if (!setup || !await askConfirm({ title: "Install Ollama now?", text: `This runs the command from ollama.com:\n${setup.command}\n\nIt downloads Ollama (a large download) and installs it for your user.`, ok: "Install" })) return;
  try { setup = await api<OllamaInstall>("/api/ollama/install", { method: "POST" }); }
  catch (e) { toast((e as Error).message); return; }
  renderModels();
  clearInterval(setupPoll);
  setupPoll = window.setInterval(async () => {
    const now = await api<OllamaInstall>("/api/ollama/install").catch(() => null);
    if (!now) return;
    setup = now;
    if (now.phase === "running") { if (dialog().open) renderModels(); return; }
    clearInterval(setupPoll);
    if (now.phase === "done") { toast("Ollama is installed"); setup = null; await loadOllama(); refreshModels(); }
    else renderModels();
  }, 1500);
}

/** Strata, under Ollama's cards: its state, installing it, the models it has (one runs at a time), Qwen4's builds and
 *  any other model by its name. */
function strataHtml() {
  const st = strata;
  if (!st) return "";
  const job = st.job, working = job?.phase === "running";
  const isJob = (family: string, model: string) => !!job && job.model.toLowerCase() === model.toLowerCase() && (!family || !job.family || job.family === family);
  // A download can be paused: the bar stands still where it was, with Resume beside it (the pieces already here are kept).
  const paused = job?.phase === "paused";
  const act = (family: string, model: string, have: boolean) => (working || paused) && isJob(family, model)
    ? `<div class="pull strata-pull${paused ? " paused" : ""}" ${paused ? "" : `data-strata-job="${esc(`${job!.family}/${job!.model}`)}"`}>
        <div class="pull-head"><span class="pull-status" title="${esc(strataProgress(job!).title)}"><span class="dl-arrow">${icon(paused ? "pause" : "download")}</span><span data-sj="status">${paused ? "Paused" : esc(strataProgress(job!).status)}</span></span><b data-sj="pct">${strataProgress(job!).pct}</b></div>
        <div class="bar${strataProgress(job!).bar != null || paused ? "" : " indeterminate"}"><i style="width:${Math.max(strataProgress(job!).bar ?? (paused ? 1 : 35), 1)}%"></i></div>
        <div class="pull-foot"><span data-sj="foot">${esc(strataProgress(job!).foot)}</span><span class="pull-acts">${paused
          ? `<button type="button" class="icon-btn" data-strata-run="${esc(`${job!.family}/${job!.model}`)}" title="Resume: go on with the download from where it stopped" aria-label="Resume">${icon("play")}</button>`
          : `<button type="button" class="icon-btn" data-strata-pause title="Pause: stop downloading for now. What's here is kept, and resuming goes on from there (at most about half a gigabyte is fetched again)" aria-label="Pause">${icon("pause")}</button>`}
          <button type="button" class="icon-btn" data-strata-stop title="Cancel: give the download up. The pieces already here stay on the disk, so getting the model again goes on from them" aria-label="Cancel">${icon("x")}</button></span></div></div>`
    : `<button type="button" class="btn" data-strata-run="${esc(`${family}/${model}`)}" ${working || !st.managed ? "disabled" : ""} title="${have ? "Start this model. Strata runs one at a time: the one running now stops." : "Download this model, then start it"}">${icon(have ? "play" : "download")} ${have ? "Run" : "Get and run"}</button>`;
  // The one running: the model last started from here, or the one whose name the server gives.
  const named = (id: string) => st.serving.some((n) => n.toLowerCase() === id.toLowerCase());
  const isOn = (m: { id: string; family: string; model: string }) => st.running && (named(m.id) || (!st.models.some((x) => named(x.id)) && st.last.toLowerCase() === `${m.family}/${m.model}`.toLowerCase()));
  /** The installed model that is running now (for restarting it with another context). */
  const running = st.models.find(isOn);
  const stopBtn = `<button type="button" class="icon-btn" data-strata-stop title="Stop it (frees the graphics memory)" ${st.managed ? "" : "disabled"}>${icon("stop")}</button>`;
  const status = st.running ? `<span class="dot ok"></span> Strata is running ${esc(st.serving[0] || "a model")}`
    : working ? `<span class="dot warn"></span> Strata is starting ${esc(job!.model)}`
    : paused ? `<span class="dot warn"></span> The download of ${esc(job!.model)} is paused`
    : st.installed ? `<span class="dot warn"></span> Strata is installed, with no model running`
    : `<span class="dot off"></span> Strata isn't installed`;
  const i = st.install;
  const installRows = st.installed ? "" : !i.canRun ? `<div class="set-row"><div><b>Install from a terminal</b><div class="hint">Run Strata's installer in Terminal, then come back:</div>
        <code class="set-path">${esc(i.command)}</code></div><button type="button" class="btn" id="strataCopyCmd">${icon("copy")} Copy</button></div>`
    : i.phase === "running" ? `<div class="set-row"><div class="pull"><div class="bar indeterminate"><i></i></div><div class="hint">Installing Strata… ${esc(i.log.at(-1) || "downloading it")}</div></div></div>`
    : i.phase === "error" ? `<div class="set-row"><div class="pull err">${icon("warn")} ${esc(i.error)}</div><a class="btn" href="https://github.com/Niko1221/Strata/releases/latest" target="_blank" rel="noopener">Strata's releases${ext()}</a></div>`
    : `<div class="set-row"><div class="hint">Runs Strata's own install command (<code>${esc(i.command)}</code>). It installs into your own user folder, without administrator rights.</div></div>`;
  const mine = st.models.map((m) => `
    <div class="model-row">
      <div class="m-name"><code>${esc(m.id)}</code>${isOn(m) ? ` <span class="fit ok">running</span>` : ""}${m.problem ? `<div class="hint">${icon("warn")} ${esc(m.problem)}</div>` : ""}</div>
      <div class="m-act">${isOn(m) ? stopBtn : act(m.family, m.model, true)}</div>
    </div>`).join("")
    + (st.running && !st.models.some(isOn) ? `<div class="model-row"><div class="m-name"><code>${esc(st.serving[0] || "A model")}</code> <span class="fit ok">running</span><div class="hint">Started outside these settings</div></div><div class="m-act">${stopBtn}</div></div>` : "");
  // The browser: Strata's catalog, a family at a time (open one to see its sizes), narrowed by what's typed.
  const words = strataFilter.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (m: StrataModel) => words.every((w) => `${m.familyTitle} ${m.family} ${m.model} ${m.about}`.toLowerCase().includes(w));
  // Strata's own "fits" only means the model runs here, with whatever the graphics card can't hold kept in RAM
  // (slower). So the badge goes by the card the model was made for, which its description names, against this
  // computer's; without one it says only that the model runs.
  const fitBadge = (m: StrataModel) => {
    if (m.fit === "disk") return `<span class="fit bad">Not enough disk space</span>`;
    const card = strataCard(m.about), mine = st.gpu?.memGb || 0;
    if (card && mine && card.min > mine) return `<span class="fit warn" title="Your graphics card has ${mine} GB. The model still runs, with the rest kept in RAM, which is slower.">Made for ${card.min} GB cards: slower on yours</span>`;
    if (m.fit === "tight") return `<span class="fit warn">Tight</span>`;
    if (m.fit === "slower") return `<span class="fit warn">May run slower</span>`;
    if (m.fit !== "fits") return m.fitWords ? `<span class="fit warn">${esc(m.fitWords)}</span>` : "";
    if (card && mine) return `<span class="fit ok">${card.max >= mine ? "Made for your GPU" : "Fits your GPU"}</span>`;
    return `<span class="cap" title="Strata says it runs on this computer. It doesn't say for which graphics card it was made: part of it may be kept in RAM, which is slower.">Runs on this PC</span>`;
  };
  // First the family being got now, then those with a model installed, then Qwen4 (the newest), then Strata's order.
  const rank = (list: StrataModel[]) => ((working || paused) && job!.family === list[0].family ? 0 : list.some((m) => m.installed) ? 1 : list[0].family.startsWith("qwen4") ? 2 : 3);
  const families = [...new Set(st.catalog.map((m) => m.family))].map((f) => st.catalog.filter((m) => m.family === f)).filter((list) => list.some(matches)).sort((a, b) => rank(a) - rank(b));
  const browser = families.map((list) => {
    const f = list[0], shown = list.filter(matches), open = strataOpen.has(f.family) || words.length > 0 || ((working || paused) && job!.family === f.family), sizes = list.map((m) => m.sizeGb).filter(Boolean);
    return `<div class="lib-model${open ? " open" : ""}">
      <button type="button" class="lib-head" data-strata-family="${esc(f.family)}">
        <div class="m-name"><code>${esc(f.familyTitle)}</code>${list.some((m) => m.installed) ? ` <span class="fit ok">installed</span>` : ""}
          <div class="hint">${list.length} size${list.length === 1 ? "" : "s"}${sizes.length ? ` · ${Math.min(...sizes).toFixed(0)}${sizes.length > 1 ? ` to ${Math.max(...sizes).toFixed(0)}` : ""} GB download` : ""}</div></div>
        <span class="chev">${open ? "−" : "+"}</span>
      </button>
      ${open ? `<div class="lib-tags">${shown.map((m) => `
        <div class="tag-row"><div><code>${esc(m.model)}</code> ${m.recommended ? `<span class="pick-badge">Strata's pick for this PC</span> ` : ""}${fitBadge(m)}${m.experimental ? ` <span class="cap">experimental</span>` : ""}
            <div class="hint">${esc(m.about)}</div><div class="hint">${m.sizeGb ? `${m.sizeGb.toFixed(1)} GB to download` : ""}</div></div>
          <div class="m-act">${m.installed && !((working || paused) && isJob(m.family, m.model)) ? `<span class="ok-text">${icon("check")} Installed</span>` : act(m.family, m.model, false)}</div></div>`).join("")}</div>` : ""}
    </div>`;
  }).join("");
  const builds = `<div class="lib-search strata-find"><span class="lib-search-icon">${icon("search")}</span>
      <input id="strataFilter" type="search" placeholder="Find a model Strata runs: qwen4, coder, 4-bit…" value="${esc(strataFilter)}"></div>
    ${browser || `<p class="hint">Nothing in Strata's list matches.</p>`}`;
  const plan = strataPlan === "loading" ? `<p class="hint">Asking Strata…</p>` : strataPlan ? `
    <div class="model-row"><div class="m-name"><code>${esc(strataPlan.title)}</code>
        <div class="hint">${esc([strataPlan.sizeGb ? `${strataPlan.sizeGb.toFixed(1)} GB` : "", strataPlan.download].filter(Boolean).join(" · "))}</div>
        ${strataPlan.warnings.map((w) => `<div class="hint">${icon("warn")} ${esc(w)}</div>`).join("")}</div>
      <div class="m-act">${act(strataPlan.family, strataPlan.model, false)}</div></div>` : "";
  return `<div class="set-card">
      <div class="set-row"><div><b class="status">${status}${st.installed && /^\d+(\.\d+)+$/.test(st.version) ? ` <span class="hint">· version ${esc(st.version)}</span>` : ""}</b>
        <div class="hint">${st.installed ? "It runs one model at a time, which stays in graphics memory until you stop it. A running model is in the Model menu, under Strata." : "Another program that runs AI models on your own computer. It runs Qwen4. Install it, then get a model here."}</div></div>
        ${!st.installed && i.canRun && i.phase !== "running" ? `<button type="button" class="btn solid" id="strataInstall">${icon("download")} Install Strata</button>` : ""}</div>
      ${installRows}
      ${st.installed ? `<div class="set-row"><div><label class="inline-check"><input type="checkbox" id="autoStrata" ${settings?.autoStart.strata ? "checked" : ""}> <b>Start its last model with the planner</b></label>
        <div class="hint">${settings?.strataModel ? `When the planner starts and Strata runs nothing, it starts ${esc(settings.strataModel.split("/")[1])}. ` : "Once you've run a model here, the planner starts it again when it starts. "}Off: a model only runs when you press Run.</div></div></div>
      <div class="set-row"><div><b>Context size</b><div class="hint">How much the model can read and write at once: the trip, your wishes, what it looked up and its answer together. Bigger takes more memory, and a long plan is slower to read in. Used when a model is next started.</div></div>
        <div class="segs">${[32768, 65536, 131072, 262144].map((n) => `<button type="button" class="seg${(settings?.strataCtx || 131072) === n ? " on" : ""}" data-strata-ctx="${n}">${n / 1024}k</button>`).join("")}</div></div>
      ${st.running && st.managed && st.context > 0 && st.context !== st.wanted && !working && running ? `<div class="set-row"><div class="hint">The running model still has a context of ${st.context / 1024}k; the setting is ${st.wanted / 1024}k.</div>
        <button type="button" class="btn" data-strata-run="${esc(`${running.family}/${running.model}`)}" title="Stops the model and starts it again with the context that's set (about 20 seconds)">${icon("refresh")} Restart it with ${st.wanted / 1024}k</button></div>` : ""}` : ""}
      ${job?.phase === "error" && job.error !== "Cancelled" ? `<div class="set-row"><div class="pull err">${icon("warn")} ${esc(job.model)} didn't start: ${esc(job.error)}</div></div>` : ""}
      ${strataNote ? `<div class="set-row"><div class="pull err">${icon("warn")} ${esc(strataNote)}</div></div>` : ""}
      ${st.installed ? mine : ""}
    </div>
    ${st.installed ? `<div class="set-card">
      <b class="card-title">Models</b>
      <p class="hint">${st.catalogWhole ? "Everything Strata offers, judged by Strata for this computer. Open a family to see its sizes. The size is everything still to download for the model, not only its main file: Qwen4, for one, is two files of about 22 GB." : "Strata's full list couldn't be read, so only Qwen4's builds are here. Any other model can be got by its name below."}</p>
      ${builds}
      ${st.catalogWhole ? "" : `<div class="pull-other"><input id="strataQuery" placeholder="Another model Strata runs, by its size (q2_0), with its family first if several have it (qwen q2_0)" value="${esc(strataQuery)}"><button type="button" class="btn" id="strataCheck">${icon("search")} Check</button></div>
      ${plan}`}
    </div>` : ""}`;
}

/** The graphics card a Strata model's description says it is made for, in GB: "for a 12 to 16 GB graphics card",
 *  "for a card of 32 GB or more", "on 20+ GiB cards", "an NVIDIA card with 16 GB or more". max is Infinity for
 *  "or more". null when the description names none. */
export function strataCard(about: string): { min: number; max: number } | null {
  const noun = "(?:graphics cards?|cards?|GPUs?)", gb = "\\s*Gi?B";
  const m = about.match(new RegExp(`(\\d+)(\\+)?(?:\\s*(?:to|-|–)\\s*(\\d+))?${gb}\\s+${noun}(\\s+or more)?`, "i"))
    || about.match(new RegExp(`${noun} (?:of|with) (\\d+)()()${gb}(\\s+or more)?`, "i"));
  // ("16% slower than Q2_0 on 12 GB cards" compares; it doesn't say what the model is made for.)
  if (!m || /\bthan\b[^;.]*$/i.test(about.slice(0, m.index))) return null;
  const min = Number(m[1]);
  return { min, max: m[2] || m[4] ? Infinity : Number(m[3]) || min };
}

function wireStrata() {
  document.querySelector<HTMLButtonElement>("#strataInstall")?.addEventListener("click", async () => {
    if (!strata || !await askConfirm({ title: "Install Strata now?", text: `This runs the command from Strata's page:\n${strata.install.command}\n\nIt downloads Strata and installs it for your user. Models are separate, large downloads.`, ok: "Install" })) return;
    strataDo("/api/strata/install");
  });
  document.querySelector<HTMLButtonElement>("#strataCopyCmd")?.addEventListener("click", () => navigator.clipboard.writeText(strata?.install.command || "").then(() => toast("Copied the command")));
  $$<HTMLButtonElement>("#setMain [data-strata-run]").forEach((b) => { b.onclick = () => { const [family, model] = b.dataset.strataRun!.split("/"); strataPlan = null; strataDo("/api/strata/run", { family, model }); }; });
  $$<HTMLButtonElement>("#setMain [data-strata-stop]").forEach((b) => { b.onclick = () => strataDo("/api/strata/stop"); });
  $$<HTMLButtonElement>("#setMain [data-strata-pause]").forEach((b) => { b.onclick = () => strataDo("/api/strata/pause"); });
  const auto = (id: string, which: "ollama" | "strata") => {
    const box = document.querySelector<HTMLInputElement>(id);
    if (box) box.onchange = async () => { settings = await api<Settings>("/api/settings", { method: "POST", body: JSON.stringify({ autoStart: { [which]: box.checked } }) }); toast("Saved"); };
  };
  auto("#autoOllama", "ollama");
  auto("#autoStrata", "strata");
  $$<HTMLButtonElement>("#setMain [data-strata-ctx]").forEach((b) => { b.onclick = async () => { settings = await api<Settings>("/api/settings", { method: "POST", body: JSON.stringify({ strataCtx: Number(b.dataset.strataCtx) }) }); toast("Saved: used when a model is next started"); await loadStrata(); }; });
  $$<HTMLButtonElement>("#setMain [data-strata-family]").forEach((b) => { b.onclick = () => { const f = b.dataset.strataFamily!; if (strataOpen.has(f)) strataOpen.delete(f); else strataOpen.add(f); renderModels(); }; });
  const filter = document.querySelector<HTMLInputElement>("#strataFilter");
  if (filter) {
    let typing: number | undefined;
    filter.oninput = () => { clearTimeout(typing); typing = window.setTimeout(() => { strataFilter = filter.value.trim(); renderModels(); }, 250); };
  }
  const q = document.querySelector<HTMLInputElement>("#strataQuery");
  if (!q) return;
  const check = async () => {
    const words = q.value.trim().split(/\s+/).filter(Boolean);
    if (!words.length) return;
    strataQuery = q.value.trim(); strataNote = ""; strataPlan = "loading"; renderModels();
    try { strataPlan = await api<StrataPlan>("/api/strata/plan", { method: "POST", body: JSON.stringify(words.length > 1 ? { family: words[0], model: words[1] } : { model: words[0] }) }); }
    catch (e) { strataPlan = null; strataNote = (e as Error).message; }
    renderModels();
  };
  q.oninput = () => { strataQuery = q.value; };
  q.onkeydown = (e) => { if (e.key === "Enter") check(); };
  $("#strataCheck").onclick = check;
}

function renderModels() {
  const main = document.querySelector<HTMLElement>("#setMain");
  if (!main || tab !== "models" || find) return;
  const o = ollama, gpu = o?.gpu || null;
  const installed = new Set((o?.models || []).map((m) => m.name));
  const base = (name: string) => name.split(":")[0];
  const pullOf = (name: string) => o?.pulls.find((p) => p.name === name);
  const status = !o ? `<span class="dot"></span> Checking…`
    : o.running ? `<span class="dot ok"></span> Ollama is running${o.version ? ` <span class="hint">· version ${esc(o.version)}</span>` : ""}`
    : o.installed ? `<span class="dot warn"></span> Ollama is installed but not running`
    : `<span class="dot off"></span> Ollama isn't installed`;
  // How well a download fits the graphics card, with room for the context: comfortably, just (slower with long trips), or not.
  const usable = gpu ? (gpu.unified ? gpu.memGb * 0.65 : gpu.memGb) : 0;
  const fitGb = (gbs: number) => !gpu ? "" : gbs + Math.max(2.5, gbs * 0.15) <= usable ? `<span class="fit ok">Fits your GPU</span>`
    : gbs <= usable ? `<span class="fit warn">Tight</span>` : `<span class="fit bad">Too big for your GPU</span>`;
  const progress = (p: Pull) => {
    const pct = p.total ? Math.round((p.completed / p.total) * 100) : 0;
    const secs = (Date.now() - p.started) / 1000, rate = secs > 2 && p.completed ? p.completed / secs : 0;
    return p.error ? `<div class="pull err">${icon("warn")} ${esc(p.error)}</div>`
      : p.done ? `<div class="pull ok"><span class="pop">${icon("check")}</span> Installed</div>`
      // Status and percentage, the bar, then size and speed with Cancel: each on its own line, so nothing wraps.
      : `<div class="pull">
          <div class="pull-head"><span class="pull-status"><span class="dl-arrow">${icon("download")}</span>${esc(p.status)}</span>${p.total ? `<b>${pct}%</b>` : ""}</div>
          <div class="bar${p.total ? "" : " indeterminate"}"><i style="width:${p.total ? Math.max(pct, 1) : 35}%"></i></div>
          <div class="pull-foot"><span>${p.total ? `${gb(p.completed)} of ${gb(p.total)}` : ""}${rate ? ` · ${(rate / 1024 ** 2).toFixed(0)} MB/s` : ""}</span>
            <button type="button" class="link-btn" data-cancel="${esc(p.name)}">Cancel</button></div></div>`;
  };
  const action = (name: string) => {
    const p = pullOf(name);
    if (p && !p.done) return progress(p);
    if (installed.has(name)) return `<span class="ok-text">${icon("check")} Installed</span>`;
    // Cancelled or failed: say so, next to the button to start it again.
    const cancelled = p?.error === "Cancelled";
    const note = p?.error ? `<span class="pull-note${cancelled ? "" : " err"}" title="${esc(p.error)}">${cancelled ? "Download cancelled" : `${icon("warn")} ${esc(p.error)}`}</span>` : "";
    // The same model under another tag ("qwen3.8:latest" for "qwen3.8:27b") is probably what they have already.
    const like = !note && (o?.models || []).find((m) => base(m.name) === base(name));
    return `${note}${like ? `<span class="hint have">You have ${esc(like.name)}</span>` : ""}<button type="button" class="btn" data-pull="${esc(name)}" ${o?.running ? "" : "disabled"}>${icon(p?.error && !cancelled ? "refresh" : "download")} ${p?.error && !cancelled ? "Try again" : "Install"}</button>`;
  };
  const capBadges = (caps: string[]) => caps.filter((c) => ["tools", "thinking", "vision"].includes(c)).map((c) => `<span class="cap">${esc(c)}</span>`).join("");

  // Recommended: from the library for this graphics card; the built-in list if ollama.com can't be read.
  const recRows = recs?.length ? recs.map((r, k) => `
      <div class="model-row${k === 0 ? " pick" : ""}">
        <div class="m-name"><code>${esc(r.tag)}</code>${k === 0 ? ` <span class="pick-badge">best for your GPU</span>` : ""} ${fitGb(r.sizeGb)} ${capBadges(r.caps)}
          <div class="hint">${esc(r.description)}</div>
          <div class="hint">${r.sizeGb} GB download${r.context ? ` · ${esc(r.context)} context` : ""} · ${count(r.downloads)} downloads</div></div>
        <div class="m-act">${action(r.tag)}</div>
      </div>`).join("")
    : MODELS.map((m) => {
      const pick = suggestion(gpu);
      return `<div class="model-row${pick?.tag === m.tag ? " pick" : ""}">
        <div class="m-name"><code>${m.tag}</code>${pick?.tag === m.tag ? ` <span class="pick-badge">best for your GPU</span>` : ""} ${fitGb(m.size)}
          <div class="hint">${esc(m.note)} · ${m.size.toFixed(1)} GB download</div></div>
        <div class="m-act">${action(m.tag)}</div></div>`;
    }).join("");

  // The library search.
  const capSeg = (c: string, label: string) => `<button type="button" class="seg${cap === c ? " on" : ""}" data-cap="${c}">${label}</button>`;
  const local = (results || []).filter((m) => !m.cloudOnly);
  const tagRows = (m: LibModel) => {
    const t = tagsOf.get(m.name);
    if (t === "loading" || !t) return `<p class="hint">Loading sizes…</p>`;
    if (t === "error") return `<p class="hint">Couldn't load the sizes. <a href="https://ollama.com/library/${esc(m.name)}/tags" target="_blank" rel="noopener">See them on ollama.com${ext()}</a></p>`;
    const shown = allVariants ? t : t.filter((x) => !/:latest$/.test(x.name) && !x.name.split(":")[1].includes("-"));
    return (shown.length ? shown : t).map((x) => `
      <div class="tag-row"><div><code>${esc(x.name)}</code> ${fitGb(x.sizeGb)}<div class="hint">${x.sizeGb} GB${x.context ? ` · ${esc(x.context)} context` : ""}${x.inputs ? ` · ${esc(x.inputs)}` : ""}</div></div>
        <div class="m-act">${action(x.name)}</div></div>`).join("");
  };
  const resultRows = local.map((m) => `
    <div class="lib-model${opened.has(m.name) ? " open" : ""}">
      <button type="button" class="lib-head" data-open="${esc(m.name)}">
        <div class="m-name"><code>${esc(m.name)}</code> ${capBadges(m.caps)}
          <div class="hint">${esc(m.description)}</div>
          <div class="hint">${[m.sizes.map(esc).join(", "), m.context ? `${esc(m.context)} context` : "", m.downloads ? `${count(m.downloads)} downloads` : "", m.updated ? `updated ${esc(m.updated)}` : ""].filter(Boolean).join(" · ")}</div></div>
        <span class="chev">${opened.has(m.name) ? "−" : "+"}</span>
      </button>
      ${opened.has(m.name) ? `<div class="lib-tags">${tagRows(m)}</div>` : ""}
    </div>`).join("");

  const others = (o?.pulls || []).filter((p) => (!p.done || p.error) && !recs?.some((r) => r.tag === p.name) && !MODELS.some((m) => m.tag === p.name)
    && !local.some((m) => opened.has(m.name) && p.name.startsWith(`${m.name}:`)));
  const mine = (o?.models || []).map((m) => `
    <div class="model-row">
      <div class="m-name"><code>${esc(m.name)}</code>${m.loaded ? ` <span class="fit ok">in memory</span>` : ""}
        <div class="hint">${[m.params, m.quant, gb(m.size)].filter(Boolean).map(esc).join(" · ")}</div></div>
      <div class="m-act"><button type="button" class="icon-btn" data-delete="${esc(m.name)}" title="Delete this model (frees ${gb(m.size)})">${icon("trash")}</button></div>
    </div>`).join("");
  const ctxOpts = [[0, "Automatic (as much as the trip needs)"], [16384, "16k tokens"], [32768, "32k tokens"], [65536, "64k tokens"], [131072, "128k tokens"], [196608, "192k tokens"], [262144, "256k tokens"]] as const;
  const searchFocused = document.activeElement?.id === "libQuery", strataFocused = ["strataQuery", "strataFilter"].includes(document.activeElement?.id || "") ? document.activeElement!.id : "";
  // The tab is a list of three rows (as AI models is): the two programs that run models, and how local models plan.
  // A row opens its own page, with the way back above it.
  const refresh = `<button type="button" class="icon-btn" id="setRefresh" title="Check again">${icon("refresh")}</button>`;
  const crumbs = (name: string) => `<h3 class="crumbs"><button type="button" class="ai-back">Local models</button><span class="crumb-sep" aria-hidden="true">›</span><span aria-current="page">${name}</span> ${refresh}</h3>`;
  const st = strata, t = settings?.tune;
  const rows: [LocalPage, string, string, string, string][] = [
    ["ollama", "Ollama", "Runs many models, one loaded when it's asked. Install it, add and remove models.",
      !o ? "" : o.running ? "ok" : o.installed ? "warn" : "off", !o ? "Checking…" : o.running ? `Running · ${o.models.length} model${o.models.length === 1 ? "" : "s"}` : o.installed ? "Not running" : "Not installed"],
    ["strata", "Strata", "Runs Qwen4. One model at a time, which stays loaded until you stop it.",
      !st ? "" : st.running ? "ok" : st.job?.phase === "running" ? "warn" : "off", !st ? "Checking…" : st.running ? `Running ${st.serving[0] || "a model"}` : st.job?.phase === "running" ? `Starting ${st.job.model}…` : st.installed ? "No model running" : "Not installed"],
    ["plan", "How local models plan", "In one go or step by step, thinking, creativity, how long a model stays loaded, the context size.",
      "", t ? `${t.localPlan === "steps" ? "Step by step" : "In one go"} · thinking ${t.thinking}` : ""],
  ];
  main.innerHTML = localOpen === "ollama" ? `${crumbs("Ollama")}
    <div class="set-card">
      <div class="set-row"><div><b class="status">${status}</b>
        <div class="hint">${o?.running ? "Models run on your own computer: free and private." : o?.installed ? (settings?.autoStart.ollama ? "The planner tries to start it; you can also open Ollama from the Start menu (or Applications on a Mac)." : "It doesn't start by itself (see below): press Start, or open Ollama from the Start menu (or Applications on a Mac).") : "Ollama runs AI models on your own computer. Install it, then come back here to add a model."}</div></div>
        ${o && !o.installed && !setup?.canRun ? `<a class="btn solid" href="https://ollama.com/download" target="_blank" rel="noopener">Download Ollama${ext()}</a>` : ""}
        ${o && !o.installed && setup?.canRun && setup.phase !== "running" ? `<button type="button" class="btn solid" id="setInstallOllama">${icon("download")} Install Ollama</button>` : ""}
        ${o?.installed && !o.running ? `<button type="button" class="btn solid" id="setStartOllama">${icon("play")} Start Ollama</button>` : ""}</div>
      ${o?.installed ? `<div class="set-row"><div><label class="inline-check"><input type="checkbox" id="autoOllama" ${settings?.autoStart.ollama ? "checked" : ""}> <b>Start Ollama by itself</b></label>
        <div class="hint">When it's installed and not running, the planner starts it whenever it looks for models. Off: it only runs when you start it, or plan with one of its models.</div></div></div>` : ""}
      ${o && !o.installed && setup ? installRow(setup) : ""}
    </div>
    ${o?.models.length ? `<div class="set-card"><b class="card-title">Installed</b>${mine}</div>` : ""}
    <div class="set-card">
      <b class="card-title">Recommended</b>
      <p class="hint">${recs?.length ? `Current models from ollama.com that can plan (they use tools) and fit ${gpu?.memGb} GB, each in the biggest size that leaves room for long prompts.`
        : recs === null && !recsError ? "Finding models that fit your graphics card…" : `Built-in suggestions${recsError ? " (ollama.com couldn't be reached)" : ""}.`}</p>
      ${recRows}
    </div>
    <div class="set-card">
      <b class="card-title">Find models</b>
      <div class="lib-search"><span class="lib-search-icon">${icon("search")}</span>
        <input id="libQuery" type="search" placeholder="Search ollama.com: qwen, gemma, llama…" value="${esc(query)}"></div>
      <div class="lib-filters">
        <div class="segs">${capSeg("tools", "Can plan")}${capSeg("thinking", "Thinking")}${capSeg("vision", "Vision")}${capSeg("", "All")}</div>
        <label class="inline-check"><input type="checkbox" id="libVariants" ${allVariants ? "checked" : ""}> All variants</label>
      </div>
      <p class="hint lib-hint">"Can plan" models use tools, which the planner needs for its best results. Open a model to see its sizes; "All variants" also lists the quantizations (q8_0, bf16…).</p>
      ${searching ? `<p class="hint">Searching…</p>` : searchError ? `<p class="hint">${icon("warn")} ${esc(searchError)}</p>` : results && !local.length ? `<p class="hint">Nothing that runs locally matches.</p>` : resultRows}
      <div class="pull-other"><input id="setPullName" placeholder="Or a model by its exact name, e.g. llama3.3:70b or hf.co/user/repo"><button type="button" class="btn" id="setPullGo" ${o?.running ? "" : "disabled"}>${icon("download")} Install</button></div>
      ${others.map((p) => `<div class="model-row"><div class="m-name"><code>${esc(p.name)}</code></div><div class="m-act">${action(p.name)}</div></div>`).join("")}
    </div>
`
    : localOpen === "strata" ? `${crumbs("Strata")}
    ${strataHtml()}`
    : localOpen === "plan" ? `${crumbs("How local models plan")}
    ${localPlanHtml()}
    <div class="set-card">
      <div class="set-row"><div><b>Context size</b><div class="hint">How much a local model can read and write at once. Automatic sizes it for each trip; a fixed size uses that much every time (more needs more graphics memory, and the model's own limit still applies).</div></div>
        <select id="setCtx">${ctxOpts.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></div>
    </div>`
    : `<h3>Local models ${refresh}</h3>
    <p class="hint set-intro">Models that run on your own graphics card: free and private. Open a row to set it up. A running model is in the Model menu under Planning.</p>
    <div class="set-card ai-list">${rows.map(([id, name, what, dot, text]) => `<button type="button" class="set-row ai-row" data-local="${id}">
      <span><b>${name}</b><span class="hint">${what}</span></span><span class="ai-state">${text ? `<span class="dot ${dot}"></span> ${esc(text)}` : ""}</span><span class="ai-go">${icon("chevronDown")}</span></button>`).join("")}</div>
    <div class="set-card">
      <div class="set-row"><div><b>${icon("cpu")} Graphics card</b><div class="hint">${gpu ? `${esc(gpu.name)} · ${gpu.memGb} GB${gpu.unified ? " shared memory" : ""}` : "Not detected (an NVIDIA card is read with nvidia-smi). Models still run, more slowly, on the processor."}</div></div></div>
    </div>`;
  main.querySelector<HTMLButtonElement>(".ai-back")?.addEventListener("click", () => { localOpen = ""; renderModels(); main.scrollTop = 0; });
  main.querySelectorAll<HTMLButtonElement>("[data-local]").forEach((b) => { b.onclick = () => { localOpen = b.dataset.local as LocalPage; renderModels(); main.scrollTop = 0; }; });
  $("#setRefresh").onclick = () => { recs = null; recsError = ""; loadOllama(); loadStrata(); loadRecs(); };
  wireStrata();
  if (strataFocused) { const sq = document.querySelector<HTMLInputElement>("#" + strataFocused); sq?.focus(); sq?.setSelectionRange(sq.value.length, sq.value.length); }
  document.querySelector<HTMLButtonElement>("#setStartOllama")?.addEventListener("click", async () => {
    try { await api("/api/ollama/start", { method: "POST" }); } catch (e) { toast((e as Error).message); }
    await loadOllama(); refreshModels();
  });
  const ctx = document.querySelector<HTMLSelectElement>("#setCtx");
  if (ctx) ctx.value = String(settings?.numCtx || 0);
  if (ctx) ctx.onchange = async () => { settings = await api<Settings>("/api/settings", { method: "POST", body: JSON.stringify({ numCtx: +ctx.value }) }); toast("Saved: used for the next plan"); };
  wireTune(renderModels);
  if (localOpen !== "ollama") return; // the rest is Ollama's page
  const startPull = async (name: string) => {
    try { await api("/api/ollama/pull", { method: "POST", body: JSON.stringify({ name }) }); await loadOllama(); }
    catch (e) { toast((e as Error).message); }
  };
  document.querySelector<HTMLButtonElement>("#setInstallOllama")?.addEventListener("click", installOllama);
  document.querySelector<HTMLButtonElement>("#setCopyCmd")?.addEventListener("click", () => navigator.clipboard.writeText(setup?.command || "").then(() => toast("Copied the command")));
  $$<HTMLButtonElement>("#setMain [data-pull]").forEach((b) => { b.onclick = () => startPull(b.dataset.pull!); });
  $("#setPullGo").onclick = () => { const n = $<HTMLInputElement>("#setPullName").value.trim(); if (n) startPull(n); };
  $<HTMLInputElement>("#setPullName").onkeydown = (e) => { if (e.key === "Enter") $("#setPullGo").click(); };
  $$<HTMLButtonElement>("#setMain [data-cancel]").forEach((b) => { b.onclick = () => api("/api/ollama/cancel", { method: "POST", body: JSON.stringify({ name: b.dataset.cancel }) }); });
  $$<HTMLButtonElement>("#setMain [data-delete]").forEach((b) => {
    b.onclick = async () => {
      const name = b.dataset.delete!;
      if (!await askConfirm({ title: `Delete ${name}?`, text: "It's removed from this computer. You can install it again later.", ok: "Delete", danger: true })) return;
      try { await api("/api/ollama/model", { method: "DELETE", body: JSON.stringify({ name }) }); toast(`Deleted ${name}`); await loadOllama(); refreshModels(); }
      catch (e) { toast((e as Error).message); }
    };
  });
  // Search as you type (after a pause), or by capability.
  const q = $<HTMLInputElement>("#libQuery");
  if (searchFocused) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); }
  let typing: number | undefined;
  q.oninput = () => { clearTimeout(typing); typing = window.setTimeout(() => { query = q.value.trim(); search(); }, 450); };
  $$<HTMLButtonElement>("#setMain [data-cap]").forEach((b) => { b.onclick = () => { cap = b.dataset.cap!; search(); }; });
  $$<HTMLButtonElement>("#setMain [data-open]").forEach((b) => {
    b.onclick = () => {
      const m = b.dataset.open!;
      if (opened.has(m)) opened.delete(m); else { opened.add(m); if (!tagsOf.has(m) || tagsOf.get(m) === "error") loadTags(m); }
      renderModels();
    };
  });
  $<HTMLInputElement>("#libVariants").onchange = (e) => { allVariants = (e.target as HTMLInputElement).checked; renderModels(); };
}

function renderPhone() {
  const l = lan, url = l?.urls[0] || "";
  let qr = "";
  if (url) { const q = qrcode(0, "M"); q.addData(url); q.make(); qr = q.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); }
  const since = l?.since ? new Date(l.since).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
  $("#setMain").innerHTML = `
    <h3>Phone</h3>
    <div class="set-card">
      <div class="set-row"><div><b class="status">${l?.running ? `<span class="dot ok"></span> Phone access is on <span class="hint">· since ${esc(since)}</span>` : `<span class="dot off"></span> Phone access is off`}</b>
        <div class="hint">Use the planner on your phone while it runs here: on the same Wi-Fi, open the link or scan the code.</div></div>
        <button type="button" class="btn ${l?.running ? "" : "solid"}" id="setLan">${icon("power")} ${l?.running ? "Stop" : "Start"}</button></div>
      ${l?.error ? `<p class="error-text">${icon("warn")} ${esc(l.error)}</p>` : ""}
      ${l?.running ? (url ? `
        <div class="phone-link">
          <div class="qr">${qr}</div>
          <div>
            <b>Scan with your phone's camera</b>
            <p class="hint">Or open this link on the phone. It holds a secret, so only devices you give it to get in.</p>
            ${l.urls.map((u) => `<div class="link-row"><code>${esc(u)}</code><button type="button" class="icon-btn" data-copy="${esc(u)}" title="Copy">${icon("copy")}</button></div>`).join("")}
            <button type="button" class="link-btn" id="setNewLink">New link (phones with the old one have to scan again)</button>
          </div>
        </div>` : `<p class="hint">${icon("warn")} No home network found. Connect this computer to Wi-Fi or a cable.</p>`) : ""}
    </div>
    ${l?.running ? awayCard(l) : ""}
    <div class="set-card">
      <b class="card-title">Good to know</b>
      <ul class="set-list">
        <li><b>Like an app:</b> on the phone, add the page to the home screen (iPhone: Share → Add to Home Screen; Android: ⋮ → Add to Home screen). On iPhone it then opens full-screen with its own icon.</li>
        <li>The phone uses this computer: the same saved trips, place lists and models, and the trip you have open. Switch between them and the other one catches up.</li>
        <li>The computer has to stay on with the planner running. Phone access starts again with the planner while it's on.</li>
        <li>Windows may ask whether Trip Planner may use the network: allow it for <b>private networks</b>.</li>
        <li>API keys, updates, settings and model downloads stay on the computer.</li>
      </ul>
    </div>`;
  $("#setLan").onclick = async () => {
    lan = await api<LanStatus>("/api/lan", { method: "POST", body: JSON.stringify({ on: !l?.running }) });
    renderPhone();
  };
  document.querySelector<HTMLButtonElement>("#setNewLink")?.addEventListener("click", async () => {
    if (!await askConfirm({ title: "Make a new link?", text: "Phones that used the old one have to open the new one.", ok: "New link" })) return;
    lan = await api<LanStatus>("/api/lan/new-link", { method: "POST" });
    renderPhone();
  });
  $$<HTMLButtonElement>("#setMain [data-copy]").forEach((b) => { b.onclick = () => navigator.clipboard.writeText(b.dataset.copy!).then(() => toast("Copied the link")); });
  document.querySelector<HTMLButtonElement>("#setAwayCheck")?.addEventListener("click", async () => { lan = await api<LanStatus>("/api/lan"); renderPhone(); });
}

/** Away from home: with Tailscale (a free private network) on this computer and the phone, the same planner works
 *  anywhere the phone has internet, without opening anything to the internet. A guide until it's set up, then the link. */
function awayCard(l: LanStatus) {
  const away = l.awayUrls?.[0];
  if (away) {
    const q = qrcode(0, "M"); q.addData(away); q.make();
    return `<div class="set-card">
      <b class="card-title">Away from home <span class="fit ok">Tailscale is on</span></b>
      <div class="phone-link">
        <div class="qr">${q.createSvgTag({ cellSize: 4, margin: 2, scalable: true })}</div>
        <div>
          <b>The planner from anywhere</b>
          <p class="hint">With Tailscale on the phone, this link works wherever it has internet, while this computer is on with the planner running. Scan it once (it's a separate link from the home one).</p>
          ${(l.awayUrls || []).map((u) => `<div class="link-row"><code>${esc(u)}</code><button type="button" class="icon-btn" data-copy="${esc(u)}" title="Copy">${icon("copy")}</button></div>`).join("")}
        </div>
      </div>
    </div>`;
  }
  const pc = l.platform === "darwin" ? ["https://tailscale.com/download/mac", "Download for Mac"]
    : l.platform === "linux" ? ["https://tailscale.com/download/linux", "Install on Linux"]
      : ["https://pkgs.tailscale.com/stable/tailscale-setup-latest.exe", "Download for Windows"];
  return `<div class="set-card">
    <b class="card-title">Away from home</b>
    <p class="hint">To use the planner while you're out (say, on the trip), connect this computer and your phone with <b>Tailscale</b>: a free private network between your own devices. Nothing is opened to the internet, and it takes a few minutes:</p>
    <ol class="set-steps">
      <li><b>On this computer:</b> install Tailscale and sign in (with Google, Microsoft, Apple or GitHub). ${l.tailscale ? `<span class="fit ok">installed</span>` : `<a class="btn" href="${pc[0]}" target="_blank" rel="noopener">${icon("download")} ${pc[1]}</a>`}</li>
      <li><b>On your phone:</b> install the Tailscale app and sign in with the same account.
        <span class="set-inline"><a class="link-btn" href="https://apps.apple.com/app/tailscale/id1470499037" target="_blank" rel="noopener">App Store${ext()}</a><a class="link-btn" href="https://play.google.com/store/apps/details?id=com.tailscale.ipn" target="_blank" rel="noopener">Google Play${ext()}</a></span></li>
      <li><b>Back here:</b> the away-from-home link and its QR code show up in this place. <button type="button" class="link-btn" id="setAwayCheck">${icon("refresh")} Check again</button></li>
    </ol>
    <p class="hint">The computer has to stay on with the planner running (sleep off while you travel). Tailscale's free plan is enough.</p>
  </div>`;
}

export function initSettings() {
  $("#settingsBtn").onclick = () => openSettings();
  // "Open Settings → Sync" from Your trips (sync-client.ts).
  document.addEventListener("open-settings", (e) => { const t = (e as CustomEvent).detail as Tab; openSettings(TABS.some((x) => x[0] === t) ? t : "general"); });
  dialog().addEventListener("close", () => {
    if (keysChanged) onKeysClosed?.();
    keysChanged = false; onKeysClosed = null;
  });
}
