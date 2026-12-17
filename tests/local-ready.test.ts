// A model on this computer is never loaded beside one that is loaded already (server/ai/local-ready.ts).
import { afterEach, describe, expect, it, vi } from "vitest";
import { localReady } from "../server/ai/local-ready";
import { OLLAMA_URL, STRATA_URL } from "../server/ai/local-models";

const out: string[] = [];
const servers = (ollama: string[], strata: string, busy = false) => vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
  if (String(url) === `${OLLAMA_URL}/api/generate`) { const b = JSON.parse(String(init?.body)); expect(b.keep_alive).toBe(0); out.push(b.model); ollama = ollama.filter((m) => m !== b.model); return Response.json({}); }
  if (String(url) === `${STRATA_URL}/status`) return Response.json({ busy });
  if (String(url) === `${OLLAMA_URL}/api/ps`) return Response.json({ models: ollama.map((name) => ({ name })) });
  if (strata && String(url) === `${STRATA_URL}/health`) return Response.json({ service: "strata", loaded: true, model: strata });
  throw new Error("fetch failed");
});
afterEach(() => { vi.unstubAllGlobals(); out.length = 0; });

describe("asking a local model", () => {
  it("takes the loaded one out first", async () => {
    servers(["qwen:27b"], "");
    await localReady(OLLAMA_URL, "other:7b");
    expect(out).toEqual(["qwen:27b"]);
  });
  it("is refused while the loaded one is at work, naming it", async () => {
    servers([], "small-q4", true);
    await expect(localReady(OLLAMA_URL, "other:7b")).rejects.toThrow(/small-q4 is loaded and at work/);
  });
  it("goes ahead with the loaded one, or when none is loaded", async () => {
    servers(["qwen:27b"], "");
    await localReady(OLLAMA_URL, "qwen:27b");
    servers([], "");
    await localReady(OLLAMA_URL, "other:7b");
    expect(out).toEqual([]);
  });
  it("never concerns a model on another computer", async () => {
    servers(["qwen:27b"], "");
    await localReady("http://192.168.1.20:11434", "other:7b");
    expect(out).toEqual([]);
  });
});
