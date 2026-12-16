// An Archmarshal folder as a sync folder for trips, against a pretend Archmarshal share server: the app link becomes a
// folder id, trip files are listed with their version (also in the folders inside), read, written as new files, and
// written over only the version they were read as (someone saving in between is refused).
import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as am from "../server/sync/archmarshal";
import { providerOf } from "../server/sync/store";

const TOKEN = "Sync_token_abcdefghijklmnopqrstuvwxyz0123";
const files = new Map<string, string>();
const etag = (s: string) => crypto.createHash("sha256").update(s).digest("hex").slice(0, 16);
let upload = true, server: http.Server, link = "";
const read = (req: http.IncomingMessage) => new Promise<string>((r) => { let b = ""; req.on("data", (c) => { b += c; }).on("end", () => r(b)); });

beforeAll(async () => {
  server = http.createServer(async (req, res) => {
    const u = new URL(req.url!, "http://x"), q = u.searchParams, p = q.get("path") || "";
    const json = (status: number, v: unknown) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(v)); };
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(401, { error: "Sign in." });
    if (u.pathname === "/api/drive/state") return json(200, { drives: [{ id: "s1", name: "Trips" }] });
    if (q.get("drive") !== "s1") return json(404, { error: "That isn't shared with you." });
    if (u.pathname === "/api/drive/list") {
      const dir = q.get("dir") || "", pre = dir ? `${dir}/` : "";
      const names = [...files.keys()].filter((k) => k.startsWith(pre) && !k.slice(pre.length).includes("/"));
      const dirs = [...new Set([...files.keys()].filter((k) => k.startsWith(pre) && k.slice(pre.length).includes("/")).map((k) => k.slice(pre.length).split("/")[0]))];
      return json(200, { upload, entries: [
        ...dirs.map((name) => ({ name, dir: true, size: 0, mtime: 1 })),
        ...names.map((k) => ({ name: k.slice(pre.length), dir: false, size: files.get(k)!.length, mtime: 1000, etag: etag(files.get(k)!) })),
      ] });
    }
    if (u.pathname === "/api/drive/meta") return files.has(p) ? json(200, { name: p.split("/").pop(), size: files.get(p)!.length, mtime: 1000, etag: etag(files.get(p)!) }) : json(404, { error: "That file isn't there." });
    if (u.pathname === "/api/drive/file" && req.method === "GET") { if (!files.has(p)) return json(404, { error: "That file isn't there." }); res.writeHead(200); return res.end(files.get(p)); }
    if (u.pathname === "/api/drive/file" && req.method === "PUT") {
      if (!upload) return json(403, { error: "You can only look here." });
      if (!req.headers["if-match"]) return json(428, { error: "If-Match needed." });
      if (req.headers["if-match"] !== etag(files.get(p) || "")) return json(412, { error: "Changed." });
      const body = await read(req);
      files.set(p, body);
      return json(200, { name: p.split("/").pop(), size: body.length, mtime: 2000, etag: etag(body) });
    }
    if (u.pathname === "/api/drive/upload" && req.method === "POST") {
      if (!upload) return json(403, { error: "You can only look here, not upload." });
      const dir = q.get("dir") || "", body = await read(req);
      let name = q.get("name")!;
      for (let n = 2; files.has(dir ? `${dir}/${name}` : name); n++) name = q.get("name")!.replace(/(\.trip\.json)$/, ` ${n}$1`);
      files.set(dir ? `${dir}/${name}` : name, body);
      return json(200, { name, etag: etag(body) });
    }
    json(404, { error: "Not found." });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  link = `http://127.0.0.1:${(server.address() as AddressInfo).port}/app#${TOKEN}`;
});
afterAll(() => server.close());
beforeEach(() => { files.clear(); upload = true; files.set("Kyoto.trip.json", '{"a":1}'); files.set("notes.txt", "x"); files.set("Spring/Osaka.trip.json", '{"b":2}'); });

describe("Archmarshal sync folders", () => {
  it("makes a folder id of the app link that the sync knows as Archmarshal's", async () => {
    const id = am.folderFromLink(link);
    expect(providerOf(id)).toBe("archmarshal");
    expect(providerOf("dropbox:id:abcdef12")).toBe("dropbox");
    expect(am.folderFromLink("https://example.com/app#abcdefghijklmnopqrstuvwxyz")).toBe("");
    expect(await am.folderInfo(id)).toEqual({ id, name: "Trips", canWrite: true });
  });

  it("lists trip files with their versions, in the folders inside too", async () => {
    const id = am.folderFromLink(link);
    expect((await am.listTripFiles(id)).map((f) => [f.name, f.md5Checksum])).toEqual([["Kyoto.trip.json", etag('{"a":1}')]]);
    const deep = await am.listTripFiles(id, true);
    expect(deep.map((f) => [f.name, f.sub])).toEqual([["Kyoto.trip.json", undefined], ["Osaka.trip.json", "Spring"]]);
    expect(await am.download(deep[1].id)).toBe('{"b":2}');
    expect((await am.listFolders(id)).map((f) => f.name)).toEqual(["Spring"]);
  });

  it("writes a new trip, then over it only as long as nobody saved in between", async () => {
    const id = am.folderFromLink(link);
    const made = await am.upload({ folder: id, name: "Kyoto", text: '{"c":3}' });
    expect(made.name).toBe("Kyoto 2.trip.json");
    expect(made.md5Checksum).toBe(etag('{"c":3}'));
    const next = await am.upload({ id: made.id, name: made.name, text: '{"c":4}' });
    expect(files.get("Kyoto 2.trip.json")).toBe('{"c":4}');
    expect(next.md5Checksum).toBe(etag('{"c":4}'));
    expect((await am.fileMeta(made.id)).md5Checksum).toBe(etag('{"c":4}'));
    expect((await am.fileMeta(`${id}gone.trip.json`)).trashed).toBe(true);
  });

  it("says when the link only lets them look", async () => {
    upload = false;
    const id = am.folderFromLink(link);
    expect((await am.folderInfo(id)).canWrite).toBe(false);
    await expect(am.upload({ folder: id, name: "New", text: "{}" })).rejects.toThrow(/only look/);
  });
});
