// Photos and videos from a folder in someone's Archmarshal Drive, for the map's Photos layer. The folder's owner, or anyone
// it's shared with, copies an app link for it in Archmarshal ("https://<computer>.ts.net:8443/app#<token>"); that link is
// what the trip keeps. Archmarshal checks the token on every request against what that person may see right now, so a
// link stops working the moment the share is taken away or the link is revoked.
//
// Archmarshal's listing doesn't say where or when a picture was taken, so that's read from the start of each file (a
// JPEG's EXIF block, a video's header), in the background, and kept: each file is read once. Thumbnails (Archmarshal makes
// them, iPhone HEIC pictures too) and originals come through the planner, so the token stays on this computer. Where the
// link allows it, photos can be uploaded into the folder.
import crypto from "node:crypto";
import { Readable } from "node:stream";
import { errMsg } from "../config";
import { type Link, asked, explain, getJson, isArchmarshalLink, linkOf, parseArchLink } from "../sync/archmarshal";
import { diskCache } from "../util/disk-cache";
import { type Req, type Res, sendJson } from "../util/http";
import { readExif } from "./exif";
import { VIDEO_CARD } from "./local-photos";
import type { Photo, PhotoList } from "./photos";
import { readVideoHeader, timeFromName } from "./video-header";

export { parseArchLink };
export const isArchmarshalFolder = isArchmarshalLink;

const IMG = /\.(jpe?g|png|webp|gif|avif)$/i, JPEG = /\.jpe?g$/i, VID = /\.(mp4|m4v|mov|webm)$/i, HEIC = /\.(heic|heif)$/i;
const MAX_AGE = 60 * 60_000, MAX_PHOTOS = 3000, MAX_DEPTH = 2;
const EXIF_BYTES = 128 * 1024;
const WORKERS = 3, RETRY_AFTER = 10 * 60_000;

interface Meta { t?: string; author?: string; lat?: number; lng?: number; dur?: number }
/** By the link's hash (the token isn't written to the planner's caches as it is). */
const cache = diskCache<PhotoList & { drive?: string }>("archmarshal-photos.json");
/** What was read from each file, by "<link hash>|<path>|<size>|<changed>": not read again while the file is as it was. */
const metas = diskCache<Meta>("archmarshal-photo-meta.json");
const keyOf = (link: string) => crypto.createHash("sha256").update(link.trim()).digest("hex").slice(0, 32);

interface Entry { name: string; dir: boolean; size: number; mtime: number; ctime: number }

async function list(l: Link, drive: string, dir: string, depth: number, out: Photo[], stats: { total: number; upload?: boolean }) {
  const got = await getJson(l, "list", { drive, dir });
  if (!depth) stats.upload = !!got.upload;
  const entries: Entry[] = Array.isArray(got.entries) ? got.entries : [];
  const folders: string[] = [];
  for (const e of entries) {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.dir) { folders.push(rel); continue; }
    const video = VID.test(e.name);
    if (!video && !IMG.test(e.name) && !HEIC.test(e.name)) continue;
    stats.total++;
    if (out.length >= MAX_PHOTOS) continue;
    const t = timeFromName(e.name), up = e.ctime || e.mtime ? new Date(e.ctime || e.mtime).toISOString().slice(0, 19) : "";
    out.push({ id: rel, name: e.name, t, ...(!t && up ? { up } : {}), ...(dir ? { dir } : {}), ...(e.size ? { size: e.size } : {}), thumb: "", ...(video ? { video: true as const } : {}), _m: e.mtime } as Photo);
  }
  if (depth < MAX_DEPTH) for (const f of folders) await list(l, drive, f, depth + 1, out, stats);
}

/** A file's bytes from `start`, at most `len` of them (null past its end). */
async function readRange(l: Link, drive: string, path: string, start: number, len: number): Promise<Buffer | null> {
  const [url, init] = asked(l, "file", { drive, path }, { Range: `bytes=${start}-${start + len - 1}` });
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(60000) });
  if (res.status === 416 || !res.body) return null;
  if (!res.ok && res.status !== 206) throw Object.assign(new Error(`HTTP ${res.status}`), res.status === 429 ? { retryAfter: 30 } : {});
  // (A server that ignores the range sends the whole file: only what's asked for is read.)
  const chunks: Buffer[] = [];
  let got = 0;
  const reader = res.body.getReader();
  while (got < len) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(Buffer.from(value)); got += value.length;
  }
  await reader.cancel().catch(() => {});
  return Buffer.concat(chunks).subarray(0, len);
}

