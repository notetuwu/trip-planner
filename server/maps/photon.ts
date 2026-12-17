// Search on the downloaded database (Settings → Map data → Set up search): Photon (https://github.com/komoot/photon),
// a Java program, answering on 127.0.0.1 only. index.ts asks for the steps through its queue and proxies the answers.
//
// - Java: Photon 1.x needs Java 21 or newer (its README: "photon requires Java, version 21+"). One that's here is used
//   (the portable one in <search folder>/java first, then JAVA_HOME, PATH, and the usual folders of Temurin, Microsoft
//   and Oracle); else a portable Temurin JRE (a zip from Adoptium, unpacked into <search folder>/java) or one installed
//   with winget.
// - Photon: the newest 1.x release's jar from GitHub, into <search folder>/photon, checked by the SHA-256 GitHub lists.
//   (The database is "photon-db-planet-1.0": graphhopper's page says it fits Photon's major release 1.)
// - Running it: `java -jar photon-1.x.jar serve -data-dir <search folder>/search -listen-ip 127.0.0.1 -listen-port N`
//   (the folder that holds photon_data), kept running while the planner runs: started again if it ends by itself, up to
//   3 times in 10 minutes, and ended with the planner.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { MapPhoton } from "../../shared/maps";
import { getUrl, HEADERS, roomFor, type Got } from "./fetch";

/** The Java Photon 1.x needs at least. */
export const JAVA_NEEDED = 21;
/** Photon's major version the downloaded database is for. */
const PHOTON_MAJOR = 1;
export const DEFAULT_PORT = 2322;

/** Where Photon's parts are, within the search piece's folder (the one holding search/photon_data). */
export const photonDirs = (folder: string) => ({ data: path.join(folder, "search"), java: path.join(folder, "search", "java"), jar: path.join(folder, "search", "photon") });

// ---- Java -------------------------------------------------------------------------------------------------------------

/** The major version in what `java -version` says ("1.8.0_402" → 8, "21.0.5" → 21). */
export function javaMajor(said: string): number | null {
  const m = /version "(\d+)(?:\.(\d+))?/.exec(said) || /(?:openjdk|java) (\d+)(?:\.(\d+))?/i.exec(said);
  if (!m) return null;
  const a = Number(m[1]);
  return a === 1 && m[2] ? Number(m[2]) : a;
}
const versionIn = (said: string) => /version "([^"]+)"/.exec(said)?.[1] || /(?:openjdk|java) ([\d.+]+)/i.exec(said)?.[1] || null;

function ask(java: string): Promise<string | null> {
  return new Promise((ok) => execFile(java, ["-version"], { windowsHide: true, timeout: 15_000 }, (e, out, err) => ok(e && !String(err) ? null : `${err}${out}`)));
}
const exe = process.platform === "win32" ? "java.exe" : "java";
/** java(.exe) in the bin folder of each folder directly inside `dir` (Program Files\Eclipse Adoptium\jdk-21…). */
function under(dir: string): string[] {
  try { return fs.readdirSync(dir).map((d) => path.join(dir, d, "bin", exe)).sort().reverse(); } catch { return []; }
}
/** The Javas worth asking, in this order: the portable one, JAVA_HOME, the one on PATH, the usual folders. */
function candidates(folder: string | null): string[] {
  const list: string[] = [];
  if (folder) list.push(...under(photonDirs(folder).java));
  if (process.env.JAVA_HOME) list.push(path.join(process.env.JAVA_HOME, "bin", exe));
  for (const d of (process.env.PATH || "").split(path.delimiter)) if (d) list.push(path.join(d.replace(/^"|"$/g, ""), exe));
  if (process.platform === "win32") {
    for (const pf of [process.env.ProgramFiles, process.env.ProgramW6432, "C:\\Program Files"]) {
      if (!pf) continue;
      for (const v of ["Eclipse Adoptium", "Microsoft", "Java", "Zulu", "Amazon Corretto"]) list.push(...under(path.join(pf, v)));
    }
  }
  return [...new Set(list)].filter((f) => fs.existsSync(f));
}

