// Settings → Local models → Strata, beside Ollama: whether its Terminal is installed, installing it (on Windows, by
// running the command its README gives), the models it has, getting one and running it, stopping it, and starting
// the model last run when the planner starts (if Settings says so).
//
// Strata differs from Ollama in two ways that shape this file. It serves ONE model at a time, loaded when it starts
// (the OpenAI chat API on port 8080), so "running Strata" always means "running a model". And it has no API for
// its models: everything goes through its command, `strata` (github.com/Niko1221/Strata, docs/TERMINAL_LAUNCH.md):
//   strata launch --family F --model M --yes --no-tui    download what's missing, serve, print the address, return
//   strata launch --family F --model M --plan --output json   what that would do and download; changes nothing
//   strata launch --stop                                  stop what it serves
//   strata models list --installed --output json          the models set up on this computer
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { STRATA_URL } from "../ai/local-models";
import { loadedLocal } from "../ai/local-ready";
import { gpuInfo } from "../ai/ollama-start";
import { errMsg } from "../config";
import { readSettings, writeSettings } from "../settings";
import { type Req, type Res, readJson, sendJson } from "../util/http";

const strataUrl = () => STRATA_URL;
/** The context a model is started with, in tokens: the one chosen in the settings (128k unless changed). Measured on
 *  an RTX 4090 with Qwen4 Balanced and one request at a time: 128k costs about 90 of the model's 10,240 parts their
 *  place on the card (they go to RAM) and about 3 GB more RAM than 32k, with no loss of speed on a short answer. */
const strataContext = () => readSettings().strataCtx;
/** The context the model being served was started with (0: nothing is served, or the server doesn't say). */
const servedContext = () => fetch(`${strataUrl()}/health`, { signal: AbortSignal.timeout(800) }).then((r) => r.json()).then((d: any) => Number(d?.max_context) || 0, () => 0);
/** Only a Strata at a local address is started or stopped from here: another address may be another machine. */
const localPort = () => { const m = strataUrl().match(/^http:\/\/(?:127\.0\.0\.1|localhost):(\d+)$/); return m ? Number(m[1]) : 0; };

// ---- The program ------------------------------------------------------------------------------------------------------

/** Strata's command where its installer puts it, or null if it isn't installed. */
function strataBin(): string | null {
  const isFile = (p: string) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
  const places = process.platform === "win32"
    ? [path.join(process.env.STRATA_DATA_DIR || path.join(process.env.LOCALAPPDATA || "", "Strata"), "terminal", "current", "bin", "strata.cmd")]
    : [path.join(os.homedir(), ".local", "bin", "strata"), "/usr/local/bin/strata", "/opt/homebrew/bin/strata"];
  return places.find(isFile) || null;
}

/** Starts `strata` with these arguments, hidden. Every argument is a plain word checked by the caller (no spaces or
 *  quotes), which is what lets the Windows command line be put together here: a .cmd can only be run through cmd.exe. */
function spawnStrata(args: string[]): ChildProcess {
  const bin = strataBin();
  if (!bin) throw new Error("Strata isn't installed.");
  const env = { ...process.env, NO_COLOR: "1", PYTHONUTF8: "1" };
  if (process.platform === "win32") return spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `""${bin}" ${args.join(" ")}"`], { windowsHide: true, windowsVerbatimArguments: true, env });
  return spawn(bin, args, { env });
}

/** Runs `strata` to its end: its exit code and what it printed. */
function strata(args: string[], ms = 30_000): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try { child = spawnStrata(args); } catch (e) { return resolve({ code: -1, out: "", err: errMsg(e) }); }
    let out = "", err = "";
    const timer = setTimeout(() => { err ||= "Strata took too long to answer."; killTree(child); }, ms);
    child.stdout?.on("data", (c: Buffer) => { out += c.toString("utf8"); });
    child.stderr?.on("data", (c: Buffer) => { err += c.toString("utf8"); });
    child.on("error", (e) => { clearTimeout(timer); resolve({ code: -1, out, err: errMsg(e) }); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code: code ?? -1, out, err }); });
  });
}
/** The JSON object a `--output json` command prints (its last line that is one). */
function jsonOf(out: string): any {
  for (const line of out.trim().split(/\r?\n/).reverse()) { try { const d = JSON.parse(line); if (d && typeof d === "object") return d; } catch { /* not that line */ } }
  return null;
}
/** Ends a process and everything it started (on Windows `strata.cmd` is cmd.exe starting Python). */
function killTree(child: ChildProcess) {
  if (!child.pid) return;
  if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => {});
  else child.kill();
}

