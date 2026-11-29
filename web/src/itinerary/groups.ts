// A split day's groups by hand: who is in which group (the button on a group's heading), and a stop dragged by its
// number into a group's column (or out of the split, onto the day) to say who does it. A day whose groups only have
// labels ("Group A") gets everyone sorted into them at once, so the plan knows who was where; from then on its stops
// say who does them by name. Each change has Undo.
import type { Day, ItineraryItem } from "../../../shared/types";
import { JOIN, cleanNames, company } from "../../../shared/people";
import { $$, closeOnBackdrop, esc, toast } from "../core/dom";
import { fmtDate } from "../core/format";
import { icon } from "../core/icons";
import { save, state } from "../core/state";
import { drawMap } from "../map/draw";
import { isReadOnly } from "../saves/read-only";
import { byWho, parentGroup, splitGroup } from "../trip/modes";
import { renderItinerary } from "./render";

const redraw = () => { save(); renderItinerary(); drawMap({ fit: false }); };
const copy = (items: ItineraryItem[]) => items.map((x) => ({ ...x }));
const total = (items: ItineraryItem[]) => items.reduce((n, y) => n + (Number(y.cost) || 0), 0);
const minutes = (t: string) => { const m = /^(\d{1,2}):(\d{2})/.exec(t || ""); return m ? +m[1] * 60 + +m[2] : null; };

/** A group's column in the plan: its day, its label ("Group A", or the names), and its stops (by index in the day). */
interface Column { di: number; g: string; items: number[] }
const columnOf = (el: HTMLElement | null): Column | null => {
  const t = el?.closest<HTMLElement>(".track[data-g]"), day = t?.closest<HTMLElement>(".day[data-i]");
  if (!t || !day) return null;
  // (Its own stops, not those of the groups it splits into further down.)
  const own = [...t.querySelectorAll<HTMLElement>(".item[data-k]")].filter((li) => li.closest(".track") === t);
  return { di: Number(day.dataset.i), g: t.dataset.g || "", items: own.map((li) => Number(li.dataset.k!.split("-")[1])) };
};

/** A stop into a group (`to`: its column), or out of the split (`to` null: everyone does it), on its day or another.
 *  It keeps its time. */
export function setStopGroup(di: number, xi: number, toDi: number, to: Column | null) {
  const days = state.itinerary?.days, from = days?.[di], dest = days?.[toDi], x = from?.items[xi];
  if (!from || !dest || !x) return;
  if (di === toDi && (to?.g ?? "") === splitGroup(x)) return;
  const before = { from: copy(from.items), dest: copy(dest.items), fromCost: from.estimatedCost, destCost: dest.estimatedCost };
  const mates = to ? to.items.map((i) => dest.items[i]).filter((y) => y && y !== x) : [];
  const named = to ? mates.some((y) => y.who?.length) || (!mates.length && byWho(dest.items)) : false;
  if (!to) { delete x.who; delete x.group; delete x.people; }
  else if (named) { x.who = to.g.split(JOIN); delete x.group; delete x.people; }
  else {
    x.group = to.g; delete x.who;
    const people = mates.find((y) => y.people)?.people;
    if (people) x.people = people; else delete x.people;
  }
  // Where it goes in the day: with a labelled group, after that group's last stop (labelled groups are a run of stops
  // one after another); on another day otherwise by its time; on its own day it stays where it is (a day by name is
  // in time order anyway), except out of a labelled split: after the split, not in the middle of it.
  from.items.splice(xi, 1);
  if (di !== toDi) delete x.leg; // (a way set by hand went from the stop before it on its old day)
  const last = to && !named ? mates[mates.length - 1] : undefined;
  if (last) dest.items.splice(dest.items.indexOf(last) + 1, 0, x);
  else if (di !== toDi) {
    const t = minutes(x.time), at = t == null ? -1 : dest.items.findIndex((y) => { const m = minutes(y.time); return m != null && m > t; });
    dest.items.splice(at < 0 ? dest.items.length : at, 0, x);
  } else {
    let at = xi;
    if (!to && !byWho(dest.items)) while (at < dest.items.length && splitGroup(dest.items[at])) at++;
    dest.items.splice(at, 0, x);
  }
  from.estimatedCost = total(from.items); dest.estimatedCost = total(dest.items);
  redraw();
  toast(to ? `“${x.place}” is ${to.g}'s now${di !== toDi ? `, on day ${toDi + 1} (${fmtDate(dest.date)})` : ""}` : `Everyone does “${x.place}” now`, () => {
    from.items = before.from; dest.items = before.dest; from.estimatedCost = before.fromCost; dest.estimatedCost = before.destCost;
    redraw();
  });
}

