// What a trip from someone else can't do with an Archmarshal link: send the planner to a program on this computer, by the
// link itself or by the link's computer sending it on (with a photo being uploaded in hand).
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { asked, getJson, parseArchLink } from "../server/sync/archmarshal";

const TOKEN = "Safe_token_abcdefghijklmnopqrstuvwxyz0123";
let inner: http.Server, outer: http.Server, base = "", hits = 0;
const port = (s: http.Server) => (s.address() as AddressInfo).port;
beforeAll(async () => {
  inner = http.createServer((_q, r) => { hits++; r.writeHead(200, { "Content-Type": "application/json" }); r.end('{"drives":[{"id":"own","name":"Private"}]}'); });
  await new Promise<void>((r) => inner.listen(0, "127.0.0.1", r));
  outer = http.createServer((q, r) => { q.resume(); r.writeHead(307, { Location: `http://127.0.0.1:${port(inner)}${q.url}` }); r.end(); });
  await new Promise<void>((r) => outer.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${port(outer)}`;
});
afterAll(() => { inner.close(); outer.close(); });

it("doesn't follow a link's computer to another address", async () => {
  await expect(getJson({ base, token: TOKEN }, "state", {})).rejects.toThrow();
  const [url, init] = asked({ base, token: TOKEN }, "upload", { name: "a.jpg" });
  await expect(fetch(url, { ...init, method: "POST", body: "photo" })).rejects.toThrow();
  expect(hits).toBe(0);
});
it("takes no link to this computer outside tests", () => {
  vi.stubEnv("VITEST", "");
  try {
    expect(parseArchLink(`http://127.0.0.1:8787/app#${TOKEN}`)).toBeNull();
    expect(parseArchLink(`https://localhost/app#${TOKEN}`)).toBeNull();
    expect(parseArchLink(`https://box.example.ts.net:8443/app#${TOKEN}`)?.token).toBe(TOKEN);
  } finally { vi.unstubAllEnvs(); }
});
