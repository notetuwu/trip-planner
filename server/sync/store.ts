// Where a sync folder is: Google Drive (google.ts), Dropbox (dropbox.ts), or a folder on this computer (local-store.ts;
// also a network drive, or a folder OneDrive or iCloud keep in step here). The sync (sync.ts) asks this, by the folder's
// or file's id: "local:<path>", "dropbox:id:…", "am:<Archmarshal app link>|<path>" (archmarshal.ts), or a bare Drive id.
import os from "node:os";
import crypto from "node:crypto";
import * as am from "./archmarshal";
import * as box from "./dropbox";
import * as g from "./google";
import * as local from "./local-store";

export { isLocalId } from "./local-store";
export type Provider = "local" | "dropbox" | "drive" | "archmarshal";
export const providerOf = (id: string | undefined): Provider => (local.isLocalId(id) ? "local" : String(id || "").startsWith(box.PREFIX) ? "dropbox" : am.isArchId(id) ? "archmarshal" : "drive");
export const isDriveFolder = (id: string) => providerOf(id) === "drive";

/** Whether a folder's service can be used now (signed in), and what to do when it can't. */
export const ready = (p: Provider) => (p === "local" || p === "archmarshal" ? true : p === "dropbox" ? box.ready() : driveReady());
export const notReady = (p: Provider) => (p === "dropbox" ? "Sign in to Dropbox (Settings → Accounts) to sync with this folder." : "Sign in with Google (Settings → Accounts) to sync with this folder.");

const pick = <T>(id: string | undefined, f: { local: () => T; dropbox: () => T; drive: () => T; archmarshal?: () => T }) => { const p = providerOf(id); return p === "archmarshal" ? (f.archmarshal || (() => { throw new Error("Not for an Archmarshal folder."); }))() : f[p](); };
export const folderInfo = (id: string) => pick(id, { local: () => Promise.resolve(local.folderInfo(id)), dropbox: () => box.folderInfo(id), drive: () => g.folderInfo(id), archmarshal: () => am.folderInfo(id) });
export const listTripFiles = (id: string, deep = false) => pick(id, { local: () => Promise.resolve(local.listTripFiles(id, deep)), dropbox: () => box.listTripFiles(id, deep), drive: () => g.listTripFiles(id, deep), archmarshal: () => am.listTripFiles(id, deep) });
export const listFolders = (id: string): Promise<{ id: string; name: string; canWrite: boolean; limited?: boolean; noAccess?: boolean }[]> =>
  pick(id, { local: () => Promise.resolve(local.listFolders(id)), dropbox: () => box.listFolders(id), drive: () => g.listFolders(id), archmarshal: () => am.listFolders(id) });
export const createFolder = (parent: string, name: string): Promise<{ id: string; name: string }> =>
  pick(parent, { local: () => Promise.resolve(local.createFolder(parent, name)), dropbox: () => box.createFolder(name, parent), drive: () => g.createFolder(name, parent), archmarshal: () => am.createFolder(parent, name) });
export const fileMeta = (id: string) => pick(id, { local: () => Promise.resolve(local.fileMeta(id)), dropbox: () => box.fileMeta(id), drive: () => g.fileMeta(id), archmarshal: () => am.fileMeta(id) });
export const download = (id: string) => pick(id, { local: () => Promise.resolve(local.download(id)), dropbox: () => box.download(id), drive: () => g.download(id), archmarshal: () => am.download(id) });
export const upload = (o: { id?: string; folder?: string; name: string; text: string; properties?: Record<string, string> }) =>
  pick(o.id || o.folder, { local: () => Promise.resolve(local.upload(o)), dropbox: () => box.upload(o), drive: () => g.upload(o), archmarshal: () => am.upload(o) });

/** Other files next to the trips (booking confirmations in a "docs" folder): what's in a folder, a new file, its bytes. */
export const listDocs = (folder: string): Promise<{ id: string; name: string }[]> =>
  pick(folder, { local: () => Promise.resolve(local.listDocs(folder)), dropbox: async () => (await box.folderEntries(folder)).filter((f) => !f.folder), drive: () => g.listDocs(folder), archmarshal: () => am.listDocs(folder) });
export const putDoc = (folder: string, name: string, data: Buffer, type: string): Promise<{ name: string }> =>
  pick(folder, { local: () => Promise.resolve(local.putDoc(folder, name, data)), dropbox: () => box.putDoc(folder, name, data), drive: () => g.putDoc(folder, name, data, type), archmarshal: () => am.putDoc(folder, name, data) });
export const getDoc = (id: string): Promise<Buffer> =>
  pick(id, { local: () => Promise.resolve(local.getDoc(id)), dropbox: async () => Buffer.from(await (await box.fileResponse(id)).arrayBuffer()), drive: () => g.getDoc(id), archmarshal: () => am.getDoc(id) });

/** A file name for what's kept about a file (its last-agreed copy, its download): a Drive id as it is, others hashed. */
export const fileKey = (id: string) => (g.isDriveId(id) ? id : `l-${crypto.createHash("sha1").update(id).digest("hex")}`);

/** Who this is: the Google account and the Dropbox account when signed in, and this computer's user (for folders on this
 *  computer or a shared drive, which need no account). A trip shared by any of these is this person's. */
export function me(): { id: string; name: string; ids: string[] } {
  const acc = g.account(), dbx = box.account();
  let user = "you";
  try { user = os.userInfo().username; } catch { /* unknown */ }
  const here = `${user}@${os.hostname()}`;
  const ids = [...(acc.signedIn && acc.email ? [acc.email] : []), ...(dbx.signedIn && dbx.email ? [dbx.email] : []), here];
  const main = acc.signedIn && acc.email ? { id: acc.email, name: acc.name || acc.email } : dbx.signedIn && dbx.email ? { id: dbx.email, name: dbx.name || dbx.email } : { id: here, name: user };
  return { ...main, ids: [...new Set(ids)] };
}
/** Whether Drive can be used now. */
export const driveReady = () => (!!g.client() || g.lentDrive()) && g.account().signedIn && g.account().drive !== false;
