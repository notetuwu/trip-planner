// Getting big files over HTTP for Settings → Map data (server/maps/index.ts): a download goes on where a partial one
// stopped (a `.part` file beside it, asked for the rest with Range), keeps to the speed limit, and is checked against
// an MD5 when the source publishes one. Files of 100 GB and more: nothing is held in memory, and a break-off is just a
// pause, as the next try asks for the rest.
//
// The speed limit is one budget for everything map data downloads in the background (a whole file, or the height
// map's tiles of an area saved for offline), read for every piece so a change applies at once.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export interface Got { done: number; total: number; rate: number }
export const HEADERS = { "user-agent": "Trip planner map data" };

/** Room map data always leaves free on its drive. */
const KEEP_FREE = 10e9;
/** An error when `bytes` more wouldn't leave that. (A drive that can't say how much is free: no check.) */
export function roomFor(folder: string, bytes: number): void {
  let free = Infinity;
  try { const s = fs.statfsSync(fs.existsSync(folder) ? folder : path.parse(folder).root); free = s.bavail * s.bsize; } catch { /* can't say */ }
  if (free - bytes < KEEP_FREE) throw new Error(`Not enough room on the drive: it needs ${Math.ceil((bytes + KEEP_FREE) / 1e9)} GB, ${Math.floor(free / 1e9)} GB are free.`);
}
/** What came isn't what it should be. Trying again soon would only download it all again: `damaged` says to wait longer. */
const damaged = (message: string) => Object.assign(new Error(message), { damaged: true as const });

/** The pace all background downloads share: bytes a second (0: none), and when the next piece may come. */
let next = 0;
/** Waits as long as the limit wants after `bytes` came. */
export async function pace(bytes: number, limit: number): Promise<void> {
  if (limit <= 0) { next = 0; return; }
  next = Math.max(next, Date.now() - 1000) + (bytes / limit) * 1000;
  const wait = next - Date.now();
  if (wait > 0) await new Promise((ok) => setTimeout(ok, wait));
}

/** The speed of what came lately: feed it pieces, ask it for bytes a second over the last few seconds. */
export function speedometer() {
  const seen: [number, number][] = [];
  return {
    add(n: number) { seen.push([Date.now(), n]); },
    rate() { const now = Date.now(); while (seen.length && seen[0][0] < now - 5000) seen.shift(); const span = Math.max(1, (now - (seen[0]?.[0] ?? now)) / 1000); return seen.reduce((a, [, n]) => a + n, 0) / span; },
  };
}

const AGAIN = 256 << 20;
/** Gets `url` to `dest`. `limit()`: bytes a second (0: none), asked for every piece. `tell` hears how far it is, about
 *  twice a second. Resolves once the whole file is in place under its own name; rejects when stopped (`signal`), when
 *  the server refuses, or when the file doesn't match `md5`. */
export async function getUrl(url: string, dest: string, opts: { signal: AbortSignal; limit: () => number; tell: (g: Got) => void; size?: number; md5?: string; sha256?: string }): Promise<void> {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
  // (After a power cut the last of it may never have reached the disk, though the file is that long. Found only by the
  // checksum at the end, all of it would have to come again: so the end of a big one is always got anew.)
  if (have > 4 * AGAIN) { have -= AGAIN; fs.truncateSync(part, have); }
  const r = await fetch(url, { headers: { ...HEADERS, ...(have ? { Range: `bytes=${have}-` } : {}) }, signal: opts.signal, redirect: "follow" });
  if (r.status === 416) have = fs.statSync(part).size; // (The part is whole already.)
  else if (!r.ok || !r.body) throw new Error(`${new URL(url).host} answered ${r.status} for ${path.basename(dest)}.`);
  // (Asked for the rest and given the whole file: begun again.)
  if (r.status === 200 && have) have = 0;
  const range = /\/(\d+)$/.exec(r.headers.get("content-range") || "")?.[1];
  const total = r.status === 416 ? have : range ? Number(range) : r.headers.get("content-length") ? have + Number(r.headers.get("content-length")) : opts.size || 0;
  // (What the source publishes is what's taken: one that sends on and on would fill the drive.)
  const most = opts.size || total;
  if (!most) { await r.body?.cancel().catch(() => {}); throw new Error(`${new URL(url).host} doesn't say how big ${path.basename(dest)} is.`); }
  const out = fs.createWriteStream(part, { flags: have && r.status === 206 ? "a" : "w" });
  const wrote = (chunk: Uint8Array) => new Promise<void>((ok, fail) => out.write(chunk, (e) => (e ? fail(e) : ok())));
  // (The drive full or unplugged: each write says so as well, but an error nobody listens for would end the planner.)
  out.on("error", () => {});
  let done = have, told = 0;
  const speed = speedometer();
  try {
    if (r.status !== 416) {
      const reader = r.body!.getReader();
      for (;;) {
        const { done: end, value } = await reader.read();
        if (end) break;
        if (done + value.length > most) { await reader.cancel().catch(() => {}); throw damaged(`${path.basename(dest)} is bigger than ${new URL(url).host} says it is.`); }
        await wrote(value);
        done += value.length;
        speed.add(value.length);
        await pace(value.length, opts.limit());
        if (Date.now() - told > 500) { told = Date.now(); opts.tell({ done, total, rate: speed.rate() }); roomFor(path.dirname(dest), 0); }
        if (opts.signal.aborted) throw new Error("Cancelled");
      }
    }
  } catch (e) {
    if ((e as { damaged?: true }).damaged) { await new Promise<void>((ok) => out.end(() => ok())); fs.rmSync(part, { force: true }); }
    throw e;
  } finally {
    if (!out.writableEnded) await new Promise<void>((ok) => out.end(() => ok()));
  }
  if (total && done < total) throw new Error(`The download of ${path.basename(dest)} broke off at ${Math.round((done / total) * 100)}%. It goes on from there.`);
  const want = opts.sha256 ? { algo: "sha256", sum: opts.sha256 } : opts.md5 ? { algo: "md5", sum: opts.md5 } : null;
  if (want) {
    opts.tell({ done, total: total || done, rate: 0 });
    const sum = await hashOf(part, want.algo, opts.signal);
    if (sum !== want.sum.toLowerCase()) { fs.rmSync(part, { force: true }); throw damaged(`${path.basename(dest)} arrived damaged (its checksum doesn't match). It was removed, to be downloaded again.`); }
  }
  fs.rmSync(dest, { force: true });
  fs.renameSync(part, dest);
  opts.tell({ done, total: total || done, rate: 0 });
}

/** The MD5 of a file, read as a stream (100 GB takes a while on a hard drive: about 10 minutes). */
export const md5Of = (file: string, signal?: AbortSignal) => hashOf(file, "md5", signal);
export function hashOf(file: string, algo: string, signal?: AbortSignal): Promise<string> {
  return new Promise((ok, fail) => {
    const h = crypto.createHash(algo), s = fs.createReadStream(file, { highWaterMark: 4 << 20 });
    signal?.addEventListener("abort", () => s.destroy(new Error("Cancelled")), { once: true });
    s.on("data", (c) => h.update(c)).on("error", fail).on("end", () => ok(h.digest("hex")));
  });
}
