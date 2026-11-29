// The Journal (from the itinerary's toolbar): what you really did each day, in a few loose lines (written here, or in
// the phone file during the trip and brought in with Import from phone), and "Work out the day": the selected model
// reads the entry against what was planned and writes the day as it really went (server/trip/journal.ts), with the
// expenses it mentions for you to add to Costs. The plan stays as it was; the itinerary's Planned / Actual switch
// shows either. Days without an entry went as planned (once their date has come), and any day can be changed by hand
// under Actual.
import type { Day, ItineraryItem } from "../../../shared/types";
import { type ActualDay, type FoundExpense, actualDays, dayHasCome, handDay, mergeJournal } from "../../../shared/journal";
import { type Expense, expenseId, mergeFromPhone } from "../../../shared/expenses";
import { closeOnBackdrop, esc, toast } from "../core/dom";
import { dayColor, fmtDate, todayIso } from "../core/format";
import { icon } from "../core/icons";
import { streamRequest } from "../core/progress";
import { save, session, state } from "../core/state";
import { askConfirm, tell } from "../core/ask";
import { isReadOnly } from "../saves/read-only";
import { PHONE_EXPENSES } from "../export/offline-extras";
import { cleanNames } from "../../../shared/people";
import { shown } from "./costs-data";
import { genericMeal } from "../core/maps-links";
import { thumbsHtml } from "../taste/taste";

let dlg: HTMLDialogElement | null = null, redraw: () => void = () => {};
/** The days being worked out now (by date), with what the model is doing. */
const busy = new Map<string, { status: string; abort: AbortController }>();
/** Tells the itinerary to draw itself again (handed in: render.ts imports this file). */
export const setJournalRedraw = (fn: () => void) => { redraw = fn; };

/** The model that reads the journal: the trip chat's when one is picked, else the planning model. */
const model = () => state.chatModel || state.model;
/** That model as the Model menu names it. */
const modelName = () => [...(document.querySelector<HTMLSelectElement>("#model")?.options || [])].find((o) => o.value === model())?.textContent?.trim() || model() || "none picked";
const days = () => state.itinerary?.days || [];
const entry = (date: string) => state.journal?.[date];
/** A day's entry was changed after its actual day was worked out. */
const stale = (date: string) => { const a = state.actual?.[date], e = entry(date); return !!a && !!e && a.from !== e.at; };

export const hasActual = () => Object.keys(state.actual || {}).length > 0;
export const journalCount = () => Object.values(state.journal || {}).filter((e) => e.text.trim()).length;

function setEntry(date: string, text: string) {
  const journal = { ...(state.journal || {}) };
  if (text.trim() || journal[date]?.done?.length) journal[date] = { ...journal[date], text, at: Date.now() };
  else delete journal[date];
  state.journal = Object.keys(journal).length ? journal : undefined;
  save();
}

async function workOut(d: Day) {
  const e = entry(d.date);
  if (!e?.text.trim() || busy.has(d.date)) return;
  // A day changed by hand: working it out from the entry again would replace those changes.
  if (state.actual?.[d.date]?.byHand && !(await askConfirm({ title: "Work it out again?", text: `You changed ${fmtDate(d.date)} by hand. Working it out from your journal entry replaces those changes.`, ok: "Work it out again" }))) return;
  const abort = new AbortController();
  busy.set(d.date, { status: "Starting…", abort });
  draw();
  try {
    const { day } = await streamRequest<{ day: ActualDay }>("/api/journal", {
      model: model(), date: d.date, text: e.text, at: e.at, planned: d, done: e.done || [], people: state.people || [], currency: state.currency,
      localCurrency: state.itinerary?.localCurrency || state.currency, city: d.city,
    }, (l) => { const b = busy.get(d.date); if (b) { b.status = `${l.status}${l.seconds ? ` · ${l.seconds}s` : ""}`; const el = dlg?.querySelector(`[data-jr-status="${d.date}"]`); if (el) el.textContent = b.status; } }, abort.signal);
    state.actual = { ...(state.actual || {}), [d.date]: day };
    save();
  } catch (err) {
    if ((err as Error).name !== "AbortError") toast(`Couldn't work out ${fmtDate(d.date)}: ${(err as Error).message}`);
  } finally {
    busy.delete(d.date);
    draw(); redraw();
  }
}

