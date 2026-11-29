// Your taste (shared/taste.ts): the ratings and the profile, in taste.json in the data folder. Only this computer's
// own pages read or change it (lan.ts keeps phones out), it's in no save and nothing synced, and it stays on this
// computer: the profile is written by a local model, and only a local model's planning prompt gets it. Unless they
// switched on, past a warning, that models of someone else's may have it too (the setting tasteCloud).
import fs from "node:fs";
import path from "node:path";
import { type Taste, BAD_LUCK, cleanTaste, isLocalModel, profileFromReply, profilePrompt, rated, tasteSection } from "../shared/taste";
import { askModel } from "./ai/ask";
import { ROOT } from "./config";
import { readSettings } from "./settings";
import type { Report } from "./util/progress-stream";

const FILE = path.join(ROOT, "taste.json");

export function readTaste(): Taste {
  try { return cleanTaste(JSON.parse(fs.readFileSync(FILE, "utf8"))); } catch { return cleanTaste(null); }
}

function writeTaste(t: Taste) {
  const clean = cleanTaste(t);
  fs.mkdirSync(ROOT, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(clean, null, 2));
  return clean;
}

/** A place rated, rated again or (like: null) not rated any more. */
export const rate = (raw: unknown) => writeTaste(rated(readTaste(), raw));

/** The profile as they wrote or corrected it. */
export const setProfile = (profile: unknown) => writeTaste({ ...readTaste(), profile: String(profile ?? "") });

/** Everything forgotten: the ratings and the profile. */
export function forgetTaste() {
  try { fs.rmSync(FILE); } catch { /* there was none */ }
  return readTaste();
}

/** The model may see the ratings and the profile: it runs on this computer, or they allowed the others. */
const allowed = (model: unknown) => isLocalModel(model) || readSettings().app.tasteCloud;

/** How many ratings a profile needs: fewer say nothing about a taste. */
export const ENOUGH = 8;

/** The profile written anew from the ratings, by the model. Throws when there's too little to go on or no answer. */
export async function writeProfile(model: string, report: Report, signal?: AbortSignal): Promise<{ taste: Taste }> {
  if (!allowed(model)) throw new Error("Your ratings only go to a model on this computer: pick a local model in the Model menu.");
  const t = readTaste(), counted = t.ratings.filter((r) => !r.why?.includes(BAD_LUCK)).length;
  if (counted < ENOUGH) throw new Error(`Rate a few more places first: ${ENOUGH} at least (${counted} so far).`);
  report({ type: "status", text: "Reading your ratings…" });
  // (Plain text is asked for: without saying so the model is held to JSON, which the profile isn't.)
  const reply = await askModel(model, profilePrompt(t), (n) => report({ type: "tokens", n }), { signal, text: true, nudge: "Write the lines right away.", onRetry: (text) => report({ type: "status", text }) });
  const profile = profileFromReply(reply);
  if (!profile) throw new Error(reply.trim() ? `The model's answer couldn't be read as a profile (it began: “${reply.trim().replace(/\s+/g, " ").slice(0, 120)}”). Try again, or with another model.` : "The model gave no answer. Try again, or with another model.");
  // (Read again: a place may have been rated meanwhile.)
  return { taste: writeTaste({ ...readTaste(), profile, profileAt: new Date().toISOString().slice(0, 10), profileFrom: counted }) };
}

/** The planner's section about their taste; "" when the setting is off, there's nothing rated, or the model that
 *  plans isn't one on this computer: unless they allowed the others, and said yes for this very request (tasteOk:
 *  the page asks before each plan, re-plan, fix or change it sends to such a model). (Never in the unit tests' prompts: they'd depend on what this computer's owner
 *  rated.) */
export function tasteLines(trip: Parameters<typeof tasteSection>[1] & { model?: string; tasteOk?: boolean }) {
  if (process.env.VITEST || !readSettings().app.taste || !allowed(trip.model)) return "";
  if (!isLocalModel(trip.model) && trip.tasteOk !== true) return "";
  return tasteSection(readTaste(), trip);
}
