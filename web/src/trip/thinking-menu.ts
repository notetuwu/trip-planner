// How much the model thinks before it answers, picked beside the message box (the trip chat and the route planner):
// a small button, and a menu above it that offers what the picked model can be told. A model served by Strata takes
// a level (off, low, medium, high); a model from Ollama thinks or doesn't (on, off). It is the same setting as
// Settings → Local models → Thinking, saved at once. For every other model there is no button: the planner doesn't
// set how much those think.
import { api } from "../core/dom";
import { icon } from "../core/icons";
import { portal } from "../core/portal";
import { lastModels } from "../generate/models";

export type Thinking = "off" | "low" | "medium" | "high";
export const THINKING: Record<Thinking, { label: string; short: string; tip: string }> = {
  off: { label: "Off", short: "Off", tip: "Answers straight away. The fastest, sometimes sloppier." },
  low: { label: "Low", short: "Low", tip: "Thinks briefly first. Good for quick questions and small changes." },
  medium: { label: "Medium", short: "Med", tip: "Thinks it through before answering. The usual choice." },
  high: { label: "High", short: "High", tip: "Thinks as long as it needs to. The slowest: a big question can take minutes." },
};
const ORDER: Thinking[] = ["off", "low", "medium", "high"];
/** For a model that only thinks or doesn't. */
const ON = { label: "On", short: "On", tip: "Thinks before it answers. More careful, slower." };

/** What a model can be told about thinking: "levels" (one served by Strata), "onoff" (one from Ollama), or nothing. */
function thinkingKind(id: string): "levels" | "onoff" | null {
  // (Inside a portal that is the portal's setting.)
  if (!id.startsWith("local|") || portal?.models) return null;
  if (id.startsWith("local|ollama|")) return "onoff";
  return lastModels?.local.find((m) => m.id === id)?.server === "Strata" ? "levels" : null;
}

let level: Thinking = "medium", loaded: Promise<void> | null = null;
const redraw = new Set<() => void>();
const load = () => (loaded ||= api<{ tune?: { thinking?: string } }>("/api/settings")
  .then((s) => { if (ORDER.includes(s.tune?.thinking as Thinking)) level = s.tune!.thinking as Thinking; }, () => {})
  .then(() => redraw.forEach((f) => f())));

/** The level in use (as last read from the settings, or picked here). */
export const thinkingLevel = () => level;
/** Settings changed it: the buttons follow. */
export function thinkingChanged(to: string) { if (ORDER.includes(to as Thinking)) { level = to as Thinking; redraw.forEach((f) => f()); } }

/** Makes `button` the thinking picker for the model chosen in `model` (a <select> of model ids). */
export function mountThinking(button: HTMLButtonElement, model: HTMLSelectElement) {
  let drop = () => {};
  const draw = (open = false) => {
    drop(); drop = () => {};
    const menuId = `${button.id}Menu`;
    document.getElementById(menuId)?.remove();
    // What the picked model can be told: Strata a level; a model from Ollama to think or not; the others (LM Studio
    // and the like, and every model that isn't local) nothing, so there is no button for them.
    const kind = thinkingKind(model.value);
    button.hidden = !kind;
    if (!kind) return;
    const on = level !== "off";
    const now = kind === "levels" ? THINKING[level] : on ? ON : THINKING.off;
    button.innerHTML = `${icon("brain")}<span>${now.short}</span>`;
    button.title = `Thinking: ${now.label}. ${now.tip} Click to change ${kind === "levels" ? "how much the model thinks" : "whether the model thinks"} before it answers.`;
    button.dataset.thinking = level;
    button.setAttribute("aria-haspopup", "menu");
    button.setAttribute("aria-expanded", String(open));
    if (!open) return;
    const menu = document.createElement("div");
    menu.id = menuId;
    menu.className = "cp-mode-menu cp-think-menu";
    menu.setAttribute("role", "menu");
    // Strata: the four levels. Ollama: on or off ("On" keeps the level last picked for Strata, Medium if there was none).
    const items: { pick: Thinking; label: string; tip: string; chosen: boolean }[] = kind === "levels"
      ? ORDER.map((k) => ({ pick: k, label: THINKING[k].label, tip: THINKING[k].tip, chosen: k === level }))
      : [{ pick: "off", label: "Off", tip: THINKING.off.tip, chosen: !on }, { pick: on ? level : "medium", label: ON.label, tip: ON.tip, chosen: on }];
    menu.innerHTML = `<div class="cp-mode-head">Thinking <span class="muted">before it answers</span></div>${items.map((x) => `<button type="button" role="menuitemradio" aria-checked="${x.chosen}" class="cp-mode-item${x.chosen ? " on" : ""}" data-think-pick="${x.pick}">
        ${icon(x.pick === "off" ? "zap" : "brain")}<span><b>${x.label}</b><small>${x.tip}</small></span>${x.chosen ? icon("check", "cp-mode-on") : ""}</button>`).join("")}`;
    button.parentElement!.appendChild(menu);
    menu.querySelectorAll<HTMLButtonElement>("[data-think-pick]").forEach((x) => {
      x.onclick = async () => {
        level = x.dataset.thinkPick as Thinking;
        redraw.forEach((f) => f());
        await api("/api/settings", { method: "POST", body: JSON.stringify({ tune: { thinking: level } }) }).catch(() => {});
      };
    });
    // Closes on a click anywhere else, or Escape.
    const close = (e: Event) => { if (e instanceof KeyboardEvent ? e.key === "Escape" : !menu.contains(e.target as Node) && !button.contains(e.target as Node)) draw(false); };
    document.addEventListener("pointerdown", close, true);
    document.addEventListener("keydown", close, true);
    drop = () => { document.removeEventListener("pointerdown", close, true); document.removeEventListener("keydown", close, true); };
  };
  const refresh = () => draw(false);
  redraw.add(refresh);
  button.onclick = () => draw(button.getAttribute("aria-expanded") !== "true");
  // The model is picked by hand, and filled in by the page (when the list of models arrives, when a trip is opened).
  model.addEventListener("change", refresh);
  new MutationObserver(refresh).observe(model, { childList: true });
  button.closest(".cp-box")?.addEventListener("focusin", (e) => { if (e.target !== button && button.getAttribute("aria-expanded") !== "true") refresh(); });
  refresh();
  void load();
}