export interface JavaFound { found: string | null; version: string | null; portable: boolean }
/** The first Java here that's new enough (null found: none). */
export async function findJava(folder: string | null): Promise<JavaFound> {
  // (A test's own program stands in for Java and Photon both: no Java needs to be on the computer the tests run on.)
  if (process.env.MAPS_PHOTON_TEST_CMD) return { found: process.execPath, version: `${JAVA_NEEDED} (test)`, portable: false };
  const portableDir = folder ? photonDirs(folder).java : null;
  for (const java of candidates(folder)) {
    const said = await ask(java);
    const major = said ? javaMajor(said) : null;
    if (major !== null && major >= JAVA_NEEDED) return { found: java, version: versionIn(said!), portable: !!portableDir && java.startsWith(portableDir + path.sep) };
  }
  return { found: null, version: null, portable: false };
}

const arch = () => (process.arch === "arm64" ? "aarch64" : "x64");
const osName = () => (process.platform === "win32" ? "windows" : process.platform === "darwin" ? "mac" : "linux");

/** A portable Temurin JRE: the zip Adoptium lists (about 50 MB), checked by its SHA-256, unpacked into
 *  <search folder>/java. Nothing is installed. */
export async function portableJava(folder: string, signal: AbortSignal, tell: (g: Got) => void): Promise<void> {
  const api = `https://api.adoptium.net/v3/assets/latest/${JAVA_NEEDED}/hotspot?os=${osName()}&architecture=${arch()}&image_type=jre&vendor=eclipse`;
  const r = await fetch(api, { headers: HEADERS, signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) });
  if (!r.ok) throw new Error(`Adoptium answered ${r.status}.`);
  const list = await r.json() as { binary: { package: { link: string; size: number; checksum?: string; name: string } } }[];
  const pkg = list.map((x) => x.binary?.package).find((p) => p && /\.(zip|tar\.gz)$/.test(p.name));
  if (!pkg || !/^https:\/\/github\.com\/adoptium\//.test(pkg.link)) throw new Error("Adoptium lists no Java to download for this computer.");
  const dirs = photonDirs(folder), dl = path.join(dirs.java, "download");
  roomFor(folder, pkg.size * 3);
  fs.mkdirSync(dl, { recursive: true });
  const file = path.join(dl, pkg.name);
  await getUrl(pkg.link, file, { signal, limit: () => 0, size: pkg.size, sha256: pkg.checksum, tell });
  await unpack(file, dirs.java, signal);
  fs.rmSync(dl, { recursive: true, force: true });
}
function unpack(file: string, into: string, signal: AbortSignal): Promise<void> {
  const tar = process.platform === "win32" ? path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
  return new Promise((ok, fail) => {
    const p = spawn(tar, ["-xf", file, "-C", into], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    let err = "";
    p.stderr.on("data", (d) => { err += d; });
    signal.addEventListener("abort", () => p.kill(), { once: true });
    p.on("error", fail);
    p.on("close", (code) => (code === 0 ? ok() : fail(new Error(signal.aborted ? "Cancelled" : `Couldn't unpack Java. ${err.trim().slice(-300)}`))));
  });
}

/** Installs Temurin's JRE with winget (Windows asks for permission). Resolves with what went wrong ("" when winget
 *  says nothing did): the caller looks for Java again either way, as "installed already" is an exit code too. */
export function installJava(signal: AbortSignal): Promise<string> {
  if (process.platform !== "win32") return Promise.reject(new Error("Installing Java works on Windows only. Use Portable Java."));
  return new Promise((ok, fail) => {
    const p = spawn("winget", ["install", "--id", `EclipseAdoptium.Temurin.${JAVA_NEEDED}.JRE`, "-e", "--silent", "--accept-package-agreements", "--accept-source-agreements", "--disable-interactivity"], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let said = "";
    p.stdout.on("data", (d) => { said += d; }); p.stderr.on("data", (d) => { said += d; });
    signal.addEventListener("abort", () => p.kill(), { once: true });
    p.on("error", (e) => fail(new Error(`winget can't be started. ${e.message}`)));
    p.on("close", (code) => (signal.aborted ? fail(new Error("Cancelled")) : ok(code === 0 ? "" : `winget ended with ${code}. ${said.replace(/[\r\n\s\-\\|/█▒]+/g, " ").trim().slice(-200)}`)));
  });
}

// ---- Photon's jar -----------------------------------------------------------------------------------------------------

interface Release { tag_name: string; prerelease: boolean; draft: boolean; assets: { name: string; size: number; browser_download_url: string; digest?: string | null }[] }

/** The jar of Photon's newest 1.x release, into <search folder>/photon (older jars there go). Resolves with its version. */
export async function getJar(folder: string, signal: AbortSignal, tell: (g: Got) => void): Promise<string> {
  const r = await fetch("https://api.github.com/repos/komoot/photon/releases?per_page=30", { headers: { ...HEADERS, accept: "application/vnd.github+json" }, signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]) });
  if (!r.ok) throw new Error(`GitHub answered ${r.status}.`);
  const all = await r.json() as Release[];
  const fits = all.filter((x) => !x.prerelease && !x.draft && new RegExp(`^v?${PHOTON_MAJOR}\\.`).test(x.tag_name));
  let rel: Release | undefined, jar: Release["assets"][number] | undefined;
  for (const x of fits) { jar = x.assets.find((a) => /^photon-\d[\w.-]*\.jar$/.test(a.name) && !/opensearch|sources|javadoc/i.test(a.name)); if (jar) { rel = x; break; } }
  if (!rel || !jar) throw new Error(`GitHub lists no Photon ${PHOTON_MAJOR}.x release with a jar.`);
  if (!/^https:\/\/github\.com\/komoot\/photon\//.test(jar.browser_download_url)) throw new Error("GitHub pointed somewhere unexpected.");
  const dir = photonDirs(folder).jar, dest = path.join(dir, jar.name);
  if (!fs.existsSync(dest)) {
    roomFor(folder, jar.size);
    const sha = /^sha256:([0-9a-f]{64})$/i.exec(jar.digest || "")?.[1];
    await getUrl(jar.browser_download_url, dest, { signal, limit: () => 0, size: jar.size, sha256: sha, tell });
  }
  for (const f of fs.readdirSync(dir)) if (f !== jar.name && /\.jar$/.test(f)) fs.rmSync(path.join(dir, f), { force: true });
  return rel.tag_name.replace(/^v/, "");
}
/** The jar that's here (null: none yet). */
export function jarIn(folder: string): string | null {
  const dir = photonDirs(folder).jar;
  try { const f = fs.readdirSync(dir).find((x) => /^photon-[\w.-]+\.jar$/.test(x)); return f ? path.join(dir, f) : null; } catch { return null; }
}

// ---- Running it ---------------------------------------------------------------------------------------------------------

interface Run {
  proc: ChildProcess | null; state: MapPhoton["state"]; note: string; port: number | null;
  /** When it ended by itself lately (more than 3 in 10 minutes: given up). */
  deaths: number[]; want: boolean; log: string[]; timer: NodeJS.Timeout | null;
}
const me: Run = ((globalThis as any).__photon ||= { proc: null, state: "stopped", note: "", port: null, deaths: [], want: false, log: [], timer: null });
let exitHooked = false;

export const photonNow = () => ({ state: me.state, note: me.note, port: me.state === "running" ? me.port : null, pid: me.proc?.pid ?? null });

async function freePort(want: number): Promise<number> {
  const tryPort = (p: number) => new Promise<number | null>((ok) => { const s = net.createServer(); s.once("error", () => ok(null)); s.listen(p, "127.0.0.1", () => { const got = (s.address() as net.AddressInfo).port; s.close(() => ok(got)); }); });
  return (await tryPort(want)) ?? (await tryPort(0))!;
}

/** Ends a Photon an earlier run of the planner left (it was ended hard): only when that process is a Java. */
function endLeftover(pid: number | null | undefined) {
  if (!pid || pid === me.proc?.pid) return;
  try { process.kill(pid, 0); } catch { return; }
  if (process.platform === "win32") {
    execFile("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { windowsHide: true }, (_e, out) => { if (/"javaw?\.exe"/i.test(String(out))) { try { process.kill(pid); } catch { /* gone */ } } });
  }
}

export interface PhotonStart { java: string; jar: string; folder: string; port: number | null; leftover?: number | null; onStarted: (port: number, pid: number) => void }

/** Starts Photon and keeps it running (again when it ends by itself), until `stopPhoton`. */
export async function startPhoton(o: PhotonStart): Promise<void> {
  if (me.proc) return;
  endLeftover(o.leftover);
  me.want = true; me.deaths = []; me.note = "";
  if (!exitHooked) { exitHooked = true; process.on("exit", () => { try { me.proc?.kill(); } catch { /* gone */ } }); }
  await launch(o);
}

async function launch(o: PhotonStart) {
  if (!me.want) return;
  const dirs = photonDirs(o.folder);
  if (!fs.existsSync(path.join(dirs.data, "photon_data"))) { me.state = "error"; me.note = "The search database isn't in its folder."; me.want = false; return; }
  const port = await freePort(o.port || DEFAULT_PORT);
  me.port = port; me.state = "starting"; me.log = [];
  const args = ["serve", "-data-dir", dirs.data, "-listen-ip", "127.0.0.1", "-listen-port", String(port)];
  // (A test stands in its own program for Java and the jar.)
  const test = process.env.MAPS_PHOTON_TEST_CMD ? JSON.parse(process.env.MAPS_PHOTON_TEST_CMD) as string[] : null;
  const [cmd, ...pre] = test || [o.java, "-jar", o.jar];
  const p = spawn(cmd, [...pre, ...args], { cwd: dirs.data, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  me.proc = p;
  const hear = (d: Buffer) => { for (const l of String(d).split(/\r?\n/)) if (l.trim()) me.log.push(l.trim()); if (me.log.length > 40) me.log.splice(0, me.log.length - 40); };
  p.stdout!.on("data", hear); p.stderr!.on("data", hear);
  p.on("error", (e) => { me.log.push(e.message); });
  p.on("close", (code) => {
    if (me.proc !== p) return;
    me.proc = null;
    if (me.timer) { clearTimeout(me.timer); me.timer = null; }
    if (!me.want) { me.state = "stopped"; me.port = null; return; }
    const last = me.log.filter((l) => /error|exception|fail/i.test(l)).at(-1) || me.log.at(-1) || `It ended with ${code}.`;
    const now = Date.now();
    me.deaths = [...me.deaths.filter((t) => now - t < 600_000), now];
    if (me.deaths.length > 3) { me.state = "error"; me.note = last.slice(0, 300); me.port = null; me.want = false; return; }
    me.state = "starting"; me.note = "";
    me.timer = setTimeout(() => { me.timer = null; void launch(o); }, 5000);
    me.timer.unref();
  });
  if (p.pid) o.onStarted(port, p.pid);
  // Running once it answers (a planet's database takes a while to open).
  const began = Date.now();
  const look = async () => {
    if (me.proc !== p) return;
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api?q=berlin&limit=1`, { signal: AbortSignal.timeout(5000) });
      if (r.status < 500) { me.state = "running"; me.deaths = me.deaths.filter((t) => Date.now() - t < 600_000); return; }
    } catch { /* not yet */ }
    if (Date.now() - began > 15 * 60_000) { me.want = false; me.note = "Search didn't answer within 15 minutes."; p.kill(); me.state = "error"; return; }
    setTimeout(() => void look(), 1500).unref();
  };
  setTimeout(() => void look(), 800).unref();
}

/** Ends Photon (it stays set up). */
export function stopPhoton(): Promise<void> {
  me.want = false;
  if (me.timer) { clearTimeout(me.timer); me.timer = null; }
  const p = me.proc;
  if (!p) { if (me.state !== "error") me.state = "stopped"; me.port = null; return Promise.resolve(); }
  return new Promise((ok) => {
    const t = setTimeout(() => { try { p.kill("SIGKILL"); } catch { /* gone */ } }, 10_000);
    p.once("close", () => { clearTimeout(t); me.state = "stopped"; me.port = null; ok(); });
    p.kill();
  });
}

/** Photon's last words, for an error shown in Settings. */
export const photonLog = () => me.log.slice(-10).join(os.EOL);
/** Marks an error found before Photon could start (no Java, no jar). */
export function photonError(note: string) { me.state = "error"; me.note = note; me.want = false; }
export function photonClear() { if (!me.proc) { me.state = "stopped"; me.note = ""; } }
