// A folder in someone's Archmarshal Drive, reached through the app link Archmarshal gives for it ("Copy link for apps":
// "https://<computer>.ts.net:8443/app#<token>"). Archmarshal checks the token on every request against what that person
// may do there right now. Used for photos (geo/archmarshal-photos.ts) and as a sync folder for trips: the same few things
// the sync asks of Google Drive (google.ts), over Archmarshal's guest API with the token as a bearer.
//
// Ids: "am:<link>|<path inside the linked folder>" ("" for the linked folder itself), for folders and files alike. They
// hold the token, so they stay on this computer (the sync's own state), like the link itself.
import { USER_AGENT } from "../config";
import type { DriveFile } from "./google";

/** An app link: an Archmarshal share server (on Tailscale, or this computer in tests) and the token after "#". */
const LINK = /^(https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ts\.net(?::\d{1,5})?|https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?)\/app\/?#([\w-]{20,200})$/i;
export type Link = { base: string; token: string };

/** Archmarshal only ever gives out its public address. A link to this computer, in a trip someone else made, would have
 *  the planner ask programs here in its own name, which they answer as they would the person: only tests may. */
const localOk = () => !!process.env.VITEST || process.env.PLANNER_LOCAL_LINKS === "1";
export function parseArchLink(raw: string): Link | null {
  const m = LINK.exec(String(raw || "").trim());
  return m && (/^https:\/\/[^/]*\.ts\.net/i.test(m[1]) || localOk()) ? { base: m[1].toLowerCase(), token: m[2] } : null;
}
export const isArchmarshalLink = (link: string) => !!parseArchLink(link);
export const linkOf = (link: string): Link => {
  const l = parseArchLink(link);
  if (!l) throw new Error("That isn't an Archmarshal app link. In Archmarshal, open the folder and press Copy link for apps.");
  return l;
};

/** What Archmarshal said, in words that say what to do. */
export function explain(status: number, body: any): string {
  const msg = String(body?.error || "");
  if (status === 401) return "Archmarshal doesn't accept this link any more (it was revoked, or the folder isn't shared with you now). Ask for a new one.";
  if (status === 404 && /shared/i.test(msg)) return "This folder isn't shared with you any more.";
  if (status === 412) return "Someone saved this file in the meantime.";
  if (status === 429) return "Archmarshal is busy with this link. Try again in a minute.";
  if (status === 502 || status === 503 || status === 504) return "The computer with this Archmarshal Drive can't be reached right now (it may be off, or sharing is paused).";
  return msg || `Archmarshal answered ${status}`;
}

// (Never sent on to another address: Archmarshal doesn't, and a link's computer could send the planner, and what it uploads,
// to a program on this computer or in this network.)
export function asked(l: Link, route: string, params: Record<string, string>, headers: Record<string, string> = {}): [string, RequestInit] {
  return [`${l.base}/api/drive/${route}?${new URLSearchParams(params)}`, { redirect: "error", headers: { "User-Agent": USER_AGENT, Authorization: `Bearer ${l.token}`, ...headers } }];
}
export async function getJson(l: Link, route: string, params: Record<string, string>, init: RequestInit = {}): Promise<any> {
  const [url, base] = asked(l, route, params, (init.headers || {}) as Record<string, string>);
  let res: Response;
  try { res = await fetch(url, { ...base, ...init, headers: base.headers, signal: AbortSignal.timeout(30000) }); }
  catch { throw Object.assign(new Error(explain(503, {})), { status: 503 }); }
  const json: any = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(explain(res.status, json)), { status: res.status });
  return json;
}

/** The share's id for the linked folder (what every route asks for), and the folder's name; kept a while. */
const drives = new Map<string, { id: string; name: string; at: number }>();
export async function driveOf(link: string): Promise<{ id: string; name: string }> {
  const hit = drives.get(link);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit;
  const state = await getJson(linkOf(link), "state", {});
  const top = Array.isArray(state.drives) ? state.drives[0] : null;
  if (!top?.id) throw new Error("This link doesn't open a folder any more.");
  const d = { id: String(top.id), name: String(top.name || ""), at: Date.now() };
  drives.set(link, d);
  return d;
}

