// Restarting the planner from a portal (its Restart button for an app, see portal-app.ts): the server ends and a new
// copy takes its place, so changes to the program are picked up without going to its window or terminal. Run from the
// source folder, it's built again first when the source is newer than the build (as start.py does); if the build
// fails, nothing is restarted. The new copy runs on its own, without a terminal of its own: when the planner was
// started with start.py, that command ends.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { PACKAGED } from "./config";
import { startAgain } from "./update/install";

const SOURCES = ["web", "server", "shared", "index.html", "package.json", "vite.config.ts"];

function newest(file: string): number {
  let at = 0;
  try {
    const stat = fs.statSync(file);
    if (!stat.isDirectory()) return stat.mtimeMs;
    for (const name of fs.readdirSync(file)) if (name !== "node_modules") at = Math.max(at, newest(path.join(file, name)));
  } catch { /* gone: nothing newer there */ }
  return at;
}

function build(root: string): Promise<void> {
  return new Promise((resolve, reject) => {
    // (On Windows npm is a script: it's run through the shell.)
    const child = spawn(process.platform === "win32" ? "npm.cmd" : "npm", ["run", "build"], { cwd: root, shell: process.platform === "win32", windowsHide: true });
    let out = "";
    const keep = (chunk: Buffer) => { out = (out + chunk.toString("utf8")).slice(-2000); };
    child.stdout.on("data", keep); child.stderr.on("data", keep);
    child.on("error", (e) => reject(new Error(`The build couldn't be started (${e.message}).`)));
    child.on("close", (code) => {
      if (code === 0) return resolve();
      // What went wrong is where the output first says "error"; without that, its last lines.
      const lines = out.trim().split("\n"), at = lines.findIndex((l) => /error/i.test(l));
      reject(new Error(`The build failed, so the planner wasn't restarted:\n${(at >= 0 ? lines.slice(at, at + 6) : lines.slice(-8)).join("\n")}`));
    });
  });
}

let busy = false;
/** Gets the restart ready (building if needed) and says whether it built; the restart itself follows a moment after,
 *  so the answer still gets out. */
export async function restart(): Promise<{ rebuilt: boolean }> {
  const entry = process.argv[1] || "";
  // With hot reload (npm run dev) the server's files are loaded again as they change: there's nothing to restart.
  if (!PACKAGED && !/[\\/]dist[\\/]server[\\/]main\.js$/.test(entry)) throw new Error("The planner is running with hot reload: it picks up changes by itself.");
  if (busy) throw new Error("It's restarting already.");
  busy = true;
  try {
    let rebuilt = false;
    if (!PACKAGED) {
      const root = path.resolve(path.dirname(entry), "../..");
      if (Math.max(...SOURCES.map((s) => newest(path.join(root, s)))) > newest(entry)) { await build(root); rebuilt = true; }
    }
    setTimeout(() => { startAgain(process.execPath, PACKAGED ? ["--no-window"] : [entry]).catch((e) => { busy = false; console.error(`Restart failed: ${e?.message || e}`); }); }, 250);
    return { rebuilt };
  } catch (e) { busy = false; throw e; }
}