async function readMeta(l: Link, drive: string, p: Photo): Promise<Meta> {
  if (p.video) {
    const h = await readVideoHeader((start, len) => readRange(l, drive, p.id, start, len));
    return { ...(h.t ? { t: h.t } : {}), ...(h.lat != null ? { lat: h.lat, lng: h.lng } : {}), ...(h.dur ? { dur: h.dur } : {}) };
  }
  const buf = await readRange(l, drive, p.id, 0, EXIF_BYTES), x = buf ? readExif(buf) : {};
  return { ...(x.t ? { t: x.t } : {}), ...(x.lat != null ? { lat: x.lat, lng: x.lng } : {}), ...(x.author ? { author: x.author } : {}) };
}

const metaKey = (link: string, p: Photo) => `${keyOf(link)}|${p.id}|${p.size || 0}|${(p as Photo & { _m?: number })._m || 0}`;
const readable = (p: Photo) => !!p.video || JPEG.test(p.name);
const queue: { link: string; p: Photo }[] = [];
const queued = new Set<string>(), failedAt = new Map<string, number>();
let workers = 0;

async function work() {
  for (let job = queue.shift(); job; job = queue.shift()) {
    const key = metaKey(job.link, job.p), hit = cache.data[keyOf(job.link)];
    try {
      if (!hit?.drive) throw new Error("The folder isn't listed.");
      metas.data[key] = await readMeta(linkOf(job.link), hit.drive, job.p); metas.save(); queued.delete(key);
    } catch (e) {
      const wait = (e as { retryAfter?: number }).retryAfter;
      if (wait) { queue.push(job); await new Promise((r) => setTimeout(r, wait * 1000)); continue; }
      queued.delete(key); failedAt.set(key, Date.now());
      console.error(`Reading an Archmarshal file's details failed: ${errMsg(e)}`);
    }
  }
}

/** The list with what the files themselves said filled in, and how many are still to be read (in the background). */
function withMeta(link: string, l: PhotoList): PhotoList {
  let pending = 0;
  const enc = encodeURIComponent(link);
  const photos = l.photos.map((p): Photo => {
    const key = metaKey(link, p), m = metas.data[key];
    if (!m && readable(p) && Date.now() - (failedAt.get(key) || 0) > RETRY_AFTER) {
      pending++;
      if (!queued.has(key)) { queued.add(key); queue.push({ link, p }); }
    }
    const { _m: _, ...rest } = p as Photo & { _m?: number };
    // (The size comes last, "=s220", like a Google thumbnail's: the page swaps it for the one it needs.)
    const out: Photo = { ...rest, ...m, t: m?.t || p.t, thumb: `/api/photos/thumb?folder=${enc}&id=${encodeURIComponent(p.id)}&px=s220` };
    if (out.t) delete out.up;
    return out;
  });
  while (queue.length && workers < WORKERS) { workers++; work().finally(() => { workers--; }); }
  photos.sort((a, b) => (a.t ? 0 : 1) - (b.t ? 0 : 1) || a.t.localeCompare(b.t) || a.name.localeCompare(b.name));
  const { drive: _d, ...rest } = l as PhotoList & { drive?: string };
  return { ...rest, photos, ...(pending ? { pending } : {}) };
}

/** The photos and videos in the linked folder (and its folders, two levels down). Throws with a reason the page can show. */
export async function listArchmarshal(link: string, refresh = false): Promise<PhotoList> {
  const l = linkOf(link), k = keyOf(link), hit = cache.data[k];
  if (hit && !refresh && Date.now() - hit.at < MAX_AGE) return withMeta(link, hit);
  const photos: Photo[] = [], stats: { total: number; upload?: boolean } = { total: 0 };
  let name = "", drive = "";
  try {
    const state = await getJson(l, "state", {});
    const top = Array.isArray(state.drives) ? state.drives[0] : null;
    if (!top?.id) throw new Error("This link doesn't open a folder any more.");
    drive = String(top.id); name = String(top.name || "");
    await list(l, drive, "", 0, photos, stats);
  } catch (e) { if (hit) return withMeta(link, hit); throw new Error(errMsg(e)); }
  const out = { folder: k, name, at: Date.now(), photos, total: stats.total, truncated: stats.total > photos.length, drive, ...(stats.upload ? { upload: true } : {}) };
  cache.data[k] = out; cache.save();
  return withMeta(link, out);
}

/** A photo of a folder that was listed before: nothing else is asked of Archmarshal for the page. */
function listed(link: string, id: string) {
  const hit = cache.data[keyOf(link)], p = hit?.photos.find((x) => x.id === id);
  return p && hit?.drive ? { p, drive: hit.drive } : null;
}

