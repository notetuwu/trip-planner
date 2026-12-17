// Moving a piece of map data to another folder (Settings → Map data, a piece's folder changed with "Move the files"):
// on the same drive a rename, else a copy of every file (with progress, room checked first) and then the old ones
// deleted. A copy broken off leaves the old files as they were; what was copied stays and is overwritten next time.
import fs from "node:fs";
import path from "node:path";
import { roomFor, speedometer, type Got } from "./fetch";
import { sameDrive } from "./disks";

function walk(dir: string, out: { file: string; size: number }[] = []) {
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) walk(p, out); else if (d.isFile()) out.push({ file: p, size: fs.statSync(p).size });
  }
  return out;
}

/** Moves the folder `from` (and all in it) to `to`, merging into what's there. */
export async function moveTree(from: string, to: string, signal: AbortSignal, tell: (g: Got) => void): Promise<void> {
  if (!fs.existsSync(from)) return;
  if (path.resolve(from).toLowerCase() === path.resolve(to).toLowerCase()) return;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  if (!fs.existsSync(to) && sameDrive(from, path.dirname(to))) {
    try { fs.renameSync(from, to); return; } catch { /* copied instead */ }
  }
  const files = walk(from);
  const total = files.reduce((n, f) => n + f.size, 0);
  roomFor(path.dirname(to), total);
  let done = 0, told = 0;
  const speed = speedometer();
  for (const f of files) {
    const dest = path.join(to, path.relative(from, f.file));
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    await new Promise<void>((ok, fail) => {
      const r = fs.createReadStream(f.file, { highWaterMark: 4 << 20 }), w = fs.createWriteStream(`${dest}.moving`);
      const stop = () => r.destroy(new Error("Cancelled"));
      signal.addEventListener("abort", stop, { once: true });
      r.on("data", (c) => {
        done += c.length; speed.add(c.length);
        if (Date.now() - told > 500) { told = Date.now(); tell({ done, total, rate: speed.rate() }); }
      });
      r.on("error", (e) => { w.destroy(); fail(e); });
      w.on("error", (e) => { r.destroy(); fail(e); });
      w.on("finish", () => { signal.removeEventListener("abort", stop); ok(); });
      r.pipe(w);
    }).catch((e) => { fs.rmSync(`${dest}.moving`, { force: true }); throw e; });
    fs.rmSync(dest, { force: true });
    fs.renameSync(`${dest}.moving`, dest);
  }
  tell({ done, total, rate: 0 });
  fs.rmSync(from, { recursive: true, force: true });
}
