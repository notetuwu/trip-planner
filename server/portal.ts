// Shown inside a portal (an app on this computer that embeds the planner next to other apps and keeps the AI setup
// for all of them): the portal passes the planner's requests on with its own address in a header, and for those
// requests the API keys and the local model servers are the portal's, not the planner's own. Requests that come
// straight to the planner (its own window, a browser tab, a phone) never carry the header and work as ever, also
// while the portal is open: it's decided per request, not for the whole server.
import { AsyncLocalStorage } from "node:async_hooks";
import type { CloudProvider } from "../shared/types";
import type { Req } from "./util/http";

export interface PortalAi {
  /** What the portal is called (shown where the planner's own model settings would be). */
  name: string;
  keys: Partial<Record<CloudProvider, string>>;
  /** Ollama's address, and the other local servers the portal found or was given: [name, base URL without /v1]. */
  ollamaUrl: string;
  localServers: [string, string][];
  /** How much its local models think ("": it didn't say). */
  thinking: "" | "off" | "low" | "high";
  /** The Gmail accounts connected in the portal: the trip chat's booking emails come from these, read with a token the
   *  portal hands out for a while (`gmailToken`), never with a sign-in kept here. */
  gmail: { email: string; expired?: boolean }[];
  /** What the portal granted this app (its Settings → Apps): its models and keys, its Gmail accounts. What it didn't
   *  grant stays the planner's own. */
  models: boolean;
  gmailShared: boolean;
  /** The Google account whose Drive the portal lends (granted, and one is connected there with Drive): used for
   *  syncing when nobody is signed in to Google in the planner itself, with a token the portal hands out (`driveToken`). */
  drive: { email: string } | null;
  /** The Google account whose Cloud projects the portal lets the planner read (granted, and one is connected there with
   *  that): Gemini's exact limits are read with it when the planner's own sign-in doesn't allow it (`cloudToken`). */
  cloud: { email: string } | null;
  /** The SearXNG the portal has set up on this computer ("" when it has none): research searches through it while the
   *  planner is open inside the portal, in place of the planner's own (`startPortalSearxng` has the portal start it). */
  searxngUrl: string;
  /** Where the portal is, and what it sent along to be asked with. */
  url: string;
  token: string;
}

const store = new AsyncLocalStorage<PortalAi>();
/** The portal's AI setup when the request being handled came through a portal; null otherwise. */
export const portal = () => store.getStore() || null;

/** Only a portal on this computer is listened to. */
const LOCAL = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/;
const text = (v: unknown, max = 400) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const cache = new Map<string, { at: number; ai: PortalAi }>();

/** The portal's setup, asked for with the token it sent along (so nothing else on this computer can read its keys
 *  through the planner); kept a few seconds, since one page load makes many requests. */
async function load(url: string, token: string): Promise<PortalAi | null> {
  const key = `${url}|${token}`, hit = cache.get(key);
  if (hit && Date.now() - hit.at < 8000) return hit.ai;
  try {
    const res = await fetch(`${url}/api/share/ai`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(3000) });
    if (!res.ok) return null;
    const d: any = await res.json();
    const keys: PortalAi["keys"] = {};
    for (const p of ["anthropic", "openai", "openrouter", "gemini"] as CloudProvider[]) if (text(d?.keys?.[p])) keys[p] = text(d.keys[p]);
    const ai: PortalAi = {
      name: text(d?.name, 40) || "the portal", keys, url, token, models: d?.grants?.models === true, gmailShared: d?.grants?.gmail === true,
      drive: d?.grants?.drive === true && /^[^\s@]+@[^\s@]+$/.test(text(d?.drive?.email)) ? { email: text(d.drive.email) } : null,
      gmail: (Array.isArray(d?.gmail) ? d.gmail : []).filter((a: any) => /^[^\s@]+@[^\s@]+$/.test(text(a?.email))).slice(0, 20).map((a: any) => ({ email: text(a.email), ...(a.expired ? { expired: true } : {}) })),
      cloud: d?.grants?.cloud === true && /^[^\s@]+@[^\s@]+$/.test(text(d?.cloud?.email)) ? { email: text(d.cloud.email) } : null,
      searxngUrl: LOCAL.test(text(d?.searxng?.url)) ? text(d.searxng.url) : "",
      ollamaUrl: LOCAL.test(text(d?.ollamaUrl)) || /^https?:\/\/[^\s]+$/.test(text(d?.ollamaUrl)) ? text(d.ollamaUrl).replace(/\/+$/, "") : "",
      thinking: ({ off: "off", low: "low", high: "high", most: "high" } as const)[text(d?.strataThinking) as "off" | "low" | "high" | "most"] || "",
      localServers: (Array.isArray(d?.localServers) ? d.localServers : [])
        .filter((s: any) => Array.isArray(s) && /^https?:\/\/[^\s]+$/.test(text(s[1]))).slice(0, 30)
        .map((s: any): [string, string] => [text(s[0], 40) || new URL(text(s[1])).host, text(s[1]).replace(/\/+$/, "")]),
    };
    if (cache.size > 20) cache.clear();
    cache.set(key, { at: Date.now(), ai });
    seen = true;
    // (Remembered for the syncing that runs by itself, outside any request: see `lender`.)
    if (ai.drive) lastLender = ai; else if (lastLender?.url === url) lastLender = null;
    if (ai.cloud) lastCloud = ai; else if (lastCloud?.url === url) lastCloud = null;
    return ai;
  } catch { return null; }
}

