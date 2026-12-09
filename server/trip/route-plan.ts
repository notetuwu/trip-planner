// "Plan a route": the travelers describe the trip (start, maybe an end, how many days, how they travel, what they want
// to see, what kind of stays); the selected model proposes the stays, and every leg is then checked against the real
// road route so overlong days are flagged instead of pretending they fit.
import type { LatLng } from "../../shared/types";
import { nameForms } from "../geo/name-forms";
import { askModel } from "../ai/ask";
import { parseJsonLoose } from "../ai/output";
import { addDays } from "../config";
import { locateTown } from "../geo/geocode";
import { waitForRoute } from "../geo/routing";
import type { Report } from "../util/progress-stream";
import { townAt } from "./stops";

const MODES = ["car", "train", "bus", "bike", "ferry", "flight"] as const;
type Mode = (typeof MODES)[number] | "";

export interface RouteRequest {
  start: string;
  /** Where it ends; empty = back at the start. */
  end?: string;
  startDate: string;
  days: number;
  mode: Mode;
  /** Most hours of travel on a travel day; 0: however long (flights where needed, and a surprise for what's left open). */
  maxHours: number;
  /** However long a day only: "random" lets the dice pick the regions (see rollDice); otherwise one region, planned properly. */
  surprise?: "random";
  description: string;
  stays?: string;
  travelers?: number;
  interests?: string;
  /** Spending a day on activities, food and getting around (stays come on top), in `currency`. */
  budget?: number;
  /** "person": the budget is per person (older pages sent the group's). */
  budgetPer?: "person";
  currency?: string;
  model: string;
  /**
   * When they're changing a route: each route suggested so far ("Salzburg (2 nights) → …") and what they said about it.
   * The last one is the route on screen, with what they want changed now.
   */
  conversation?: { route: string; said?: string; qa?: { q: string; a: string }[] }[];
  /** Places they starred, to plan the route around; `how`: on the way between stays, or from a stay. */
  mustSee?: { name: string; lat?: number; lng?: number; how?: "way" | "stay" }[];
  /** What the planner asked before the first route, and what they answered. */
  clarified?: { q: string; a: string }[];
}
/** Their newest message in the route chat was a question: answered, the route left as it is. Or (`ask`) the planner
 *  asks them something first, with answers to pick from: something open that decides the whole route. */
export interface RouteAnswer { answer: string; ask?: { q: string; options: string[]; multi?: boolean } }
/** `way`: they asked to see it on the way, so it becomes a stop on a travel day rather than a day trip. */
export interface PlannedDayTrip { place: string; why: string; way?: boolean; home?: boolean; lat?: number; lng?: number }
export interface PlannedStay { city: string; country: string; nights: number; travel: Mode; why: string; dayTrips?: PlannedDayTrip[]; lat?: number; lng?: number }
/** A sight between two stays, visited on the travel day. */
export interface WayStop { place: string; why: string; lat: number; lng: number }
export interface PlannedLeg { from: string; to: string; km?: number; hours?: number; tooLong: boolean; noRoad?: boolean; via?: WayStop[] }
export interface RoutePlan {
  title: string; summary: string; start: string; end: string; startDate: string;
  stays: PlannedStay[]; legs: PlannedLeg[]; nights: number;
  /** However long a day: how they get home from the last stay (it may differ from how they got there). */
  homeTravel?: Mode;
}

const ROAD = new Set(["car", "bus", "bike"]);

/** Regions the dice pick from for a fully random trip: spread over the world, each a trip of its own, all fine to visit. */
export const REGIONS = [
  "Patagonia (Chile and Argentina)", "Japan", "New Zealand", "Morocco", "Vietnam", "Peru", "Norway's fjords and Lofoten",
  "the Scottish Highlands and islands", "Sri Lanka", "Costa Rica", "Mexico's Yucatán and Oaxaca", "Jordan",
  "South Africa's Western Cape", "Namibia", "Tanzania and Zanzibar", "the Canadian Rockies", "the American Southwest",
  "Iceland", "the Azores and Madeira", "Andalusia", "Sicily and the Aeolian Islands", "Slovenia, Croatia and Montenegro",
  "Georgia (the country)", "Uzbekistan's Silk Road cities", "Taiwan", "South Korea", "Java, Bali and Flores (Indonesia)",
  "Palawan and Bohol (Philippines)", "northern Thailand and Laos", "Rajasthan (India)", "Kerala (India)", "Nepal",
  "Tasmania and Victoria (Australia)", "Australia's Red Centre and tropical north", "Chile's Atacama Desert and Santiago",
  "Colombia", "Ecuador and the Galápagos", "Rio de Janeiro and Brazil's Atlantic coast", "Oman", "mainland Greece and the Cyclades",
  "the Faroe Islands", "Poland and Czechia", "Transylvania (Romania)", "the west coast of Ireland", "Portugal",
  "the Swiss and Austrian Alps", "Estonia, Latvia and Lithuania", "Finnish Lapland", "Mongolia", "Kyrgyzstan", "Madagascar",
  "Botswana", "Cappadocia and the Turquoise Coast (Türkiye)", "Malaysian Borneo", "Hawaii", "Alaska", "Québec and the Maritimes",
  "Guatemala", "Bolivia's Altiplano and salt flats", "Hokkaido", "the Dolomites and Lake Garda", "Corsica and Sardinia",
];
const THEMES = [
  "food and markets", "wild nature and hikes", "history and ancient sites", "coasts and islands", "mountains", "the quirky and offbeat",
  "cities and nightlife", "slow travel and small towns", "wildlife", "scenic drives and train rides", "art and architecture", "local life and festivals",
];

