// The quick-start guide (the rocket next to Settings; it opens by itself the first time the app starts), as four
// steps shown one at a time: a model to plan with (Claude Code, local models with Ollama or Strata, API keys), the first trip
// (the four steps to a plan, and what to do with one), web research for local models (the search engine, a Brave key,
// Docker and SearXNG) and making it yours (the settings worth a look). The steps' row says what's ready and what's
// missing; it opens on the model while there's none to plan with, on the first trip otherwise. What's missing links
// to where it's set up.
import type { CloudProvider, KeyStatus } from "../../../shared/types";
import { $, api, esc } from "../core/dom";
import { ext, icon } from "../core/icons";
import { openPortalSettings, portal } from "../core/portal";
import { renderKeyRows } from "../generate/keys";
import { refreshModels } from "../generate/models";
import { type ServiceKey, openSettings, serviceKeyField, wireServiceKeys } from "../settings/settings";
import { type SearxngInfo, mountSearxng } from "../settings/searxng-panel";
import { SEARXNG_LOCAL } from "../settings/searxng-local";

interface Setup {
  claude: boolean;
  keys: Record<CloudProvider, KeyStatus>;
  ollama: { installed: boolean; running: boolean };
  /** Strata, the other program that runs local models (running means it serves a model). */
  strata?: { installed: boolean; running: boolean };
  localModels: number;
  search: "auto" | "brave" | "searxng";
  braveKey: boolean;
  searxngUrl: string;
  searxng: SearxngInfo;
  /** The portal the planner is open inside, when it has SearXNG set up: research searches through that one. */
  portalSearxng?: string;
}

type Mark = "ok" | "warn" | "off" | "wait";
let setup: Setup | null = null, loading = false, error = "";
/** The Brave, Geoapify and Google keys: set or not, and their last characters. */
let serviceKeys: Partial<Record<ServiceKey, KeyStatus>> = {};
/** The sections slide in and the ticks pop once, when the first answers arrive after opening (not on every redraw). */
let animated = false;
const dialog = () => $<HTMLDialogElement>("#quickstartDialog");

const anyKey = (s: Setup) => Object.values(s.keys || {}).some((k) => k?.set);
const canPlan = (s: Setup) => s.claude || anyKey(s) || s.localModels > 0;
/** Research for local models is good: Brave with a key, or SearXNG answering (here, or their own server). */
const researchReady = (s: Setup) => (s.search === "brave" && s.braveKey) || (s.search !== "brave" && !!s.portalSearxng)
  || (s.search !== "brave" && !!s.searxngUrl && (s.searxngUrl !== SEARXNG_LOCAL || (s.searxng.running && s.searxng.linked)));

const chip = (m: Mark, text: string) => `<span class="qs-chip ${m}">${m === "wait" ? `<span class="sx-spin small"></span>` : m === "ok"
  ? `<svg class="sx-check" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>` : m === "warn" ? icon("warn") : icon("x")}${esc(text)}</span>`;

type Step = "model" | "trip" | "research" | "extras";
const STEPS: Step[] = ["model", "trip", "research", "extras"];
/** The step shown, and whether they picked it themselves (until then it follows what the checks find). */
let step: Step = "trip", picked = false;

function hero(s: Setup | null) {
  const ready = !!s && canPlan(s);
  // (Always ready: a trip can be planned by hand. A model is what writes plans for them.)
  const title = !s ? "Checking this computer…" : ready ? "You're ready to plan" : "Ready to plan by hand";
  const sub = !s ? "Looking for what there is to plan with."
    : ready ? (researchReady(s) || !s.localModels ? "Everything that's needed is here. Start with your first trip; the rest is optional."
      : `Local models plan best with a proper web search: <button type="button" class="link-btn" data-step="research">set one up</button>.`)
    : `You can add stays and stops yourself right away. To have plans written for you, add a model: Claude Code, a free local model, or an API key.`;
  return `<div class="qs-hero${ready ? " ready" : ""}">
    <div class="qs-badge-big">${!s ? `<span class="qs-rocket">${icon("rocket")}</span>` : ready ? `<svg class="sx-check big" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>` : icon("compass")}</div>
    <div><h2>${title}</h2><p>${sub}</p></div>
  </div>`;
}

