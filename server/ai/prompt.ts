// The planning prompt. Sections with data come from prompt-sections.ts; this file holds the instructions.
import { tune } from "../settings";
import { addDays } from "../config";
import type { Day, Place } from "../../shared/types";
import { bookingsSection, otherBookingsSection, trainsSection, holidayLines, hasChosenModes, nearbySection, placeLines, requestsSection, stayLines, withDay } from "./prompt-sections";
import { placeMixOf, prefsLines } from "../trip/prefs";
import { tasteLines } from "../taste";
import { localSchema } from "./schema";
import type { Trip } from "./types";

/** How many stops a day should have at each pace (meals come on top). */
const STOPS_PER_DAY = { relaxed: "3-4", balanced: "4-6", packed: "6-8" };

export interface PromptOptions {
  /** Shorter lists of nearby places (local models: a smaller prompt is faster to read and leaves room to think). */
  compact?: boolean;
  /** "text": planning notes as plain text before the itinerary; "json": in a planningNotes field (JSON-only answers). */
  notes?: "text" | "json";
  /** The model can search the web itself while planning (used when the trip asks for research). */
  webTools?: boolean;
  /** The itinerary goes into this tool call instead of a structured answer. */
  outputTool?: string;
  /** Append the JSON schema, for servers that may not enforce it. */
  schema?: boolean;
}

/** How much walking and climbing the plan can ask of them. */
const FITNESS = {
  easy: "easy: little walking and no real hikes; short, flat walks only (up to about 1 hour), with lifts, cable cars or the car for anything steep",
  average: "average: walks of a few hours are fine; hikes up to about 3 hours or 500 m of climbing",
  fit: "fit: long hikes (5+ hours, 1000 m of climbing) are fine",
} as const;
const BREAKFAST = {
  hotel: "at the hotel (no breakfast stop in the plan; the first stop is after it)",
  out: "out, at a café or bakery near where they are (a named stop each morning)",
  brunch: "a late brunch instead of breakfast and lunch (a named brunch place around 10:30-11:30, then no separate lunch)",
  skip: "they skip it (no breakfast stop at all)",
} as const;

/** When the days start, breakfast and fitness, as constraint lines. */

/** The rule for a stop's "where". For the checked planner (whereAlways) every stop says where it is, since its stops
 *  are found on the map by name in the town and district they give; otherwise only stops whose name isn't the place. */
