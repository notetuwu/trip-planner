// A local model not yet in graphics memory: the wait is called loading, until the server says it's there.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, test } from "vitest";
import { modelLoaded, sayWhileLoading } from "../server/ai/local-loading";

let server: http.Server | null = null;
afterEach(() => { server?.close(); server = null; });

/** A stand-in for Ollama that says what it has loaded. */
async function ollama(loaded: () => string[]) {
  server = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(req.url === "/api/ps" ? { models: loaded().map((name) => ({ name, model: name })) } : {}));
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test("Ollama says which models are in memory; a model elsewhere, or a server that doesn't say, is left alone", async () => {
  const base = await ollama(() => ["qwen3.8:27b"]);
  expect(await modelLoaded(`local|ollama|${base}|qwen3.8:27b`)).toBe(true);
  expect(await modelLoaded(`local|ollama|${base}|gemma:9b`)).toBe(false);
  expect(await modelLoaded(`local|openai|${base}|some-model`)).toBe(null);
  expect(await modelLoaded("api|gemini|gemini-flash")).toBe(null);
  expect(await modelLoaded("local|ollama|http://127.0.0.1:9|qwen3.8:27b")).toBe(null);
});

test("a model that has to be loaded first: \"Loading …\", then what comes next once it's there", async () => {
  let there = false;
  const base = await ollama(() => (there ? ["qwen3.8:27b"] : []));
  const said: string[] = [];
  sayWhileLoading(`local|ollama|${base}|qwen3.8:27b`, (t) => said.push(t), "Thinking…");
  await new Promise((r) => setTimeout(r, 300));
  expect(said).toEqual(["Loading qwen3.8:27b into graphics memory…"]);
  there = true;
  await new Promise((r) => setTimeout(r, 1800));
  expect(said).toEqual(["Loading qwen3.8:27b into graphics memory…", "Thinking…"]);
});

test("a model already in memory, and one that answers before it's said to be loaded: nothing is said", async () => {
  const base = await ollama(() => ["qwen3.8:27b"]);
  const said: string[] = [];
  sayWhileLoading(`local|ollama|${base}|qwen3.8:27b`, (t) => said.push(t), "Thinking…");
  const stop = sayWhileLoading(`local|ollama|${base}|other:1b`, (t) => said.push(t), "Thinking…");
  stop(); // its first words came at once
  await new Promise((r) => setTimeout(r, 400));
  expect(said).toEqual([]);
});
