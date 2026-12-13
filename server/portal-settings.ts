// A trip's own settings, as a portal's chat sets them by voice or in words (portal-more.ts settings, portal-tools.ts
// new_trip): the same fields the page's trip form has (web/src/trip/fields.ts, the planning options in index.html),
// with the same choices. Nothing here runs unless a portal's chat calls the planner's tools.
import { cleanNames } from "../shared/people";
import { readSettings } from "./settings";
import type { Trip } from "./portal-trip";

const text = (v: unknown, max = 600) => (typeof v === "string" ? v.trim().slice(0, max) : typeof v === "number" ? String(v) : "");
/** The currencies the page's form offers (web/src/core/format.ts CURRENCIES). */
export const CURRENCIES = ["EUR", "AUD", "GBP", "CHF", "SEK", "NOK", "DKK", "PLN", "CZK", "HUF", "TRY", "USD", "CAD", "MXN", "BRL", "JPY", "KRW", "CNY", "HKD", "TWD", "SGD", "THB", "VND", "IDR", "MYR", "PHP", "INR", "AED", "NZD", "ZAR"];
const PACE: Record<string, string> = { relaxed: "relaxed (2-3 main stops per day, late starts)", balanced: "balanced (3-5 stops per day)", packed: "packed (as much as possible, early starts)" };
const paceWord = (p: unknown) => Object.keys(PACE).find((k) => String(p || "").startsWith(k)) || String(p || "");
/** The choices of the page's selects, by the word said for each ("" is the page's "decided by the plan"). */
const CHOICES: Record<string, { field: string; values: Record<string, string>; said: Record<string, string> }> = {
  fitness: { field: "fitness", values: { easy: "easy", average: "average", fit: "fit" }, said: { easy: "easy, little walking", average: "average", fit: "fit, long hikes are fine" } },
  breakfast: { field: "breakfast", values: { planner: "", hotel: "hotel", out: "out", brunch: "brunch", skip: "skip" }, said: { "": "the planner decides", hotel: "at the hotel", out: "out at a café", brunch: "brunch instead", skip: "skipped" } },
  get_around: { field: "getAround", values: { plan: "", transit: "transit", car: "car", mixed: "mixed" }, said: { "": "decided by the plan", transit: "public transport", car: "by car", mixed: "car between stays, public transport in town" } },
  place_mix: { field: "placeMix", values: { mix: "", popular: "popular", mixed: "mixed", hidden: "hidden" }, said: { "": "a mix", popular: "the famous sights", mixed: "famous sights and hidden gems", hidden: "hidden gems, few crowds" } },
  meals: { field: "mealsWhere", values: { near: "", ride: "ride" }, said: { "": "close to where they are", ride: "worth a ride across town" } },
};
/** The models the page offers without asking any server: Claude through Claude Code (when it's on this computer), and
 *  the model the portal's chat itself uses. (The page's full list asks every model server; never done from here.) */
const CLAUDE: Record<string, string> = { default: "default", claude: "default", opus: "opus", sonnet: "sonnet", haiku: "haiku" };
const modelName = (id: string) => (!id ? "the planning model" : CLAUDE[id] === id ? `Claude ${id === "default" ? "(Claude Code's default)" : id[0].toUpperCase() + id.slice(1)}` : id.split("|").at(-1) || id);