// ---- Sync folders -------------------------------------------------------------------------------------------------------
export const PREFIX = "am:";
export const isArchId = (id: unknown): boolean => typeof id === "string" && id.startsWith(PREFIX) && isArchmarshalLink(id.slice(PREFIX.length).split("|")[0]);
const split = (id: string) => { const s = id.slice(PREFIX.length), at = s.indexOf("|"); return at < 0 ? { link: s, rel: "" } : { link: s.slice(0, at), rel: s.slice(at + 1) }; };
const idOf = (link: string, rel: string) => `${PREFIX}${link}|${rel}`;
const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
const baseName = (rel: string) => rel.split("/").pop() || rel;
/** A sync folder's id from a pasted app link. */
export const folderFromLink = (link: string) => (isArchmarshalLink(link) ? idOf(link.trim(), "") : "");

const MAX_TRIP_BYTES = 25 * 1024 * 1024;
interface Entry { name: string; dir: boolean; size: number; mtime: number; etag?: string }

async function listDir(id: string): Promise<{ entries: Entry[]; upload: boolean; link: string; rel: string }> {
  const { link, rel } = split(id), d = await driveOf(link);
  const got = await getJson(linkOf(link), "list", { drive: d.id, dir: rel });
  return { entries: Array.isArray(got.entries) ? got.entries : [], upload: !!got.upload, link, rel };
}
const asFile = (link: string, rel: string, e: { name: string; size?: number; mtime?: number; etag?: string }, canEdit: boolean): DriveFile => ({
  id: idOf(link, rel), name: e.name, md5Checksum: String(e.etag || ""), ...(e.mtime ? { modifiedTime: new Date(e.mtime).toISOString() } : {}),
  ...(e.size != null ? { size: String(e.size) } : {}), capabilities: { canEdit },
});

export async function folderInfo(id: string): Promise<{ id: string; name: string; canWrite: boolean }> {
  const { link, rel } = split(id), d = await driveOf(link), l = await listDir(id);
  return { id, name: rel ? baseName(rel) : d.name || "Archmarshal folder", canWrite: l.upload };
}

/** The trip files in the folder; `deep`: also in the folders directly inside it (not further down). */
export async function listTripFiles(folder: string, deep = false): Promise<DriveFile[]> {
  const l = await listDir(folder);
  const json = (x: typeof l) => x.entries.filter((e) => !e.dir && /\.json$/i.test(e.name) && !(e.size > MAX_TRIP_BYTES)).map((e) => asFile(x.link, join(x.rel, e.name), e, x.upload));
  const out = json(l);
  if (!deep) return out;
  for (const d of l.entries.filter((e) => e.dir).slice(0, 200)) {
    const subId = idOf(l.link, join(l.rel, d.name));
    out.push(...json(await listDir(subId)).map((f) => ({ ...f, sub: d.name, subId })));
  }
  return out;
}

export async function listFolders(folder: string): Promise<{ id: string; name: string; canWrite: boolean }[]> {
  const l = await listDir(folder);
  return l.entries.filter((e) => e.dir).slice(0, 200).map((e) => ({ id: idOf(l.link, join(l.rel, e.name)), name: e.name, canWrite: l.upload }));
}

export async function createFolder(parent: string, name: string): Promise<{ id: string; name: string }> {
  const { link, rel } = split(parent), d = await driveOf(link);
  const clean = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "").replace(/[. ]+$/, "").trim();
  if (!clean || /^[.$]/.test(clean)) throw new Error("Give the folder another name.");
  try { await getJson(linkOf(link), "mkdir", { drive: d.id, dir: rel, name: clean }, { method: "POST" }); }
  catch (e) { if ((e as { status?: number }).status === 404) throw new Error("This Archmarshal doesn't make folders for apps yet: make it in Archmarshal's Drive."); throw e; }
  return { id: idOf(link, join(rel, clean)), name: clean };
}

