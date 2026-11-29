// Your taste on the page (shared/taste.ts, server/taste.ts): the thumbs on the stops of the days as they really went
// (the itinerary's Actual view: the plan itself can still change, and isn't what happened) and in the map's place
// panel, and the little "why" box that follows a thumb. Shown only with the setting on (Settings → Plan style → Your
// taste) and on the computer the planner runs on: a phone on the home network is refused the ratings and shows none.
import { type Mark, type Rating, type Taste, NO_TASTE, isLocalModel, markOf, ratingOf, whyFor } from "../../../shared/taste";
import { askConfirm } from "../core/ask";
import { api, esc, toast } from "../core/dom";
import { icon } from "../core/icons";
import { onAppPrefs, prefs } from "../core/prefs";
import { state } from "../core/state";

let taste: Taste = NO_TASTE, here = false, wanted = false;
const listeners: (() => void)[] = [];
/** Told when the ratings or the profile change (the settings card draws itself again). */
export const onTaste = (fn: () => void) => { listeners.push(fn); };
export const tasteNow = () => taste;
/** The thumbs show: the setting is on and the ratings could be read. */
export const tasteOn = () => prefs.app.taste && here;

function took(t: Taste) { taste = t; here = true; paint(); for (const fn of listeners) fn(); }
export const setTaste = took;

async function load() {
  if (!prefs.app.taste) { paint(); return; }
  try { took(await api<Taste>("/api/taste")); } catch { here = false; paint(); }
}

/** What a thumb needs to know about its place. */
export interface Rated { name: string; lat?: number; lng?: number; kind?: string; what?: string; city?: string; cc?: string }

const attrs = (p: Rated) => (Object.entries(p) as [string, unknown][]).filter(([, v]) => v !== undefined && v !== "" && v !== null).map(([k, v]) => ` data-t-${k}="${esc(v)}"`).join("");
const placeOf = (el: HTMLElement): Rated => {
  const d = el.dataset, num = (v?: string) => (v !== undefined && Number.isFinite(+v) ? +v : undefined);
  return { name: d.tName || "", lat: num(d.tLat), lng: num(d.tLng), kind: d.tKind, what: d.tWhat, city: d.tCity, cc: d.tCc };
};

/** The thumbs for a place: up, "it was alright" between them, and down ("" for one without a name). They're hidden
 *  until the setting is on. */
export function thumbsHtml(p: Rated, cls = "") {
  if (!p.name.trim()) return "";
  const r = tasteOn() ? ratingOf(taste, p.name, p) : undefined;
  return `<span class="thumbs${cls ? ` ${cls}` : ""}" data-thumbs${attrs(p)}${tasteOn() ? "" : " hidden"}>${buttons(r)}</span>`;
}
const SAY: Record<Mark, [string, string]> = {
  up: ["I liked this place", "You liked it: click to take that back"],
  ok: ["It was alright: fine, but I wouldn't go out of my way for it again", "You found it alright: click to take that back"],
  down: ["I didn't like this place", "You didn't like it: click to take that back"],
};
const button = (m: Mark, r?: Rating) => {
  const set = !!r && markOf(r) === m;
  return `<button type="button" class="thumb ${m}${set ? " set" : ""}" data-thumb="${m}" aria-pressed="${set}" title="${SAY[m][set ? 1 : 0]}">${icon(m === "up" ? "thumbsUp" : m === "ok" ? "meh" : "thumbsDown")}</button>`;
};
const buttons = (r?: Rating) => button("up", r) + button("ok", r) + button("down", r);

/** Every thumb on the page as the ratings have it now. */
function paint() {
  for (const box of document.querySelectorAll<HTMLElement>("[data-thumbs]")) {
    box.hidden = !tasteOn();
    if (!tasteOn()) continue;
    const p = placeOf(box), r = ratingOf(taste, p.name, p);
    box.innerHTML = buttons(r);
  }
  if (!tasteOn()) closeWhy();
}

