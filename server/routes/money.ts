// A saved trip's money, for whatever asks from outside the page (a portal's chat, see server/portal.ts): what the plan
// estimates against the budget, what was really spent and by whom, who owes whom, and the expenses themselves; adding,
// changing and removing an expense; the expenses as a CSV file. All of it with the same sums the Costs window uses
// (shared/expenses.ts).
//   GET  /api/saves/<name>/money          the summary
//   POST /api/saves/<name>/expenses       { op: "add" | "update" | "remove", id?, expense? }: changes one, answers with the summary
//                                         { op: "add", expenses: [...] }: adds many in one save, answers { ids, skipped, money }
//   GET  /api/saves/<name>/expenses.csv   every expense, one a row
//
// A change is written the way the page's own Save writes (through PUT /api/saves, so who changed what, the history,
// the kept versions and sync all see it), and when the trip is the one open in a window, into the open trip too, so
// the window takes it the next time it looks instead of writing its older copy over it.
import fs from "node:fs";
import path from "node:path";
import { type Expense, type Expenses, KINDS, balances, cleanExpense, decimals, expenseId, inTrip, settleUp, spending } from "../../shared/expenses";
import { PORT, SAVES_DIR, cleanName } from "../config";
import { eurRates } from "../trip/fuel";
import { type Req, type Res, readJson, sendJson } from "../util/http";
import { changeCurrent } from "./current";

const addDays = (iso: string, n: number) => new Date(new Date(`${iso}T00:00:00Z`).getTime() + n * 864e5).toISOString().slice(0, 10);
const ISO = /^\d{4}-\d{2}-\d{2}$/;

export function readTrip(name: string): { clean: string; trip: any } | null {
  const clean = cleanName(name);
  try { return clean ? { clean, trip: JSON.parse(fs.readFileSync(path.join(SAVES_DIR, `${clean}.json`), "utf8")) } : null; } catch { return null; }
}

export async function summary(clean: string, trip: any) {
  const cur: string = /^[A-Z]{3}$/.test(trip.currency) ? trip.currency : "EUR", f = 10 ** decimals(cur), round = (n: number) => Math.round(n * f) / f;
  const fx = { EUR: 1, ...(await eurRates().catch(() => ({}))) } as Record<string, number>;
  const people: string[] = Array.isArray(trip.people) ? trip.people.filter((n: unknown) => typeof n === "string" && n) : [];
  const travelers = Math.max(1, Number(trip.travelers) || 1);
  const rows = Object.entries((trip.expenses || {}) as Expenses).map(([id, e]) => ({ id, ...e }))
    .sort((a, b) => b.date.localeCompare(a.date) || (b.at || 0) - (a.at || 0));
  const sum = spending(rows, people, cur, fx), bal = balances(rows, people, cur, fx);
  const days: any[] = Array.isArray(trip.itinerary?.days) ? trip.itinerary.days : [];
  const stays: any[] = (Array.isArray(trip.stays) ? trip.stays : []).filter((s: any) => ISO.test(String(s?.start || "")));
  const start = stays.map((s) => s.start).sort()[0] || days[0]?.date || "", end = stays.map((s) => addDays(s.start, Number(s.nights) || 0)).sort().at(-1) || days.at(-1)?.date || "";
  // The budget is a day, per person (older trips: for the whole group).
  const perDay = (Number(trip.dailyBudget) || 0) * (trip.budgetPer === "person" ? travelers : 1);
  return {
    name: clean, title: String(trip.itinerary?.destination || ""), currency: cur, travelers, people, start, end,
    plan: days.length ? {
      total: round(days.reduce((n, d) => n + (Number(d.estimatedCost) || 0), 0)),
      budget: round(perDay * days.length), budgetPerDay: round(perDay),
      days: days.map((d) => ({ date: String(d.date || ""), city: String(d.city || ""), cost: round(Number(d.estimatedCost) || 0), spent: round(sum.byDay[d.date] || 0) })),
    } : null,
    spent: {
      total: round(sum.total), count: rows.filter((e) => e.kind !== "settle").length, unrated: sum.unrated,
      byKind: KINDS.filter(([k]) => sum.byKind[k]).map(([k, label]) => ({ kind: k, label, amount: round(sum.byKind[k]) })),
      share: Object.fromEntries(Object.entries(sum.share).map(([n, v]) => [n, round(v)])),
    },
    balances: Object.fromEntries(Object.entries(bal).map(([n, v]) => [n, round(v)])),
    settle: settleUp(bal, cur),
    expenses: rows.map((e) => { const v = inTrip(e, cur, fx); return { ...e, inTrip: v == null ? null : round(v) }; }),
  };
}

