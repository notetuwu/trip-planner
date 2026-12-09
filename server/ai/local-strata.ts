// What a request to Strata says about thinking. Strata speaks the OpenAI chat API like LM Studio and the others, but
// left alone it thinks at the model's own level ("high") with no limit, and Qwen4 then thinks for minutes: measured
// on an RTX 4090 with Qwen4-35B-A3B Balanced, a five-line answer took over five minutes at that default, 10 seconds
// with thinking low and capped, and 5 seconds with it off. So every request to Strata carries the planner's own
// Thinking setting (Settings → Local models): off, or low with a cap on its length. Other servers get nothing added:
// not all of them accept these fields.
import { tune } from "../settings";
import { getJson } from "../util/http";

/** For each thinking level (Settings → Local models, and the picker beside the message box): the level Strata is
 *  told, and the most thinking a request may do, in tokens (Strata ends it there and the model answers). Even High
 *  has a cap, so a model going round in circles stops. Kept short: Qwen4 weighs the same alternatives over and over
 *  when it has the room (seen on a route change at 6,000 tokens), and plans no better for it. */
const LEVELS = { low: ["low", 1024], medium: ["medium", 3072], high: ["high", 8192] } as const;
const LOCAL = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;
const seen = new Map<string, { at: number; strata: boolean }>();

/** Whether the server at this address (no /v1) is Strata: its health says so. Asked of servers on this computer or
 *  the home network only, and remembered for five minutes. */
export async function isStrata(base: string): Promise<boolean> {
  if (!LOCAL.test(base)) return false;
  const hit = seen.get(base);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.strata;
  const strata = await getJson(`${base}/health`, 1500).then((d) => d?.service === "strata", () => false);
  seen.set(base, { at: Date.now(), strata });
  return strata;
}

/** The fields to add to a chat request for the server at `base`: Strata's thinking level and cap, nothing for others. */
export async function strataThinking(base: string): Promise<Record<string, unknown>> {
  if (!(await isStrata(base))) return {};
  const level = tune().thinking;
  return level === "off" ? { reasoning_effort: "none" } : { reasoning_effort: LEVELS[level][0], reasoning_budget_tokens: LEVELS[level][1] };
}
