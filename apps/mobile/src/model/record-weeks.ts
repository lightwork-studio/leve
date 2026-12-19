import type { DatedRecord } from "./progress.ts";
import { calendarDaysBetween } from "./time.ts";
import { startOfWeek } from "./train.ts";

/** How many calendar weeks Progress charts records over, ending with the week under way. */
export const RECORD_WEEKS = 12;

/** One calendar week's records. */
export interface RecordWeek {
  /** The week's local start. */
  start: number;
  /** Its records, newest workout first. */
  records: DatedRecord[];
  /** The exercises that set them, most recent first, each once. */
  exerciseIds: string[];
}

/** Whole weeks from the week starting at `from` to the one starting at `to` (DST-safe). */
const weeksBetween = (from: number, to: number) => Math.round(calendarDaysBetween(from, to) / 7);

/** The local start of the week `weeks` before the one starting at `start`. */
function weekBefore(start: number, weeks: number): number {
  const date = new Date(start);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - weeks * 7).getTime();
}

/**
 * Records sorted into the last `count` calendar weeks (weeks start on `firstWeekday`), oldest
 * first, ending with the week under way. Weeks without a record are there, empty.
 */
export function recordWeeks(
  records: readonly DatedRecord[],
  today: number,
  firstWeekday: number,
  count = RECORD_WEEKS,
): RecordWeek[] {
  const current = startOfWeek(today, firstWeekday);
  const weeks: RecordWeek[] = Array.from({ length: count }, (_, i) => ({
    start: weekBefore(current, count - 1 - i),
    records: [],
    exerciseIds: [],
  }));
  const sorted = [...records].sort((a, b) => b.time - a.time);
  for (const record of sorted) {
    const ago = weeksBetween(startOfWeek(record.time, firstWeekday), current);
    const week = weeks[count - 1 - ago];
    if (ago < 0 || !week) continue;
    week.records.push(record);
    if (!week.exerciseIds.includes(record.exerciseId)) week.exerciseIds.push(record.exerciseId);
  }
  return weeks;
}

/** How a week's record count compares with the weeks before it. */
export type RecordPeak =
  /** More than in any earlier week. */
  | { kind: "most" }
  /** The most since the week starting at `since`, which had at least as many. */
  | { kind: "since"; since: number };

/**
 * How the week starting at `start` compares with every earlier week: the most records in any week
 * yet, or the most since an earlier week at least two weeks back. Null when the week has no records,
 * there is no earlier record to compare with, or a week just before it had as many.
 */
export function recordPeak(
  records: readonly DatedRecord[],
  start: number,
  firstWeekday: number,
): RecordPeak | null {
  const counts = new Map<number, number>();
  for (const record of records) {
    const week = startOfWeek(record.time, firstWeekday);
    counts.set(week, (counts.get(week) ?? 0) + 1);
  }
  const count = counts.get(start) ?? 0;
  if (count === 0) return null;
  let earlier = false;
  let since: number | null = null;
  for (const [week, n] of counts) {
    if (week >= start) continue;
    earlier = true;
    if (n >= count && (since === null || week > since)) since = week;
  }
  if (!earlier) return null;
  if (since === null) return { kind: "most" };
  return weeksBetween(since, start) >= 2 ? { kind: "since", since } : null;
}
