// What a booking is: a place (a ticket, a table, a workshop: one spot) or a ride (a train, a flight, a ferry: where it
// leaves and where it arrives). Shared by the page's form, the planning prompt and the step that puts bookings on
// their day (server/ai/output.ts).
import type { Booking } from "./types";

const RIDE_WORDS = /\b(train|shinkansen|bullet train|rail|railway|flight|fly|plane|ferry|boat|bus|coach|zug|bahn|flug|fähre)\b/i;

/** A ride: said so in the form, else told from its name ("Train from Milano Centrale to Como", "Flight to Vienna"). */
export const bookingIsRide = (b: Pick<Booking, "name" | "ride">) => b.ride ?? RIDE_WORDS.test(b.name || "");

/** Where a ride booking says it goes, from its name alone ("… to Como" → "como"; "" when it doesn't say). */
export const rideDestination = (name: string) =>
  /\b(?:to|→|->|nach)\s+([\p{L}][\p{L}' -]{2,40})\s*$/iu.exec(String(name || "").replace(/\s*\([^)]*\)\s*$/, ""))?.[1]?.trim().toLowerCase() || "";

/** A place's short name from what the form keeps ("Milano Centrale, Piazza Duca d'Aosta, …" → "Milano Centrale"). */
export const shortWhere = (where?: string) => String(where || "").split(",")[0].trim();