/** The dice for a fully random trip: one region per week or so (one to three, all different) and a theme. */
export function rollDice(days: number, rand = Math.random) {
  const n = days <= 9 ? 1 : days <= 18 ? 2 : 3;
  const left = [...REGIONS], regions: string[] = [];
  while (regions.length < n) regions.push(left.splice(Math.floor(rand() * left.length), 1)[0]);
  return { regions, theme: THEMES[Math.floor(rand() * THEMES.length)] };
}

/** Spreads the nights so they add up to the trip length: takes from (or adds to) stays with the most nights first. */
export function fitNights(stays: { nights: number }[], total: number) {
  if (!stays.length) return;
  let sum = stays.reduce((n, s) => n + s.nights, 0);
  while (sum > total) {
    const most = stays.reduce((a, b) => (b.nights > a.nights ? b : a));
    if (most.nights <= 1) break; // can't go below one night; the travelers see the stays are too many
    most.nights--; sum--;
  }
  for (let k = 0; sum < total; k = (k + 1) % stays.length) { stays[k].nights++; sum++; }
}

/** Through the shared geocode cache, so the page finds the stays right away when the route is used. */
async function locate(q: string): Promise<LatLng | null> {
  try {
    const hit = await locateTown(q);
    return hit ? [hit.lat, hit.lng] : null;
  } catch { return null; }
}

const km = (a: LatLng, b: LatLng) => {
  const r = Math.PI / 180, x = (b[1] - a[1]) * Math.cos(((a[0] + b[0]) / 2) * r), y = b[0] - a[0];
  return Math.hypot(x, y) * 111.2;
};
const length = (pts: LatLng[]) => pts.slice(1).reduce((n, p, k) => n + km(pts[k], p), 0);

/**
 * The order of the middle points (the first and last stay put) with no back and forth: reverses stretches of the
 * route while that makes it shorter (2-opt). Returns indexes into `pts`; the given order if it's already untangled.
 */
export function untangle(pts: LatLng[]): number[] {
  const order = pts.map((_, k) => k);
  const at = (k: number) => pts[order[k]];
  for (let better = true, rounds = 0; better && rounds < 50; rounds++) {
    better = false;
    for (let i = 1; i < order.length - 2; i++) for (let j = i + 1; j < order.length - 1; j++) {
      // Reversing order[i..j] swaps edges (i-1,i)+(j,j+1) for (i-1,j)+(i,j+1).
      const now = km(at(i - 1), at(i)) + km(at(j), at(j + 1)), then = km(at(i - 1), at(j)) + km(at(i), at(j + 1));
      if (then < now - 1) { order.splice(i, j - i + 1, ...order.slice(i, j + 1).reverse()); better = true; }
    }
  }
  return order;
}

/** What the page shows as the model's reasoning: its own thinking, the "reasoning" it writes first, then the stays so far. */
export function reasoningSoFar(reply: string, thinking: string) {
  // ("answer": a question answered instead of a route, shown as it's written.)
  const m = reply.match(/"(?:reasoning|answer)"\s*:\s*"((?:[^"\\]|\\.)*)/);
  let why = "";
  // Cut a half-written escape at the end ("\" or "\u00") so the piece still parses.
  if (m) try { why = JSON.parse(`"${m[1].replace(/\\(u[0-9a-fA-F]{0,3})?$/, "")}"`); } catch { why = m[1]; }
  const cities = [...reply.matchAll(/"city"\s*:\s*"((?:[^"\\]|\\.)*)"/g)].map((c) => c[1]);
  return [thinking.trim(), why.trim(), cities.length ? `Stays so far: ${cities.join(" → ")}` : ""].filter(Boolean).join("\n\n");
}

const norm = (t: string) => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
/** The town's own name ("Lindau, Germany" → "lindau") appears in what they wrote. */
const named = (city: string, text: string) => { const c = norm(city.split(",")[0]); return !!c && ` ${norm(text)} `.includes(` ${c} `); };

