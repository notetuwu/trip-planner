// A saved trip as something to answer questions from, for whatever asks from outside the page (a portal's chat, see
// server/portal.ts): its stays, every day's stops, its bookings and what's to book ahead, the packing list and notes;
// and one of the files kept with it (a booking confirmation) as text.
//   GET /api/saves/<name>/info          the trip, without what only the page needs (the map's lookups, the chat, the history)
//   GET /api/saves/<name>/doc?file=     one kept file as text: a PDF's or an email's words, a text file as it is
import fs from "node:fs";
import path from "node:path";
import { SAVES_DIR, cleanName, errMsg } from "../config";
import { htmlToText, pdfText } from "../research/page-text";
import { readEmail } from "../trip/attachments";
import { type Req, type Res, sendJson } from "../util/http";
import { docName, findDoc } from "./docs";

const text = (v: unknown, max = 400) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const addDays = (iso: string, n: number) => new Date(new Date(`${iso}T00:00:00Z`).getTime() + n * 864e5).toISOString().slice(0, 10);

export function info(clean: string, trip: any) {
  const stays: any[] = (Array.isArray(trip.stays) ? trip.stays : []).filter((s: any) => text(s?.city));
  const days: any[] = Array.isArray(trip.itinerary?.days) ? trip.itinerary.days : [];
  const bookings: any[] = Array.isArray(trip.bookings) ? trip.bookings : [];
  const dated = stays.filter((s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s.start || "")));
  const booked: Record<string, boolean> = trip.booked && typeof trip.booked === "object" ? trip.booked : {};
  return {
    name: clean, title: text(trip.itinerary?.destination), summary: text(trip.itinerary?.summary, 1200),
    currency: text(trip.currency, 3) || "EUR", travelers: Math.max(1, num(trip.travelers)), people: Array.isArray(trip.people) ? trip.people.map((n: unknown) => text(n, 30)).filter(Boolean) : [],
    start: dated.map((s) => s.start).sort()[0] || days[0]?.date || "", end: dated.map((s) => addDays(s.start, num(s.nights))).sort().at(-1) || days.at(-1)?.date || "",
    budgetPerDay: num(trip.dailyBudget), budgetPer: trip.budgetPer === "person" ? "person" : "group", pace: text(trip.pace, 80),
    stays: stays.map((s) => ({
      city: text(s.city, 120), start: text(s.start, 10), nights: num(s.nights), hotel: text(s.hotel, 160), travel: text(s.travel, 20),
      dayTrips: (Array.isArray(s.dayTrips) ? s.dayTrips : []).map((t: any) => text(t?.place, 120)).filter(Boolean),
    })),
    days: days.map((d, i) => ({
      n: i + 1, date: text(d.date, 10), city: text(d.city, 120), title: text(d.title, 200), cost: num(d.estimatedCost), notes: text(d.notes, 600),
      items: (Array.isArray(d.items) ? d.items : []).map((x: any) => ({
        time: text(x.time, 20), place: text(x.place, 160), description: text(x.description, 500), cost: num(x.cost), kind: text(x.kind, 20), transport: text(x.transport, 300),
        ...(x.booking ? { booking: text(x.booking, 20), bookAhead: text(x.bookAhead, 120), booked: !!booked[`${d.date}|${x.place}`] } : {}),
        ...(text(x.website, 300) ? { website: text(x.website, 300) } : {}),
        ...(Array.isArray(x.who) && x.who.length ? { who: x.who.map((n: unknown) => text(n, 30)) } : {}),
      })),
    })),
    bookings: bookings.map((b) => ({
      name: text(b.name, 200), date: text(b.date, 10), until: text(b.until, 10), where: text(b.where, 200), toWhere: text(b.toWhere, 200), from: text(b.from, 5), to: text(b.to, 5),
      cost: num(b.cost), docs: (Array.isArray(b.docs) ? b.docs : []).map((n: unknown) => docName(n)).filter(Boolean),
    })),
    packing: { own: (Array.isArray(trip.packingExtra) ? trip.packingExtra : []).map((n: unknown) => text(n, 80)).filter(Boolean), ticked: Object.values(trip.packed || {}).filter(Boolean).length },
    interests: text(trip.interests, 600), wishes: text(trip.wishes, 1500), notes: text(trip.notes, 1500), ideas: text(trip.ideas, 1500),
    tips: (Array.isArray(trip.itinerary?.tips) ? trip.itinerary.tips : []).map((t: unknown) => text(t, 300)).filter(Boolean).slice(0, 20),
  };
}

/** A kept file's words: a PDF's text, an email's (with its headers), a web page's without its tags, any other text as
 *  it is. Pictures have none. */
export function docText(name: string, buf: Buffer): string {
  if (/\.pdf$/i.test(name)) return pdfText(buf).trim() || "(This PDF has no text in it: it's probably a scan or a picture.)";
  if (/\.eml$/i.test(name)) return readEmail(buf).text;
  if (/\.(jpe?g|png|webp|gif|heic)$/i.test(name)) return "(A picture: it can't be read as text here. Open the trip to look at it.)";
  const raw = buf.toString("utf8");
  return /\.html?$/i.test(name) ? htmlToText(raw) : raw;
}

export async function handleTripInfo(req: Req, res: Res, name: string, what: string, query: URLSearchParams) {
  if (req.method !== "GET") { res.writeHead(405).end(); return; }
  const clean = cleanName(name);
  let trip: any;
  try { trip = JSON.parse(fs.readFileSync(path.join(SAVES_DIR, `${clean}.json`), "utf8")); } catch { return sendJson(res, 404, { error: `There is no saved trip called "${name}".` }); }
  if (what === "info") return sendJson(res, 200, info(clean, trip));
  // Only files the trip's bookings name: the docs folder on this computer is shared by every trip that isn't synced.
  const file = docName(query.get("file")), mine = (Array.isArray(trip.bookings) ? trip.bookings : []).some((b: any) => Array.isArray(b?.docs) && b.docs.includes(file));
  if (!file || !mine) return sendJson(res, 404, { error: "That file isn't kept with this trip." });
  try {
    const data = await findDoc(clean, file);
    if (!data) return sendJson(res, 404, { error: "That file isn't in this trip's docs folder (anymore)." });
    sendJson(res, 200, { name: file, text: docText(file, data).slice(0, 40_000) });
  } catch (e) { sendJson(res, 502, { error: errMsg(e) }); }
}
