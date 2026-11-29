// Your taste (experimental, Settings → Plan style): a thumbs up or down on a stop of the itinerary or a place on the
// map, or "it was alright" between the two (fine, but not somewhere to seek out again), with why if you like, kept in one file on this computer only (taste.json in the data folder: never in a trip's
// save, the phone file, a shared trip or anything synced). The model turns the ratings into a few plain lines about
// what you tend to like ("the profile", yours to read and correct), and the planner gets those lines as a preference.
// Only models that run on this computer ever see either: a profile of someone's taste is exactly what advertisers
// want, so the ratings and the profile are never put into a request to a model of someone else's (Claude, Gemini, an
// API key's), neither to write the profile nor to plan. Unless they switch that on themselves, past a warning that
// says what it means.
import { plainWord } from "./place-kinds";

export interface Rating {
  name: string;
  like: boolean;
  /** Neither: it was alright, but not somewhere they'd go out of their way for again (`like` is false then). */
  ok?: true;
  /** Why, from the words below (or none). */
  why?: string[];
  /** What it is: the stop's kind ("meal", "sight") or the map's ("museum", "restaurant"), and its type in words. */
  kind?: string;
  what?: string;
  city?: string;
  cc?: string;
  lat?: number;
  lng?: number;
  /** How many travelled (a trip alone and one with six rate places differently). */
  group?: number;
  /** The day it was rated (YYYY-MM-DD). */
  at: string;
}

export interface Taste {
  ratings: Rating[];
  /** What they tend to like, in a few lines: written by the model from the ratings, corrected by hand. */
  profile: string;
  /** When the profile was last written from the ratings, and how many there were then. */
  profileAt?: string;
  profileFrom?: number;
}

export const NO_TASTE: Taste = { ratings: [], profile: "" };

/** A model that runs on this computer (as the Model menu names them): the only kind the ratings and profile go to. */
export const isLocalModel = (id: unknown) => String(id || "").startsWith("local|");

/** Why a place was liked or not, to tick. The last of the dislikes takes the place out of the profile altogether. */
export const LIKED_WHY = ["The place itself", "The food", "The atmosphere", "The view", "Quiet", "Good value", "Learned something"];
export const BAD_LUCK = "Bad luck that day";
/** It was this place, not places of its kind (a castle that disappointed, from someone who likes castles): the rating
 *  still counts for the place itself (it isn't planned again), but says nothing about the kind. */
export const THIS_ONE = "Just this one, not the kind";
export const DISLIKED_WHY = ["Too crowded", "Too expensive", "Too touristy", "Not my thing", "Boring", "Bad food", "Too far or too long", THIS_ONE, BAD_LUCK];
export const OK_WHY = ["Nothing special", "Good once, not twice", "Fine for a short stop", "Overrated", "Too crowded", "Too expensive", THIS_ONE, BAD_LUCK];

/** What a place was rated: liked, alright, or not liked. */
export type Mark = "up" | "ok" | "down";
export const markOf = (r: Pick<Rating, "like" | "ok">): Mark => (r.ok ? "ok" : r.like ? "up" : "down");
/** The reasons to tick for a mark. */
export const whyFor = (m: Mark) => (m === "up" ? LIKED_WHY : m === "ok" ? OK_WHY : DISLIKED_WHY);

const km = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
  const r = Math.PI / 180, x = (b.lng - a.lng) * r * Math.cos(((a.lat + b.lat) / 2) * r), y = (b.lat - a.lat) * r;
  return Math.sqrt(x * x + y * y) * 6371;
};
const has = (p: { lat?: number; lng?: number }): p is { lat: number; lng: number } => Number.isFinite(p.lat) && Number.isFinite(p.lng);

/** The same place as a rated one: the same name, and not somewhere else (2 km, where both say where they are). */
export const sameRated = (r: Rating, name: string, at: { lat?: number; lng?: number } = {}) =>
  plainWord(r.name) === plainWord(name) && (!has(r) || !has(at) || km(r, at) < 2);

export const ratingOf = (t: Taste, name: string, at: { lat?: number; lng?: number } = {}) => t.ratings.find((r) => sameRated(r, name, at));

const text = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/** A rating as it came in, checked (`like`: true, false, or "ok" for alright; a kept one has `ok: true`); null when it
 *  names no place or says none of the three. */