function whereRule(trip: Trip) {
  if (!trip.whereAlways) return `- "where": when a stop's name isn't the place itself (an exhibition, event, show or tour, a shop or restaurant inside a mall or station), the venue's real name and area, as you'd search it on a map, e.g. "Shibuya BEAM, Udagawachō, Shibuya" for "Studio Retro exhibition". The map finds the stop by it. Leave it out when the name is the place. On every transfer, give it too: the station, port, terminal, airport or town it arrives at, e.g. "Visby hamnterminal, Visby" for "Nynäshamn → Visby (ferry)".`;
  return `- "where": on EVERY stop, where it is, as you'd search it on a map: the venue or building when the stop is inside one or its name isn't the place itself (an exhibition, a shop or restaurant in a mall or station), then the district or neighbourhood in a big city, then the town: "Shibuya BEAM, Udagawachō, Shibuya, Tokyo" for "Studio Retro exhibition"; "Trastevere, Rome"; "Alfama, Lisbon"; "Hallstatt". On a day trip that is the town they went to, not the town they sleep in (a palace in Sintra says "Sintra" also when they sleep in Lisbon). On every transfer: the station, port, terminal or airport it arrives at, and its town, e.g. "Visby hamnterminal, Visby" for "Nynäshamn → Visby (ferry)". The stop is looked up on the map there, so the wrong town or district puts it in the wrong place: give the one you are sure of, and no more detail than you are sure of.
${trip.mealsWhere === "ride" ? "" : `- Meals are eaten where they are at that hour: lunch at a real place within a short walk of the sight before it or the one after it (after a ride across town to a sight, by that sight), dinner by the day's last stop or by the hotel. Never a ride of its own to a restaurant, however good it is: pick the best place that is there.
`}- A travel day by train or bus: the journey from the hotel they leave to the one they arrive at is ONE transfer item, "<town> → <town> (train)", at the time it leaves. Its exact trains and the way to and from the stations are worked out from the timetable afterwards. Never a stop between leaving one hotel and checking in at the next (they carry their luggage): what they see that day is where they leave, before the journey, or where they arrive, after check-in.`;
}
export function dayShapeLines(trip: Trip) {
  const lines = [`- Fitness: ${FITNESS[trip.fitness || "average"] || FITNESS.average}`];
  if (/^\d{2}:\d{2}$/.test(trip.dayStart || "")) lines.push(`- Days start around ${trip.dayStart}: the first stop (or breakfast) is at about that time. Start earlier only when the day needs it (a day trip, a travel day with a long drive, a booked early time, a place that's only quiet or open early, a packed day with several big sights) and then say why in the day's notes; on a normal day in town, don't.`);
  if (trip.breakfast && BREAKFAST[trip.breakfast]) lines.push(`- Breakfast: ${BREAKFAST[trip.breakfast]}.`);
  if (trip.getAround === "transit") lines.push(`- They have no car: within a stay they get around by public transport, on foot and the odd taxi (between stays as each stay's travel says). Every stop's "transport" names the actual line or train and the stop or station to get on at ("Osaka Metro Chūō Line from Hommachi to Morinomiya, 10 min", "Bus 5 towards Kriens from Luzern Bahnhof, 15 min"); a taxi only where public transport is poor or late at night, and say so. Never driving or parking.`);
  else if (trip.getAround === "mixed") lines.push(`- They have a car for getting between stays and for places public transport serves badly (remote sights, trips that would take far longer without it). Within a town they leave it parked and walk or take public transport: those stops' "transport" names the actual line and the stop to get on at ("Metro M2 from Porta Garibaldi to Cadorna, 8 min"), never driving or parking in town. Say once where to leave the car.`);
  else if (trip.getAround === "car") lines.push(`- They have a car: they drive between places that aren't walkable; each stop's "transport" says the drive and where to park ("15 min drive, park at the Burgplatz garage"). A town centre that's easier on foot or by tram: park once and say so.`);
  return lines.join("\n");
}

/** What a stop's description says, by the detail chosen in Settings → Planning. */
export const DETAIL = {
  brief: "one short sentence on what it is and why go, plus anything they must know (book ahead, closed days).",
  normal: "what to do there and why it's worth it, with practical details (opening hours, whether to book ahead, best time to go, what to order).",
  detailed: "a few sentences: what to see and do there and why it's worth it, the highlights not to miss, practical details (opening hours, whether to book ahead, best time to go, how long to allow, what to order), and a local tip.",
} as const;

/** The days a partial request (a change, a day redo, a fix) touches. */
function partialDays(trip: Trip): Day[] {
  const it = trip.edit?.itinerary || trip.redoDay?.itinerary || trip.fix?.itinerary;
  const idx = trip.edit ? trip.edit.days : trip.redoDay ? [trip.redoDay.day] : trip.fix ? trip.fix.problems.map((p) => p.day) : [];
  return it ? [...new Set(idx)].map((i) => it.days[i]).filter(Boolean) : [];
}

/** Whether a change's own words split the group: "split day", "the group splits", "2 of the 4 people", "Group B". */
function asksForSplit(trip: Trip): boolean {
  const text = [trip.edit?.request, trip.redoDay?.request, ...(trip.fix?.problems.map((p) => p.text) || [])].join(" ");
  return /\bsplit|\bseparate(ly)?\b|\bgroup [a-d1-4]\b|\b\d+\s+of\s+(the\s+)?\d+\s+(people|travell?ers|of us)\b/i.test(text);
}

const kmApart =(a: [number, number], b: [number, number]) => {
  const r = Math.PI / 180;
  return Math.hypot((b[1] - a[1]) * r * Math.cos(((a[0] + b[0]) / 2) * r), (b[0] - a[0]) * r) * 6371;
};

/** For a change to a few days, only what those days can use: the nearby lists of the stays they fall in, and the saved
 *  places near where those days go (plus every must-see and skip, and places without a location). The rest of the trip
 *  is only context, so its long lists would just make the prompt slow and bury the change. */