function pipe(r: Response, res: Res, headers: Record<string, string>) {
  res.writeHead(r.status === 206 ? 206 : 200, { ...headers, "Cache-Control": "private, max-age=86400" });
  Readable.fromWeb(r.body as any).on("error", () => res.destroy()).pipe(res);
}

/** The file itself, with the parts a browser asks for (how a video is played and sought in). An iPhone picture, which
 *  browsers can't show, is Archmarshal's big JPEG of it. */
export async function archmarshalFile(link: string, id: string, res: Res, range = ""): Promise<void> {
  const hit = listed(link, id);
  if (!hit) return sendJson(res, 404, { error: "That photo isn't in the folder." });
  if (HEIC.test(hit.p.name)) return archmarshalThumb(link, id, 2048, res);
  const stop = new AbortController();
  res.on("close", () => stop.abort());
  const [url, init] = asked(linkOf(link), "file", { drive: hit.drive, path: id }, /^bytes=\d*-\d*$/.test(range) ? { Range: range } : {});
  const r = await fetch(url, { ...init, signal: stop.signal });
  if ((!r.ok && r.status !== 206) || !r.body) return sendJson(res, r.status === 416 ? 416 : 502, { error: explain(r.status, await r.json().catch(() => ({}))) });
  const h = (n: string) => r.headers.get(n), ext = /\.([a-z0-9]+)$/i.exec(hit.p.name)?.[1]?.toLowerCase() || "";
  // (A phone's .mov holds the same H.264 as an .mp4, which browsers play.)
  const type = hit.p.video ? (ext === "webm" ? "video/webm" : "video/mp4") : `image/${ext === "jpg" ? "jpeg" : ext}`;
  pipe(r, res, { "Content-Type": type, "Accept-Ranges": "bytes", ...(h("content-length") ? { "Content-Length": h("content-length")! } : {}), ...(h("content-range") ? { "Content-Range": h("content-range")! } : {}) });
}

/** A small picture of a photo, made by Archmarshal (its big one above 400 pixels); a video gets a card. */
export async function archmarshalThumb(link: string, id: string, px: number, res: Res): Promise<void> {
  const hit = listed(link, id);
  if (!hit) return sendJson(res, 404, { error: "That photo isn't in the folder." });
  if (hit.p.video) { res.writeHead(200, { "Content-Type": "image/svg+xml", "Cache-Control": "private, max-age=86400" }); res.end(VIDEO_CARD); return; }
  const [url, init] = asked(linkOf(link), "thumb", { drive: hit.drive, path: id, ...(px > 400 ? { full: "1" } : {}) });
  const r = await fetch(url, { ...init, signal: AbortSignal.timeout(60000) });
  if (!r.ok || !r.body) return sendJson(res, 502, { error: explain(r.status, await r.json().catch(() => ({}))) });
  pipe(r, res, { "Content-Type": "image/jpeg" });
}

/** Up to 4 GB a file, as Archmarshal takes it. */
const MAX_UPLOAD = 4 * 1024 ** 3;

/** Passes a photo the page sends (its body, with its Content-Length) on into the linked folder, where the link allows
 *  uploads. Answers with the name it was saved as (Archmarshal never overwrites: a name taken gets a number). */
export async function archmarshalUpload(link: string, name: string, req: Req): Promise<{ name: string }> {
  const hit = cache.data[keyOf(link)];
  if (!hit?.drive) throw new Error("Refresh the photos and try again.");
  if (!hit.upload) throw new Error("You can only look at this folder, not add to it.");
  name = String(name || "").trim();
  if (!name || name.length > 200 || /[\\/:*?"<>|\x00-\x1f]/.test(name)) throw new Error("That file's name can't be used.");
  if (!IMG.test(name) && !VID.test(name) && !HEIC.test(name)) throw new Error(`${name} isn't a photo or a video.`);
  const length = Number(req.headers["content-length"]);
  if (!Number.isFinite(length) || length <= 0) throw Object.assign(new Error("The file's size wasn't sent."), { status: 411 });
  if (length > MAX_UPLOAD) throw new Error(`${name} is too big.`);
  const [url, init] = asked(linkOf(link), "upload", { drive: hit.drive, dir: "", name }, { "Content-Length": String(length), "Content-Type": "application/octet-stream" });
  const r = await fetch(url, { ...init, method: "POST", body: Readable.toWeb(req) as any, duplex: "half" } as RequestInit);
  const json: any = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(explain(r.status, json));
  // The list is asked for again next time, with the new photo in it.
  hit.at = 0; cache.save();
  return { name: String(json.name || name) };
}