/** The steps as a row to click, each with where it stands. */
function stepsNav(s: Setup) {
  const info: Record<Step, [string, Mark | "", string]> = {
    model: ["A model to plan with", canPlan(s) ? "ok" : "warn", canPlan(s) ? "Ready" : "None yet"],
    trip: ["Your first trip", "", "Four steps to a plan"],
    research: ["Web research", researchReady(s) ? "ok" : s.localModels ? "warn" : "", researchReady(s) ? "Ready" : s.localModels ? "Recommended" : "Only for local models"],
    extras: ["Make it yours", "", "Optional"],
  };
  return `<nav class="qs-steps" aria-label="The guide's steps">${STEPS.map((k, i) => {
    const [title, m, text] = info[k];
    return `<button type="button" class="qs-step${k === step ? " on" : ""}${m ? ` ${m}` : ""}" data-step="${k}"${k === step ? ' aria-current="step"' : ""} style="--i:${i}">
      <span class="qs-step-num">${m === "ok" ? `<svg class="sx-check" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>` : i + 1}</span>
      <span class="qs-step-text"><b>${title}</b><small>${text}</small></span></button>`;
  }).join("")}</nav>`;
}

/** A step's page: what it's about, where it stands, and its contents. */
const section = (_n: number, title: string, intro: string, badge: string, body: string) => `
  <section class="qs-sec">
    <header class="qs-sec-head"><div><h3>${title}</h3><p>${intro}</p></div>${badge}</header>
    ${body}
  </section>`;

function modelSection(s: Setup) {
  // Two programs run local models, both set up in Settings → Local models: Ollama, and Strata (which runs Qwen4, one
  // model at a time). A Strata that is there with no model running is said before "Ollama isn't installed".
  const ollama = !s.ollama.installed && s.strata?.installed && !s.localModels ? { m: "warn" as Mark, t: "Strata installed, no model running", btn: `<button type="button" class="btn solid" data-settings="models">${icon("play")} Run a model in Settings</button>` }
    : !s.ollama.installed && !s.localModels ? { m: "off" as Mark, t: "Not installed", btn: `<button type="button" class="btn solid" data-settings="models">${icon("download")} Install Ollama</button><button type="button" class="btn" data-settings="models">${icon("download")} Or Strata</button>` }
    : !s.ollama.running ? { m: "warn" as Mark, t: "Installed, not running", btn: `<button type="button" class="btn" data-settings="models">${icon("power")} Start it in Settings</button>` }
    : !s.localModels ? { m: "warn" as Mark, t: "Running, no model yet", btn: `<button type="button" class="btn solid" data-settings="models">${icon("download")} Pick a model for your GPU</button>` }
    : { m: "ok" as Mark, t: `${s.localModels} model${s.localModels > 1 ? "s" : ""} ready`, btn: `<button type="button" class="btn" data-settings="models">Manage models</button>` };
  const body = `<div class="qs-options">
    <article class="qs-opt${s.claude ? " on" : ""}">
      <div class="qs-opt-head"><span class="qs-opt-icon">${icon("terminal")}</span><b>Claude Code</b>${chip(s.claude ? "ok" : "off", s.claude ? "Found" : "Not found")}</div>
      <p>The best plans. Uses your Claude subscription (Pro or Max), no key needed, and searches the web by itself.</p>
      ${s.claude ? `<p class="hint">Pick a Claude model in the Model menu under Planning.</p>`
        : `<p class="hint">Install it, sign in once by running <code>claude</code> in a terminal, then check again here.</p>
           <div class="qs-acts"><a class="btn solid" href="https://docs.claude.com/en/docs/claude-code/setup" target="_blank" rel="noopener">${icon("download")} How to install${ext()}</a></div>`}
    </article>
    <article class="qs-opt${s.localModels ? " on" : ""}">
      <div class="qs-opt-head"><span class="qs-opt-icon">${icon("cpu")}</span><b>Local models (Ollama, Strata)</b>${chip(ollama.m, ollama.t)}</div>
      <p>Free and private: the model runs on your own graphics card. Weaker at long trips than Claude; a good GPU (12 GB+) helps.</p>
      <p class="hint">Two programs run them, and Settings installs either: Ollama, with many models, and Strata, which runs Qwen4.</p>
      <div class="qs-acts">${ollama.btn}</div>
    </article>
    <article class="qs-opt wide${anyKey(s) ? " on" : ""}">
      <div class="qs-opt-head"><span class="qs-opt-icon">${icon("key")}</span><b>An API key</b>${chip(anyKey(s) ? "ok" : "off", anyKey(s) ? "Set" : "None yet")}</div>
      <p>Start free with a Google Gemini key (a few plans a day on its free tier; <button type="button" class="link-btn" data-settings="ai" data-provider="gemini">step-by-step guide and what to know</button>), or pay per use with Anthropic, OpenAI or OpenRouter (a long trip with research on a top model costs a euro or two). Keys stay on this computer.</p>
      <details class="qs-fold"${anyKey(s) || !canPlan(s) ? " open" : ""}><summary>${anyKey(s) ? "Your keys" : "Enter a key"}: Gemini, Anthropic, OpenAI, OpenRouter</summary>
        <div id="qsKeys" class="qs-keys"></div></details>
    </article>
  </div>`;
  return section(1, "A model to plan with", "A model writes the plan for you: one of these is enough, and you can switch between them any time in the Model menu. Without one you can still plan every day by hand.",
    canPlan(s) ? `<span class="qs-badge ok">${icon("check")} Ready</span>` : `<span class="qs-badge warn">None yet</span>`, body);
}