export function trimForDays(trip: Trip, places: Place[]) {
  const days = partialDays(trip);
  if (!days.length) return { trip, places };
  const stays = trip.stays.filter((s) => s.start && days.some((d) => d.date >= s.start && d.date <= addDays(s.start, Number(s.nights) || 0)));
  const cities = new Set(stays.map((s) => s.city));
  const nearby = (trip.nearby || []).filter((n) => cities.has(n.city));
  const anchors = days.flatMap((d) => d.items.filter((x) => typeof x.lat === "number" && typeof x.lng === "number").map((x) => [x.lat!, x.lng!] as [number, number]));
  const flagged = new Set([...(trip.mustSee || []), ...(trip.skip || [])]);
  const near = (p: Place) => flagged.has(p.title) || typeof p.lat !== "number" || typeof p.lng !== "number" || !anchors.length || anchors.some((a) => kmApart(a, [p.lat!, p.lng!]) < 60);
  return { trip: { ...trip, nearby: nearby.length ? nearby : trip.nearby }, places: places.filter(near) };
}

export function buildPrompt(full: Trip, allPlaces: Place[], opts: PromptOptions = {}) {
  const partial = !!(full.edit || full.redoDay || full.fix);
  const { trip, places } = partial ? trimForDays(full, allPlaces) : { trip: full, places: allPlaces };
  /** Whether anyone in the group goes separate ways (then the rules for splitting the group are needed): set up that
   *  way, asked for in a change ("a split day", "2 of the 4 people"), or already so on a day being changed. */
  const splits = Object.values(trip.mustSeeWho || {}).some((n) => n < trip.travelers) || trip.stays.some((s) => (s.dayTrips || []).some((d) => d.people && d.people < trip.travelers))
    || (partial && (asksForSplit(trip) || !!trip.edit?.agreed?.some((a) => a.group || a.who?.length) || partialDays(trip).some((d) => d.items.some((x) => x.group || x.who?.length))));
  const t = tune();
  const json = opts.notes === "json";
  const research = !!opts.webTools && !!trip.research;
  const holidays = holidayLines(trip);
  const nearby = nearbySection(trip, opts.compact);
  const pace = (Object.keys(STOPS_PER_DAY) as (keyof typeof STOPS_PER_DAY)[]).find((k) => String(trip.pace).startsWith(k)) || "balanced";
  const giveBack = opts.outputTool
    ? ` Then call the \`${opts.outputTool}\` tool with the complete itinerary (never write the itinerary itself as text).`
    : " Then return the itinerary.";

  let prompt = `You are an expert local travel planner building a detailed, realistic day-by-day itinerary. Work out the destination country or countries from the stays and the saved places.

${research
  ? `Research online while you plan, using web search and web fetch: opening hours and closing days on the actual dates, current ticket prices, festivals and events during the trip, transport options, times and prices between the cities, and anything else that is date-dependent or uncertain. Prefer official websites. Focus on the must-sees, day trips and transfers rather than looking up every café; up to about ${t.lookups} searches. Where you could not verify something, say so in the item's description.`
  : `Use your own knowledge of the destination (geography, opening days, holidays, transit, typical prices, local customs).${!json && !opts.outputTool ? " Do not use tools; just answer." : ""}`}

${json
  ? `If you think before answering, keep it brief (a few short paragraphs): most of your effort belongs in the itinerary itself. Answer with one JSON object only, matching the schema${opts.schema ? " at the end" : ""}. Start with "planningNotes": notes for the travelers`
  : `${research ? "When your research is done, and right before" : "Before"} returning the itinerary, write your planning notes as plain text in your reply (not inside the itinerary; its "summary" is just a 2-4 sentence overview) for the travelers`} (they can expand them to see how you approached the plan): how you split the days between cities and day trips, where the must-sees went and why, what the holidays and events mean for the plan, budget trade-offs, and anything you had to compromise on or leave out. Use short paragraphs or "- " bullets (one bullet per line), under 250 words.${json ? "" : giveBack}

