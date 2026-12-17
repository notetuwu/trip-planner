// What kind of disk a map data folder is on (Settings → Map data says which piece wants an SSD), and how full it is.
// On Windows: the folder's drive letter → Get-Partition → Get-Disk → Get-PhysicalDisk's MediaType, asked once per
// letter and kept. Elsewhere, or when Windows can't say (a network drive, a USB stick, Storage Spaces): unknown.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { MapDisk } from "../../shared/maps";

type Kind = MapDisk["kind"];
const kinds = new Map<string, Kind | Promise<Kind>>();

const letterOf = (folder: string) => (process.platform === "win32" ? /^([a-z]):/i.exec(path.resolve(folder))?.[1]?.toUpperCase() || null : null);

function ask(letter: string): Promise<Kind> {
  const ps = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const cmd = `$d = Get-Partition -DriveLetter ${letter} -ErrorAction Stop | Get-Disk -ErrorAction Stop; (Get-PhysicalDisk | Where-Object DeviceId -eq "$($d.Number)" | Select-Object -First 1).MediaType`;
  return new Promise((ok) => {
    execFile(ps, ["-NoProfile", "-NonInteractive", "-Command", cmd], { windowsHide: true, timeout: 15_000 }, (_e, out) => {
      const s = String(out || "");
      ok(/\bSSD\b/i.test(s) ? "ssd" : /\bHDD\b/i.test(s) ? "hdd" : "unknown");
    });
  });
}

/** The kind of disk a folder is on, as far as it's known now (an answer still coming: unknown). */
export function kindOf(folder: string | null): Kind {
  const l = folder && letterOf(folder);
  if (!l) return "unknown";
  const k = kinds.get(l);
  return typeof k === "string" ? k : "unknown";
}

/** Asks Windows about these folders' disks (each drive once), waiting at most `ms` for the answers. */
export async function lookAt(folders: (string | null)[], ms = 6000): Promise<void> {
  const waits: Promise<Kind>[] = [];
  for (const f of folders) {
    const l = f && letterOf(f);
    if (!l) continue;
    let k = kinds.get(l);
    if (!k) { k = ask(l).then((x) => (kinds.set(l, x), x)); kinds.set(l, k); }
    if (typeof k !== "string") waits.push(k);
  }
  if (waits.length) await Promise.race([Promise.all(waits), new Promise((ok) => setTimeout(ok, ms).unref())]);
}

/** Free bytes and size of a folder's disk (the folder needn't exist yet). */
export function spaceOf(folder: string | null): { free: number | null; size: number | null } {
  if (!folder) return { free: null, size: null };
  try {
    let at = folder;
    while (!fs.existsSync(at) && path.dirname(at) !== at) at = path.dirname(at);
    const s = fs.statfsSync(at);
    return { free: s.bavail * s.bsize, size: s.blocks * s.bsize };
  } catch { return { free: null, size: null }; }
}

/** Two folders on the same drive (a move there is a rename, not a copy). */
export function sameDrive(a: string, b: string): boolean {
  try {
    let x = a; while (!fs.existsSync(x) && path.dirname(x) !== x) x = path.dirname(x);
    let y = b; while (!fs.existsSync(y) && path.dirname(y) !== y) y = path.dirname(y);
    return fs.statSync(x).dev === fs.statSync(y).dev;
  } catch { return false; }
}
