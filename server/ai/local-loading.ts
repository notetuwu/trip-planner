// A local model that isn't in graphics memory yet is loaded there first, which for a big one takes from seconds to a
// minute or more, and the server says nothing meanwhile. So that wait is called what it is ("Loading qwen3.8:27b into
// graphics memory…") instead of "Thinking…": the server is asked whether the model is loaded, and again every
// second and a half until it is.
import { getJson } from "../util/http";
import { STRATA_URL, parseModelId } from "./local-models";

/** Whether the model is in memory now; null when the server doesn't say (then nothing is claimed either way). */
export async function modelLoaded(modelId: string): Promise<boolean | null> {
  if (!modelId.startsWith("local|")) return null;
  const { kind, base, model } = parseModelId(modelId);
  try {
    // Ollama lists what it has loaded.
    if (kind === "ollama") {
      const d = await getJson(`${base}/api/ps`, 1500);
      return Array.isArray(d?.models) ? d.models.some((m: any) => m?.name === model || m?.model === model) : null;
    }
    // Strata serves one model, and its health says whether it is loaded: { "status": "ok", "loaded": true, … } (it
    // can be set to load at the first request, and to unload after a while). Other servers that speak the OpenAI API
    // don't say.
    if (base === STRATA_URL) {
      const loaded = (await getJson(`${base}/health`, 1500))?.loaded;
      return typeof loaded === "boolean" ? loaded : null;
    }
  } catch { /* not answering: said elsewhere */ }
  return null;
}

/** Says "Loading … into graphics memory…" if the model isn't loaded yet, and `then` once it is. Returns what stops
 *  it: call that when the model's first words arrive (from then on the caller says what's happening) and at the end. */
export function sayWhileLoading(modelId: string, say: (text: string) => void, then: string): () => void {
  let stopped = false;
  void (async () => {
    if (await modelLoaded(modelId) !== false || stopped) return;
    say(`Loading ${parseModelId(modelId).model} into graphics memory…`);
    for (let i = 0; i < 400 && !stopped; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      if (stopped) return;
      if (await modelLoaded(modelId) !== false) { if (!stopped) say(then); return; }
    }
  })();
  return () => { stopped = true; };
}