/** The expenses a day's entry mentioned, into Costs (once). */
function addExpenses(date: string) {
  const a = state.actual?.[date];
  if (!a?.expenses?.length || a.added) return;
  const expenses = { ...(state.expenses || {}) }, now = Date.now();
  a.expenses.forEach((f: FoundExpense, i) => {
    const e: Expense = { what: f.what, amount: f.amount, currency: f.currency, date, kind: f.kind || "other", at: now + i, ...(f.paidBy ? { paidBy: f.paidBy } : {}), ...(f.split?.length ? { split: f.split } : {}) };
    expenses[expenseId(now + i)] = e;
  });
  state.expenses = expenses;
  state.actual = { ...state.actual, [date]: { ...a, added: true } };
  save();
  toast(`${a.expenses.length} expense${a.expenses.length === 1 ? "" : "s"} added to Costs`);
  draw(); redraw();
}

/** The travelers' names given in the phone file, for a trip that has none yet (its expenses say who paid by name). */
export function takePhoneNames(people: unknown): boolean {
  if (state.people?.length || !Array.isArray(people)) return false;
  const names = cleanNames(people.filter((n): n is string => typeof n === "string").join(", "));
  if (names.length < 2) return false;
  state.people = names;
  if (names.length > state.travelers) state.travelers = names.length;
  return true;
}

/** The file the phone file sends ("Send to the app"): its journal entries, and its expenses as Costs imports them. */
async function importPhone(file: File) {
  let data: { kind?: string; journal?: unknown; expenses?: unknown; base?: unknown; people?: unknown };
  try { data = JSON.parse(await file.text()); } catch { data = {}; }
  if (data?.kind !== PHONE_EXPENSES) { await tell({ title: "Not a file from the phone", text: "Choose the file the phone file saves with “Send”." }); return; }
  const j = mergeJournal(state.journal, data.journal);
  const m = data.expenses ? mergeFromPhone(data.base && typeof data.base === "object" ? (data.base as never) : undefined, state.expenses, data.expenses) : null;
  const money = m ? m.added + m.changed + m.removed : 0;
  const named = takePhoneNames(data.people);
  if (!j.taken && !money && !named) { await tell({ title: "Nothing new", text: "Everything in that file is here already." }); return; }
  if (j.taken) state.journal = j.journal;
  if (m && money) state.expenses = Object.keys(m.expenses).length ? m.expenses : undefined;
  save();
  toast([j.taken ? `${j.taken} journal entr${j.taken === 1 ? "y" : "ies"}` : "", money ? `${money} expense change${money === 1 ? "" : "s"}` : ""].filter(Boolean).join(" and ") + " from the phone");
  draw(); redraw();
}

/** One stop of a day as it went. */
/** A stop of a day as it went. `city`: the day's town, for a thumb up or down on the place (your taste: only on days
 *  that are worked out from the journal, which is what really happened; not on rides or a meal without a name). */
const stopRow = (x: Day["items"][number], cur: string, kept = false, city?: string) => `<li${kept ? ' class="kept"' : ""}><span class="jr-time">${esc(x.time || "")}</span><div><b>${esc(x.place)}</b>${kept ? ` <span class="jr-kept">as planned</span>` : ""}${x.who?.length ? ` <span class="hint">${esc(x.who.join(", "))}</span>` : ""}
  ${x.description ? `<div>${esc(x.description)}</div>` : ""}${x.transport ? `<div class="hint">${esc(x.transport)}</div>` : ""}</div>${x.cost ? `<span class="jr-cost">${esc(shown(x.cost, cur))}</span>` : ""}${city !== undefined && x.kind !== "transfer" && !genericMeal(x.place) ? thumbsHtml({ name: x.place, ...(typeof x.lat === "number" && typeof x.lng === "number" ? { lat: x.lat, lng: x.lng } : {}), kind: x.kind, city }) : ""}</li>`;

