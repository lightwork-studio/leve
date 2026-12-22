import { describe, expect, it } from "vitest";
import type { DatedRecord, ExerciseHistory, ProgressIndex } from "../src/model/progress.ts";
import {
  DEFAULT_SPAN,
  MAX_WEEKS_BACK,
  monthsOfWeeks,
  PROGRESS_SPANS,
  progressSpan,
  recordedLifts,
  spanBodyweight,
  spanBounds,
  spanLifts,
  spanPage,
  weekAfter,
  weeksOfHistory,
} from "../src/model/progress-span.ts";

// Dates are built in local time, so the tests hold in any time zone.
const at = (year: number, month: number, day: number, hour = 0) =>
  new Date(year, month - 1, day, hour).getTime();
const MONDAY = 1;
/** Tuesday 22 December 2026; with Monday weeks, this week began on the 21st. */
const NOW = at(2026, 12, 22, 12);

describe("the span Progress shows", () => {
  it("reads a saved choice, and four weeks for one it doesn't know", () => {
    expect(PROGRESS_SPANS.map((span) => [span.label, span.weeks])).toEqual([
      ["Week", 1],
      ["4 weeks", 4],
      ["3 months", 13],
      ["Year", 52],
    ]);
    expect(progressSpan("year").weeks).toBe(52);
    expect(progressSpan(undefined).value).toBe(DEFAULT_SPAN);
    expect(progressSpan("30d").weeks).toBe(4);
  });

  it("covers whole weeks ending with this one, to the end of today, or whole spans before it", () => {
    expect(spanBounds(4, 0, NOW, MONDAY)).toEqual({
      weeks: 4,
      page: 0,
      start: at(2026, 11, 30),
      last: at(2026, 12, 21),
      end: at(2026, 12, 23),
    });
    // The span before ends where this one starts, so nothing is counted twice or left out.
    expect(spanBounds(4, 1, NOW, MONDAY)).toEqual({
      weeks: 4,
      page: 1,
      start: at(2026, 11, 2),
      last: at(2026, 11, 23),
      end: at(2026, 11, 30),
    });
    expect(spanBounds(52, 0, NOW, MONDAY).start).toBe(at(2025, 12, 29));
    expect(spanBounds(1, 0, NOW, 0).start).toBe(at(2026, 12, 20));
  });

  it("starts weeks at local midnight across a change of clocks", () => {
    const previous = process.env.TZ;
    process.env.TZ = "Europe/Berlin";
    try {
      // Summer time ended on Sunday 25 October 2026.
      const start = new Date(2026, 9, 19).getTime();
      expect(weekAfter(start, 1)).toBe(new Date(2026, 9, 26).getTime());
      expect(weekAfter(start, 1) - start).toBe((7 * 24 + 1) * 3_600_000);
      const now = new Date(2026, 9, 28, 12).getTime();
      expect(weeksOfHistory(new Date(2026, 9, 25, 23, 30).getTime(), now, MONDAY)).toBe(1);
      expect(spanBounds(4, 0, now, MONDAY).start).toBe(new Date(2026, 9, 5).getTime());
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });

  it("pages by whole spans, as far as the one the first workout is in", () => {
    // The week shown on another tab stays inside the span Progress opens on.
    expect([0, 3, 4, 7, 8].map((back) => spanPage(back, 10, 4))).toEqual([0, 0, 1, 1, 2]);
    expect(spanPage(40, 10, 4)).toBe(2);
    expect(spanPage(-1, 10, 4)).toBe(0);
    expect(spanPage(10, 10, 52)).toBe(0);
    expect(weeksOfHistory(undefined, NOW, MONDAY)).toBe(0);
    expect(weeksOfHistory(at(2026, 12, 21), NOW, MONDAY)).toBe(0);
    expect(weeksOfHistory(at(2026, 12, 20, 23), NOW, MONDAY)).toBe(1);
    // A workout dated ahead doesn't page forward, and an ancient one doesn't page forever.
    expect(weeksOfHistory(at(2027, 3, 1), NOW, MONDAY)).toBe(0);
    expect(weeksOfHistory(at(1990, 1, 1), NOW, MONDAY)).toBe(MAX_WEEKS_BACK);
  });

  it("gives each week of a year to the month most of its days are in", () => {
    const { start } = spanBounds(52, 0, NOW, MONDAY);
    const months = monthsOfWeeks(Array.from({ length: 52 }, (_, i) => weekAfter(start, i)));
    expect(months.map(({ month }) => new Date(month).getMonth() + 1)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
    ]);
    // The week of 29 December 2025 has four days in January.
    expect(months[0]?.starts[0]).toBe(at(2025, 12, 29));
    expect(months.flatMap(({ starts }) => starts)).toHaveLength(52);
  });
});