export function cleanRating(raw: any, today = new Date().toISOString().slice(0, 10)): Rating | null {
  const name = text(raw?.name, 120);
  const ok = raw?.like === "ok" || (raw?.ok === true && raw?.like === false);
  if (!name || (!ok && typeof raw?.like !== "boolean")) return null;
  const like = !ok && raw.like === true, words = whyFor(ok ? "ok" : like ? "up" : "down");
  const why = (Array.isArray(raw.why) ? raw.why : []).filter((w: unknown) => words.includes(w as string));
  const lat = Number(raw.lat), lng = Number(raw.lng), group = Math.round(Number(raw.group));
  return {
    name, like, ...(ok ? { ok: true as const } : {}),
    ...(why.length ? { why } : {}),
    ...(text(raw.kind, 40) ? { kind: text(raw.kind, 40) } : {}),
    ...(text(raw.what, 80) ? { what: text(raw.what, 80) } : {}),
    ...(text(raw.city, 80) ? { city: text(raw.city, 80) } : {}),
    ...(/^[a-z]{2}$/i.test(String(raw.cc || "")) ? { cc: String(raw.cc).toLowerCase() } : {}),
    ...(Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat || lng) ? { lat: +lat.toFixed(5), lng: +lng.toFixed(5) } : {}),
    ...(group >= 1 && group <= 99 ? { group } : {}),
    at: /^\d{4}-\d{2}-\d{2}$/.test(String(raw.at || "")) ? String(raw.at) : today,
  };
}

/** The file's contents, checked (anything else in it is dropped). */
export function cleanTaste(raw: any): Taste {
  const ratings: Rating[] = [];
  for (const r of Array.isArray(raw?.ratings) ? raw.ratings.slice(0, 5000) : []) { const c = cleanRating(r, "2000-01-01"); if (c && !ratings.some((o) => sameRated(o, c.name, c))) ratings.push(c); }
  const from = Math.round(Number(raw?.profileFrom));
  return {
    ratings, profile: String(raw?.profile ?? "").replace(/\r/g, "").trim().slice(0, 4000),
    ...(typeof raw?.profileAt === "string" && /^\d{4}-\d{2}-\d{2}/.test(raw.profileAt) ? { profileAt: raw.profileAt.slice(0, 10) } : {}),
    ...(from > 0 ? { profileFrom: from } : {}),
  };
}

/** The ratings with one added, changed (the same place rated again) or taken away (like: null). */
export function rated(t: Taste, raw: any): Taste {
  const name = text(raw?.name, 120), at = { lat: Number(raw?.lat), lng: Number(raw?.lng) };
  const rest = t.ratings.filter((r) => !sameRated(r, name, at)), next = cleanRating(raw);
  return { ...t, ratings: next ? [...rest, next] : rest };
}

/** A rating as a line for the model: "+ Tea house by the pond (cafe, Porto, PT): The atmosphere, Quiet; 2 travelling"
 *  ("~" for one that was alright, "-" for one they didn't like). */
export const ratingLine = (r: Rating) => {
  const about = [r.what || r.kind, r.city, r.cc?.toUpperCase()].filter(Boolean).join(", ");
  return `${r.ok ? "~" : r.like ? "+" : "-"} ${r.name}${about ? ` (${about})` : ""}${r.why?.length ? `: ${r.why.join(", ")}` : ""}${r.group ? `; ${r.group} travelling` : ""}`;
};

/** The request that turns the ratings into the profile. */
export function profilePrompt(t: Taste) {
  const counted = t.ratings.filter((r) => !r.why?.includes(BAD_LUCK));
  return `Below are places a traveler rated after visiting them: "+" liked, "~" it was alright (fine to have seen, but they wouldn't go out of their way for it again), "-" didn't like, each with what it is, where, why (when they said) and how many people travelled. Write what this says about their taste, for a trip planner to use when choosing places for their next trips anywhere in the world.

Rules:
- Plain text, 5 to 12 short lines, each starting with "- ". No heading, no introduction, nothing after the lines.
- Say kinds of places, food, atmosphere, pace, crowds and prices, not the rated places themselves: no place names, no towns, no countries (the next trip is somewhere else).
- Only what the ratings bear out. One rating is a hint, not a taste: write "maybe" for what only one or two ratings suggest, or leave it out. Don't guess at reasons they didn't give.
- Likes and dislikes both: what to look for, and what to leave out or keep short.
- "~" is neither: such places are fine to fill a gap or when they're on the way, not worth a detour or a day built around them. Name a kind of place as only alright when at least two "~" ratings are of that kind and no "+" is; one "~" (or one "-") is about that one place, not about castles, museums or boats in general.
- A rating that says "${THIS_ONE}" is about that place alone: draw nothing from it about its kind.
- Where it depends on who travelled (alone, as two, in a group), say so.
- Where two ratings contradict each other, say what they have in common instead of picking one.
${t.profile ? `- They may have corrected the profile below by hand: keep what it says unless the ratings clearly say otherwise.

The profile so far:
${t.profile}
` : ""}
The ratings (${counted.length}):
${counted.map(ratingLine).join("\n")}`;
}

