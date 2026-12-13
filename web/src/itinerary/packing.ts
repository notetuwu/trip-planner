// A packing list worked out from the trip itself (no AI): sockets for the countries, clothes for the forecast or the
// season, gear for what's planned (mountains, hikes, onsen, churches), and documents for how you travel. Ticked items
// and your own additions are saved with the trip.
import type { Itinerary } from "../../../shared/types";
import { $$, esc } from "../core/dom";
import { save, session, state } from "../core/state";
import { stayLoc } from "../geo/locate";
import { packingList as shared } from "../../../shared/packing";

export type { PackGroup } from "../../../shared/packing";

/** The suggested list for the current trip. */
export const packingList = (it: Itinerary) => shared(it, state.stays, (s) => stayLoc(s as never), session.weather);

/** How much of the packing list is ticked. */
export function packingCount(it: Itinerary) {
  const packed = state.packed || {};
  const all = [...packingList(it).flatMap((g) => g.items.map((i) => i.text)), ...(state.packingExtra || [])];
  return { done: all.filter((t) => packed[t]).length, all: all.length };
}

export function packingHtml(it: Itinerary) {
  const packed = state.packed || {}, extra = state.packingExtra || [];
  const groups = packingList(it);
  const { done, all: total } = packingCount(it);
  const row = (text: string, why?: string, own = false) => `<li><label><input type="checkbox" data-packed="${esc(text)}" ${packed[text] ? "checked" : ""}>
      <span>${esc(text)}${why ? ` <span class="hint">· ${esc(why)}</span>` : ""}</span></label>${own ? `<button class="icon-btn" data-unpack="${esc(text)}" title="Remove">×</button>` : ""}</li>`;
  return `<details class="packing fold" data-fold="packing">
    <summary><h2>Packing list</h2><span class="hint">${done} of ${total} packed · from your trip's countries, weather and plans</span></summary>
    <div class="packing-groups">${groups.map((g) => `<div><div class="ahead-sub">${esc(g.title)}</div><ul>${g.items.map((i) => row(i.text, i.why)).join("")}</ul></div>`).join("")}
      <div><div class="ahead-sub">Your own</div><ul>${extra.map((t) => row(t, undefined, true)).join("")}</ul>
        <form class="pack-add"><input placeholder="Add an item…" maxlength="80"><button class="btn">Add</button></form></div>
    </div>
  </details>`;
}

export function wirePacking(root: HTMLElement, rerender: () => void) {
  for (const box of $$<HTMLInputElement>("[data-packed]", root)) box.onchange = () => {
    state.packed = { ...state.packed, [box.dataset.packed!]: box.checked };
    if (!box.checked) delete state.packed[box.dataset.packed!];
    save();
  };
  for (const b of $$<HTMLButtonElement>("[data-unpack]", root)) b.onclick = () => {
    state.packingExtra = (state.packingExtra || []).filter((t) => t !== b.dataset.unpack);
    save(); rerender();
  };
  const form = root.querySelector<HTMLFormElement>(".pack-add");
  if (form) form.onsubmit = (e) => {
    e.preventDefault();
    const text = form.querySelector("input")!.value.trim();
    if (text && !(state.packingExtra || []).includes(text)) { state.packingExtra = [...(state.packingExtra || []), text]; save(); rerender(); }
  };
}