// ---- What it serves, and what it has ----------------------------------------------------------------------------------

const up = () => fetch(`${strataUrl()}/health`, { signal: AbortSignal.timeout(800) }).then((r) => r.ok, () => false);
/** Whether Strata is installed here, and whether it serves a model now. */
export const strataState = async () => ({ installed: !!strataBin(), running: await up() });
/** The names of the model being served (its /v1/models). */
const serving = () => fetch(`${strataUrl()}/v1/models`, { signal: AbortSignal.timeout(1500) }).then((r) => r.json())
  .then((d: any) => (Array.isArray(d?.data) ? d.data.map((m: any) => String(m.id)) : []), () => [] as string[]);

let version: string | null = null;
async function strataVersion(): Promise<string> {
  // ("strata 0.2.29 (build 0.1.78; python 3.12.15 at …)": the first number is Strata's own.)
  if (version === null && strataBin()) version = (await strata(["--version"], 15_000)).out.match(/\d+\.\d+\.\d+/)?.[0] || "";
  return version || "";
}

interface Installed { id: string; problem: string }
let installedCache: { at: number; models: Installed[] } | null = null;
/** The models set up on this computer (Strata is asked at most every 20 seconds: its command takes a moment to start). */
async function installedModels(): Promise<Installed[]> {
  if (!strataBin()) return [];
  if (installedCache && Date.now() - installedCache.at < 20_000) return installedCache.models;
  const d = jsonOf((await strata(["models", "list", "--installed", "--output", "json"])).out);
  const list: any[] = Array.isArray(d?.models) ? d.models : Array.isArray(d?.result?.models) ? d.result.models : [];
  const models = list.filter((m) => m?.id && m.component_status !== "retired").map((m) => ({ id: String(m.id), problem: m.component_status === "invalid" ? String(m.error || "its settings can't be read").slice(0, 200) : "" }));
  installedCache = { at: Date.now(), models };
  return models;
}

// ---- The models Strata offers ---------------------------------------------------------------------------------------------

/** One model of Strata's catalog. `sizeGb`: what is still to download for it (all of it while none is here). `fit`: Strata's own word for this computer ("fits", "tight", "slower", "disk"…). */
interface CatalogModel { family: string; familyTitle: string; model: string; id: string; about: string; sizeGb: number; fit: string; fitWords: string; installed: boolean; recommended: boolean; experimental: boolean }

/** Strata's command has no way to print its catalog, but the Terminal is a Python program that ships its own Python:
 *  the list its `strata launch` screens show is asked of that (strata_cli/launch/catalog.py), sized up for this
 *  computer. This reaches into Strata, so a newer Strata may break it; then the three Qwen4 builds below are offered
 *  and anything else is got by typing its name. */
const CATALOG_PY = [
  "import sys, json",
  "sys.path.insert(0, '.')",
  "from strata_cli.launch.catalog import Catalog",
  "keys = ('family', 'family_title', 'model', 'id', 'about', 'download_gb', 'verdict', 'words', 'installed', 'recommended', 'offered', 'experimental', 'custom')",
  "print(json.dumps([{k: getattr(r, k, None) for k in keys} for r in Catalog().rows()]))",
].join("\n");
const FALLBACK: CatalogModel[] = [
  ["Compact", 34.5, "the smallest build: for a 12 to 16 GB graphics card"], ["Balanced", 45.7, "the middle build: for a 24 GB graphics card"], ["Ultra", 50.7, "the best quality: for a card of 32 GB or more"],
].map(([model, sizeGb, about]) => ({ family: "qwen4-35b-a3b", familyTitle: "Qwen Qwen4-35B-A3B", model: String(model), id: `qwen4-35b-a3b-${String(model).toLowerCase()}`, about: String(about), sizeGb: Number(sizeGb), fit: "", fitWords: "", installed: false, recommended: false, experimental: false }));