/**
 * Two stays within `km` of each other are one stay: keeps the one they named in the description (else the one with
 * more nights, else the first) and gives it the other's nights and day trips. Stays need lat/lng; changes `stays`.
 */
export function mergeClose(stays: PlannedStay[], description: string, maxKm = 30) {
  for (let i = 0; i < stays.length; i++) for (let j = i + 1; j < stays.length; j++) {
    const a = stays[i], b = stays[j];
    if (a.lat == null || b.lat == null || km([a.lat, a.lng!], [b.lat, b.lng!]) > maxKm) continue;
    const keepB = (named(b.city, description) && !named(a.city, description)) || (named(b.city, description) === named(a.city, description) && b.nights > a.nights);
    const [keep, drop] = keepB ? [b, a] : [a, b];
    keep.nights += drop.nights;
    keep.dayTrips = [...(keep.dayTrips || []), ...(drop.dayTrips || [])];
    stays.splice(stays.indexOf(drop), 1);
    i = -1; break; // start over: the indexes moved
  }
}

/**
 * Where each day trip really belongs, now that everything is on the map. Places they asked to see on the way go on the
 * leg they add the least detour to. A day trip that lies on the way between two places becomes a stop on that travel
 * day too when they named it themselves (and it isn't right by a stay), or when it's far from every stay but hardly a
 * detour; every other day trip goes from the closest stay (one with 2+ nights if that's hardly further). There's nothing
 * to stop at on a flight: legs whose `legModes` is "flight" get no stops. `points` are the start, the stays and the end;
 * returns the stops on the way by leg.
 */
export function placeTrips(points: LatLng[], stays: PlannedStay[], description = "", wayAt: LatLng[] = [], legModes: Mode[] = []): Map<number, WayStop[]> {
  // A starred place they marked "on the way" is a stop on the way, whatever list the model put it in.
  for (const s of stays) for (const t of s.dayTrips || []) if (t.lat != null && wayAt.some((w) => km(w, [t.lat!, t.lng!]) < 2)) t.way = true;
  const trips = stays.flatMap((s) => (s.dayTrips || []).map((t) => ({ t, from: s })));
  for (const s of stays) s.dayTrips = [];
  const via = new Map<number, WayStop[]>();
  const located = stays.filter((s) => s.lat != null);
  for (const { t, from } of trips) {
    // Not found on the map: it stays where the model put it.
    if (t.lat == null || !located.length) { if (!t.way) (from.dayTrips ||= []).push(t); continue; }
    const at: LatLng = [t.lat, t.lng!];
    const dist = (s: PlannedStay) => km(at, [s.lat!, s.lng!]);
    const nearest = located.reduce((a, b) => (dist(b) < dist(a) ? b : a));
    const roomy = located.filter((s) => s.nights >= 2).reduce<PlannedStay | null>((a, b) => (!a || dist(b) < dist(a) ? b : a), null);
    let leg = -1, best = Infinity, tight = false;
    for (let k = 0; k < points.length - 1; k++) {
      if (legModes[k] === "flight") continue;
      const ab = km(points[k], points[k + 1]), detour = km(points[k], at) + km(at, points[k + 1]) - ab;
      // Straight lines flatter detours (Hallstatt looks "on the way" from Salzburg to Venice; by road it isn't), so
      // "hardly a detour" means really small: 15 km, or a tenth of a long leg.
      if ((t.way || (ab > 30 && detour < Math.max(15, ab * 0.25))) && detour < best) { best = detour; leg = k; tight = detour < Math.max(15, ab * 0.1); }
    }
    // A long way there and back from any stay, but hardly out of the way on a drive they make anyway (Neuschwanstein
    // between Innsbruck and the Allgäu): a stop on that drive, even if the model suggested it.
    const farButOnTheWay = dist(nearest) > 45 && tight; // 45 km in a straight line is often 1-2 h by road in the mountains
    // A day trip stays a day trip (the model was told what they asked for, "day trip" or "on the way"), unless it's a
    // long way from every stay and hardly off a drive they make anyway.
    if (t.home) { leg = legModes[points.length - 2] === "flight" ? -1 : points.length - 2; } // listed for the drive home: that leg, whatever a straight line suggests
    if (leg >= 0 && (t.way || farButOnTheWay)) {
      via.set(leg, [...(via.get(leg) || []), { place: t.place, why: t.why, lat: t.lat, lng: t.lng! }]);
      continue;
    }
    const base = roomy && nearest.nights < 2 && dist(roomy) <= dist(nearest) * 1.5 + 10 ? roomy : nearest;
    (base.dayTrips ||= []).push(t);
  }
  return via;
}