describe("a span's records", () => {
  const record = (exerciseId: string, time: number, metric = "heaviest") =>
    ({ exerciseId, time, metric, value: 1 }) as unknown as DatedRecord;

  it("groups them by lift, most recent first, without those on either side", () => {
    const bounds = spanBounds(4, 1, NOW, MONDAY);
    const lifts = recordedLifts(
      [
        record("bench", at(2026, 11, 3, 18)),
        record("squat", at(2026, 11, 29, 23), "oneRepMax"),
        record("bench", at(2026, 11, 20, 18), "oneRepMax"),
        record("bench", at(2026, 11, 30, 7)), // the span after
        record("row", at(2026, 11, 1, 23)), // the span before
      ],
      bounds,
    );
    expect(lifts.map((lift) => [lift.exerciseId, lift.records.map((r) => r.metric)])).toEqual([
      ["squat", ["oneRepMax"]],
      ["bench", ["oneRepMax", "heaviest"]],
    ]);
  });
});

describe("a span's most trained lifts", () => {
  /** A lift's sessions by day, newest first, each with its estimated 1RM. */
  const lift = (exerciseId: string, ...sessions: [number, number | null][]) =>
    ({
      exerciseId,
      name: exerciseId,
      type: "weight_reps",
      usesBodyweight: false,
      sessions: sessions
        .toSorted((a, b) => b[0] - a[0])
        .map(([time, oneRepMaxKg]) => ({ time, best: { oneRepMaxKg } })),
    }) as unknown as ExerciseHistory;
  const index = (...exercises: ExerciseHistory[]) => ({ exercises }) as unknown as ProgressIndex;
  const squat = lift(
    "squat",
    ...[1, 2, 3, 4, 5].map((month): [number, number] => [at(2026, month, 5), 90 + month]),
    [at(2026, 12, 21, 9), 100],
  );
  const bench = lift(
    "bench",
    [at(2026, 11, 10), 70],
    [at(2026, 12, 2), 74],
    [at(2026, 12, 9), 72],
    [at(2026, 12, 21, 18), 80],
  );

  it("ranks by the span's own sessions and measures from its first to its last", () => {
    const lifts = spanLifts(index(squat, bench), spanBounds(4, 0, NOW, MONDAY), 5);
    expect(lifts.map((l) => [l.history.exerciseId, l.sessions, l.values, l.change])).toEqual([
      ["bench", 3, [74, 72, 80], 6],
      // Once in the span: against the last time before it, in May.
      ["squat", 1, [100], 5],
    ]);
    // A lone session's change says it is since last time, not over the span.
    expect(lifts.map((l) => l.sinceLast)).toEqual([false, true]);
    expect(spanLifts(index(squat, bench), spanBounds(4, 0, NOW, MONDAY), 1)).toHaveLength(1);
    // Over the year the squat has more sessions, and an earlier span leaves out what came later.
    expect(
      spanLifts(index(squat, bench), spanBounds(52, 0, NOW, MONDAY), 5).map(
        (l) => l.history.exerciseId,
      ),
    ).toEqual(["squat", "bench"]);
    expect(
      spanLifts(index(squat, bench), spanBounds(4, 1, NOW, MONDAY), 5).map((l) => [
        l.latest,
        l.change,
      ]),
    ).toEqual([[70, null]]);
  });

  it("compares a week with the session before, whichever week that was in", () => {
    const [first, second] = spanLifts(index(squat, bench), spanBounds(1, 0, NOW, MONDAY), 5);
    // Both once this week; the squat has more sessions overall.
    expect([first?.history.exerciseId, first?.change]).toEqual(["squat", 5]);
    expect([second?.history.exerciseId, second?.change]).toEqual(["bench", 8]);
    // Twice in the week: the latest against the one before it.
    const twice = lift(
      "row",
      [at(2026, 12, 21), 50],
      [at(2026, 12, 22, 8), 53],
      [at(2026, 12, 1), 40],
    );
    expect(spanLifts(index(twice), spanBounds(1, 0, NOW, MONDAY), 5)[0]?.change).toBe(3);
  });

  it("measures a lift by what its sessions in the span have, such as reps without a weight", () => {
    const dips = {
      ...lift("dip", [at(2026, 12, 21), null]),
      type: "weighted_bodyweight",
      sessions: [{ time: at(2026, 12, 21), best: { heaviestKg: null, mostReps: 12 } }],
    } as unknown as ExerciseHistory;
    const [found] = spanLifts(index(dips), spanBounds(4, 0, NOW, MONDAY), 5);
    expect(found).toMatchObject({ metric: "mostReps", latest: 12, change: null });
    // One weighted session among bodyweight ones doesn't stand for the span.
    const mixed = {
      ...dips,
      sessions: [
        { time: at(2026, 12, 21), best: { heaviestKg: null, mostReps: 14 } },
        { time: at(2026, 12, 14), best: { heaviestKg: null, mostReps: 12 } },
        { time: at(2026, 12, 7), best: { heaviestKg: 10, mostReps: 8 } },
        { time: at(2026, 10, 7), best: { heaviestKg: 5, mostReps: 8 } },
      ],
    } as unknown as ExerciseHistory;
    expect(spanLifts(index(mixed), spanBounds(4, 0, NOW, MONDAY), 5)[0]).toMatchObject({
      metric: "mostReps",
      values: [8, 12, 14],
      change: 6,
      sinceLast: false,
    });
  });

  it("skips a lift without a measure in the span, and sessions without one", () => {
    const unmeasured = lift("plank", [at(2026, 12, 21), null]);
    const partly = lift("row", [at(2026, 12, 8), 50], [at(2026, 12, 15), null]);
    const lifts = spanLifts(index(unmeasured, partly), spanBounds(4, 0, NOW, MONDAY), 5);
    expect(lifts.map((l) => [l.history.exerciseId, l.sessions, l.values, l.change])).toEqual([
      ["row", 2, [50], null],
    ]);
  });
});