function actualBlock(a: ActualDay, date: string, ro: boolean) {
  const cur = state.currency;
  const ex = a.expenses || [];
  return `<div class="jr-actual">
    <div class="jr-actual-head"><b>${icon("check")} ${esc(a.title)}</b>${a.byHand ? `<span class="hint">changed by hand</span>` : ""}${stale(date) ? `<span class="jr-stale">${icon("warn")} the entry changed since: work it out again</span>` : ""}</div>
    ${a.notes ? `<p class="hint">${esc(a.notes)}</p>` : ""}
    <ul class="jr-stops">${a.items.map((x, i) => stopRow(x, cur, !!a.kept?.includes(i))).join("")}</ul>
    ${a.unclear?.length ? `<p class="hint jr-unclear">${icon("info")} Left open: ${esc(a.unclear.join("; "))}</p>` : ""}
    ${ex.length ? `<div class="jr-money"><div class="hint">Expenses it mentions:</div><ul>${ex.map((f) => `<li><span>${esc(f.what)}</span><span class="hint">${esc([f.paidBy ? `paid by ${f.paidBy}` : "", f.split?.length ? `for ${f.split.join(", ")}` : ""].filter(Boolean).join(" · "))}</span><b>${esc(shown(f.amount, f.currency))}</b></li>`).join("")}</ul>
      ${a.added ? `<span class="hint">${icon("check")} Added to Costs</span>` : ro ? "" : `<button type="button" class="btn" data-jr-add="${date}">${icon("wallet")} Add ${ex.length === 1 ? "it" : `all ${ex.length}`} to Costs</button>`}</div>` : ""}
    ${ro ? "" : `<button type="button" class="link-btn jr-drop" data-jr-drop="${date}" title="Forget this worked-out day (the entry stays)">Remove</button>`}
  </div>`;
}

function draw() {
  if (!dlg?.open) return;
  const body = dlg.querySelector<HTMLElement>(".jr-body")!, ro = isReadOnly(), top = body.scrollTop;
  const withText = days().filter((d) => entry(d.date)?.text.trim());
  const todo = withText.filter((d) => !state.actual?.[d.date] || stale(d.date));
  body.innerHTML = `
    <p class="hint">Write loosely what you really did each day: where you went, what you skipped and why, how you got around, who paid what. “Work out the day” reads it against the plan and writes the day as it went; the plan itself stays, and the itinerary's <b>Planned / Actual</b> switch shows either. The entry is sent to the model you chat with (${esc(modelName())}).</p>
    ${ro ? "" : `<div class="jr-tools">
      <label class="btn" title="The file the phone file saves with “Send”: its journal entries and expenses">${icon("upload")} Import from phone<input type="file" accept=".json,application/json" data-jr-import hidden></label>
      <button type="button" class="btn solid" data-jr-all${todo.length && !busy.size ? "" : " disabled"}>${icon("sparkles")} Work out ${todo.length ? `${todo.length} day${todo.length === 1 ? "" : "s"}` : "the days"}</button>
    </div>`}
    ${days().length ? days().map((d, i) => {
      const e = entry(d.date), a = state.actual?.[d.date], b = busy.get(d.date);
      return `<section class="jr-day" style="--c:${dayColor(i)}">
        <div class="jr-head"><span class="bal-dot">${i + 1}</span><span><b>${esc(fmtDate(d.date))}</b><small>${esc(String(d.city || d.title || ""))}</small></span></div>
        <div class="jr-plan hint">Planned: ${esc(d.items.filter((x) => x.kind !== "transfer").map((x) => x.place.split(",")[0]).join(" · ") || "nothing")}${e?.done?.length ? `<br>${icon("check")} Ticked on the phone: ${esc(e.done.join(" · "))}` : ""}</div>
        <textarea class="jr-text" data-jr-text="${d.date}" rows="${e?.text ? Math.min(10, Math.max(3, Math.ceil(e.text.length / 90))) : 2}" placeholder="What did you really do?"${ro ? " readonly" : ""}>${esc(e?.text || "")}</textarea>
        ${ro ? "" : `<div class="jr-acts">${b ? `<span class="hint jr-busy">${icon("hourglass")} <span data-jr-status="${d.date}">${esc(b.status)}</span></span><button type="button" class="btn" data-jr-stop="${d.date}">Stop</button>`
          : `<button type="button" class="btn" data-jr-work="${d.date}"${e?.text.trim() ? "" : " disabled"}>${icon("sparkles")} ${a ? "Work it out again" : "Work out the day"}</button>`}</div>`}
        ${a ? actualBlock(a, d.date, ro) : ""}
      </section>`;
    }).join("") : `<p class="hint">The journal goes by the plan's days: make a plan first.</p>`}`;
  body.scrollTop = top;
  const byDate = (date: string) => days().find((d) => d.date === date);
  for (const t of body.querySelectorAll<HTMLTextAreaElement>("[data-jr-text]")) {
    // Kept as they type; the buttons catch up when they leave the box.
    t.oninput = () => setEntry(t.dataset.jrText!, t.value);
    t.onchange = () => { draw(); redraw(); };
  }
  for (const b of body.querySelectorAll<HTMLButtonElement>("[data-jr-work]")) b.onclick = () => { const d = byDate(b.dataset.jrWork!); if (d) workOut(d); };
  for (const b of body.querySelectorAll<HTMLButtonElement>("[data-jr-stop]")) b.onclick = () => busy.get(b.dataset.jrStop!)?.abort.abort();
  for (const b of body.querySelectorAll<HTMLButtonElement>("[data-jr-add]")) b.onclick = () => addExpenses(b.dataset.jrAdd!);
  for (const b of body.querySelectorAll<HTMLButtonElement>("[data-jr-drop]")) {
    b.onclick = async () => {
      const date = b.dataset.jrDrop!;
      if (!(await askConfirm({ title: "Remove this worked-out day?", text: `${fmtDate(date)} goes back to showing the plan under Actual. Your journal entry stays${state.actual?.[date]?.added ? ", and so do the expenses already added to Costs" : ""}.`, ok: "Remove" }))) return;
      const actual = { ...(state.actual || {}) };
      delete actual[date];
      state.actual = Object.keys(actual).length ? actual : undefined;
      // (Actual stays picked with none left: it shows the days as planned, and says why.)
      save(); draw(); redraw();
    };
  }
  const all = body.querySelector<HTMLButtonElement>("[data-jr-all]");
  // One day after the other: a local model has one thing to do at a time, and a limit is easier on the others.
  if (all) all.onclick = async () => { for (const d of todo) { if (!dlg?.open) break; await workOut(d); } };
  const pick = body.querySelector<HTMLInputElement>("[data-jr-import]");
  if (pick) pick.onchange = () => { const f = pick.files?.[0]; pick.value = ""; if (f) importPhone(f); };
}