/** The parameters every tool that sets a trip up takes. */
export const SETTING_PARAMS = {
  daily_budget: { type: "number", description: "Budget a day per person, in the trip's currency (\"150 francs a day each\": 150 and currency CHF; a group's budget is divided by the travelers)." },
  currency: { type: "string", enum: CURRENCIES, description: "The trip's currency, three letters." },
  travelers: { type: "integer", description: "How many travel." },
  names: { type: "array", items: { type: "string" }, description: "The travelers' names, all of them (\"me and Anna\": [\"Me\", \"Anna\"])." },
  pace: { type: "string", enum: Object.keys(PACE), description: "relaxed: 2-3 main stops a day, late starts. balanced: 3-5 stops. packed: as much as possible, early starts." },
  fitness: { type: "string", enum: Object.keys(CHOICES.fitness.values), description: "How much walking and climbing the plan may ask." },
  day_start: { type: "string", description: "When a normal day starts, HH:MM (7 to 11), or \"pace\" for as the pace suits." },
  breakfast: { type: "string", enum: Object.keys(CHOICES.breakfast.values), description: "planner: the planner decides." },
  get_around: { type: "string", enum: Object.keys(CHOICES.get_around.values), description: "How they get around in towns: transit (public transport), car, mixed (car between stays, transit in town), plan (decided by the plan)." },
  place_mix: { type: "string", enum: Object.keys(CHOICES.place_mix.values), description: "Famous sights (popular), hidden gems (hidden), both (mixed), or mix (as the wishes say)." },
  meals: { type: "string", enum: Object.keys(CHOICES.meals.values), description: "Meals near where they are then (near), or worth a ride across town (ride)." },
  interests: { type: "string", description: "Their interests, in their words (\"lakes, old towns, local food\")." },
  wishes: { type: "string", description: "What they want to see, in their words." },
  notes: { type: "string", description: "Anything else for the planner (\"no long hikes\", \"vegetarian\")." },
  add_text: { type: "boolean", description: "true: interests, wishes and notes are added to what's there instead of replacing it." },
  model: { type: "string", description: "The model the trip's days are planned with: \"chat\" (the model of this chat), \"claude\" (Claude Code's default), \"opus\", \"sonnet\", \"haiku\", or any model trip_models lists, by its name or id. Only when the user asks for a model." },
  route_model: { type: "string", description: "The model routes are planned with, as for model, or \"same\" (the planning model)." },
  auto_fix: { type: "boolean", description: "After a plan, have what the map and opening-hours checks find fixed (on by default)." },
  hours_online: { type: "boolean", description: "After a plan, look opening hours up on the web for stops the map has none for." },
  car_fuel: { type: "string", enum: ["petrol", "diesel", "electric"], description: "Their car's fuel, for the fuel estimate." },
  car_per100: { type: "number", description: "Their car's use: litres (or kWh) per 100 km." },
} as const;

/** What a new trip starts with in the page: Settings → General → a new trip (as the page's blankTrip). */
export function newTripDefaults() {
  const n = readSettings().app?.newTrip || { currency: "EUR", travelers: 1, dailyBudget: 100, pace: PACE.balanced };
  return { dailyBudget: n.dailyBudget, budgetPer: "person" as const, currency: n.currency, travelers: n.travelers, pace: n.pace, fitness: "average", dayStart: "", breakfast: "", model: "default", interests: "", wishes: "", notes: "" };
}

/** The description of `setup_done`, for the tools that plan. */
export const SETUP_DONE = { type: "boolean", description: "true only once the user has told you who travels, the budget, the pace and what they like, or has said to go ahead with the defaults. Never set it by yourself." } as const;

/** What to ask before planning, when the trip still has only what a new trip starts with (nobody said who travels,
 *  what it may cost, the pace or what they like): "" once any of that was set, or the user said to go ahead. */
export function setupQuestion(t: Trip, args: Record<string, unknown>): string {
  if (args.setup_done === true) return "";
  const d = newTripDefaults(), x = t as unknown as Record<string, unknown>;
  const said = String(x.interests || "").trim() || String(x.wishes || "").trim() || (Array.isArray(x.people) && x.people.length)
    || Number(x.dailyBudget) !== Number(d.dailyBudget) || x.currency !== d.currency || x.pace !== d.pace || Number(x.travelers) !== Number(d.travelers);
  if (said) return "";
  return `Not planned yet: the planner doesn't know who this trip is for. Ask the user, in one or two short questions, for what they haven't said: who travels (how many, and their names), the budget a day per person and the currency, the pace (relaxed, balanced or packed), what they like and what they'd rather avoid, and anything about food or how they get around. Set what they say with trip_settings (places they must see with trip_places), then call this again with the same arguments. If they'd rather not say, call it again with setup_done: true and tell them what is used instead: ${settingsText(t)}.`;
}

