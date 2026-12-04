import { MAX_REPS_ADJUST } from "../../model/log-values.ts";

// The Log button's rep dial: hold it, then slide sideways to log a few reps fewer or more than
// the target. These are its rules, kept apart from the gesture so they can be checked directly.

/** How long Log is held before the dial opens, in ms. */
export const DIAL_HOLD = 250;
/** Sideways travel per rep, in pt. */
export const DIAL_STEP = 24;
/** How far up (negative pt) a slide goes off the button and cancels. */
export const DIAL_CANCEL = -40;
/** How many values the strip shows either side of the pick. */
export const DIAL_REACH = 2;

/**
 * The reps change for a slide of `dx` pt from where the finger went down: one per full
 * `DIAL_STEP` (left fewer, right more), so the first step leaves room around the target. Never
 * further than `MAX_REPS_ADJUST` either way, nor below one rep.
 */
export function dialDelta(dx: number, reps: number): number {
  const steps = Math.trunc(dx / DIAL_STEP);
  const low = Math.min(0, Math.max(-MAX_REPS_ADJUST, 1 - reps));
  // `|| 0` turns -0 into 0.
  return Math.min(MAX_REPS_ADJUST, Math.max(low, steps)) || 0;
}

/** Whether a slide `dy` pt from where the finger went down has left the button upwards. */
export function dialCancelled(dy: number): boolean {
  return dy < DIAL_CANCEL;
}

/**
 * The values the strip shows, the pick in the middle: null where a value can't be picked (below
 * one rep or past the furthest nudge), so the strip keeps its shape at either end.
 */
export function dialStrip(
  reps: number,
  delta: number,
): { value: number | null; picked: boolean }[] {
  const strip = [];
  for (let offset = -DIAL_REACH; offset <= DIAL_REACH; offset++) {
    const value = reps + delta + offset;
    const reachable = value >= 1 && Math.abs(value - reps) <= MAX_REPS_ADJUST;
    strip.push({ value: reachable ? value : null, picked: offset === 0 });
  }
  return strip;
}

/** VoiceOver's actions for the dial: log two fewer to two more reps than the target. */
export function dialActions(reps: number): { name: string; label: string; delta: number }[] {
  return [-2, -1, 1, 2]
    .filter((delta) => reps + delta >= 1)
    .map((delta) => ({
      name: `reps${delta > 0 ? "+" : ""}${delta}`,
      label: `Log ${reps + delta} ${reps + delta === 1 ? "rep" : "reps"}`,
      delta,
    }));
}