// (A place name as given, then simpler ones to try when the map doesn't know it: geo/name-forms.ts.)
export { nameForms };

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export async function planRoute(req: RouteRequest, report?: Report, signal?: AbortSignal): Promise<RoutePlan>;
export async function planRoute(req: RouteRequest, report?: Report, signal?: AbortSignal): Promise<RoutePlan | RouteAnswer>;
export async function planRoute(req: RouteRequest, report: Report = () => {}, signal?: AbortSignal): Promise<RoutePlan | RouteAnswer> {
  const days = Math.min(120, Math.max(1, Math.round(Number(req.days) || 7)));
  const nights = days - 1;
  const end = (req.end || "").trim() || req.start;
  const roundTrip = end.toLowerCase() === req.start.trim().toLowerCase();
  const mode: Mode = (MODES as readonly string[]).includes(req.mode) ? req.mode : "";
  const anywhere = Number(req.maxHours) === 0;
  // Fully random: the dice pick, not the model (left to itself, it picks the same famous places every time). Rolled
  // for a new route only; a change keeps the route on screen.
  const dice = anywhere && req.surprise === "random" && !req.conversation?.at(-1)?.said ? rollDice(days) : null;
  const maxHours = anywhere ? 0 : Math.min(14, Math.max(1, Number(req.maxHours) || 5));
  const howText = mode ? { car: "by car (they drive themselves)", train: "by train", bus: "by bus", bike: "by bike", ferry: "by ferry", flight: "by plane" }[mode] : "however suits each leg (car, train, bus, ferry or plane)";

  // An address means nothing to the model on its own: say which town it's in.
  const whereIs = async (q: string) => {
    const at = await locate(q);
    const t = at && (await townAt(at));
    return { at, text: t && !norm(q).includes(norm(t.name)) ? `${q} (in ${t.name}${t.country ? `, ${t.country}` : ""})` : q };
  };
  report({ type: "status", text: "Finding the start…" });
  const from = await whereIs(req.start);
  const to = roundTrip ? from : await whereIs(end);
  const month = req.startDate ? MONTHS[Number(req.startDate.slice(5, 7)) - 1] : "";

  // The whole conversation since the last new route: every request they made stays in force (a long chat used to
  // keep only the last few turns, and the model then undid earlier requests, such as flipping the route back).
  const conv = (Array.isArray(req.conversation) ? req.conversation : []).slice(-40)
    .map((t) => ({ route: String(t?.route || "").trim().slice(0, 1500), said: String(t?.said || "").trim().slice(0, 600),
      qa: (Array.isArray(t?.qa) ? t.qa : []).slice(-6).map((x) => ({ q: String(x?.q || "").slice(0, 600), a: String(x?.a || "").slice(0, 900) })) }))
    .filter((t) => t.route);
  const now = conv.at(-1);
  const asked = conv.map((t) => t.said).filter(Boolean);
  const talked = conv.flatMap((t) => t.qa).slice(-6);
  const again = !now?.said ? "" : `
They're shaping this route with you, step by step. The routes you suggested, then what they said about each (the earlier ones in short):
${conv.map((t, k) => `Route ${k + 1}: ${k >= conv.length - 3 ? t.route : t.route.slice(0, 300)}${t.said ? `\nThey said: "${t.said}"` : ""}`).join("\n")}

Everything they've asked for so far, oldest first. All of it still applies, unless a later message takes it back:
${asked.map((s, k) => `${k + 1}. ${s}`).join("\n")}

Now change Route ${conv.length} (the one on their screen) for their newest message (number ${asked.length} above). Start from it: keep its stays, nights, order and direction (which way round the trip goes), day trips and stops on the way, and change only what the newest message asks for, plus what follows from that (nights moving to keep the total, a neighbouring leg changing). Its order is what they chose, even where it differs from the description above: don't turn the route back round or reorder it unless the newest message asks for that. A place they moved (to a day trip, to the way, out of the route) stays where they put it. Don't start over with a different route.
${talked.length ? `
Questions they asked about the route and your answers (for follow-ups):
${talked.map((x) => `They asked: "${x.q}"\nYou answered: "${x.a}"`).join("\n")}
` : ""}
First decide what the newest message is. If it only asks something (a question, an opinion, advice, "why", "is this realistic", "what about …?") and asks for no change to the route, don't change anything: reply with only {"answer": "your answer"} instead of a route. Answer it directly and concisely (markdown is fine), about the route on their screen, and say when something should be checked (prices, timetables, visas, opening seasons), since you can't look it up here. A request to change the route, even worded as a question ("can we skip Milan?"), gets the changed route.
`;

  const must = (Array.isArray(req.mustSee) ? req.mustSee : []).slice(0, 40)
    .filter((m) => m && typeof m.name === "string" && m.name.trim())
    .map((m) => `- ${m.name.trim().slice(0, 120)}${Number.isFinite(m.lat) && Number.isFinite(m.lng) ? ` (at ${(+m.lat!).toFixed(2)}, ${(+m.lng!).toFixed(2)})` : ""}${m.how === "way" ? " [on the way: a stop on a drive between stays]" : m.how === "stay" ? " [from a stay]" : ""}`);
  const mustText = must.length ? `
Must-see places they've starred. Plan the route around them so every one gets visited, in one of three ways:
- a stay near it, when it's a highlight of a town worth staying in (Hohensalzburg Fortress: a stay in Salzburg);
- a day trip from a stay with 2+ nights, when it's within about 1.5 h of one (Burg Hohenwerfen: a day trip from that Salzburg stay; list it in that stay's "dayTrips");
- a stop on a drive between two stays, when it lies on the way (those marked [on the way] always; list it in "onTheWay").
Choose where the stays go so that this works, rather than dropping a place:
${must.join("\n")}
` : "";

  // What they answered when the planner asked before the first route.
  const clarified = (Array.isArray(req.clarified) ? req.clarified : []).slice(-4)
    .map((c) => ({ q: String(c?.q || "").trim().slice(0, 300), a: String(c?.a || "").trim().slice(0, 600) })).filter((c) => c.q && c.a);
  // The planner may ask one thing first, with answers to pick from, when the route hangs on it. Not again and again:
  // after two answers, or right after one in the chat, it plans with what it has.
  const justAsked = /\?\s*$/.test(talked.at(-1)?.a || "") && !!now?.said;
  const askRule = clarified.length >= 2 || justAsked ? "They have answered what you asked: don't ask again, plan the route now with what you know, and say in \"reasoning\" what you assumed."
    : `Asking first: when something that decides the whole route is open, and guessing wrong would waste the plan (two very different regions fit what they wrote equally well; a place they named lies far off any sensible route; what they wrote contradicts itself or the form), ask ONE short question instead of planning, with 2 to 5 answers to pick from. Then reply with only {"question": "the short question", "options": ["a likely answer", "another one", "a third"], "multi": false} ("multi": true when several answers can apply at once). Ask rarely: when what they wrote is enough for a good route, plan it and say in "reasoning" what you assumed. Never ask for what the form already says (the start and end, the dates and length, how they travel, the hours a day, the budget).`;
  report({ type: "status", text: now?.said ? "Changing the route…" : dice ? `Rolled the dice: ${dice.regions.join(", ")}…` : "Thinking up a route…" });
  const surprise = !anywhere ? "" : dice ? `
Fully random: the dice picked where this trip goes, in this order or whichever order makes the shortest flights: ${dice.regions.join("; ")}.${req.description ? "" : ` Theme, also picked by the dice: ${dice.theme}.`} Build the trip around exactly these, wherever they are and however far apart; don't swap them for places you like better. Only if one is ruled out by what they said, or a poor choice in that season, replace it with the closest good alternative and say so in "reasoning". Inside each region, the places that make it special, famous and unexpected alike. Places they name are included too. Whatever they rule out (a country, a kind of place) stays ruled out, transfers and day trips included.` : `
Surprise them: unless they name places or regions (above or in the chat), where this trip goes is your choice, anywhere in the world; don't stay near the start just because it's the start. But plan it like a good travel agent, not a bucket list: pick ONE destination region for the whole trip (a country, or two or three neighbouring ones that connect well by land or a short ferry), sized to the days: about one country for each 7-10 days, and never famous sights scattered across a continent. Within it, a mix of its famous highlights and places they wouldn't think of. Places they do name are included. Whatever they rule out (a country, a kind of place) stays ruled out, transfers and day trips included. Choose places that are safe to visit.`;
  const routeRule = !anywhere ? `Make it a real, drivable (or travelable) route: each leg within about ${maxHours} h, and the last stay within a day of the end.`
    : dice ? "Make it a route that really works: within each region one line or loop by land (or ferry), legs of about 5 h or less; fly between the regions, and to the first and from the last, by connections that exist. At least 2 nights after a long-haul flight, and 2-4 nights per stay."
    : "Make it a route that really works and feels planned: one flight (or long drive or train) out to the region, then one continuous line or loop through it by land or ferry, each leg about 5 h or less, with a short flight inside only where the ground really doesn't work (between islands, across a very large country); the last stay near a good airport or connection home. At least 2 nights after a long-haul flight, 2-4 nights per stay, and no more than about one stay for every 3 days.";
  const prompt = `Plan the route of a trip: where to stay each night. (A separate step plans the days themselves later.)

Start: ${from.text}${req.startDate ? `, leaving on ${req.startDate}` : ""}. That's where they set off from, not a stay.
End: ${roundTrip ? `back at the start (a round trip)` : to.text}.
Length: ${days} days, so ${nights} nights away.
Travel: ${anywhere ? `${mode && mode !== "flight" ? `${howText} on the ground, flying wherever a place is too far or across water for that` : howText}; a travel day may take however long it takes` : `${howText}; at most about ${maxHours} h of travel on a travel day`}.${month ? `
Season: they travel in ${month}. Suggest only what works then (no skiing or ski jumps outside winter, no closed mountain passes or huts in winter, no summer-only things out of season).` : ""}
${req.travelers ? `Travelers: ${req.travelers}. ` : ""}${req.interests ? `Interests: ${req.interests}.` : ""}${Number(req.budget) > 0 ? ` Budget: about ${Math.round(Number(req.budget))} ${String(req.currency || "EUR").slice(0, 3)} ${req.budgetPer === "person" ? "per person " : ""}a day for activities, food and getting around (stays come on top).` : ""}
What they want: ${req.description || (anywhere ? "no preferences: surprise them" : "a varied, scenic trip")}${surprise}${clarified.length ? `
You asked them before planning, and they answered. Their answers count like what they wrote above:
${clarified.map((c) => `You asked: "${c.q}" They answered: "${c.a}"`).join("\n")}` : ""}
${req.stays ? `Kind of places to stay: ${req.stays}` : ""}
${mustText}${again}
Choose the stays in travel order, between the start and the end (not the start or end themselves). Give them ${nights} nights in total. ${routeRule} Spend 2-3 nights where there is a lot to see (so there are full days for day trips), 1 night for a stop on the way. Favour the places and regions they asked for; "maybe" means include it if it fits well. People they want to visit (family, friends) get a stay where it fits the route. A town they name is the stay for its area: don't add another stay within about 40 km of it (or of any other stay).
Mind what beds cost: tiny, famous places with few and pricey places to stay (Hallstatt, for example) are usually better as a day trip from a nearby town that's easier on the budget (Hallstatt from Salzburg or Bad Ischl), unless they ask to stay there or their budget is generous.
The route must flow${roundTrip ? " as one loop" : " in one direction"}: each stay moves on from the last, and it never returns to a region it already left (no back and forth, no doubling back across a country). Group the stays by region and visit each region once.
Day trips: when they mention a place as a day trip ("a day trip to X", "a day in X"), or a place is small and close to a better base (a small country such as Liechtenstein, a single sight, a lake), don't make it a stay of its own: put it in "dayTrips" of the stay closest to it (one with 2+ nights). Only add day trips they asked for or that clearly fit what they want; most stays have none. A sight in the stay's own town is not a day trip (the days are planned later): a day trip goes somewhere else. Use real place names that a map can find (a town or a sight, with its country).
On the way: a place they ask to see or stop at on the way ("X on the way", "stop at X on the drive", "pass through X", "drop someone off at X"), in the description or in the chat, is never a stay and never a day trip: put it in "onTheWay" of the stay they arrive at after passing it, or in "onTheWayHome" when it's on the drive from the last stay to the end. Only for places they mention that way; leave these empty otherwise. Never on a leg they fly: there's nothing to stop at on a flight.
${askRule}
Decide, don't deliberate: weigh at most two ways the route could go, pick one and stay with it. Don't go back over a choice you've made, don't recount the nights more than once, and don't list alternatives you won't use. A good route now beats a perfect one after a long think.
Reply with only JSON:
{"reasoning": "first, think it through in a few short sentences: ${now?.said ? "what you change in the route on their screen and why, " : ""}the regions, the order of the loop, where the day trips go, how the nights split", "title": "short trip name", "summary": "2-3 sentences on the route", "stays": [{"city": "town", "country": "country", "nights": 2, ${mode && !anywhere ? "" : `"travel": "car|train|bus|ferry|flight (how they get here from the previous place)", `}"why": "one short sentence: what's there and why stay", "dayTrips": [{"place": "town or sight, country", "why": "a few words"}], "onTheWay": [{"place": "town or sight, country", "why": "a few words"}]}], "onTheWayHome": [{"place": "town or sight, country", "why": "a few words"}]${anywhere ? `, "homeTravel": "car|train|bus|ferry|flight (how they get from the last stay to the end)"` : ""}}`;

  const trips = (list: unknown, way: boolean): PlannedDayTrip[] => (Array.isArray(list) ? list : [])
    .map((t: any) => (typeof t === "string" ? { place: t, why: "" } : { place: String(t?.place || ""), why: String(t?.why || "") }))
    .map((t) => ({ place: t.place.trim().slice(0, 100), why: t.why.trim().slice(0, 160), ...(way ? { way } : {}) }))
    .filter((t) => t.place).slice(0, 3);
  const parsed = parseJsonLoose(await askModel(req.model, prompt, (n) => report({ type: "tokens", n }), {
    // The model's own thinking and what it writes about the route go separately: the chat shows the thinking folded
    // ("Thought for 12s") above the answer, like the trip chat.
    signal, onText: (reply, thinking) => {
      if (thinking.trim()) report({ type: "thinking", text: thinking.trim() });
      const text = reasoningSoFar(reply, "");
      if (text) report({ type: "reasoning", text });
    },
    onRetry: (text) => report({ type: "status", text }),
  }));
  // A question for them instead of a route (see askRule): the answers to pick from go with it.
  if (!parsed?.stays?.length && typeof parsed?.question === "string" && parsed.question.trim()) {
    const options = [...new Set((Array.isArray(parsed.options) ? parsed.options : []).filter((o: unknown) => typeof o === "string").map((o: string) => o.trim().slice(0, 120)).filter(Boolean))].slice(0, 6) as string[];
    if (options.length >= 2) return { answer: typeof parsed.answer === "string" ? parsed.answer.trim().slice(0, 2000) : "", ask: { q: parsed.question.trim().slice(0, 300), options, ...(parsed.multi === true ? { multi: true } : {}) } };
  }
  if (now?.said && typeof parsed?.answer === "string" && parsed.answer.trim() && !parsed.stays?.length) return { answer: parsed.answer.trim().slice(0, 8000) };
  const stays: PlannedStay[] = (Array.isArray(parsed?.stays) ? parsed.stays : [])
    .filter((s: any) => s && typeof s.city === "string" && s.city.trim())
    .slice(0, 60)
    .map((s: any) => ({
      city: s.city.trim(), country: String(s.country || "").trim(), nights: Math.max(1, Math.round(Number(s.nights) || 1)),
      // However long a day: a flight stays a flight, whatever they travel by on the ground.
      travel: (anywhere && s.travel === "flight" ? "flight" : mode) || ((MODES as readonly string[]).includes(s.travel) ? s.travel : "car"), why: String(s.why || "").slice(0, 240),
      dayTrips: [...trips(s.dayTrips, false), ...trips(s.onTheWay, true)],
    }));
  if (!stays.length) throw new Error("The model didn't come back with a route. Try again, or describe the trip a bit more.");
  // Stops on the drive home: placed on the leg they fit best (that's the last one when they're on the way home).
  stays.at(-1)!.dayTrips = [...(stays.at(-1)!.dayTrips || []), ...trips(parsed?.onTheWayHome, true).map((t) => ({ ...t, home: true }))];
  fitNights(stays, nights);

  // Where everything is, then the real road distance and time of each leg travelled by road.
  for (const [k, s] of stays.entries()) {
    report({ type: "status", text: `Checking where the stays are (${k + 1} of ${stays.length})…` });
    // The town as the model names it. Models get this wrong in two ways that the map can put right. The country: a
    // town given the trip's main country ("Salzburg, Germany"), which finds nothing or a namesake village. And the
    // name: more than a town in the "city" ("Hallstatt, Austria", "Salzkammergut: Mondsee & St. Gilgen, Austria").
    const full = s.city.includes(",") || !s.country ? s.city : `${s.city}, ${s.country}`;
    let hit = null as Awaited<ReturnType<typeof locateTown>> | null, as = "";
    for (const q of nameForms(full)) { hit = await locateTown(q).catch(() => null); if (hit) { as = q; break; } }
    // By its name alone as well: where that is another place than "town, country", the one nearer the stay before
    // (or the start) is the one meant, since a route goes on from where it was.
    if (s.country && !s.city.includes(",")) {
      const alone = await locateTown(s.city).catch(() => null);
      const prev = stays.slice(0, k).reverse().find((x) => x.lat != null), back: LatLng | null = prev ? [prev.lat!, prev.lng!] : from.at;
      if (alone && (!hit || (km([alone.lat, alone.lng], [hit.lat, hit.lng]) > 50 && back && km(back, [alone.lat, alone.lng]) < km(back, [hit.lat, hit.lng])))) { hit = alone; as = s.city; }
    }
    if (hit) {
      s.lat = hit.lat; s.lng = hit.lng;
      if (hit.country) s.country = hit.country;
      // (More than a town was written: the stay is called what was found, "Mondsee".)
      if (as !== full && as !== s.city && hit.name) s.city = hit.name;
      else if (s.city.includes(",")) s.city = s.city.split(",")[0].trim();
    }
  }
  const before = stays.length;
  mergeClose(stays, req.description || "");
  if (stays.length < before) report({ type: "status", text: "Merged stays that were right next to each other" });
  const places = [{ city: req.start, country: "" }, ...stays, { city: end, country: "" }];
  const coords: (LatLng | null)[] = [from.at, ...stays.map((s): LatLng | null => (s.lat != null ? [s.lat, s.lng!] : null)), to.at];
  // Models still double back now and then; with one way of travelling, put the stays in the shortest order instead.
  if (mode && coords.every(Boolean)) {
    const order = untangle(coords as LatLng[]);
    if (order.some((o, k) => o !== k) && length(order.map((o) => coords[o]!)) < length(coords as LatLng[]) * 0.95) {
      const moved = order.slice(1, -1).map((o) => stays[o - 1]);
      stays.splice(0, stays.length, ...moved);
      const c = order.map((o) => coords[o]);
      coords.splice(0, coords.length, ...c);
      places.splice(1, stays.length, ...stays);
      report({ type: "status", text: "Put the stays in an order without doubling back" });
    }
  }
  // Each day trip from the stay it's really closest to, or as a stop on the way. A name the map places far from the
  // stay it was listed on is the wrong place (a "Swiss valley" in Wales): try simpler forms of the name, else leave it
  // off the map (the itinerary planner still gets the name).
  const all = stays.flatMap((s) => (s.dayTrips || []).map((t) => ({ t, s })));
  for (const [k, { t, s }] of all.entries()) {
    report({ type: "status", text: `Checking the day trips (${k + 1} of ${all.length})…` });
    const ref: LatLng | null = s.lat != null ? [s.lat, s.lng!] : null;
    for (const q of nameForms(t.place)) {
      const c = await locate(q);
      if (c && (!ref || km(c, ref) <= (t.way ? 400 : 200))) { t.lat = c[0]; t.lng = c[1]; t.place = q; break; }
    }
  }
  // What they've said counts as naming a place: the description and their replies in the chat.
  const said = [req.description || "", ...conv.map((t) => t.said)].join("\n");
  const wayAt = (Array.isArray(req.mustSee) ? req.mustSee : [])
    .filter((m) => m?.how === "way" && Number.isFinite(m.lat) && Number.isFinite(m.lng)).map((m): LatLng => [+m.lat!, +m.lng!]);
  const homeTravel: Mode | undefined = anywhere ? (parsed?.homeTravel === "flight" ? "flight" : mode || ((MODES as readonly string[]).includes(parsed?.homeTravel) ? parsed.homeTravel : "flight")) : undefined;
  const legModes: Mode[] = places.slice(1).map((_, k) => (k < stays.length ? stays[k].travel : (homeTravel || mode || stays.at(-1)!.travel)));
  const via = coords.every(Boolean) ? placeTrips(coords as LatLng[], stays, said, wayAt, legModes) : new Map<number, WayStop[]>();
  // A "day trip" to a sight in the stay's own town (the Acropolis from Athens) isn't one: the days are planned later.
  // Kept when it's a place they starred.
  const starred = (Array.isArray(req.mustSee) ? req.mustSee : []).map((m) => norm(String(m?.name || "")));
  for (const s of stays) if (s.lat != null && s.dayTrips?.length) {
    s.dayTrips = s.dayTrips.filter((t) => t.lat == null || km([t.lat, t.lng!], [s.lat!, s.lng!]) >= 4 || starred.includes(norm(t.place.split(",")[0])));
  }
  const legs: PlannedLeg[] = [];
  for (let k = 1; k < places.length; k++) {
    const travel = legModes[k - 1];
    const leg: PlannedLeg = { from: places[k - 1].city, to: places[k].city, tooLong: false, ...(via.get(k - 1) ? { via: via.get(k - 1) } : {}) };
    const a = coords[k - 1], b = coords[k];
    if (a && b && ROAD.has(travel)) {
      report({ type: "status", text: `Checking the roads (${k} of ${places.length - 1})…` });
      const r = await waitForRoute("car", a, b, 25000).catch(() => undefined);
      if (r === null) leg.noRoad = true;
      else if (r) {
        leg.km = Math.round(r.d / 1000);
        leg.hours = Math.round(((travel === "bike" ? r.d / 1000 / 18 : r.t / 3600) * (travel === "bus" ? 1.2 : 1)) * 10) / 10;
        leg.tooLong = !anywhere && leg.hours > maxHours * 1.25;
      }
    }
    legs.push(leg);
  }
  return {
    title: String(parsed?.title || "").slice(0, 80), summary: String(parsed?.summary || "").slice(0, 600),
    start: req.start, end, startDate: req.startDate, stays, legs, nights, ...(homeTravel ? { homeTravel } : {}),
  };
}

/** The trip's arrival date at each stay (from the start date and the nights before it). */
export const arrivals = (startDate: string, stays: { nights: number }[]) => {
  let d = startDate;
  return stays.map((s) => { const at = d; d = addDays(d, s.nights); return at; });
};