let catalogCache: { at: number; models: CatalogModel[]; whole: boolean } | null = null;
/** The catalog (asked at most every 10 minutes, and again after a model was got). `whole`: it is Strata's own list. */
async function catalog(): Promise<{ models: CatalogModel[]; whole: boolean }> {
  if (catalogCache && Date.now() - catalogCache.at < 10 * 60_000) return catalogCache;
  // The Terminal's own folder: one up from where the command really is. (On Linux and macOS the command on the PATH,
  // ~/.local/bin/strata, is a link into that folder: followed first, or the folder would be taken for ~/.local.)
  const bin = strataBin();
  let root = "";
  try { root = bin ? path.join(path.dirname(fs.realpathSync(bin)), "..") : ""; } catch { /* a link to nowhere: no catalog */ }
  const python = [path.join(root, "python", "python.exe"), path.join(root, "python", "bin", "python3"), path.join(root, "python", "bin", "python")].find((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } });
  let rows: any[] = [];
  if (python) rows = await new Promise<any[]>((resolve) => {
    const child = spawn(python, ["-I", "-c", CATALOG_PY], { cwd: root, windowsHide: true, env: { ...process.env, PYTHONUTF8: "1", PYTHONNOUSERSITE: "1" } });
    let out = "";
    const timer = setTimeout(() => child.kill(), 60_000);
    child.stdout.on("data", (c: Buffer) => { out += c.toString("utf8"); });
    child.on("error", () => { clearTimeout(timer); resolve([]); });
    child.on("close", () => { clearTimeout(timer); const d = jsonOf(out); resolve(Array.isArray(d) ? d : []); });
  });
  const models = rows.filter((r) => r?.family && r.model && r.id && r.offered !== false && !r.custom).map((r): CatalogModel => ({
    family: String(r.family), familyTitle: String(r.family_title || r.family), model: String(r.model), id: String(r.id), about: String(r.about || "").slice(0, 400),
    sizeGb: Number(r.download_gb) || 0, fit: String(r.verdict || ""), fitWords: String(r.words || ""), installed: r.installed === true, recommended: r.recommended === true, experimental: r.experimental === true,
  }));
  catalogCache = { at: Date.now(), models: models.length ? models : FALLBACK, whole: models.length > 0 };
  return catalogCache;
}
/** How Strata names its installed models: the family's tag, then the size ("qwen4-35b-a3b-ud-q4_k_xl"). The first
 *  family, Qwen3.8-Flash-Next, has no tag ("q2_0"). For when the catalog can't be read. */
const FAMILY_TAGS: [tag: string, family: string][] = [
  ["qwen4-35b-a3b-", "qwen4-35b-a3b"], ["inkling-2-mini-", "inkling-2-mini"], ["ling-3.2-air-", "ling-3.2-air"], ["hy4-flash-", "hy4-flash"],
  ["ornith-1.5-35b-a3b-", "ornith"], ["qwen36-", "qwen36"], ["unsloth-", "unsloth"], ["swift-", "swift"], ["coder-", "coder"], ["gyro-", "gyro"], ["nvfp4-", "nvfp4"],
];
/** What to launch for an installed model's id: the catalog's family and size; without the catalog, the id taken
 *  apart by its family's tag (a size can have dashes of its own, "ud-q4_k_xl", so not just the id's last part). */
async function specOf(id: string): Promise<{ family: string; model: string }> {
  const low = id.toLowerCase(), m = (await catalog()).models.find((x) => x.id.toLowerCase() === low);
  if (m) return { family: m.family, model: m.model };
  const known = FAMILY_TAGS.find(([tag]) => low.startsWith(tag));
  return known ? { family: known[1], model: id.slice(known[0].length) } : { family: "qwen", model: id };
}

