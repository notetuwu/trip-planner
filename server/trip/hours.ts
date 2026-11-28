// Checks planned visits against OpenStreetMap opening hours ("Tu-Su 10:00-18:00; PH off"), including public holidays
// where the country is known. Times are wall-clock times at the destination, so they're compared as plain local times.
import opening_hours from "opening_hours";
import type { HoursCheck, HoursResult } from "../../shared/types";

const at = (date: string, time: string) => {
  const [y, m, d] = date.split("-").map(Number), [h, mi] = (time || "00:00").split(":").map(Number);
  return new Date(y, m - 1, d, h || 0, mi || 0);
};
const hhmm = (d: Date) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
const weekday = (d: Date) => d.toLocaleDateString("en", { weekday: "long" });

function parse(c: HoursCheck) {
  const where = { lat: String(c.lat), lon: String(c.lng), address: { country_code: (c.cc || "").toLowerCase(), state: "" } };
  try { return new opening_hours(c.hours, where); }
  catch {
    // Holiday rules need a region the library may not know; without it, PH rules can't be evaluated.
    try { return new opening_hours(c.hours, null); } catch { return null; }
  }
}

export function checkHours(c: HoursCheck): HoursResult {
  if (!c?.hours || !/^\d{4}-\d{2}-\d{2}$/.test(c.date || "")) return { status: "unknown", text: "" };
  const oh = parse(c);
  if (!oh) return { status: "unknown", text: "" };
  try {
    const dayStart = at(c.date, "00:00"), dayEnd = new Date(dayStart.getTime() + 864e5);
    const open = oh.getOpenIntervals(dayStart, dayEnd);
    const spans = open.filter(([, , unknown]) => !unknown).map(([a, b]) => `${hhmm(a)}–${b.getTime() >= dayEnd.getTime() ? "24:00" : hhmm(b)}`).join(", ");
    const listed = `OpenStreetMap: ${c.hours}`;
    if (!open.length) return { status: "closed-all-day", text: `Closed on ${weekday(dayStart)} (${listed})` };
    if (!/^\d{1,2}:\d{2}/.test(c.time || "")) return { status: "ok", text: "" };

    const start = at(c.date, c.time), end = new Date(start.getTime() + Math.max(15, c.minutes || 60) * 60000);
    const state = oh.getStateString(start, true);
    if (state === "unknown") return { status: "unknown", text: "" };
    if (state === "closed") {
      const next = oh.getNextChange(start, dayEnd);
      if (next && oh.getState(next) && next.getTime() - start.getTime() <= 90 * 60000) {
        return { status: "opens-later", text: `Opens at ${hhmm(next)} (${listed})`, opens: hhmm(next) };
      }
      return { status: "closed", text: `Closed at ${c.time}${spans ? `; open ${spans}` : ""} (${listed})` };
    }
    const closes = oh.getNextChange(start, end);
    if (closes && closes.getTime() - start.getTime() < (end.getTime() - start.getTime()) - 15 * 60000) {
      // Closing before the next stop is only a problem when it leaves too little time for a visit.
      const left = Math.round((closes.getTime() - start.getTime()) / 60000);
      if (left < 45) return { status: "closes-early", text: `Closes at ${hhmm(closes)}, only ${left} min after the planned time (${listed})` };
      const stay = left >= 120 ? `${Math.round(left / 60)} h` : left >= 60 ? `about ${Math.round(left / 30) / 2} h` : `${left} min`;
      return { status: "closes-soon", text: `Closes at ${hhmm(closes)} (${stay} there; ${listed})` };
    }
    return { status: "ok", text: "" };
  } catch {
    return { status: "unknown", text: "" };
  }
}

/** The moment `now` as a clock in that time zone shows it (opening hours are wall-clock times at the place). */
function wallClock(now: Date, zone: string) {
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      .formatToParts(now).map((x) => [x.type, x.value]));
    return new Date(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  } catch { return now; }
}

/** Is a place open right now (by the clock in its time zone), and when does that change: "20:00", with the weekday when
 *  that isn't today. Undefined when the hours can't be read or don't say. */
export function openNow(hours: string, at: { lat: number; lng: number; cc?: string }, zone: string, now = new Date()): { now: boolean; until?: string; day?: string } | undefined {
  if (!hours) return undefined;
  const oh = parse({ hours, lat: at.lat, lng: at.lng, cc: at.cc || "" } as HoursCheck);
  if (!oh) return undefined;
  try {
    const t = wallClock(now, zone);
    if (oh.getUnknown(t)) return undefined;
    const open = oh.getState(t), next = oh.getNextChange(t, new Date(t.getTime() + 7 * 864e5));
    if (!next) return { now: open };
    const sameDay = next.toDateString() === t.toDateString() || (next.getTime() - t.getTime() < 12 * 36e5 && open);
    return { now: open, until: hhmm(next), ...(sameDay ? {} : { day: next.toLocaleDateString("en", { weekday: "short" }) }) };
  } catch { return undefined; }
}

const MONTHS = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|easter|PH|SH|week|\d{4})\b/i;

/** A place's hours on each of the next seven days there, today first ("09:30–17:00", "Closed", "Open 24 hours"), and
 *  where it has rules for particular times of the year, all its rules as written ("Mo-Su 08:30-20:00", "Oct-Apr
 *  09:30-17:00", "Dec 24 09:30-14:00"). */
export function weekHours(hours: string, at: { lat: number; lng: number; cc?: string }, zone: string, now = new Date()): { week: { day: string; hours: string }[]; rules: string[] } | undefined {
  if (!hours) return undefined;
  const oh = parse({ hours, lat: at.lat, lng: at.lng, cc: at.cc || "" } as HoursCheck);
  if (!oh) return undefined;
  try {
    const t = wallClock(now, zone), week: { day: string; hours: string }[] = [];
    for (let i = 0; i < 7; i++) {
      const start = new Date(t.getFullYear(), t.getMonth(), t.getDate() + i), end = new Date(t.getFullYear(), t.getMonth(), t.getDate() + i + 1);
      const open = oh.getOpenIntervals(start, end).filter(([, , unknown]) => !unknown);
      const all = open.length === 1 && open[0][0].getTime() <= start.getTime() && open[0][1].getTime() >= end.getTime();
      week.push({
        day: start.toLocaleDateString("en", { weekday: "long" }),
        hours: all ? "Open 24 hours" : open.length ? open.map(([a, b]) => `${hhmm(a)}–${b.getTime() >= end.getTime() ? "24:00" : hhmm(b)}`).join(", ") : "Closed",
      });
    }
    // (With rules for parts of the year, all of them are given: the plain one is then "the rest of the year".)
    const parts = hours.split(";").map((r) => r.trim()).filter(Boolean);
    const rules = (parts.some((r) => MONTHS.test(r)) ? parts : [])
      .map((r) => r.replace(/\bPH\b/g, "Public holidays").replace(/\bSH\b/g, "School holidays").replace(/\boff\b/g, "closed").replace(/\beaster\b/g, "Easter").replace(/(\d{2}:\d{2})-(\d{2}:\d{2})/g, "$1–$2")).slice(0, 8);
    return { week, rules };
  } catch { return undefined; }
}