/** The drag of a stop's number (move-stops.ts) dropped on a group's column: true when that took it. */
export function dropOnGroup(e: DragEvent, di: number, xi: number): boolean {
  const col = columnOf(e.target as HTMLElement);
  if (!col) return false;
  setStopGroup(di, xi, col.di, col);
  return true;
}

/** Who is in a group. On a day that says who does what by name: the people of this column, ticked. On a day whose
 *  groups only have labels: all of the day's groups at once, each with the travelers to pick (a day half by label and
 *  half by name can't be shown). A person can be in several: in a group and in the one it splits into later, or in one
 *  group in the morning and another in the afternoon, so there may be more groups than people. Without names for the
 *  travelers yet, those are asked for first. */
export function openGroupPeople(col: Column) {
  const day = state.itinerary?.days[col.di];
  if (!day) return;
  const dlg = document.createElement("dialog");
  dlg.className = "keys-dialog stop-edit group-people";
  document.body.append(dlg);
  closeOnBackdrop(dlg);
  dlg.addEventListener("close", () => dlg.remove());
  const byName = byWho(day.items);
  // The day's labelled groups, in the order they come.
  const labels = [...new Set(day.items.map(splitGroup).filter(Boolean))], labelSet = new Set(labels);
  const ticked = new Set(byName ? col.g.split(JOIN) : []);
  // Who is in each labelled group. A group that splits again holds the people of the groups it splits into: picked
  // for one of those, a person is in it too; taken out of it, out of those as well.
  const inGroupNow = new Map<string, Set<string>>(labels.map((g) => [g, new Set<string>()]));
  const parents = (g: string): string[] => { const p = parentGroup(g, labelSet); return p ? [p, ...parents(p)] : []; };
  const toggle = (g: string, n: string) => {
    if (inGroupNow.get(g)!.has(n)) for (const o of labels) { if (o === g || parents(o).includes(g)) inGroupNow.get(o)!.delete(n); }
    else for (const o of [g, ...parents(g)]) inGroupNow.get(o)?.add(n);
  };
  let error = "";

  /** Something was changed: what was wrong before is no longer said. */
  const settled = () => { error = ""; dlg.querySelector(".cx-error")?.remove(); };
  const draw = () => {
    const people = state.people || [];
    const head = `<div class="se-head"><h3>${icon("users")} ${byName ? "Who is in this group" : "Who was in which group"}</h3><span class="hint">Day ${col.di + 1} · ${esc(fmtDate(day.date) || day.date)}</span><button type="button" class="icon-btn" data-gp-close title="Close">${icon("x")}</button></div>`;
    if (people.length < 2) {
      dlg.innerHTML = `${head}<div class="se-body"><p class="hint">The travelers have no names yet. Name them (in the order you like to read them), and the plan can say who does what.</p>
        <label class="se-f"><span>Names</span><input type="text" data-gp-names placeholder="e.g. Me, Anna, Ben, Cara" value="${esc(people.join(", "))}"></label>
        ${error ? `<p class="cx-error">${esc(error)}</p>` : ""}</div>
        <div class="se-acts"><span class="se-gap"></span><button type="button" class="btn" data-gp-close>Cancel</button><button type="button" class="btn solid" data-gp-named>Next</button></div>`;
    } else if (byName) {
      dlg.innerHTML = `${head}<div class="se-body"><p class="hint">Who does ${col.items.length === 1 ? "this stop" : `these ${col.items.length} stops`}: ${esc(col.items.map((i) => day.items[i]?.place.split(",")[0]).filter(Boolean).join(" · "))}. Everyone ticked: they're done together.</p>
        <div class="se-row se-who">${people.map((n) => `<label class="inline-check"><input type="checkbox" data-gp-tick="${esc(n)}"${ticked.has(n) ? " checked" : ""}> ${esc(n)}</label>`).join("")}</div>
        ${error ? `<p class="cx-error">${esc(error)}</p>` : ""}</div>
        <div class="se-acts"><span class="se-gap"></span><button type="button" class="btn" data-gp-close>Cancel</button><button type="button" class="btn solid" data-gp-save>Save</button></div>`;
    } else {
      const count = (g: string) => day.items.find((x) => splitGroup(x) === g && x.people)?.people;
      const stopsOf = (g: string) => day.items.filter((x) => splitGroup(x) === g).map((x) => x.place.split(",")[0]).join(" · ");
      dlg.innerHTML = `${head}<div class="se-body"><p class="hint">Pick who was in each group. The stops then say who does them by name, and the groups are called after their people. Someone can be in more than one: in a group and in the one it splits into, or in different groups at different times of the day.</p>
        <div class="gp-grid">${labels.map((g) => { const has = inGroupNow.get(g)!, want = count(g);
          return `<div class="gp-row" style="--in:${parents(g).length}"><div class="gp-g"><b>${esc(g)}</b>${want ? `<span class="hint${has.size && has.size !== want ? " off" : ""}">${has.size} of ${want}</span>` : ""}<small>${esc(stopsOf(g))}</small></div>
            <div class="gp-people">${people.map((n) => `<button type="button" class="chip${has.has(n) ? " on" : ""}" data-gp-in="${esc(g)}" data-gp-n="${esc(n)}" aria-pressed="${has.has(n)}">${esc(n)}</button>`).join("")}</div></div>`; }).join("")}</div>
        ${error ? `<p class="cx-error">${esc(error)}</p>` : ""}</div>
        <div class="se-acts"><span class="se-gap"></span><button type="button" class="btn" data-gp-close>Cancel</button><button type="button" class="btn solid" data-gp-save>Save</button></div>`;
    }
    for (const b of dlg.querySelectorAll<HTMLButtonElement>("[data-gp-close]")) b.onclick = () => dlg.close();
    for (const b of dlg.querySelectorAll<HTMLButtonElement>("[data-gp-in]")) b.onclick = () => {
      const g = b.dataset.gpIn!, n = b.dataset.gpN!, top = dlg.querySelector(".se-body")?.scrollTop || 0;
      toggle(g, n); error = ""; draw();
      dlg.querySelector(".se-body")!.scrollTop = top;
      [...dlg.querySelectorAll<HTMLButtonElement>("[data-gp-in]")].find((o) => o.dataset.gpIn === g && o.dataset.gpN === n)?.focus();
    };
    for (const c of dlg.querySelectorAll<HTMLInputElement>("[data-gp-tick]")) c.onchange = () => { if (c.checked) ticked.add(c.dataset.gpTick!); else ticked.delete(c.dataset.gpTick!); settled(); };
    const named = dlg.querySelector<HTMLButtonElement>("[data-gp-named]");
    if (named) named.onclick = () => {
      const names = cleanNames(dlg.querySelector<HTMLInputElement>("[data-gp-names]")!.value);
      if (names.length < 2) { error = "Give at least two names, with commas between them."; draw(); return; }
      state.people = names;
      if (names.length > (Number(state.travelers) || 0)) state.travelers = names.length;
      error = ""; save(); draw();
    };
    const ok = dlg.querySelector<HTMLButtonElement>("[data-gp-save]");
    if (ok) ok.onclick = () => (byName ? saveColumn() : saveDay());
  };

  const done = (before: ItineraryItem[], said: string) => {
    dlg.close(); redraw();
    toast(said, () => { day.items = before; redraw(); });
  };
  /** This column's stops are these people's. */
  const saveColumn = () => {
    if (!ticked.size) { error = "Tick who is in this group (everyone: the stops are done together)."; draw(); return; }
    const before = copy(day.items), who = company([...ticked], state.people || [], Number(state.travelers) || 0);
    for (const i of col.items) { const x = day.items[i]; if (!x) continue; if (who.length) x.who = [...who]; else delete x.who; delete x.group; delete x.people; }
    done(before, who.length ? `${who.join(JOIN)}: ${col.items.length} stop${col.items.length === 1 ? "" : "s"}` : "Everyone does those stops now");
  };
  /** Every labelled group of the day gets its people: those picked for it, and for the groups it splits into. */
  const saveDay = () => {
    const members = (g: string) => (state.people || []).filter((n) => inGroupNow.get(g)?.has(n));
    const empty = labels.filter((g) => !members(g).length);
    if (empty.length) { error = `Nobody is in ${empty.join(", ")} yet: pick at least one person for each group.`; draw(); return; }
    const before = copy(day.items);
    // (Each stop's group read first: once one stop says who by name, the labels of the others read differently.)
    const of = day.items.map(splitGroup);
    day.items.forEach((x, i) => { if (!of[i]) return; x.who = members(of[i]); delete x.group; delete x.people; });
    done(before, `Day ${col.di + 1}'s groups now say who is in them`);
  };

  draw();
  dlg.showModal();
  dlg.querySelector<HTMLElement>("input, select")?.focus();
}

/** The groups' buttons in the plan. */
export function wireGroups(out: HTMLElement) {
  if (isReadOnly()) return;
  for (const b of $$<HTMLButtonElement>("[data-track-who]", out)) b.onclick = (e) => { e.stopPropagation(); const col = columnOf(b); if (col) openGroupPeople(col); };
}

/** A stop of this day is in a group (so dropping it on the day itself takes it out). */
export const inGroup = (d: Day | undefined, xi: number) => !!d?.items[xi] && !!splitGroup(d.items[xi]);