export function openJournal() {
  if (!dlg) {
    dlg = document.createElement("dialog");
    dlg.className = "keys-dialog journal-dialog";
    dlg.innerHTML = `<div class="pl-head"><h2>${icon("pencil")} Journal</h2><span class="hint">What you really did, day by day.</span>
      <form method="dialog"><button class="icon-btn" title="Close">${icon("x")}</button></form></div><div class="jr-body"></div>`;
    document.body.append(dlg);
    closeOnBackdrop(dlg);
    dlg.addEventListener("close", () => redraw());
  }
  if (!dlg.open) dlg.showModal();
  draw();
}

/** The Planned / Actual switch above the days: always there (before any day has been worked out, Actual says how
 *  it gets its days). */
export function actualSwitchHtml() {
  const n = Object.keys(state.actual || {}).filter((date) => days().some((d) => d.date === date)).length;
  return `<div class="actual-switch"><div class="segs"><button type="button" class="seg${session.showActual ? "" : " on"}" data-actual="0">Planned</button><button type="button" class="seg${session.showActual ? " on" : ""}" data-actual="1">Actual</button></div>
    <span class="hint">${!session.showActual ? "The plan. Actual shows the trip as it really went: the plan, except where your journal or your own edits say otherwise."
      : `The trip as it went: the plan, except ${n ? `the ${n} day${n === 1 ? "" : "s"} your journal or your edits changed` : "where your journal or your edits change it"}. Edit a day here, or write it in the journal and work it out.`}</span></div>`;
}

/** The day being changed by hand under Actual (by date): a copy of its stops until Save. */
let editing: { date: string; title: string; items: ItineraryItem[] } | null = null;