// ---- How far a download really is ---------------------------------------------------------------------------------------

let modelsDir: string | null = null;
/** Where Strata keeps its model files (it says so itself; asked once). */
async function strataModelsDir(): Promise<string> {
  if (modelsDir === null) {
    const d = jsonOf((await strata(["models", "explain", "Compact", "--family", "qwen4-35b-a3b", "--output", "json"])).out);
    modelsDir = typeof d?.data_dir === "string" && d.data_dir ? path.join(d.data_dir, "models") : "";
  }
  return modelsDir;
}
/** The file being downloaded now, and how much of it is here. Strata prints its progress only every tenth, and a
 *  download in pieces reserves the file's room ahead, so neither its lines nor the file's size say this: the list
 *  of finished pieces beside the file does (<name>.part.chunks: { total, chunk, done: [[from, to), …] }). */
function downloadNow(dir: string): { file: string; done: number; total: number; /** Bytes of the model's files got before this one, and which file this is (1, 2…). */ before: number; nth: number } | null {
  let newest: { file: string; done: number; total: number; at: number; folder: string } | null = null;
  const look = (folder: string, depth: number) => {
    let names: fs.Dirent[] = [];
    try { names = fs.readdirSync(folder, { withFileTypes: true }); } catch { return; }
    for (const n of names) {
      const full = path.join(folder, n.name);
      if (n.isDirectory()) { if (depth < 3) look(full, depth + 1); continue; }
      if (!n.name.endsWith(".part.chunks")) continue;
      try {
        const d = JSON.parse(fs.readFileSync(full, "utf8")), at = fs.statSync(full).mtimeMs, total = Number(d.total), chunk = Number(d.chunk);
        if (!(total > 0) || !(chunk > 0) || !Array.isArray(d.done)) continue;
        const done = Math.min(total, d.done.reduce((sum: number, r: any) => sum + (Number(r?.[1]) - Number(r?.[0]) || 0) * chunk, 0));
        if (!newest || at > newest.at) newest = { file: n.name.slice(0, -".part.chunks".length), done, total, at, folder };
      } catch { /* being written this moment: read next time */ }
    }
  };
  if (dir) look(dir, 0);
  const now = newest as { file: string; done: number; total: number; at: number; folder: string } | null;
  // (One not touched for two minutes is a download that was given up, not this one.)
  if (!now || Date.now() - now.at > 120_000) return null;
  // A model is several files, got one after the other: the ones beside this one that are whole (no ".part" left, and
  // big enough to be a model file, not a note Strata keeps) are what came before it.
  let before = 0, nth = 1;
  try {
    for (const n of fs.readdirSync(now.folder)) {
      if (/\.(part|chunks|src|done|json|txt)$/i.test(n)) continue;
      const size = fs.statSync(path.join(now.folder, n)).size;
      if (size > 50e6) { before += size; nth++; }
    }
  } catch { /* only this file's figures then */ }
  return { file: now.file, done: now.done, total: now.total, before, nth };
}
const WORD = /^[\w.\-]{1,60}$/;
/** A model is started with a set context and one request at a time. Left to itself Strata takes two requests at once,
 *  and the memory two conversations of 131k tokens need no longer fits a 24 GB card beside the model: measured on an
 *  RTX 4090 with Qwen4 Balanced, 4 GB then spilled into shared system memory and answers came at 0.1 tokens a second.
 *  With one request it fits: 97 tokens a second at 32k and at 131k alike. */
const launchArgs = (family: string, model: string) => ["launch", ...(family ? ["--family", family] : []), "--model", model,
  "--context", String(strataContext()), "--parallel", "1", ...(localPort() && localPort() !== 8080 ? ["--port", String(localPort())] : [])];

// ---- Getting and running a model ----------------------------------------------------------------------------------------

/** `file`, `done`, `total`, `rate`: the file being downloaded now, its bytes here and in all, and bytes a second.
 *  A model is several files got one after the other: `nth` is which one this is, `allDone` the bytes of all of them
 *  here so far, `allTotal` the model's whole download as Strata's catalog gives it (0: not known). */
