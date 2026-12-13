// The trip that's open, shared by every window and device using this planner (the app window, a browser tab, a phone
// on the home network): each saves it here, and the others pick it up when they're next looked at. Newest wins.
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "../config";
import { type Req, type Res, readJson, sendJson } from "../util/http";

const FILE = path.join(ROOT, "current-trip.json");
let cache: { at: number; state: unknown } | null = null;

function read() {
  if (!cache) { try { cache = JSON.parse(fs.readFileSync(FILE, "utf8")); } catch { cache = { at: 0, state: null }; } }
  return cache!;
}

/** A change made to a saved trip from outside the page (routes/money.ts): when that trip is the open one, the same
 *  change goes into it with a new time stamp, so every window takes it (joined with its own changes, see the page's
 *  core/sync.ts) rather than saving its older copy over it. */
export function changeCurrent(saveName: string, change: (trip: any) => void) {
  const c = read();
  const state = c.state as { saveName?: string } | null;
  if (!state || state.saveName !== saveName) return;
  change(state);
  cache = { at: Math.max(Date.now(), c.at + 1), state };
  fs.writeFileSync(FILE, JSON.stringify(cache));
}

/** The open trip as the computer has it (null: no window has saved one yet), and its time stamp. */
export function readCurrent(): { at: number; state: any } {
  const c = read();
  return { at: c.at, state: c.state ?? null };
}

/** What a portal's chat last did to the open trip (server/portal-trip.ts): the stamp it wrote, and what it did in words.
 *  The page, inside the portal, takes that copy without the "changed in another window" note and says this instead. */
export let lastByChat: { at: number; label: string; undo: string } | null = null;

/** Replaces the open trip with one made outside the page (a portal's chat): a newer stamp than any window has, so every
 *  window takes it when it next looks (one with changes of its own joins them, see the page's core/sync.ts). */
export function writeCurrent(state: unknown, by?: { label: string; undo: string }) {
  const at = Math.max(Date.now(), read().at + 1);
  cache = { at, state };
  fs.mkdirSync(ROOT, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(cache));
  lastByChat = by ? { at, ...by } : null;
  return at;
}

export async function handleCurrent(req: Req, res: Res) {
  if (req.method === "PUT") {
    const body = await readJson(req);
    const at = Number(body?.at) || 0;
    if (!body?.state || typeof body.state !== "object") { sendJson(res, 400, { error: "No trip" }); return; }
    // A window may only replace the copy when it has seen the latest: `base` is the time stamp it last sent or took. Someone
    // saved since (so it's out of date: a tab left open from earlier) and it's refused, and takes the newer one instead.
    // A page from before this rule (a tab left open) doesn't say what it has seen, so it can't tell it's out of date: once the
    // computer has a copy, it's not allowed to replace it (it would send its old trip over the new one, again and again).
    if (read().at > 0 && (typeof body.base !== "number" || body.base < read().at)) { sendJson(res, 200, { conflict: true, at: read().at }); return; }
    // An older copy (a window that was asleep) doesn't overwrite a newer one.
    if (at >= read().at) {
      cache = { at, state: body.state };
      fs.mkdirSync(ROOT, { recursive: true });
      fs.writeFileSync(FILE, JSON.stringify(cache));
    }
    sendJson(res, 200, { at: read().at });
    return;
  }
  // ?since=<at>: only send the trip when it's newer than what the page has.
  const since = Number(new URL(req.url || "/", "http://x").searchParams.get("since")) || 0;
  const c = read();
  sendJson(res, 200, c.at > since ? c : { at: c.at });
}
