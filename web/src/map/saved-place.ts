// A saved place's own part of the place panel (map/add.ts; it took the place of the dot's popup): the star that makes
// it a must-see, which list it's from, Skip, and for a place picked on the map, Rename and Remove.
import type { Place } from "../../../shared/types";
import { esc } from "../core/dom";
import { type Mark, save, session, setListPlaces, state } from "../core/state";
import { removePlace, renderChips, setMark } from "../places/chips";
import { drawMap } from "./draw";
import { icon } from "../core/icons";
import { askText } from "../core/ask";

const fromWhere = (p: Place) => (p.custom ? "Picked on the map" : p.from ? `In your list “${p.from}”` : "A saved place");

/** Renames a place picked on the map; returns its new name (none: kept as it was). */
async function renameCustom(t: string) {
  const p = state.customPlaces.find((x) => x.title === t);
  const name = p && await askText({ title: "Rename place", value: t, ok: "Rename", required: true });
  if (!p || !name || name === t || session.places.some((x) => x.title === name)) return;
  p.title = name;
  // Marks and group sizes are keyed by name, so move them along.
  if (t in state.marks) { state.marks[name] = state.marks[t]; delete state.marks[t]; }
  if (t in state.who) { state.who[name] = state.who[t]; delete state.who[t]; }
  if (state.how && t in state.how) { state.how[name] = state.how[t]; delete state.how[t]; }
  setListPlaces(session.listPlaces); save(); renderChips(); drawMap();
  return name;
}

/** Fills in and wires the panel's saved-place parts (`[data-saved-must]`, `[data-saved]`); `reopen` shows the panel
 *  again under a new name, `close` closes it. */
export function wireSaved(el: HTMLElement, title: string, { reopen, close }: { reopen: (name: string) => void; close: () => void }) {
  const must = el.querySelector<HTMLButtonElement>("[data-saved-must]")!, box = el.querySelector<HTMLElement>("[data-saved]")!;
  const draw = () => {
    const p = session.places.find((x) => x.title === title), mark = state.marks[title];
    must.hidden = box.hidden = !p;
    if (!p) return;
    must.classList.toggle("on", mark === "must");
    must.setAttribute("aria-pressed", String(mark === "must"));
    must.title = mark === "must" ? "A must-see (click to unstar)" : "Make it a must-see";
    box.innerHTML = `${icon("list")}<span>${esc(fromWhere(p))}${mark === "skip" ? " · skipped: never planned" : ""}</span>
      <button type="button" data-skip title="${mark === "skip" ? "Plan it again" : "Never plan it"}">${mark === "skip" ? "Unskip" : "Skip"}</button>
      ${p.custom ? `<button type="button" data-rename>Rename</button><button type="button" data-remove>Remove</button>` : ""}`;
  };
  const toggle = (m: Mark) => { setMark(title, state.marks[title] === m ? undefined : m); draw(); };
  must.onclick = () => toggle("must");
  box.onclick = async (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (!b) return;
    if (b.dataset.skip != null) toggle("skip");
    else if (b.dataset.rename != null) { const name = await renameCustom(title); if (name) reopen(name); }
    else if (b.dataset.remove != null) { close(); removePlace(title); }
  };
  draw();
}
