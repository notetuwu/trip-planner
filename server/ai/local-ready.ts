// Before a model on this computer is asked anything: is another one loaded? Two at once don't fit a graphics card and
// can bring the computer down, and the model servers don't know of each other (Strata keeps its model loaded while
// Ollama loads another at the first request). So the model that was picked takes the place of the loaded one, once that
// is out. Inside a portal the portal sees to it; on its own, or in a portal too old to be asked, the planner does.
import { portal } from "../portal";
import { getJson } from "../util/http";
import { OLLAMA_URL, STRATA_URL } from "./local-models";

/** What Ollama and Strata have loaded now. (Embedding models are small and don't count.) */
export async function loadedLocal(): Promise<{ base: string; model: string }[]> {
  const ollama = (portal()?.models && portal()!.ollamaUrl) || OLLAMA_URL;
  const [ps, health] = await Promise.all([getJson(`${ollama}/api/ps`, 1500).catch(() => null), getJson(`${STRATA_URL}/health`, 1500).catch(() => null)]);
  return [
    ...(Array.isArray(ps?.models) ? ps.models : []).map((m: any) => ({ base: ollama, model: String(m?.name || "") })).filter((m: { model: string }) => m.model && !/embed/i.test(m.model)),
    ...(health?.service === "strata" && health.loaded !== false && health.model ? [{ base: STRATA_URL, model: String(health.model) }] : []),
  ];
}

/** Takes a model out of memory and waits until it's out; throws when it's at work or can't be. */
async function unload(l: { base: string; model: string }, wanted: string) {
  const busy = () => new Error(`${l.model} is loaded and at work, so ${wanted} wasn't loaded: two at once don't fit the graphics card. Try again when it's done, or pick that one.`);
  if (l.base === STRATA_URL) {
    if ((await getJson(`${l.base}/status`, 1500).catch(() => null))?.busy === true) throw busy();
    const { stopStrata } = await import("../routes/strata");
    return stopStrata();
  }
  // (Ollama lets go of it once it has answered what it's at.)
  await fetch(`${l.base}/api/generate`, { method: "POST", body: JSON.stringify({ model: l.model, keep_alive: 0 }), signal: AbortSignal.timeout(60_000) }).catch(() => {});
  for (let i = 0; i < 60; i++) {
    if (!(await loadedLocal()).some((x) => x.base === l.base && x.model === l.model)) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw busy();
}

/** Before this model is asked: whatever else is loaded is taken out first. Throws when that is at work. Only ever called
 *  for something the person asked for; opening the planner asks no model. */
export async function localReady(base: string, model: string, signal?: AbortSignal): Promise<void> {
  const p = portal();
  if (p?.models) {
    const res = await fetch(`${p.url}/api/share/ready`, {
      method: "POST", headers: { Authorization: `Bearer ${p.token}`, "Content-Type": "application/json" }, body: JSON.stringify({ url: base, name: model }), signal,
    }).catch((e) => { if (signal?.aborted) throw e; return null; });
    if (res?.ok) return;
    if (res && res.status !== 404 && res.status !== 403) throw new Error((await res.json().catch(() => ({})) as { error?: string }).error || `${p.name} couldn't get ${model} ready.`);
  }
  if (!/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/.test(base)) return;
  for (const l of await loadedLocal()) if (l.base !== base || l.model !== model) await unload(l, model);
}