interface Job { family: string; model: string; phase: "running" | "paused" | "done" | "error"; line: string; pct: number | null; file: string; done: number; total: number; rate: number; nth?: number; allDone?: number; allTotal?: number; log: string[]; error: string; started: number }
// (Kept on globalThis, so a server that loads this file again while developing still knows the download under way.)
const live: { job: Job | null; child: ChildProcess | null; watch?: ReturnType<typeof setInterval> } = ((globalThis as any).__strataJob ||= { job: null, child: null });

/** Looks every two seconds at how far the job's download is, until the job ends. */
function watchJob(mine: Job) {
  clearInterval(live.watch);
  const seen: [at: number, done: number][] = [];
  let forFile = "", whole = 0;
  const watch = live.watch = setInterval(async () => {
    if (mine.phase !== "running") return clearInterval(watch);
    const now = downloadNow(await strataModelsDir());
    if (!now) { if (mine.file) Object.assign(mine, { file: "", done: 0, total: 0, rate: 0, pct: null, nth: 0, allDone: 0, allTotal: 0 }); seen.length = 0; return; }
    if (now.file !== mine.file) seen.length = 0;
    seen.push([Date.now(), now.done]);
    // (Pieces finish in bursts, 16 at a time: the speed is taken over three minutes, so it doesn't read 0 between them.)
    while (seen.length > 2 && seen[0][0] < Date.now() - 180_000) seen.shift();
    const secs = (seen[seen.length - 1][0] - seen[0][0]) / 1000;
    // The whole download: what was here before this file, and what the catalog says is still missing as this file
    // starts (its figure is what is left to get, this file included, so it is asked afresh for each file).
    if (now.file !== forFile) {
      forFile = now.file;
      catalogCache = null;
      const left = ((await catalog()).models.find((m) => m.family === mine.family && m.model.toLowerCase() === mine.model.toLowerCase())?.sizeGb || 0) * 1e9;
      whole = left >= now.total * 0.99 ? now.before + left : 0;
    }
    Object.assign(mine, { file: now.file, done: now.done, total: now.total, nth: now.nth, allDone: now.before + now.done, allTotal: whole,
      pct: (now.done / now.total) * 100, rate: secs > 20 ? Math.max(0, (now.done - seen[0][1]) / secs) : 0 });
  }, 2000);
  watch.unref();
  return watch;
}
// (This file loaded again while a download runs: it is watched by this copy's code from here on.)
if (live.job?.phase === "running") watchJob(live.job);

/** Downloads what the model still needs and serves it, in the background; the job says how far it is: Strata's last
 *  line, and while a file downloads, how much of it is here. */
function launch(family: string, model: string, restart: boolean) {
  if (live.job?.phase === "running") return;
  const mine: Job = live.job = { family, model, phase: "running", line: "Starting…", pct: null, file: "", done: 0, total: 0, rate: 0, log: [], error: "", started: Date.now() };
  const watch = watchJob(mine);
  let child: ChildProcess;
  // --yes never restarts a model that is serving other choices; --restart does (asked for by a click on Run).
  try { child = spawnStrata([...launchArgs(family, model), "--yes", "--no-tui", ...(restart ? ["--restart"] : [])]); }
  catch (e) { mine.phase = "error"; mine.error = errMsg(e); return; }
  live.child = child;
  const keep = (chunk: Buffer) => {
    for (const raw of chunk.toString("utf8").split(/[\r\n]+/)) {
      const line = raw.replace(/^\s*\[[!X]\]\s*/, "").trim().slice(0, 300);
      if (!line) continue;
      mine.line = line;
      mine.log.push(line);
      const of = line.match(/([\d.]+) of ([\d.]+) GB/), pct = line.match(/(\d{1,3}(?:\.\d+)?)\s?%/);
      if (!mine.file) mine.pct = of && Number(of[2]) ? Math.min(100, (Number(of[1]) / Number(of[2])) * 100) : pct ? Math.min(100, Number(pct[1])) : /download/i.test(line) ? mine.pct : null;
    }
    mine.log.splice(0, Math.max(0, mine.log.length - 40));
  };
  child.stdout?.on("data", keep);
  child.stderr?.on("data", keep);
  child.on("error", (e) => { mine.phase = "error"; mine.error = errMsg(e); });
  child.on("close", async (code) => {
    if (live.child === child) live.child = null;
    clearInterval(watch);
    installedCache = null; catalogCache = null;
    if (mine.phase !== "running") return;
    if (code === 0 && await up()) {
      mine.phase = "done";
      // Remembered: this is the model started with the planner when Settings says Strata starts by itself.
      writeSettings({ strataModel: `${family}/${model}` });
      return;
    }
    mine.phase = "error";
    // (Exit 0 without a server: Strata got the files but has no engine for this computer; its last lines say so.)
    mine.error = mine.log.slice(-2).join(" ") || `Strata stopped (exit code ${code}).`;
  });
}

