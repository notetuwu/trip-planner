// What the planner is doing right now, said where they're looking: a strip that rises out of the top of the message
// box while a request runs ("Checking where the stays are", 3 of 8, with a bar), and goes again when it's done. The
// small line at the foot of the window said the same, and was easy to miss: a plan whose model had finished looked
// stuck while the map was still being asked about every stay.
import type { Live } from "../core/progress";

/** "Checking where the stays are (3 of 8)…" → what it's doing, and how far through. */
function parts(status: string) {
  const counted = status.match(/^(.*?)\s*\((\d+) of (\d+)\)\s*(?:…|\.\.\.)?\s*$/);
  if (counted && +counted[3] > 0) return { what: counted[1], at: +counted[2], of: +counted[3] };
  return { what: status.replace(/\s*(?:…|\.\.\.)\s*$/, ""), at: 0, of: 0 };
}

/** Shows `live` in `dock` (an element at the top of the message box), or takes the strip away when `live` is null. */
export function drawStep(dock: HTMLElement, live: Live | null, model = "") {
  if (!live) {
    if (dock.hidden) return;
    const gone = () => { dock.hidden = true; dock.innerHTML = ""; };
    if (!dock.animate || matchMedia("(prefers-reduced-motion: reduce)").matches) return gone();
    dock.animate([{ opacity: 1, height: `${dock.offsetHeight}px` }, { opacity: 0, height: "0px", paddingTop: "0px", paddingBottom: "0px", marginBottom: "0px" }], { duration: 160, easing: "ease-in" }).onfinish = gone;
    return;
  }
  const fresh = dock.hidden || !dock.childElementCount;
  if (fresh) {
    dock.hidden = false;
    dock.innerHTML = `<span class="cp-step-spin" aria-hidden="true"></span><span class="cp-step-text"><b></b><small></small></span><span class="cp-step-count"></span><span class="cp-step-bar"><i></i></span>`;
    for (const a of dock.getAnimations?.() || []) a.cancel();
    if (dock.animate && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const full = dock.offsetHeight;
      dock.animate([{ opacity: 0, height: "0px", paddingTop: "0px", paddingBottom: "0px" }, { opacity: 1, height: `${full}px` }], { duration: 260, easing: "cubic-bezier(.2, .8, .2, 1)" });
    }
  }
  const p = parts(live.status || "Working");
  // Only what changed is written: the spinner and the bar keep moving smoothly.
  const set = (sel: string, text: string) => { const el = dock.querySelector<HTMLElement>(sel)!; if (el.textContent !== text) el.textContent = text; };
  set(".cp-step-text b", p.what);
  set(".cp-step-text small", [model, live.tokens ? `${live.tokens.toLocaleString()} tokens` : "", `${live.seconds} s`].filter(Boolean).join(" · "));
  set(".cp-step-count", p.of ? `${p.at} of ${p.of}` : "");
  const bar = dock.querySelector<HTMLElement>(".cp-step-bar")!;
  bar.classList.toggle("loose", !p.of);
  bar.querySelector<HTMLElement>("i")!.style.width = p.of ? `${Math.max(4, Math.round((p.at / p.of) * 100))}%` : "";
  dock.title = live.status;
}
