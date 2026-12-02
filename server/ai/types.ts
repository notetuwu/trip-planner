import type { Booking, Place, RunResult, StreamEvent, TripRequest } from "../../shared/types";
import type { Holiday } from "../trip/holidays";
import type { NearbyList } from "../trip/nearby";
import type { Prefs } from "../trip/prefs";

/** The trip request plus what the server gathered for it before planning. */
export interface Trip extends TripRequest {
  holidays?: Holiday[];
  /** Per stay (by index): sunrise and sunset there, filled in by the server. */
  daylight?: string[];
  nearby?: NearbyList[];
  /** Their interests, wishes and notes read into diets, allergies, kinds of place asked for (prefs.ts). */
  prefs?: Prefs;
  researchNotes?: string;
  /** A re-plan of some days: the bookings of the same stays that are on other days (context, see scopeTrip). */
  otherBookings?: Booking[];
  /** Ollama: plain JSON instead of the schema as the answer's format (a re-plan's retry after the day collapsed under
   *  the schema; the schema is in the prompt either way). */
  plainJson?: boolean;
  /** Road routes between consecutive stays travelled by road, by the arriving stay's index (null: no road route). */
  drives?: Record<number, { km: number; hours: number } | null>;
  /** Real train connections (between stays, from stops on the way, to day trips) as prompt lines; see trains.ts. */
  trains?: string[];
  /** Set by the checked planner for the usual planner it calls: every stop says where it is ("where"), see prompt.ts. */
  whereAlways?: boolean;
  /** Also from the checked planner: where each hotel is when that's away from the middle of its town, in words. */
  hotelNotes?: string[];
}

/** Progress events go to the browser as they happen (everything but the final "done"/"error"). */
export type OnEvent = (ev: Exclude<StreamEvent, { type: "done" } | { type: "error" }>) => void;

export type Runner = (trip: Trip, places: Place[], onEvent: OnEvent, abort: AbortSignal) => Promise<RunResult>;

/** How the travelers get somewhere, as the prompt phrases it. */
export const MODE_TEXT: Record<string, string> = {
  car: "by car (they drive themselves)", train: "by train", bus: "by bus or coach", flight: "by plane", ferry: "by ferry", bike: "by bike",
};