const cell = (v: unknown) => { const s = String(v ?? ""); return /[",\n;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export async function handleMoney(req: Req, res: Res, name: string, what: string) {
  const found = readTrip(name);
  if (!found) return sendJson(res, 404, { error: `There is no saved trip called "${name}".` });
  const { clean, trip } = found;

  if (req.method === "GET" && what === "money") return sendJson(res, 200, await summary(clean, trip));

  if (req.method === "GET" && what === "expenses.csv") {
    const s = await summary(clean, trip);
    const head = ["date", "what", "kind", "amount", "currency", `in ${s.currency}`, "paid by", "for"];
    const lines = [...s.expenses].reverse().map((e) => [e.date, e.what, e.kind || "", e.amount, e.currency, e.inTrip ?? "", e.paidBy || "", (e.split?.length ? e.split : s.people).join(" + ")].map(cell).join(","));
    res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${clean.replace(/[^\w -]+/g, "_")} expenses.csv"` });
    return res.end(`﻿${head.join(",")}\n${lines.join("\n")}\n`);
  }

  if (req.method === "POST" && what === "expenses") {
    if (trip.sync?.role === "view") return sendJson(res, 403, { error: "This trip is shared with you to look at, not to change." });
    const body = await readJson(req), op = String(body?.op || ""), all: Expenses = { ...(trip.expenses || {}) };
    let id = String(body?.id || "");
    // Many at once (another app handing over what was paid on the trip): all of them in one save, so the trip gets
    // one new version and syncs once, not once per line. Lines that aren't an expense are left out and counted.
    if (op === "add" && Array.isArray(body?.expenses)) {
      const added: Record<string, Expense> = {};
      let skipped = 0;
      for (const [i, raw] of (body.expenses as unknown[]).slice(0, 2000).entries()) {
        const e = cleanExpense({ ...(raw as object), at: Date.now() + i });
        if (e) added[expenseId(Date.now() + i)] = e; else skipped++;
      }
      const ids = Object.keys(added);
      if (!ids.length) return sendJson(res, 400, { error: "None of those is an expense: each needs what it was, an amount above 0, a currency (like EUR) and a date (YYYY-MM-DD)." });
      const change = (t: any) => { t.expenses = { ...(t.expenses || {}), ...added }; };
      const next = { ...trip };
      change(next);
      const put = await fetch(`http://127.0.0.1:${PORT}/api/saves/${encodeURIComponent(clean)}`, { method: "PUT", headers: { "Content-Type": "application/json", "x-keep-version": "1" }, body: JSON.stringify(next) });
      if (!put.ok) return sendJson(res, put.status, await put.json().catch(() => ({ error: "The trip couldn't be saved." })));
      changeCurrent(clean, change);
      return sendJson(res, 200, { ids, skipped, money: await summary(clean, readTrip(clean)?.trip || next) });
    }
    if (op === "add") {
      const e = cleanExpense({ ...body?.expense, at: Date.now() });
      if (!e) return sendJson(res, 400, { error: "An expense needs what it was, an amount above 0, a currency (like EUR) and a date (YYYY-MM-DD)." });
      id = expenseId(); all[id] = e;
    } else if (op === "update") {
      if (!all[id]) return sendJson(res, 404, { error: "That expense isn't in the trip (any more)." });
      // Only what was sent changes; a field sent as null goes back to unset.
      const next: Record<string, unknown> = { ...all[id] };
      for (const [k, v] of Object.entries((body?.expense || {}) as Record<string, unknown>)) { if (v == null) delete next[k]; else next[k] = v; }
      const e = cleanExpense(next);
      if (!e) return sendJson(res, 400, { error: "With that change it wouldn't be an expense any more (what, an amount above 0, a currency, a date)." });
      all[id] = e;
    } else if (op === "remove") {
      if (!all[id]) return sendJson(res, 404, { error: "That expense isn't in the trip (any more)." });
      delete all[id];
    } else return sendJson(res, 400, { error: 'op is "add", "update" or "remove".' });
    const change = (t: any) => { if (op === "remove") { if (t.expenses) delete t.expenses[id]; } else t.expenses = { ...(t.expenses || {}), [id]: all[id] }; };
    const next = { ...trip };
    change(next);
    // As the page saves it (keeping the version from before).
    const put = await fetch(`http://127.0.0.1:${PORT}/api/saves/${encodeURIComponent(clean)}`, { method: "PUT", headers: { "Content-Type": "application/json", "x-keep-version": "1" }, body: JSON.stringify(next) });
    if (!put.ok) return sendJson(res, put.status, await put.json().catch(() => ({ error: "The trip couldn't be saved." })));
    changeCurrent(clean, change);
    return sendJson(res, 200, { id, expense: all[id] as Expense | undefined, money: await summary(clean, readTrip(clean)?.trip || next) });
  }
  res.writeHead(405).end();
}