async function send(p: Rated, mark: Mark | null, why: string[] = []) {
  const like = mark === "ok" ? "ok" : mark === null ? null : mark === "up";
  try { took(await api<Taste>("/api/taste/rate", { method: "POST", body: JSON.stringify({ ...p, like, why, group: Number(state.travelers) || undefined }) })); return true; }
  catch (e) { toast(`Couldn't keep that rating: ${(e as Error).message}`); return false; }
}

// ---- Why: a few words to tick after a thumb, by the thumb; a click anywhere else or Escape puts it away. --------------
let why: HTMLElement | null = null;
function closeWhy() { why?.remove(); why = null; }

function openWhy(by: HTMLElement, p: Rated, mark: Mark) {
  closeWhy();
  const box = document.createElement("div");
  box.className = "thumb-why";
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-label", mark === "up" ? "What you liked" : mark === "ok" ? "Why it was only alright" : "What you didn't like");
  const chosen = new Set(ratingOf(taste, p.name, p)?.why || []);
  const draw = () => {
    box.innerHTML = `<b>${mark === "up" ? "What did you like?" : mark === "ok" ? "Why only alright?" : "What was wrong?"}</b><span class="hint">If you want to say: it makes your profile better.</span>
      <div class="thumb-why-chips">${whyFor(mark).map((w) => `<button type="button" class="chip${chosen.has(w) ? " on" : ""}" data-why="${esc(w)}" aria-pressed="${chosen.has(w)}">${esc(w)}</button>`).join("")}</div>`;
  };
  draw();
  box.onclick = async (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-why]");
    if (!b) return;
    const w = b.dataset.why!;
    if (chosen.has(w)) chosen.delete(w); else chosen.add(w);
    draw();
    await send(p, mark, [...chosen]);
  };
  document.body.append(box);
  // Under the thumb, kept inside the window.
  const r = by.getBoundingClientRect(), w = box.offsetWidth, h = box.offsetHeight;
  box.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w))}px`;
  box.style.top = `${r.bottom + h + 12 > window.innerHeight ? Math.max(8, r.top - h - 6) : r.bottom + 6}px`;
  why = box;
}

/** Once, at the start: the ratings, and the thumbs' clicks wherever they are on the page. */
export function initTaste() {
  if (wanted) return;
  wanted = true;
  let was = prefs.app.taste;
  onAppPrefs(() => { if (prefs.app.taste !== was) { was = prefs.app.taste; void load(); } });
  void load();
  document.addEventListener("click", async (e) => {
    const t = e.target as HTMLElement, b = t.closest<HTMLElement>("[data-thumb]"), box = b?.closest<HTMLElement>("[data-thumbs]");
    if (!b || !box) { if (why && !t.closest(".thumb-why")) closeWhy(); return; }
    e.preventDefault(); e.stopPropagation();
    const p = placeOf(box), mark = b.dataset.thumb as Mark, now = ratingOf(taste, p.name, p);
    // The same thumb again takes the rating back.
    if (now && markOf(now) === mark) { closeWhy(); await send(p, null); return; }
    if (await send(p, mark)) { const again = box.querySelector<HTMLElement>(`[data-thumb="${mark}"]`); if (again) openWhy(again, p, mark); }
  }, true);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && why) { closeWhy(); e.stopPropagation(); } }, true);
  addEventListener("scroll", () => closeWhy(), true);
}

/** Before a request to the planner: whether your taste goes with it. A local model gets it without asking (the server
 *  adds it; nothing leaves the computer). Any other model gets it only when that's allowed in Settings and they say
 *  yes here, each time: closing the window, or "without it", plans without. `name`: the model as the menu has it. */
export async function tasteGoesTo(model: string, name: string, doing = "plan"): Promise<boolean> {
  if (!tasteOn() || isLocalModel(model) || !prefs.app.tasteCloud || (!taste.profile && !taste.ratings.length)) return false;
  return askConfirm({
    title: `Send your taste to ${name || "this model"}?`,
    text: `${name || "This model"} doesn't run on this computer. With your taste, this ${doing} sends it your profile and the places you rated near the trip.\n\nThat's the kind of data advertisers pay for, and once sent it can't be taken back. Without it, the ${doing} is made as for anyone.`,
    ok: "Send my taste", cancel: "Without it", danger: true,
  });
}