/** Stops the model Strata serves, and waits until it's out of memory. */
export async function stopStrata(): Promise<void> {
  if (!localPort() || !strataBin()) throw new Error("Strata has a model loaded and can't be stopped from here. Stop it first: two models at once don't fit the graphics card.");
  const r = await strata(["launch", "--stop"], 200_000);
  if (r.code !== 0 || await up()) throw new Error((r.err || r.out).trim().slice(-300) || "Strata couldn't stop its model, so no other was loaded.");
}

/** Starts the model last run here, if Strata is installed and serves nothing. For the start of the planner. */
export async function ensureStrata() {
  const [family, model] = readSettings().strataModel.split("/");
  if (!model || !localPort() || !strataBin() || live.job?.phase === "running" || await up()) return;
  if ((await loadedLocal()).length) return; // Ollama has a model loaded: never a second one beside it
  console.log(`Strata is installed but serves nothing; starting ${model}.`);
  launch(family, model, false);
}

// ---- Installing Strata itself -------------------------------------------------------------------------------------------

/** The install command Strata's README gives for this system (its Terminal: no administrator rights, in your own folder). */
const INSTALL_COMMAND = process.platform === "win32"
  ? "irm -TimeoutSec 120 https://github.com/Niko1221/Strata/releases/latest/download/install.ps1 | iex"
  : "curl -fsSL --connect-timeout 15 --max-time 120 https://github.com/Niko1221/Strata/releases/latest/download/install.sh -o install.sh && sh install.sh";
const install = { phase: "idle" as "idle" | "running" | "done" | "error", log: [] as string[], error: "", started: 0 };

/** Runs Strata's own Windows install command in the background (hidden window), keeping the last lines it prints. */
function installStrata() {
  if (install.phase === "running") return;
  Object.assign(install, { phase: "running", log: [], error: "", started: Date.now() });
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", INSTALL_COMMAND], { windowsHide: true });
  const keep = (chunk: Buffer) => {
    for (const line of chunk.toString("utf8").split(/\r?\n/)) if (line.trim()) install.log.push(line.trim().slice(0, 300));
    install.log.splice(0, Math.max(0, install.log.length - 30));
  };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);
  child.on("error", (e) => { install.phase = "error"; install.error = errMsg(e); });
  child.on("close", (code) => {
    if (install.phase !== "running") return;
    version = null; installedCache = null; catalogCache = null; modelsDir = null;
    if (strataBin()) { install.phase = "done"; return; }
    install.phase = "error";
    install.error = code === 0 ? "The installer finished, but Strata wasn't found. Try the installer from its releases page." : install.log.slice(-1)[0] || `The installer stopped (exit code ${code}).`;
  });
}

// ---- The routes -------------------------------------------------------------------------------------------------------

