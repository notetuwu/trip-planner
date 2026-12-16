// Photos from an Archmarshal Drive folder, against a pretend Archmarshal share server on this computer: its app link is
// recognised, the folder is listed (two levels down) with the token as a bearer, where and when a JPEG was taken is read
// from the start of the file, thumbnails and files come through the planner only for listed photos, and an upload is
// passed on with its size where the link allows it.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Readable, Writable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { classifyLink } from "../shared/folder-link";

vi.mock("../server/util/disk-cache", () => ({ diskCache: () => ({ data: {}, save() {}, saveNow() {} }) }));
const arch = await import("../server/geo/archmarshal-photos");

const TOKEN = "T0k3n_abcdefghijklmnopqrstuvwxyz012345";
/** The start of a JPEG whose EXIF block says when it was taken. */
function jpegTaken(when: string) {
  const tiff = Buffer.alloc(8 + 2 + 12 + 4 + 20);
  tiff.write("II"); tiff.writeUInt16LE(42, 2); tiff.writeUInt32LE(8, 4); tiff.writeUInt16LE(1, 8);
  tiff.writeUInt16LE(0x0132, 10); tiff.writeUInt16LE(2, 12); tiff.writeUInt32LE(20, 14); tiff.writeUInt32LE(26, 18);
  tiff.write(`${when}\0`, 26);
  const body = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
  return Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, body.length + 2]), body, Buffer.from([0xff, 0xd9])]);
}
const files: Record<string, Buffer> = { "kyoto.jpg": jpegTaken("2027:09:11 08:00:00"), "Day 2/nara.jpg": jpegTaken("2027:09:12 15:30:00"), "notes.txt": Buffer.from("hi") };
const seen: { path: string; auth: string; range?: string; length?: string }[] = [];
const uploads: { name: string; bytes: number }[] = [];
let upload = true, server: http.Server, base = "";