## Stays (in order)
${stayLines(trip)}
${trip.hotelNotes?.length ? `
## Where the hotels are
${trip.hotelNotes.map((n) => `- ${n}`).join("\n")}
The day starts and ends at the hotel, not in the middle of town. Eat where they are at that hour: breakfast and dinner by the hotel (or by the last stop, when the hotel is on the way back from it), lunch by the sights of the day. Never a ride of more than about 15 minutes each way only for a meal, and never across a mountain, a lake or a town for one: in the mountains and in the country a bus takes 40 minutes and the last one leaves early in the evening. Order each day's stops as one loop out from the hotel and back, without going over the same way twice. A request for a weekday that comes twice in the trip ("on Monday") goes on the one where it fits without a detour.
` : ""}${requestsSection(trip) ? `
${requestsSection(trip)}
` : ""}${tasteLines(trip) ? `
${tasteLines(trip)}
` : ""}${bookingsSection(trip) ? `
${bookingsSection(trip)}
` : ""}${partial && otherBookingsSection(trip) ? `
${otherBookingsSection(trip)}
` : ""}${trainsSection(trip) ? `
${trainsSection(trip)}
` : ""}
## Constraints
- Daily budget: ${trip.budgetPer === "person" && trip.travelers > 1 ? `${trip.dailyBudget} ${trip.currency} per person per day, so ${trip.dailyBudget * trip.travelers} ${trip.currency} a day for the group of ${trip.travelers}` : `${trip.dailyBudget} ${trip.currency} per day for ${trip.travelers} traveler(s)`} (costs in the plan are for the whole group), covering activities, food and local transport (accommodation is already paid, intercity transfers count toward the day they happen). It is a ceiling, not a target.
- Pace: ${trip.pace}
${dayShapeLines(trip)}
- Interests / preferences: ${trip.interests || "none given"}${trip.wishes?.trim() ? `
- What they want to see: ${trip.wishes.trim()}` : ""}
- Their own requests: see above.
${trip.researchNotes ? `
## Web research findings (gathered online just now; trust these over your own memory)
${trip.researchNotes}
` : ""}${holidays ? `
## Public holidays during the trip (official list from date.nager.at)
Plan around these: closed shops and museums, changed transit timetables, crowds, and celebrations worth seeing. Regional holidays only apply in the listed states/cantons.
${holidays}
` : ""}
## Saved places
${places.length ? `The travelers' own ideas: places they saved because they want to go there. Build the itinerary primarily from these: use as many as fit the route, the days and their interests well, group them by area into themed days, and prefer them over places from the lists below or your own ideas. Only [MUST SEE] places are required; leave out the ones that don't fit well (too far off the route, or no day they suit). Places marked [MUST SEE] must be included. Never schedule [SKIP] places. Hotels in the list are accommodation candidates, not activities. Day trips from a base city are fine if reasonable. Add meals and a few unlisted highlights to fill the days; set fromList=false for those.
${!partial || splits ? `Places marked "[MUST SEE for N of M travelers]" only interest part of the group. You may split the group up for those: the N go there while the others do something else (ideally another place only they want, so split places pair up). Batch split places into as few split sessions as is sensible and bring everyone back together afterwards. While split, give every item a "group" label (e.g. "Group A", "Group B") and "people" count, and list each subgroup's items in time order; items done together have no group. You can also skip splitting and take everyone if that is clearly simpler.
` : ""}${placeLines(trip, places)}` : "No saved places; choose the best things to do yourself (fromList=false)."}
${nearby ? `
## Real places around each stay (from OpenStreetMap)
These exist, with exact locations. Use them for sights and especially for meals, writing the name exactly as listed and copying its location into "lat"/"lng". Sights are within about 8 km, food within about 2.5 km of where you sleep. Each list belongs to its stay: only use a place on days spent at that stay (or passing right by it), never on a day in another city, even if the name sounds generic.
${nearby}
` : ""}
## What every day must look like
- Choosing sights: ${placeMixOf(trip) === "popular" ? "the essential highlights of each place (the ones most visitors would be sorry to miss); lesser-known spots only when a day has room left" : placeMixOf(trip) === "hidden" ? "lesser-known spots and local favourites that fit their interests (the lists mark them); one famous sight a day at most, when it's quiet" : "mix the essential highlights of each place (the ones most visitors would be sorry to miss) with a few lesser-known spots that fit their interests, the kind locals recommend"}${trip.wishes?.trim() ? `, weighted the way they describe under "What they want to see"` : ""}. Give each full day a theme or an area.${prefsLines(trip.prefs) ? `\n${prefsLines(trip.prefs)}` : ""}
- Only real places: every named stop must exist under exactly that name (from the saved places, the lists above, or your research). Never make up names for restaurants, cafés or sights. If you don't know a real place for a meal, write a generic stop such as "Lunch around the Marktplatz" instead of inventing one.
- ${STOPS_PER_DAY[pace]} sights or activities per full day, plus meals: a specific, named place for lunch and for dinner (and breakfast when not at the hotel) that fits the interests and dietary needs, and a different one each time (no restaurant or café twice in the trip unless they ask). Arrival and departure days can be lighter, but still plan the hours that are free.
- One lunch and one dinner a day, never two of either. A restaurant they ask for on a day (in their requests or bookings) is that day's lunch or dinner at that time: don't add another meal next to it (no second dinner at 19:00 after McDonald's at 17:00); a restaurant you had in mind instead goes on another day.
- Hikes and long climbs (an hour or more on foot, or a steep climb such as up a mountain) are the main event of their day: plan them in the morning while fresh, with only easy things afterwards (a meal, a café, a relaxed stroll, a spa), or as the last activity of the day. Never schedule another big sight (a castle, a large museum, a theme park) after one. Fit hikes to their fitness above.
- Before giving a stop its time, check when it opens and closes on that weekday: many museums and castles open at 9:00 or 10:00, cafés at 7:00-9:00, and restaurants often close between lunch and dinner. Don't plan breakfast before the café opens.
- Never write "MUST SEE" (or "[MUST SEE]") into a stop's name or description: the page marks must-sees itself.
- "time": the start time in 24-hour "HH:MM" only, nothing else. Items in chronological order with realistic durations, travel time between them and opening hours respected.
- "transport": how to get there from the previous stop, with mode or line and minutes, e.g. "Tram 1 from Hauptbahnhof, 12 min" or "Walk, 5 min".
${whereRule(trip)}
- "cost": on every item, for the whole group (0 if free): tickets, meals, fares. The day's "estimatedCost" is the sum of its item costs. Don't pad days to reach the budget. "costPer": "person" when the cost grows with the number of travelers (tickets, meals, fares), "group" when it doesn't (the car, parking, fuel, a taxi, a private tour).
- "description": ${DETAIL[t.detail]}
- "kind" on every item: sight, activity, meal, transfer or other. A scenic ride that is an attraction in itself (a cog railway or cable car up a mountain, a boat tour) is an activity, not a transfer.
- "booking" on everything that costs money to get in (museums, castles, tours, cable cars, timed entry, table reservations), even when you simply pay at the door; omit it only for free places: "essential" when it sells out or needs a timed slot, "recommended" when booking online saves queueing or money, "optional" when tickets are easy to get on the spot. With essential or recommended, "bookAhead" says how far ahead, e.g. "2-3 weeks before" or "the day before". For paid places, "website" is the official ticket page or website (e.g. the operator's own site, not a reseller), only when you know it for certain${research ? " or found it online" : ""}; leave it out rather than guess.
- Where a place lists its opening hours ("hours …", OpenStreetMap syntax), schedule it while it's open on that weekday.
- Daylight: the stays above give sunrise and sunset. Places you go to see outdoors (shrines and temples, gardens, viewpoints, lakes, old streets, hikes, scenic rides) must be done in daylight, finished by about 30 minutes before sunset; in autumn and winter that means starting them early. After dark, plan only what works then: dinners, indoor sights, evening streets, night views and illuminations (say so when a place is lit up at night).
- "notes" on the day: anything that affects it, such as holidays, closures (e.g. museums closed on Mondays), markets, festivals, weather and season, bookings to make ahead, or the day going over budget.
- On travel days between cities, the transfer is its own item with departure time, duration, operator or route and price. Name it "<from> → <to> (<mode>)", e.g. "Padua → Milan (car)". Plan around check-out (about 10:00) and check-in (about 15:00).${hasChosenModes(trip) ? `
- Where the stays above say how the travelers get somewhere ("chosen by the travelers"), use exactly that mode; don't swap it for another. By car: the route and main roads, driving time, distance, tolls or vignettes, fuel and parking costs, and a worthwhile stop on the way if there is one. By train or bus: a real connection with operator, departure time, duration and fare, and whether to book ahead. Day trips with a chosen mode are their own outbound and return items ("Milan → Rome (train)", later "Rome → Milan (train)").` : ""}
- Road distances and driving times given with the stays come from a routing service: trust them over your own idea of geography or borders. If a drive is longer than one travel day allows, don't pretend it fits: say so plainly in the planning notes and plan that day around the drive (and suggest how to make it work, e.g. extra nights on the way).
${!partial || splits ? `- A planned day trip that "only N of the M travelers" take is a split day: those N go on the trip while the others spend the day elsewhere (another such day trip, if the stay has one that the rest of the group takes, on the same day; otherwise a day of their own near the stay). Use the "group" and "people" fields on every item while they're apart (writing "Group A" only in the description isn't enough: the fields are what splits the day into columns and map lines), give each group its own meals, and bring them back together in the evening if that's sensible. Day trips the travelers set up here are part of the plan: never drop one for being far away.
` : ""}- Getting between towns (a day trip there and back, or a stop on the way) is one transfer item each way, named "<from> → <to> (<mode>)", e.g. "Osaka → Himeji (JR Special Rapid)"; its "transport" says which station to walk or ride to, and the next stop's "transport" how to get on from the station there ("Walk 15 min up Otemae-dori from JR Himeji"). Stations, platforms and the hotel are never stops of their own (no "Osaka Station" or "Hotel" item), except checking in or out. By car, the first stop's transport says where to park.
- A place on the way between two stays (a mountain pass, a lake, a castle) is a stop on the drive itself: route the drive through it on the road it lies on (over the pass, through its valley; e.g. Bolzano → Sarntal → Penser Joch → Sterzing → Brenner → Innsbruck rather than the A22 motorway), with the stops in driving order. Never drive past it on the motorway, go up to it and come back the same way to carry on. The transfer item's "transport" names that road.
- Day trips and other long excursions (anything more than about 30-45 minutes away from where you sleep) go on full days only, never on a travel day: changing cities and doing a day trip on the same day is exhausting. Travel days get the transfer plus light sightseeing near the hotel or a stop on the way that lies directly on the route. For example, with 2 nights in Padua the one full day there is the day for Venice. If a must-see day trip fits no full day, say so in the notes (or list it in "unused") rather than squeezing it into a travel day.
${partial ? "" : `
## Trip-wide extras
- "holidaysAndEvents": every public holiday, festival, major event or seasonal highlight in the visited places during the trip, with what it means for the plan.
- "tips": 6-10 specific, practical tips for this trip: money and payment, transport passes or tickets worth buying (with prices; for things bought online, such as a motorway vignette, a toll account or a rail pass, end the tip with the official website to buy it, only when you know it for certain${research ? " or found it online" : ""}), reservations to make and how far ahead, etiquette, SIM/data, luggage, tipping.
- "unused": saved places you could not fit, with a short reason: every must-see you left out, and the saved places (from their lists) near the stays that you chose not to use (up to about 25 of the most notable, e.g. "too far from the route", "closed on the days there", "similar to X, which is in the plan").${research ? `
- "sources": the URLs you relied on most.` : ""}
`}
## Output rules
- "city" on each day: the town(s) it happens in; on day trips and split days name every town visited, e.g. "Osaka / Onomichi / Hiroshima".
- "destination": the country or countries of the trip. "localCurrency": the local currency's ISO code.${t.language ? `
- Write all text for the travelers (planning notes, summary, titles, descriptions, notes, tips, events) in ${t.language}. Keep the names of places as they are known locally (and exactly as listed above for saved places); the JSON keys stay in English.` : ""}
- ${partial ? "Dates in YYYY-MM-DD." : 'One entry in "days" for every calendar day from the first arrival to the final departure day, with dates in YYYY-MM-DD.'}
- "place" is only the place's name. For items from the list it must be the exact Title as written above, without the details in brackets or braces.
- Give every item "lat"/"lng" coordinates (4 decimals) so it can be shown on a map.
- All costs in ${trip.currency}.
- Group nearby places on the same day to minimise transit: sights within about 2 km of each other (a castle and an aquarium in the same part of town, two waterfalls in the same valley) go on the same day, one after the other, and never send them back on another day to a place right next to one they already visited.
- No duplicates: every sight, activity and restaurant appears once in the whole trip, on one day only (a day of a longer stay in the same town, like a second visit to Verona, gets new places, not the Arena or the old town again). Before answering, check each day's stops against the earlier days. Only hotels, stations and transfers may repeat.
${!partial || splits ? `- If the group splits for part of a day (including splits mentioned in the notes), use "group"/"people" on those items as described above.` : ""}${trip.people?.length ? `
- The travelers are: ${trip.people.join(", ")}${trip.travelers > trip.people.length ? ` (and ${trip.travelers - trip.people.length} not named)` : ""}. Say who does what BY NAME, instead of "group" and "people" (wherever the rules above say to use those): every stop that not everyone does has "who": the list of names of those who do it. Stops everyone does have no "who". People who meet up again for a stop are simply all in its "who"; no group labels anywhere. Everyone apart needs their own stops (resting at the hotel too), and items go in time order.` : ""}`;

  if (trip.revise?.itinerary && trip.revise?.request) {
    prompt += `

## Current itinerary
${JSON.stringify(trip.revise.itinerary)}

## Requested changes
${trip.revise.request}

Apply the requested changes to the current itinerary and return the complete updated itinerary. Change only what the request asks for: every other day, stop, time, description and cost stays exactly as it is (copy it unchanged), and day trips, travel between stays, where they sleep and anything booked stay as they are unless the request is about them. Your planning notes should say what you changed and why.`;
  }
  if (trip.redoDay) prompt += redoSection(trip.redoDay);
  if (trip.edit) prompt += editSection(trip.edit);
  if (trip.fix) prompt += fixSection(trip.fix);
  // Servers without schema enforcement only have the prompt to go on.
  // (For the checked planner: with "where" and "transport" on every stop, see localSchema.)
  if (opts.schema) prompt += `\n\n## JSON schema\n${JSON.stringify(localSchema(full.whereAlways))}`;
  return prompt;
}

/** Fix the stops the planner's checks flagged: only the affected days come back. */
export function fixSection({ itinerary, problems }: NonNullable<Trip["fix"]>) {
  const days = [...new Set(problems.map((p) => p.day))].sort((a, b) => a - b).filter((i) => itinerary.days[i]);
  const others = itinerary.days.map((x, i) => (days.includes(i) ? `${x.date} ${x.city}: (to fix, below)` : `${x.date} ${x.city}: ${x.items.map((it) => it.place).join("; ")}`)).join("\n");
  return `

## The rest of the trip (already planned, keep as is)
${others}

## Days to fix
${days.map((i) => JSON.stringify(itinerary.days[i])).join("\n")}

## Problems found by checking the plan
${problems.map((p) => `- ${itinerary.days[p.day]?.date}: ${p.text}`).join("\n")}

## Fix only these problems
For each problem, change only that stop: replace a place that isn't where the day is with a real place near that day's town (from the lists above if possible), and move a stop that's closed at the planned time to a time it's open, or swap it with another stop or a similar place. Where something is missing (a meal, too little on a full day), add it with real places near that day's town that aren't in the trip yet. Keep everything else on those days as it is, including where they sleep and any transfer. If a must-see can't be moved to an open time on its day, keep it and say so in the day's notes. This overrides the rule about one entry per calendar day: return the itinerary with "days" containing only the ${days.length} day(s) to fix (${days.map((i) => itinerary.days[i].date).join(", ")}), each complete. "summary" is one sentence on what you fixed; leave out "tips", "holidaysAndEvents" and "unused". Your planning notes briefly list what you changed.`;
}

/** A change the travelers asked for, to some days only: the other days as context (names only), those days in full,
 *  and the rule to change nothing the request doesn't ask for. Only those days come back. */
export function editSection({ itinerary, days, request, agreed }: NonNullable<Trip["edit"]>) {
  const these = [...new Set(days)].sort((a, b) => a - b).filter((i) => itinerary.days[i]);
  const others = itinerary.days.map((x, i) => (these.includes(i) ? `${x.date} ${x.city}: (to change, below)` : `${x.date} ${x.city}: ${x.items.map((it) => it.place).join("; ")}`)).join("\n");
  const dates = these.map((i) => itinerary.days[i].date).join(", ");
  // The stops they settled with the chat, by day: the plan for those days, not a suggestion.
  const byDate = new Map<string, NonNullable<typeof agreed>>();
  for (const a of agreed || []) if (a.date) byDate.set(a.date, [...(byDate.get(a.date) || []), a]);
  const agreedText = [...byDate].map(([date, list]) => `${withDay(date)}:\n${list.map((a) => `- ${a.time || "(any time)"} "${a.place}"${a.where ? ` at ${a.where}` : ""}${a.kind ? ` · kind: ${a.kind}` : ""}${a.cost != null ? ` · cost ${a.cost} for the group` : ""}${a.who?.length ? ` · who: ${JSON.stringify(a.who)}` : a.group ? ` · group: "${a.group}"${a.people ? `, ${a.people} people` : ""}` : ""}${a.note ? ` · ${a.note}` : ""}`).join("\n")}`).join("\n");
  return `

## The rest of the trip (already planned, keep as is)
${others}

## Day${these.length > 1 ? "s" : ""} to change
${these.map((i) => JSON.stringify(itinerary.days[i])).join("\n")}

## The change the travelers asked for
${request}
${agreedText ? `
## The stops they agreed on (this is the plan for ${byDate.size > 1 ? "those days" : "that day"}: keep it exactly)
${agreedText}
Every stop above becomes one stop in the day, in this order, at its time and with its name as written (a transfer such as a train or a taxi ride is a stop too, with kind "transfer"; so are checking in and the rest of the day at the hotel). Don't leave any out, merge them or add others on ${byDate.size > 1 ? "those days" : "that day"}. Only fill in the details: a description from the note, how they get there ("transport"), the cost given, its "where" as given, coordinates and booking.${(agreed || []).some((a) => a.group) ? ` Give each stop that has a group exactly that "group" and "people"; the stops without one are done together (no group).` : ""}${(agreed || []).some((a) => a.who?.length) ? ` Give each stop that has a "who" exactly those names; the stops without one are done by everyone.` : ""}
` : ""}
## Change only what they asked for
Make exactly this change and nothing else. Every stop, time, description and cost the request doesn't touch stays as it is: copy it unchanged. Moving stops between these days, or swapping them, is fine when that's what they asked for (then give each stop the date it moves to). Keep day trips, travel between stays, where they sleep and anything booked as they are, unless the request is about them. Don't add places they already visit on another day. Distances and driving times: use the ones in the request or the stays above (both come from a routing service); a new drive that neither gives you is your own estimate, so say so in the day's notes. When the times the request asks for can't work with the real driving time, keep the change itself but let the times follow the drive, and say so plainly in the day's notes. This overrides the rule about one entry per calendar day: return the itinerary with "days" containing only these ${these.length} day(s) (${dates}), each complete and with the same dates. "summary" is one sentence on what changed; leave out "tips", "holidaysAndEvents" and "unused". Your planning notes briefly say what you changed.`;
}

/** Re-plan one day: the other days as context (names only, to keep it short), the day in full, and what to return. */
function redoSection({ itinerary, day, request }: NonNullable<Trip["redoDay"]>) {
  const d = itinerary.days[day];
  const others = itinerary.days.map((x, i) => (i === day ? `${x.date} ${x.city}: (this day)` : `${x.date} ${x.city}: ${x.items.map((it) => it.place).join("; ")}`)).join("\n");
  return `

## The rest of the trip (already planned, keep as is)
${others}

## Day to re-plan
${JSON.stringify(d)}

## Re-plan only this day
Re-plan ${d.date} (${d.city}). ${request ? `The travelers ask: ${request}` : "Give it a fresh plan with different choices where sensible."} If you research online, look up only what this day needs (a few searches at most).
Keep it consistent with the other days: don't repeat places they visit on another day, and keep where they sleep and any transfer that happens on this day. This overrides the rule about one entry per calendar day: return the itinerary with "days" containing only this one day, dated ${d.date}. "summary" is one sentence on what changed; leave out "tips", "holidaysAndEvents" and "unused". Your planning notes briefly explain the new plan for the day.`;
}