/** The trip as it really went: each day's actual version, else the planned day, which counts as gone as planned once
 *  its date has come (the days still to come are only the plan). Each can be changed by hand. */
export function actualDaysHtml(cur: string) {
  const today = todayIso(), ro = isReadOnly();
  return actualDays(days(), state.actual).map((d, i) => {
    const real = !!state.actual?.[d.date], come = real || dayHasCome(d.date, today), a = d as Partial<ActualDay> & Day;
    const tag = real ? `${icon("check")} ${a.byHand ? "changed by hand" : "as it went"}` : come ? `${icon("check")} went as planned` : "still to come";
    const head = `<div class="day-head"><h4><span class="date">Day ${i + 1} · ${esc(fmtDate(d.date) || d.date)}</span>${esc(d.title || "")}</h4>
        <span class="right"><span class="actual-tag${real ? " real" : come ? " planned" : ""}">${tag}</span>${d.estimatedCost ? `<span class="budget-pill">${esc(shown(d.estimatedCost, cur))}</span>` : ""}${ro || editing?.date === d.date ? "" : `<button type="button" class="icon-btn" data-act-edit="${esc(d.date)}" title="Change this day as it went: its stops, times and costs (the plan stays as it is)">${icon("pencil")}</button>`}</span></div>`;
    return `<div class="day actual-day${come ? "" : " as-planned"}" id="day-${i}" data-i="${i}" data-date="${esc(d.date)}" style="--c:${dayColor(i)}">
      ${head}
      ${editing?.date === d.date ? editHtml(real) : `${d.notes ? `<p class="day-notes">${esc(d.notes)}</p>` : ""}
      <ul class="jr-stops">${d.items.map((x, k) => stopRow(x, cur, real && !!a.kept?.includes(k), come ? d.city : undefined)).join("")}</ul>
      ${real && a.unclear?.length ? `<p class="hint jr-unclear">${icon("info")} Left open: ${esc(a.unclear.join("; "))}</p>` : ""}`}
    </div>`;
  }).join("");
}

/** The day's stops to change: time, name, what it cost, what happened; remove one or add one. */
function editHtml(real: boolean) {
  const e = editing!;
  return `<div class="act-edit">
    <label class="act-title"><span class="hint">Title</span><input data-act-title value="${esc(e.title)}" placeholder="What the day was"></label>
    ${e.items.map((x, k) => `<div class="act-row" data-act-row="${k}">
      <input type="time" data-act-f="time" value="${esc(/^\d{1,2}:\d{2}/.test(x.time || "") ? x.time.slice(0, 5).padStart(5, "0") : "")}" aria-label="Time">
      <div class="act-what"><input data-act-f="place" value="${esc(x.place)}" placeholder="Where" aria-label="Where">
        <input data-act-f="description" value="${esc(x.description || "")}" placeholder="What happened (optional)" aria-label="What happened"></div>
      <input type="number" min="0" step="0.01" data-act-f="cost" value="${x.cost ? esc(x.cost) : ""}" placeholder="Cost" aria-label="${esc(`Cost (${state.currency || ""} for the group)`)}" title="${esc(`What it cost (${state.currency || ""}, for the group)`)}">
      <button type="button" class="icon-btn" data-act-del="${k}" title="Didn't happen: take it out">${icon("trash")}</button>
    </div>`).join("") || `<p class="hint">No stops: the day as an empty one.</p>`}
    <button type="button" class="link-btn act-add" data-act-add>${icon("plus")} Add a stop</button>
    <div class="act-acts">${real ? `<button type="button" class="link-btn" data-act-reset title="Forget how it went: the day goes back to the plan (the journal entry stays)">${icon("undo")} Back to the plan</button>` : ""}<span class="se-gap"></span>
      <button type="button" class="btn" data-act-cancel>Cancel</button><button type="button" class="btn solid" data-act-save>Save</button></div>
  </div>`;
}