/** A model as the portal lists it for its apps: `kind` and `url` when its server can be asked directly. */
export interface PortalModel { id: string; name: string; provider: string; providerId: string; loaded?: boolean; kind?: string; url?: string }
const modelCache = new Map<string, { at: number; it: Promise<{ models: PortalModel[]; current: string } | null> }>();
/** Every model the portal offers, when the request came through one that shares its models; null otherwise, and for a
 *  portal too old to list them (its servers are looked at then, see ai/local-models.ts). */
export function portalModels() {
  const p = portal();
  if (!p?.models) return Promise.resolve(null);
  const key = `${p.url}|${p.token}`, hit = modelCache.get(key);
  if (hit && Date.now() - hit.at < 5000) return hit.it;
  const it = fetch(`${p.url}/api/share/models`, { headers: { Authorization: `Bearer ${p.token}` }, signal: AbortSignal.timeout(15000) })
    .then(async (r) => { const d: any = r.ok ? await r.json() : null; return d && Array.isArray(d.models) ? { models: d.models as PortalModel[], current: text(d.current) } : null; })
    .catch(() => null);
  if (modelCache.size > 20) modelCache.clear();
  modelCache.set(key, { at: Date.now(), it });
  return it;
}
/** Claude's models through Claude Code as the portal lists them, [id, name]; null outside one. */
export const portalClaude = async () => (await portalModels())?.models.filter((m) => m.providerId === "claude-code").map((m): [string, string] => [m.id.slice("claude-code::".length), m.name]) || null;

let seen = false, lastLender: PortalAi | null = null, lastCloud: PortalAi | null = null;
/** A portal has asked this planner for something since it started. Its Google sign-ins are usually made with the same
 *  sign-in ID as the planner's, so nothing is withdrawn at Google then (that would end the portal's sign-ins too). */
export const portalSeen = () => seen;
/** The portal whose Google account stands in for Drive: the one this request came through, else (for the syncing that
 *  runs by itself) the one last seen lending it. Only asked when nobody is signed in to Google in the planner. */
export const lender = (): PortalAi | null => (portal()?.drive ? portal() : null) || lastLender;

/** The same for reading Google Cloud projects (Gemini's exact limits, which are also looked at outside any request). */
export const cloudLender = (): PortalAi | null => (portal()?.cloud ? portal() : null) || lastCloud;