/** The trip's settings in words, for an answer. */
export function settingsText(t: Trip) {
  const pick = (k: string) => { const c = CHOICES[k], v = String(t[c.field] ?? ""); return c.said[v] ?? v; };
  return [
    `budget ${Number(t.dailyBudget) || 0} ${t.currency || "EUR"} a day per person`,
    `${Number(t.travelers) || 1} traveler${Number(t.travelers) === 1 ? "" : "s"}${Array.isArray(t.people) && t.people.length ? ` (${t.people.join(", ")})` : ""}`,
    `pace ${paceWord(t.pace) || "balanced"}`, `fitness ${pick("fitness")}`, `days start ${t.dayStart || "as the pace suits"}`, `breakfast ${pick("breakfast")}`,
    `getting around ${pick("get_around")}`, `places ${pick("place_mix")}`, `meals ${pick("meals")}`,
    `interests: ${t.interests || "none given"}`, t.wishes ? `what to see: ${String(t.wishes).slice(0, 300)}` : "", t.notes ? `notes: ${String(t.notes).slice(0, 300)}` : "",
    `planned with ${modelName(String(t.model || "default"))}${t.routeModel ? `, routes with ${modelName(String(t.routeModel))}` : ""}`,
    `checks fixed after a plan: ${t.autoFix === false ? "no" : "yes"}${t.hoursOnline ? ", opening hours looked up online" : ""}`,
    t.car?.fuel ? `car: ${t.car.fuel}${t.car.per100 ? `, ${t.car.per100} per 100 km` : ""}` : "",
  ].filter(Boolean).join("; ");
}

/** Sets what `a` says on the trip (in place). Returns each change in words ("pace: relaxed (was balanced)"); throws,
 *  changing nothing, when a value isn't one the page offers. `chatModel`: the planner's id for this chat's model. */