describe("bodyweight over a span", () => {
  const readings = [
    { at: at(2026, 10, 1), kg: 84 },
    { at: at(2026, 11, 5), kg: 83 },
    { at: at(2026, 11, 28), kg: 82.5 },
    { at: at(2026, 12, 20), kg: 82 },
  ];

  it("compares the last reading by its end with the last one before it", () => {
    expect(spanBodyweight(readings, spanBounds(4, 0, NOW, MONDAY))).toEqual({
      latest: readings[3],
      change: -0.5,
    });
    expect(spanBodyweight(readings, spanBounds(4, 1, NOW, MONDAY))).toEqual({
      latest: readings[2],
      // The reading before it is from more than four weeks earlier, so it isn't this span's change.
      change: -0.5,
    });
    // Nothing before the span: against the first reading in it.
    expect(spanBodyweight(readings, spanBounds(52, 0, NOW, MONDAY))?.change).toBe(-2);
  });

  it("has no change without a reading in the span or an earlier one, and nothing before the first", () => {
    const week = spanBounds(1, 0, NOW, MONDAY);
    expect(spanBodyweight(readings, week)).toEqual({ latest: readings[3], change: null });
    const today = { at: NOW, kg: 81 };
    expect(spanBodyweight([...readings, today], week)?.change).toBe(-1);
    expect(spanBodyweight([...readings.slice(0, 3), today], week)).toEqual({
      latest: today,
      change: null,
    });
    expect(spanBodyweight(readings.slice(3), spanBounds(4, 0, NOW, MONDAY))?.change).toBeNull();
    expect(spanBodyweight(readings, spanBounds(4, 4, NOW, MONDAY))).toBeNull();
    expect(spanBodyweight([], week)).toBeNull();
  });
});