const cloudTokens = new Map<string, { token: string; until: number }>();
/** A token that reads the Google Cloud projects of the account a portal lends for that, for the next while. */
export async function cloudToken(p: PortalAi): Promise<string> {
  const have = cloudTokens.get(p.url);
  if (have && have.until > Date.now() + 60_000) return have.token;
  const res = await fetch(`${p.url}/api/share/cloud-token`, { headers: { Authorization: `Bearer ${p.token}` }, signal: AbortSignal.timeout(30000) }).catch(() => null);
  const d: any = res ? await res.json().catch(() => ({})) : {};
  if (!res?.ok || !text(d?.token, 4000)) {
    if (lastCloud?.url === p.url && (!res || res.status === 403)) lastCloud = null;
    throw new Error(text(d?.error) || `${p.name} isn't answering, and the planner's own Google sign-in doesn't allow reading your project's limits.`);
  }
  cloudTokens.set(p.url, { token: text(d.token, 4000), until: Number(d.until) || Date.now() + 10 * 60_000 });
  return text(d.token, 4000);
}
export function forgetCloudToken() { cloudTokens.clear(); }

const driveTokens = new Map<string, { token: string; until: number }>();
/** A token for the Google Drive of the account a portal lends, for the next while. */
export async function driveToken(p: PortalAi): Promise<string> {
  const have = driveTokens.get(p.url);
  if (have && have.until > Date.now() + 60_000) return have.token;
  const res = await fetch(`${p.url}/api/share/drive-token`, { headers: { Authorization: `Bearer ${p.token}` }, signal: AbortSignal.timeout(30000) }).catch(() => null);
  const d: any = res ? await res.json().catch(() => ({})) : {};
  if (!res?.ok || !text(d?.token, 4000)) {
    // (The portal was closed or started again, or the grant was taken back: it lends nothing until it's seen again.)
    if (lastLender?.url === p.url && (!res || res.status === 403)) lastLender = null;
    throw new Error(text(d?.error) || `${p.name} isn't answering, and nobody is signed in to Google in the planner itself.`);
  }
  driveTokens.set(p.url, { token: text(d.token, 4000), until: Number(d.until) || Date.now() + 10 * 60_000 });
  return text(d.token, 4000);
}
export function forgetDriveToken() { driveTokens.clear(); }

/** The portal's SearXNG doesn't answer (Docker closed, after a restart of the computer): the portal is asked to start
 *  Docker and it, and waited for. True when it answers again. */
export async function startPortalSearxng(p: PortalAi): Promise<boolean> {
  const res = await fetch(`${p.url}/api/share/searxng/start`, { method: "POST", headers: { Authorization: `Bearer ${p.token}` }, signal: AbortSignal.timeout(4 * 60_000) }).catch(() => null);
  return !!res?.ok;
}

const mailTokens = new Map<string, { token: string; until: number }>();
/** A token that reads one of the portal's Gmail accounts for the next while (kept until shortly before it runs out). */
export async function gmailToken(email: string): Promise<string> {
  const p = portal();
  if (!p) throw new Error("Not inside a portal.");
  const key = `${p.url}|${email}`, have = mailTokens.get(key);
  if (have && have.until > Date.now() + 60_000) return have.token;
  const res = await fetch(`${p.url}/api/share/gmail-token?email=${encodeURIComponent(email)}`, { headers: { Authorization: `Bearer ${p.token}` }, signal: AbortSignal.timeout(30000) });
  const d: any = await res.json().catch(() => ({}));
  if (!res.ok || !text(d?.token, 4000)) throw new Error(text(d?.error) || `${p.name} couldn't sign in to that Gmail account.`);
  mailTokens.set(key, { token: text(d.token, 4000), until: Number(d.until) || Date.now() + 10 * 60_000 });
  return text(d.token, 4000);
}
/** (A token Google refused: asked for again next time.) */
export function forgetGmailToken(email: string) { const p = portal(); if (p) mailTokens.delete(`${p.url}|${email}`); }

/** Runs the handling of a request with the portal's AI setup in place, when the request came through a portal (and
 *  not from a phone on the home network, which can't claim to be one). A portal that doesn't answer changes nothing. */
export async function withPortal<T>(req: Req, work: () => Promise<T>): Promise<T> {
  const url = text(req.headers["x-portal-url"]).replace(/\/+$/, ""), token = text(req.headers["x-portal-token"]);
  if (!url || !token || (req as Req & { lan?: boolean }).lan || !LOCAL.test(url)) return work();
  const ai = await load(url, token);
  return ai ? store.run(ai, work) : work();
}