export function applySettings(t: Trip, a: Record<string, unknown>, chatModel: () => string): string[] {
  const next: Record<string, unknown> = {}, done: string[] = [], has = (k: string) => a[k] !== undefined && a[k] !== null && a[k] !== "";
  const was = (v: unknown) => (v === undefined || v === "" ? "" : ` (was ${v})`);
  if (has("currency")) {
    const c = text(a.currency, 3).toUpperCase();
    if (!CURRENCIES.includes(c)) throw new Error(`The planner's currencies are ${CURRENCIES.join(", ")}; "${text(a.currency, 10)}" isn't one. Nothing was changed.`);
    if (c !== t.currency) { next.currency = c; done.push(`currency ${c}${was(t.currency)}`); }
  }
  if (has("daily_budget")) {
    const n = Number(a.daily_budget);
    if (!(n >= 0 && n <= 100000)) throw new Error("Give the daily budget per person as a number. Nothing was changed.");
    next.dailyBudget = Math.round(n); next.budgetPer = "person";
    done.push(`budget ${Math.round(n)} ${next.currency || t.currency || "EUR"} a day per person${was(t.dailyBudget != null ? `${t.dailyBudget} ${t.currency || ""}`.trim() : "")}`);
  }
  let travelers = Number(t.travelers) || 1;
  if (has("travelers")) {
    const n = Math.round(Number(a.travelers));
    if (!(n >= 1 && n <= 30)) throw new Error("Give the travelers as a number from 1 to 30. Nothing was changed.");
    if (n !== travelers) { done.push(`${n} traveler${n === 1 ? "" : "s"}${was(travelers)}`); next.travelers = travelers = n; }
  }
  if (Array.isArray(a.names)) {
    const list = cleanNames(a.names.map((x) => text(x, 40)).join(", "));
    next.people = list.length ? list : undefined;
    done.push(list.length ? `travelers named ${list.join(", ")}` : "the travelers' names taken out");
    // (More names than travelers: that many travel, as the page's names field does.)
    if (list.length > travelers) { next.travelers = list.length; done.push(`${list.length} travelers (one for each name)`); }
  }
  if (has("pace")) {
    const p = PACE[text(a.pace, 20).toLowerCase()];
    if (!p) throw new Error("The pace is relaxed, balanced or packed. Nothing was changed.");
    next.pace = p; done.push(`pace ${paceWord(p)}${was(paceWord(t.pace))}`);
  }
  for (const [k, c] of Object.entries(CHOICES)) {
    if (!has(k)) continue;
    const said = text(a[k], 20).toLowerCase();
    if (!(said in c.values)) throw new Error(`${k} is one of ${Object.keys(c.values).join(", ")}. Nothing was changed.`);
    next[c.field] = c.values[said]; done.push(`${k.replace("_", " ")}: ${c.said[c.values[said]]}`);
  }
  if (has("day_start")) {
    const s = text(a.day_start, 10).toLowerCase(), m = /^(\d{1,2})(?::(\d{2}))?\s*(am)?$/.exec(s);
    const h = m ? Math.min(11, Math.max(7, Math.round(+m[1] + (m[2] ? +m[2] / 60 : 0)))) : null;
    if (!m && !/pace/.test(s)) throw new Error("Give when a day starts as HH:MM between 7:00 and 11:00, or \"pace\". Nothing was changed.");
    next.dayStart = h == null ? "" : `${String(h).padStart(2, "0")}:00`;
    done.push(`days start ${next.dayStart || "as the pace suits"}`);
  }
  for (const f of ["interests", "wishes", "notes"] as const) {
    if (!has(f)) continue;
    const said = text(a[f], 1500), now = String(t[f] || "").trim();
    next[f] = a.add_text === true && now ? `${now}${/[.,;]$/.test(now) ? "" : ","} ${said}` : said;
    done.push(`${f === "wishes" ? "what to see" : f}: ${next[f]}`);
  }
  for (const [k, field] of [["model", "model"], ["route_model", "routeModel"]] as const) {
    if (!has(k)) continue;
    const raw = text(a[k], 200), said = raw.toLowerCase();
    // (A model's id from trip_models, resolved by the settings tool: "api|gemini|…", "local|ollama|…|qwen3:8b".)
    const id = said === "chat" ? chatModel() : said === "same" && k !== "model" ? "" : CLAUDE[said] ?? (/^(api|local)\|/.test(raw) ? raw : undefined);
    if (id === undefined) throw new Error(`${k} is "chat" (this chat's model), "claude", "opus", "sonnet" or "haiku"${k === "model" ? "" : ", or \"same\""}, or any model trip_models lists (by its name or id). Nothing was changed.`);
    next[field] = id; done.push(`${k === "model" ? "days planned" : "routes planned"} with ${modelName(id)}`);
  }
  if (typeof a.auto_fix === "boolean") { next.autoFix = a.auto_fix; done.push(`what the checks find ${a.auto_fix ? "is" : "isn't"} fixed after a plan`); }
  if (typeof a.hours_online === "boolean") { next.hoursOnline = a.hours_online; done.push(`opening hours ${a.hours_online ? "are" : "aren't"} looked up online after a plan`); }
  if (has("car_fuel") || has("car_per100")) {
    const fuel = text(a.car_fuel, 10), per = Number(a.car_per100);
    if (fuel && !["petrol", "diesel", "electric"].includes(fuel)) throw new Error("The car's fuel is petrol, diesel or electric. Nothing was changed.");
    next.car = { fuel: "", per100: 0, ...(t.car || {}), ...(fuel ? { fuel } : {}), ...(per > 0 && per < 100 ? { per100: per } : {}) };
    done.push(`car: ${(next.car as any).fuel || "fuel not said"}${(next.car as any).per100 ? `, ${(next.car as any).per100} per 100 km` : ""}`);
  }
  for (const [k, v] of Object.entries(next)) { if (v === undefined) delete t[k]; else t[k] = v; }
  return done;
}