/** The model's answer as the profile: its list's lines only, each as "- …". Models write lists their own way: other
 *  bullets, numbers, bold, a block of thinking first, a code fence around it, or the lines as JSON (a list of texts,
 *  or one inside an object): all read. An answer without a list (only sentences) isn't one. */
export function profileFromReply(reply: string) {
  let text = String(reply || "").replace(/<think(ing)?>[\s\S]*?<\/think(ing)?>/gi, "").replace(/^[\s\S]*<\/think(ing)?>/i, "").replace(/```[a-z]*\n?/gi, "").trim();
  // As JSON: the texts of its list (or of the first list in it), or a text with the lines in it.
  if (/^[[{]/.test(text)) {
    try {
      const data = JSON.parse(text), found = Array.isArray(data) ? data : Object.values(data as object).find((v) => Array.isArray(v) || typeof v === "string");
      if (Array.isArray(found)) text = found.filter((v) => typeof v === "string").map((v) => `- ${v.trim().replace(/^[-*•–—]\s+/, "")}`).join("\n");
      else if (typeof found === "string") text = found;
    } catch { /* not JSON after all: read as written */ }
  }
  const lines = text.split(/\r?\n/).map((l) => l.trim().replace(/^(?:[*•–—+]|\d{1,2}[.)])\s+/, "- ").replace(/\*\*/g, "")).filter((l) => /^- \S/.test(l)).map((l) => l.slice(0, 300));
  return lines.slice(0, 14).join("\n");
}

/** The planner's section: the profile as a preference, and the rated places in reach of this trip's stays (the ones
 *  they didn't like aren't planned again). "" when there's nothing to say. */
export function tasteSection(t: Taste, trip: { stays?: { city?: string; cc?: string; lat?: number; lng?: number }[] }) {
  const stays = trip.stays || [];
  const towns = stays.map((s) => plainWord(String(s.city || "").split(",")[0])).filter(Boolean);
  const here = (r: Rating) => stays.some((s) => has(r) && has(s) && km(r, s) < 80) || (!!r.city && towns.includes(plainWord(r.city.split(",")[0])));
  const near = t.ratings.filter(here), counts = (r: Rating) => !r.why?.includes(BAD_LUCK);
  const bad = near.filter((r) => markOf(r) === "down" && counts(r)).slice(-40), good = near.filter((r) => markOf(r) === "up").slice(-40), fine = near.filter((r) => markOf(r) === "ok" && counts(r)).slice(-40);
  if (!t.profile && !bad.length && !good.length && !fine.length) return "";
  const names = (rs: Rating[]) => rs.map((r) => `${r.name}${r.city ? ` (${r.city})` : ""}`).join("; ");
  return `## What these travelers tend to like (from places they rated on earlier trips: a preference, not a rule)
${t.profile || "(No profile yet: only the rated places below.)"}

How to use it:
- Their requests, must-sees and bookings always come first; this only decides between places that would otherwise be equally good.${t.profile ? `
- Lean the choice of sights, food and the pace of the days towards it where the towns offer that, and keep what they tend not to like short or out.
- Keep about one stop in four outside it: something well regarded there that the profile doesn't cover, so the plan doesn't only repeat what they know.` : ""}
- Don't mention the profile or the ratings in the plan's texts.${bad.length ? `
- They've been to these and didn't like them, so don't plan them: ${names(bad)}.` : ""}${fine.length ? `
- They've been to these and found them alright, but wouldn't seek them out again: don't plan them again unless they ask: ${names(fine)}.` : ""}${good.length ? `
- They've been to these and liked them: plan one again only if they ask for it or it's a must-see, and prefer places like them: ${names(good)}.` : ""}`;
}
