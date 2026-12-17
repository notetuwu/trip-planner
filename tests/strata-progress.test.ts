// Strata holds a fixed-format answer back until it's whole: the token count comes from its own /status meanwhile.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, test } from "vitest";
import { localOutput } from "../server/ai/local-output";
import { planWithOpenAi } from "../server/ai/local-openai";
import { watchStrata } from "../server/ai/local-strata";

let server: http.Server | null = null;
afterEach(() => { server?.close(); server?.closeAllConnections(); server = null; });

/** A stand-in server: Strata when `strata`, which writes for `ms` (its /status counting up 100 tokens a second) and
 *  only then sends its answer, in three pieces. */
async function standIn(strata: boolean, ms: number) {
  let began = 0;
  server = http.createServer((req, res) => {
    if (req.url === "/health") return res.end(JSON.stringify(strata ? { status: "ok", service: "strata" } : { status: "ok" }));
    if (req.url === "/status") return res.end(JSON.stringify({ busy: !!began, phase: "answering", generated: began ? Math.round((Date.now() - began) / 10) : 0 }));
    began = Date.now();
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.write(": keep-alive\n\n");
    setTimeout(() => {
      for (const content of ['{"days"', ":[]", "}"]) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
      res.end("data: [DONE]\n\n");
    }, ms);
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test("while Strata writes and sends nothing, the count shown is the one it reports; the answer still arrives whole", async () => {
  const base = await standIn(true, 2600);
  const output = localOutput(() => {});
  const plan = planWithOpenAi({ base, model: "m", prompt: "p", abort: new AbortController().signal, onEvent: () => {}, output });
  await new Promise((r) => setTimeout(r, 2300));
  // Two looks at /status by now, at about one and two seconds: far more than the pieces that arrived (none).
  expect(output.out.tokens).toBeGreaterThan(150);
  await plan;
  expect(output.out.content).toBe('{"days":[]}');
  // The three pieces at the end don't count on top of what was shown.
  expect(output.out.tokens).toBeLessThan(300);
});

test("a server that isn't Strata is never asked for its status, and its pieces are counted one by one", async () => {
  const base = await standIn(false, 1300);
  let asked = 0;
  const stop = await watchStrata(base, () => { asked++; });
  const output = localOutput(() => {});
  await planWithOpenAi({ base, model: "m", prompt: "p", abort: new AbortController().signal, onEvent: () => {}, output });
  stop();
  expect(asked).toBe(0);
  expect(output.out.tokens).toBe(3);
});