export async function fileMeta(id: string): Promise<DriveFile & { trashed?: boolean }> {
  const { link, rel } = split(id), d = await driveOf(link);
  try {
    const m = await getJson(linkOf(link), "meta", { drive: d.id, path: rel });
    return asFile(link, rel, { name: m.name || baseName(rel), size: m.size, mtime: m.mtime, etag: m.etag }, true);
  } catch (e) {
    if ((e as { status?: number }).status === 404 && !/shared/i.test((e as Error).message)) return { id, name: baseName(rel), md5Checksum: "", trashed: true };
    throw e;
  }
}

async function fileBytes(id: string, max: number): Promise<Buffer> {
  const { link, rel } = split(id), d = await driveOf(link);
  const [url, init] = asked(linkOf(link), "file", { drive: d.id, path: rel });
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(explain(res.status, await res.json().catch(() => ({}))));
  if (Number(res.headers.get("content-length")) > max) throw new Error("That file is too big.");
  return Buffer.from(await res.arrayBuffer());
}
export const download = async (id: string): Promise<string> => (await fileBytes(id, MAX_TRIP_BYTES)).toString("utf8");

/** A new file in a folder (Archmarshal gives it another name when the name is taken). */
async function create(folder: string, name: string, data: Buffer): Promise<{ name: string; etag?: string; size?: number; mtime?: number }> {
  const { link, rel } = split(folder), d = await driveOf(link);
  return getJson(linkOf(link), "upload", { drive: d.id, dir: rel, name }, { method: "POST", body: new Uint8Array(data), headers: { "Content-Type": "application/octet-stream", "Content-Length": String(data.length) } });
}

/** Writes a trip file: a new one in `folder`, or a new version of file `id`, only over the version it holds now (if
 *  someone saves in between, Archmarshal refuses and the next round sees their change). */
export async function upload(o: { id?: string; folder?: string; name: string; text: string }): Promise<DriveFile> {
  const data = Buffer.from(o.text, "utf8");
  if (o.id) {
    const { link, rel } = split(o.id), d = await driveOf(link), now = await fileMeta(o.id);
    if (now.trashed) throw new Error("That trip file isn't there any more.");
    const m = await getJson(linkOf(link), "file", { drive: d.id, path: rel }, { method: "PUT", body: new Uint8Array(data), headers: { "Content-Type": "application/json", "Content-Length": String(data.length), "If-Match": now.md5Checksum || "" } });
    return asFile(link, rel, { name: m.name || baseName(rel), size: m.size, mtime: m.mtime, etag: m.etag }, true);
  }
  const base = o.name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "").replace(/(\.trip)?\.json$/i, "").trim() || "Trip";
  const name = o.name === "trip.json" ? "trip.json" : `${base}.trip.json`;
  const { link, rel } = split(o.folder!);
  const m = await create(o.folder!, name, data);
  const made = join(rel, String(m.name || name));
  // (When Archmarshal's answer has no version, it's asked for: the sync goes by it.)
  return m.etag ? asFile(link, made, { name: String(m.name || name), size: m.size ?? data.length, mtime: m.mtime, etag: m.etag }, true) : fileMeta(idOf(link, made));
}

export async function listDocs(folder: string): Promise<{ id: string; name: string }[]> {
  const l = await listDir(folder);
  return l.entries.filter((e) => !e.dir).map((e) => ({ id: idOf(l.link, join(l.rel, e.name)), name: e.name }));
}
export const putDoc = async (folder: string, name: string, data: Buffer): Promise<{ name: string }> => ({ name: String((await create(folder, name, data)).name || name) });
export const getDoc = (id: string): Promise<Buffer> => fileBytes(id, 200 * 1024 * 1024);