/** The Actual view's buttons: Edit on a day, and the editor's own. */
export function wireActual(root: HTMLElement) {
  const planned = (date: string) => days().find((d) => d.date === date);
  for (const b of root.querySelectorAll<HTMLButtonElement>("[data-act-edit]")) b.onclick = () => {
    const date = b.dataset.actEdit!, d = state.actual?.[date] || planned(date);
    if (!d) return;
    editing = { date, title: d.title || "", items: d.items.map((x) => ({ ...x })) };
    redraw();
    root.querySelector<HTMLInputElement>(`.act-edit [data-act-row] [data-act-f="place"]`)?.focus({ preventScroll: true });
  };
  const box = root.querySelector<HTMLElement>(".act-edit");
  if (!box || !editing) return;
  const e = editing;
  // Kept as they type, so adding or removing a row keeps what's been typed in the others.
  box.querySelector<HTMLInputElement>("[data-act-title]")!.oninput = (ev) => { e.title = (ev.target as HTMLInputElement).value; };
  for (const row of box.querySelectorAll<HTMLElement>("[data-act-row]")) {
    const x = e.items[+row.dataset.actRow!];
    for (const inp of row.querySelectorAll<HTMLInputElement>("[data-act-f]")) inp.oninput = () => {
      const f = inp.dataset.actF!, v = inp.value;
      if (f === "cost") { if (v === "") delete x.cost; else x.cost = Math.max(0, Number(v) || 0); }
      else if (f === "time") x.time = v;
      else if (f === "place") x.place = v;
      else x.description = v;
    };
  }
  for (const b of box.querySelectorAll<HTMLButtonElement>("[data-act-del]")) b.onclick = () => { e.items.splice(+b.dataset.actDel!, 1); redraw(); };
  box.querySelector<HTMLButtonElement>("[data-act-add]")!.onclick = () => {
    const mins = e.items.map((x) => /^(\d{1,2}):(\d{2})/.exec(x.time || "")).filter((m): m is RegExpExecArray => !!m).map((m) => +m[1] * 60 + +m[2]);
    const t = mins.length ? Math.min(23 * 60, Math.max(...mins) + 60) : 9 * 60;
    e.items.push({ time: `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`, place: "", description: "", kind: "other" });
    redraw();
    root.querySelector<HTMLInputElement>(`.act-edit [data-act-row="${e.items.length - 1}"] [data-act-f="place"]`)?.focus();
  };
  box.querySelector<HTMLButtonElement>("[data-act-cancel]")!.onclick = () => { editing = null; redraw(); };
  box.querySelector<HTMLButtonElement>("[data-act-reset]")?.addEventListener("click", async () => {
    if (!(await askConfirm({ title: "Back to the plan?", text: `${fmtDate(e.date)} goes back to showing the day as planned. Your journal entry stays${state.actual?.[e.date]?.added ? ", and so do the expenses already added to Costs" : ""}.`, ok: "Back to the plan" }))) return;
    const actual = { ...(state.actual || {}) };
    delete actual[e.date];
    state.actual = Object.keys(actual).length ? actual : undefined;
    editing = null;
    save(); redraw();
  });
  box.querySelector<HTMLButtonElement>("[data-act-save]")!.onclick = () => {
    const plan = planned(e.date);
    if (!plan) { editing = null; redraw(); return; }
    // (A stop left without a name is dropped; the rest in the order of their times, those without one where they were.)
    const items = e.items.map((x) => ({ ...x, place: x.place.trim(), time: (x.time || "").slice(0, 5) })).filter((x) => x.place);
    const at = (x: ItineraryItem) => (/^\d{2}:\d{2}$/.test(x.time) ? x.time : null);
    items.sort((p, q) => { const a = at(p), b = at(q); return a && b ? a.localeCompare(b) : 0; });
    const base = state.actual?.[e.date] || plan;
    const day = handDay(base, items, plan.items, e.title, entry(e.date)?.at ?? state.actual?.[e.date]?.from ?? 0);
    state.actual = { ...(state.actual || {}), [e.date]: day };
    editing = null;
    save(); redraw(); draw();
    toast(`Saved ${fmtDate(e.date)} as it went`);
  };
  // Enter in a field saves, Escape leaves it as it was.
  box.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && (ev.target as HTMLElement).tagName === "INPUT") { ev.preventDefault(); box.querySelector<HTMLButtonElement>("[data-act-save]")!.click(); }
    if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); editing = null; redraw(); }
  });
}