/** /api/strata…: see the top of the file. */
export async function handleStrata(req: Req, res: Res, p: string) {
  const method = req.method || "GET", body = method === "GET" ? null : await readJson(req);
  const send = (status: number, b: unknown) => sendJson(res, status, b);
  if (method === "GET" && p === "/api/strata") {
    const installed = !!strataBin(), isUp = await up();
    const [ver, models, names, gpu, cat, context] = await Promise.all([installed ? strataVersion() : "", installedModels(), isUp ? serving() : [], gpuInfo(), installed ? catalog() : { models: [] as CatalogModel[], whole: false }, isUp ? servedContext() : 0]);
    const have = new Set(models.map((m) => m.id.toLowerCase())), job = live.job;
    return send(200, {
      installed, version: ver, running: isUp, serving: names, url: strataUrl(), managed: !!localPort(), gpu,
      // The context the running model has, and the one a model is started with (they differ after the setting changed).
      context, wanted: strataContext(),
      models: await Promise.all(models.map(async (m) => ({ ...m, ...(await specOf(m.id)) }))),
      // Strata's catalog for this computer; `whole` false: it couldn't be read, and only the Qwen4 builds are listed.
      catalog: cat.models.map((m) => ({ ...m, installed: m.installed || have.has(m.id.toLowerCase()) })), catalogWhole: cat.whole,
      last: readSettings().strataModel,
      job: job && (({ log, ...rest }) => ({ ...rest, log: log.slice(-6) }))(job),
      install: { ...install, command: INSTALL_COMMAND, canRun: process.platform === "win32" },
    });
  }
  if (method !== "POST") return send(404, { error: "Not found" });
  if (p === "/api/strata/install") {
    if (process.platform !== "win32") return send(400, { error: `Run this in a terminal: ${INSTALL_COMMAND}` });
    installStrata();
    return send(200, { ok: true });
  }
  if (!strataBin()) return send(409, { error: "Strata isn't installed yet." });
  if (!localPort()) return send(409, { error: "STRATA_URL points at another computer: models are started and stopped there." });
  // Paused: the download's program is ended, and the job stays, with how far it was. Strata keeps the finished pieces
  // beside the file (up to 16 pieces under way, about half a gigabyte, are fetched again), so Resume, which is Run
  // again, goes on from there.
  if (p === "/api/strata/pause") {
    if (live.job?.phase !== "running" || !live.child) return send(409, { error: "Nothing is downloading." });
    live.job.phase = "paused"; live.job.rate = 0;
    killTree(live.child); live.child = null;
    return send(200, { ok: true });
  }
  if (p === "/api/strata/stop") {
    if (live.job?.phase === "paused") { live.job.phase = "error"; live.job.error = "Cancelled"; return send(200, { ok: true }); }
    if (live.child) { if (live.job) { live.job.phase = "error"; live.job.error = "Cancelled"; } killTree(live.child); live.child = null; }
    const r = await strata(["launch", "--stop"], 200_000);
    return r.code === 0 ? send(200, { ok: true }) : send(500, { error: (r.err || r.out).trim().slice(-300) || "Strata couldn't stop it." });
  }
  const family = String(body?.family || "").trim(), model = String(body?.model || "").trim();
  if (!WORD.test(model) || (family && !WORD.test(family))) return send(400, { error: "That isn't a model name. Strata's names look like Compact, Balanced or q2_0, with the family before it if several have that size." });
  // What getting and running it would do: its full name, its size and what would be downloaded. Strata names the
  // models it has when the name is wrong.
  if (p === "/api/strata/plan") {
    const r = await strata([...launchArgs(family, model), "--plan", "--output", "json"], 90_000), d = jsonOf(r.out);
    if (!d?.ok) return send(400, { error: String(d?.error?.message || r.err.trim() || "Strata couldn't work that out.").slice(0, 900) });
    const plan = d.plan || {};
    return send(200, {
      family: String(plan.model?.family || family), model: String(plan.model?.model || model), title: String(plan.model?.title || model),
      sizeGb: Number(plan.model?.model_gb) || 0, download: String(plan.download?.text || ""), warnings: (Array.isArray(plan.warnings) ? plan.warnings : []).map(String).slice(0, 6),
    });
  }
  if (p === "/api/strata/run") {
    if (live.job?.phase === "running") return send(409, { error: `Strata is busy with ${live.job.model}. Wait for it, or cancel it.` });
    launch(family, model, true);
    return send(202, { ok: true });
  }
  send(404, { error: "Not found" });
}