beforeAll(async () => {
  server = http.createServer(async (req, res) => {
    const u = new URL(req.url!, "http://x"), q = u.searchParams;
    seen.push({ path: u.pathname, auth: String(req.headers.authorization || ""), range: req.headers.range, length: req.headers["content-length"] });
    const json = (status: number, v: unknown) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(v)); };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(401, { error: "Sign in with your invite link or a code." });
    if (u.pathname === "/api/drive/state") return json(200, { drives: [{ id: "s1", name: "Japan 2027", path: "", color: "" }], pinned: [] });
    if (q.get("drive") !== "s1") return json(404, { error: "That isn't shared with you." });
    if (u.pathname === "/api/drive/list") {
      const dir = q.get("dir") || "", inDir = (k: string) => (dir ? k.startsWith(`${dir}/`) && !k.slice(dir.length + 1).includes("/") : !k.includes("/"));
      const entries = Object.keys(files).filter(inDir).map((k) => ({ name: k.split("/").pop(), dir: false, size: files[k].length, mtime: 1, ctime: 1, kind: "image", hasKids: false }));
      if (!dir) entries.push({ name: "Day 2", dir: true, size: 0, mtime: 1, ctime: 1, kind: "folder", hasKids: true });
      return json(200, { entries, upload });
    }
    if (u.pathname === "/api/drive/file") {
      const f = files[q.get("path") || ""];
      if (!f) return json(404, { error: "That file isn't there." });
      const m = /^bytes=(\d+)-(\d+)$/.exec(String(req.headers.range || ""));
      if (!m) { res.writeHead(200, { "Content-Length": f.length }); return res.end(f); }
      const part = f.subarray(+m[1], +m[2] + 1);
      res.writeHead(206, { "Content-Range": `bytes ${m[1]}-${+m[1] + part.length - 1}/${f.length}`, "Content-Length": part.length });
      return res.end(part);
    }
    if (u.pathname === "/api/drive/thumb") { res.writeHead(200, { "Content-Type": "image/jpeg" }); return res.end(Buffer.from("small")); }
    if (u.pathname === "/api/drive/upload" && req.method === "POST") {
      if (!upload) return json(403, { error: "You can only look here, not upload." });
      let n = 0;
      for await (const c of req) n += c.length;
      uploads.push({ name: q.get("name")!, bytes: n });
      return json(200, { name: q.get("name") });
    }
    json(404, { error: "Not found." });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

/** A pretend response the planner's routes write to. */
function sink() {
  const chunks: Buffer[] = [];
  let status = 0, headers: Record<string, string> = {}, done!: () => void;
  const ended = new Promise<void>((r) => { done = r; });
  const res: any = new Writable({ write(c: Buffer, _e: string, cb: () => void) { chunks.push(Buffer.from(c)); cb(); } });
  res.writeHead = (s: number, h: Record<string, string>) => { status = s; headers = h || {}; return res; };
  res.setHeader = () => {};
  res.on("finish", () => done());
  const end = res.end.bind(res);
  res.end = (c?: any) => { if (c) chunks.push(Buffer.from(c)); return end(); };
  return { res, ended, get status() { return status; }, get headers() { return headers; }, body: () => Buffer.concat(chunks) };
}
const until = async (ok: () => Promise<boolean>) => { for (let i = 0; i < 100; i++) { if (await ok()) return; await new Promise((r) => setTimeout(r, 30)); } throw new Error("never"); };

describe("Archmarshal app links", () => {
  it("knows an app link from other links", () => {
    expect(classifyLink(`https://box.tail1234.ts.net:8443/app#${TOKEN}`)).toEqual({ kind: "archmarshal", url: `https://box.tail1234.ts.net:8443/app#${TOKEN}` });
    expect(arch.parseArchLink(`https://box.tail1234.ts.net:8443/app#${TOKEN}`)).toEqual({ base: "https://box.tail1234.ts.net:8443", token: TOKEN });
    // Only Tailscale's addresses (or this computer): a trip from someone else can't make the planner ask anywhere else.
    expect(arch.parseArchLink(`https://evil.example.com/app#${TOKEN}`)).toBeNull();
    expect(arch.parseArchLink(`http://box.tail1234.ts.net/app#${TOKEN}`)).toBeNull();
    expect(arch.parseArchLink(`https://box.tail1234.ts.net:8443/app#short`)).toBeNull();
  });

  it("lists the folder and its folders with the token, and reads when each photo was taken from the file", async () => {
    const link = `${base}/app#${TOKEN}`;
    const first = await arch.listArchmarshal(link);
    expect(first.name).toBe("Japan 2027");
    expect(first.upload).toBe(true);
    expect(first.photos.map((p) => p.id).sort()).toEqual(["Day 2/nara.jpg", "kyoto.jpg"]);
    expect(first.photos.find((p) => p.id === "Day 2/nara.jpg")!.dir).toBe("Day 2");
    expect(seen.every((s) => s.auth === `Bearer ${TOKEN}`)).toBe(true);
    // (The token never goes into an address.)
    expect(seen.some((s) => s.path.includes(TOKEN))).toBe(false);
    await until(async () => !(await arch.listArchmarshal(link)).pending);
    const later = await arch.listArchmarshal(link);
    expect(later.photos.map((p) => [p.id, p.t])).toEqual([["kyoto.jpg", "2027-09-11T08:00:00"], ["Day 2/nara.jpg", "2027-09-12T15:30:00"]]);
    expect(seen.some((s) => s.path === "/api/drive/file" && /^bytes=0-/.test(s.range || ""))).toBe(true);
    expect(later.photos[0].thumb).toMatch(/^\/api\/photos\/thumb\?folder=.*&id=kyoto\.jpg&px=s220$/);
  });

  it("hands out thumbnails and files only of listed photos", async () => {
    const link = `${base}/app#${TOKEN}`;
    await arch.listArchmarshal(link);
    const t = sink();
    await arch.archmarshalThumb(link, "kyoto.jpg", 220, t.res); await t.ended;
    expect(t.status).toBe(200);
    expect(t.body().toString()).toBe("small");
    const f = sink();
    await arch.archmarshalFile(link, "kyoto.jpg", f.res, "bytes=0-3"); await f.ended;
    expect(f.status).toBe(206);
    expect(f.body()).toEqual(files["kyoto.jpg"].subarray(0, 4));
    const no = sink();
    await arch.archmarshalFile(link, "notes.txt", no.res); await no.ended;
    expect(no.status).toBe(404);
  });

  it("passes an upload on with its size, and refuses one where the link only lets them look", async () => {
    const link = `${base}/app#${TOKEN}`;
    await arch.listArchmarshal(link, true);
    const req: any = Readable.from([Buffer.alloc(1000, 1), Buffer.alloc(500, 2)]);
    req.headers = { "content-length": "1500" };
    expect(await arch.archmarshalUpload(link, "IMG_0001.jpg", req)).toEqual({ name: "IMG_0001.jpg" });
    expect(uploads).toEqual([{ name: "IMG_0001.jpg", bytes: 1500 }]);
    expect(seen.find((s) => s.path === "/api/drive/upload")!.length).toBe("1500");
    const bad: any = Readable.from([Buffer.from("x")]);
    bad.headers = { "content-length": "1" };
    await expect(arch.archmarshalUpload(link, "run.exe", bad)).rejects.toThrow(/isn't a photo/);
    upload = false;
    await arch.listArchmarshal(link, true);
    const req2: any = Readable.from([Buffer.from("x")]);
    req2.headers = { "content-length": "1" };
    await expect(arch.archmarshalUpload(link, "b.jpg", req2)).rejects.toThrow(/only look/);
  });

  it("says plainly when the link was revoked", async () => {
    await expect(arch.listArchmarshal(`${base}/app#Wrong_token_abcdefghijklmnopqrstuvwxyz`, true)).rejects.toThrow(/doesn't accept this link/);
  });
});