function researchSection(s: Setup) {
  const seg = (v: Setup["search"], label: string) => `<button type="button" class="seg${s.search === v ? " on" : ""}" data-search="${v}">${label}</button>`;
  const detail = s.search === "brave" ? `<div class="qs-brave qs-keys kf-svc">${serviceKeyField("brave", serviceKeys.brave, true)}</div>`
    : s.portalSearxng ? `<p class="hint">${chip("ok", `${s.portalSearxng}'s SearXNG`)} While the planner is open inside ${esc(s.portalSearxng)}, research searches through the SearXNG set up there; ${esc(s.portalSearxng)} starts Docker and it when they're needed.</p>`
    : s.search === "searxng" ? (s.searxngUrl && s.searxngUrl !== SEARXNG_LOCAL
      ? `<p class="hint">${chip("ok", "Your own server")} Research goes to <code>${esc(s.searxngUrl)}</code>. To run one on this computer instead, change it in Settings → Search &amp; places.</p>`
      : `<div id="qsSearxng"></div>`)
    : `<p class="hint">Automatic uses Brave or SearXNG once one is set up; until then DuckDuckGo, which often stops with a bot check after a few searches. For local models that means thinner research.</p>
       <div class="qs-acts"><button type="button" class="btn solid" data-search="searxng">${icon("container")} Set up SearXNG (free, no account)</button><button type="button" class="btn" data-search="brave">${icon("key")} Use a Brave key</button></div>`;
  const badge = researchReady(s) ? `<span class="qs-badge ok">${icon("check")} Ready</span>`
    : s.localModels ? `<span class="qs-badge warn">Recommended</span>` : `<span class="qs-badge">Optional</span>`;
  return section(3, "Web research for local models", "Opening hours, prices and events from the web. Claude and API models search by themselves, so there's nothing to do here for them. Local models search through the planner, and need a search engine for it.",
    badge, `<div class="qs-research"><div class="qs-row"><b>Search engine</b><div class="segs">${seg("auto", "Automatic")}${seg("searxng", "SearXNG")}${seg("brave", "Brave")}</div></div>${detail}</div>`);
}

function extrasSection() {
  const row = (ico: Parameters<typeof icon>[0], title: string, text: string, tab: string, label: string) => `<div class="qs-link">
    <span class="qs-opt-icon">${icon(ico)}</span><div><b>${title}</b><p>${text}</p></div><button type="button" class="btn" data-settings="${tab}">${label}</button></div>`;
  return section(4, "Make it yours", "Optional, and all in Settings.", `<span class="qs-badge">Optional</span>`, `<div class="qs-links">
    <div class="qs-link qs-link-key"><span class="qs-opt-icon">${icon("images")}</span><div><b>Your photos on the map</b><p>With a free Google key, the photos of a Google Drive folder (shared as "Anyone with the link") show on the map at the spot each was taken. Settings → Photos says how to get one.</p>
      <div class="qs-keys kf-svc">${serviceKeyField("google", serviceKeys.google, true)}</div></div></div>
    <div class="qs-link qs-link-key"><span class="qs-opt-icon">${icon("pin")}</span><div><b>Faster place lookups</b><p>A free Geoapify key finds hundreds of saved places much faster (3,000 lookups a day).</p>
      <div class="qs-keys kf-svc">${serviceKeyField("geoapify", serviceKeys.geoapify, true)}</div></div></div>
    ${row("map", "Units and formats", "Kilometres or miles, 24 or 12-hour times, and what a new trip starts with.", "general", "General")}
    ${row("layers", "The map", "Local or English place names, Google, Apple or Bing Maps for links, transport lines for the Layers.", "map", "Map")}
    ${row("sliders", "How plans are made", "The plan's language, how much each stop says, how many real places and web lookups.", "planning", "Planning")}
    ${row("phone", "Your phone", "Use the planner on your phone over Wi-Fi, or anywhere with Tailscale.", "phone", "Phone")}
    ${row("refresh", "Updates", "The app looks for new versions by itself and updates in a click.", "updates", "Updates")}
  </div>`);
}

function firstTripSection() {
  const row = (n: number, ico: Parameters<typeof icon>[0], title: string, text: string, act: string, label: string) => `<li class="qs-trip-step" style="--i:${n}">
    <span class="qs-trip-num">${icon(ico)}</span><div><b>${n + 1}. ${title}</b><p>${text}</p></div><button type="button" class="btn" data-go="${act}">${label}</button></li>`;
  const more = (ico: Parameters<typeof icon>[0], title: string, text: string) => `<div class="qs-more-item"><span class="qs-opt-icon">${icon(ico)}</span><div><b>${title}</b><p>${text}</p></div></div>`;
  return section(2, "Your first trip", "Four steps from an idea to a day-by-day plan.", "", `<ol class="qs-trip">
    ${row(0, "route", "Where to stay", "Add your stays with their dates on the left. Or describe the trip and let Plan a route suggest the stays.", "route", "Plan a route")}
    ${row(1, "pin", "Places you like", "Optional: import a Google Maps list or a CSV file and star the must-sees. Without any, the planner picks.", "places", "Manage places")}
    ${row(2, "sparkles", "Generate", "Pick a model and generate: the plan uses real places, real roads and opening hours, and is checked before you see it. Or choose “plan it yourself” under the button and add the stops by hand.", "generate", "To Planning")}
    ${row(3, "chat", "Fine-tune", "Ask the trip chat for changes (“make day 3 easier”), re-plan a single day, or edit any stop by hand.", "chat", "Open the chat")}
  </ol>
  <h4 class="qs-sub">Once you have a plan</h4>
  <div class="qs-more">
    ${more("search", "Explore the map", "Search for a place or a kind of place (“ramen”, “pharmacy”), or click anything on the map to see what it is and when it's open, and add it.")}
    ${more("phone", "Take it with you", "Export makes one file for your phone that works without internet: the map, each day's stops and your expenses.")}
    ${more("wallet", "Costs", "What the trip costs, what was really paid, and who owes whom at the end.")}
    ${more("pencil", "Journal", "Write what you really did each day. The plan stays as it was, with the trip as it went beside it.")}
  </div>`);
}

/** Another step of the guide. */
function show(k: Step) {
  step = k; picked = true;
  // (The opening's slide-in is over once they move: it doesn't play again for each step.)
  $("#qsBody").classList.remove("intro");
  render();
  $("#qsBody").scrollTop = 0;
}

function render() {
  const body = $("#qsBody");
  const at = STEPS.indexOf(step), back = $<HTMLButtonElement>("#qsBack"), next = $<HTMLButtonElement>("#qsNext");
  back.hidden = !setup || !!error || at === 0;
  next.hidden = !setup || !!error || at === STEPS.length - 1;
  // "Start planning" is the way out from any step; it's the main button once there's no next one.
  $("#qsDone").classList.toggle("solid", next.hidden);
  if (error) { body.innerHTML = `${hero(null)}<p class="error-text">${icon("warn")} ${esc(error)}</p>`; return; }
  const page = !setup ? "" : step === "model" ? modelSection(setup) : step === "research" ? researchSection(setup) : step === "extras" ? extrasSection() : firstTripSection();
  body.innerHTML = hero(setup) + (setup ? `${stepsNav(setup)}<div class="qs-pane" data-pane="${step}">${page}</div>` : "");
  if (!setup) return;
  if (!animated) { animated = true; body.classList.add("intro"); setTimeout(() => body.classList.remove("intro"), 2400); }
  const s = setup;
  const keys = body.querySelector<HTMLElement>("#qsKeys");
  // Inside a portal (core/portal.ts) the keys are the portal's: set there, shown here.
  if (keys && portal?.models) {
    keys.innerHTML = `<p class="hint">Keys are set in ${esc(portal.name)} while the planner is open inside it. <button type="button" class="link-btn" id="qsPortal">Open its settings</button></p>`;
    keys.querySelector<HTMLButtonElement>("#qsPortal")!.onclick = () => { dialog().close(); openPortalSettings(); };
  } else if (keys) renderKeyRows(keys, () => { refreshModels(); check(); }, s.keys);
  body.querySelectorAll<HTMLButtonElement>("[data-step]").forEach((b) => { b.onclick = () => show(b.dataset.step as Step); });
  wireServiceKeys(body, (now) => { serviceKeys = now.serviceKeys || {}; check(); });
  body.querySelectorAll<HTMLButtonElement>("[data-settings]").forEach((b) => { b.onclick = () => toSettings(b.dataset.settings as Parameters<typeof openSettings>[0], b.dataset.provider as Parameters<typeof openSettings>[2]); });
  body.querySelectorAll<HTMLButtonElement>("[data-search]").forEach((b) => { b.onclick = () => setSearch(b.dataset.search as Setup["search"]); });
  body.querySelectorAll<HTMLButtonElement>("[data-go]").forEach((b) => { b.onclick = () => go(b.dataset.go!); });
  const sx = document.querySelector<HTMLElement>("#qsSearxng");
  if (sx) mountSearxng(sx, { autoStart: true, compact: true, onChange: () => check() });
}

/** Research's search engine; picking SearXNG shows its steps (and starts it if it's set up). */
async function setSearch(search: Setup["search"]) {
  await api("/api/settings", { method: "POST", body: JSON.stringify({ tune: { search } }) });
  if (setup) { setup.search = search; render(); }
}

function toSettings(tab: Parameters<typeof openSettings>[0], provider?: Parameters<typeof openSettings>[2]) {
  // On top of the guide; when Settings closes, the guide checks again (something may have been installed).
  $<HTMLDialogElement>("#settingsDialog").addEventListener("close", () => { if (dialog().open) { check(); refreshModels(); } }, { once: true });
  openSettings(tab, undefined, provider);
}

function go(what: string) {
  dialog().close();
  if (what === "route") $("#planRoute").click();
  else if (what === "places") $("#openPlaces").click();
  else if (what === "chat") { if (!$("#chatPanel").hidden) return; $("#chatBtn").click(); }
  else document.querySelector(".plan-card")?.scrollIntoView({ block: "center", behavior: "smooth" });
}

async function check() {
  if (loading) return;
  loading = true; error = "";
  const btn = document.querySelector<HTMLButtonElement>("#qsRecheck");
  btn?.classList.add("spinning");
  try {
    const [now, settings] = await Promise.all([api<Setup>("/api/setup"), api<{ serviceKeys?: Record<ServiceKey, KeyStatus> }>("/api/settings").catch(() => null)]);
    setup = now; serviceKeys = settings?.serviceKeys || {};
    // Until they pick a step themselves: the model while there's none to plan with, else the first trip.
    if (!picked) step = canPlan(now) ? "trip" : "model";
  }
  catch (e) { error = `Couldn't check this computer: ${(e as Error).message}`; }
  loading = false; btn?.classList.remove("spinning");
  if (dialog().open) render();
}

export function openQuickstart() {
  const d = dialog();
  if (!d.open) { d.showModal(); animated = false; picked = false; }
  render();
  check();
  // Seen: it doesn't open by itself again.
  api("/api/settings", { method: "POST", body: JSON.stringify({ quickstartSeen: true }) }).catch(() => {});
}

export function initQuickstart() {
  $("#quickstartBtn").onclick = openQuickstart;
  $("#qsRecheck").onclick = () => check();
  $("#qsDone").onclick = () => dialog().close();
  $("#qsBack").onclick = () => show(STEPS[Math.max(0, STEPS.indexOf(step) - 1)]);
  $("#qsNext").onclick = () => show(STEPS[Math.min(STEPS.length - 1, STEPS.indexOf(step) + 1)]);
  dialog().addEventListener("close", () => refreshModels());
}
