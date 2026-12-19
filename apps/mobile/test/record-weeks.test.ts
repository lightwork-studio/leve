import { act, createElement } from "react";
import { create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DatedRecord } from "../src/model/progress.ts";
import { RECORD_WEEKS, recordPeak, recordWeeks } from "../src/model/record-weeks.ts";
import { RecordRhythm, recordWeekLine } from "../src/ui/record-rhythm.tsx";

vi.mock("react-native", () => ({
  useColorScheme: () => "dark",
  View: "View",
  Text: "Text",
  StyleSheet: {
    create: (s: object) => s,
    flatten: (s: object[]) => Object.assign({}, ...s.filter(Boolean)),
  },
}));
vi.mock("expo-router", () => ({ Link: "Link" }));
vi.mock("../src/ui/icons.tsx", () => ({ ChevronIcon: "Chevron" }));
vi.mock("../src/ui/tap.tsx", () => ({ Tap: "Tap" }));
vi.mock("../src/ui/group.tsx", () => ({ Group: "Group" }));
vi.mock("../src/ui/haptics.ts", () => ({ haptic: { select: () => {} } }));

const at = (month: number, day: number, hour = 12, year = 2026) =>
  new Date(year, month, day, hour).getTime();
const day = (month: number, date: number) => new Date(2026, month, date).getTime();

let made = 0;
/** A record an exercise set in a workout on a day. */
const record = (exerciseId: string, time: number, metric = "heaviest"): DatedRecord =>
  ({
    exerciseId,
    metric,
    value: 100,
    before: null,
    setId: null,
    workoutId: `w${made++}`,
    time,
  }) as DatedRecord;

const MONDAY = 1;
const SUNDAY = 0;
// Thursday 17 December 2026: the week under way is 14–20 Dec when weeks start on Monday.
const today = at(11, 17, 18);

describe("recordWeeks", () => {
  it("sorts records into the last twelve calendar weeks, oldest first, ending with this one", () => {
    const records = [
      record("press", at(11, 15)),
      // Before the twelve weeks, and after today: neither is charted.
      record("row", at(8, 27)),
      record("row", at(11, 24)),
      record("bench", at(11, 17, 8), "oneRepMax"),
      record("bench", at(11, 17, 8), "heaviest"),
      record("squat", at(8, 28, 7)),
      // Sunday the 13th closes last week when weeks start on Monday.
      record("curl", at(11, 13, 20)),
    ];
    const weeks = recordWeeks(records, today, MONDAY);
    expect(weeks).toHaveLength(RECORD_WEEKS);
    expect(weeks[0]?.start).toBe(day(8, 28));
    expect(weeks.at(-1)?.start).toBe(day(11, 14));
    expect(weeks.map((week) => week.records.length)).toEqual([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 3]);
    // This week's records newest first, each exercise once in the order of its latest record.
    const current = weeks.at(-1);
    expect(current?.records.map((r) => r.exerciseId)).toEqual(["bench", "bench", "press"]);
    expect(current?.exerciseIds).toEqual(["bench", "press"]);
    expect(weeks[0]?.exerciseIds).toEqual(["squat"]);
  });

  it("starts each week on the chosen weekday", () => {
    const records = [record("curl", at(11, 13, 20)), record("press", at(11, 12))];
    const weeks = recordWeeks(records, today, SUNDAY);
    expect(weeks.at(-1)?.start).toBe(day(11, 13));
    expect(weeks.at(-1)?.exerciseIds).toEqual(["curl"]);
    expect(weeks.at(-2)?.exerciseIds).toEqual(["press"]);
  });

  it("keeps empty weeks when there are no records at all", () => {
    const weeks = recordWeeks([], today, MONDAY);
    expect(weeks).toHaveLength(RECORD_WEEKS);
    expect(weeks.every((week) => week.records.length === 0)).toBe(true);
  });
});

describe("recordPeak", () => {
  // Four records in the week of 5 Oct, two in the week of 2 Nov, one in the week of 9 Nov.
  const history = [
    ...[1, 2, 3, 4].map(() => record("bench", at(9, 6))),
    record("row", at(10, 3)),
    record("row", at(10, 4)),
    record("curl", at(10, 10)),
  ];
  const withThisWeek = (n: number) => [
    ...Array.from({ length: n }, () => record("press", at(11, 16))),
    ...history,
  ];

  it("names the last week with as many records, when it is at least two weeks back", () => {
    expect(recordPeak(withThisWeek(3), day(11, 14), MONDAY)).toEqual({
      kind: "since",
      since: day(9, 5),
    });
    expect(recordPeak(withThisWeek(4), day(11, 14), MONDAY)).toEqual({
      kind: "since",
      since: day(9, 5),
    });
    expect(recordPeak(withThisWeek(2), day(11, 14), MONDAY)).toEqual({
      kind: "since",
      since: day(10, 2),
    });
  });

  it("calls a week with more records than any before it the most yet", () => {
    expect(recordPeak(withThisWeek(5), day(11, 14), MONDAY)).toEqual({ kind: "most" });
  });

  it("says nothing for an empty week, the first week, or one right after a week with as many", () => {
    expect(recordPeak(history, day(11, 14), MONDAY)).toBeNull();
    expect(recordPeak(history, day(9, 5), MONDAY)).toBeNull();
    // The week of 9 Nov had one; the week before it had two.
    expect(recordPeak(history, day(10, 9), MONDAY)).toBeNull();
  });

  it("ignores weeks after the one it compares", () => {
    // The week of 2 Nov had two: the most since 5 Oct, whatever this week brings.
    expect(recordPeak(withThisWeek(9), day(10, 2), MONDAY)).toEqual({
      kind: "since",
      since: day(9, 5),
    });
  });
});

describe("recordWeekLine", () => {
  const records = [
    record("press", at(11, 16)),
    record("press", at(11, 16)),
    record("bench", at(9, 6)),
    record("bench", at(9, 6)),
    record("row", at(10, 3)),
  ];
  const weeks = recordWeeks(records, today, MONDAY);
  const line = (i: number) => {
    const week = weeks.at(i);
    if (!week) throw Error("Missing week");
    return recordWeekLine(week, i === -1, records, MONDAY, today);
  };

  it("names the week and how it compares", () => {
    expect(line(-1)).toBe("this week · most since Oct 5");
    expect(line(-7)).toBe("2–8 Nov · most since Oct 5");
    expect(line(-2)).toBe("none in 7–13 Dec");
    expect(line(-11)).toBe("5–11 Oct");
  });

  it("says when the week under way has no records yet", () => {
    const quiet = recordWeeks(records.slice(2), today, MONDAY).at(-1);
    if (!quiet) throw Error("Missing week");
    expect(recordWeekLine(quiet, true, records.slice(2), MONDAY, today)).toBe("none yet this week");
  });
});

describe("RecordRhythm", () => {
  let screen: ReactTestRenderer | undefined;
  afterEach(async () => {
    await act(() => screen?.unmount());
    screen = undefined;
    vi.unstubAllGlobals();
  });

  const records = [
    record("bench", at(11, 16)),
    record("bench", at(11, 16)),
    record("press", at(11, 15)),
    record("row", at(10, 3)),
  ];
  const NAMES: Record<string, string> = {
    bench: "Bench Press",
    press: "Overhead Press",
    row: "Row",
  };
  const names = (id: string) => NAMES[id] ?? id;
  const texts = (node: ReactTestInstance) =>
    node.findAllByType("Text" as never).map((n) => [n.props.children].flat().join(""));
  const bars = (root: ReactTestInstance) =>
    root.findAllByType("Tap" as never).filter((tap) => tap.props.accessibilityRole === "button");
  const link = (root: ReactTestInstance) => root.findAllByType("Link" as never)[0];

  it("counts this week's records and opens them, and a tapped bar picks its week", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    await act(() => {
      screen = create(createElement(RecordRhythm, { records, names, today, firstWeekday: MONDAY }));
    });
    const root = screen?.root;
    if (!root) throw Error("Missing chart");
    expect(root.findByType("Group" as never).props).toMatchObject({
      label: "Records",
      aside: "Last 12 weeks",
    });
    expect(bars(root)).toHaveLength(RECORD_WEEKS);
    expect(bars(root).at(-1)?.props.accessibilityState).toEqual({ selected: true });
    expect(bars(root).at(-1)?.props.accessibilityLabel).toBe("This week: 3 records");
    expect(bars(root).at(-2)?.props.accessibilityLabel).toBe("7–13 Dec: no records");
    expect(texts(root).slice(0, 2)).toEqual(["3", "this week · most in a week yet"]);
    expect(
      root.findAll((n) => n.props.accessible === true && n.props.accessibilityLabel)[0]?.props
        .accessibilityLabel,
    ).toBe("3 records, this week · most in a week yet");
    expect(link(root)?.props.href).toEqual({
      pathname: "/records",
      params: { week: String(day(11, 14)) },
    });
    expect(link(root)?.props.children.props.accessibilityLabel).toBe(
      "This week's 3 records in 2 lifts: Bench Press, Overhead Press",
    );
    expect(texts(link(root) as ReactTestInstance)).toEqual([
      "Bench Press, Overhead Press",
      "2 lifts · 3 records",
    ]);

    // The week of 2 Nov: its one record, and a link to that week alone.
    const november = bars(root)[5];
    await act(() => november?.props.onPress());
    expect(bars(root)[5]?.props.accessibilityState).toEqual({ selected: true });
    expect(bars(root).at(-1)?.props.accessibilityState).toEqual({ selected: false });
    expect(texts(root).slice(0, 2)).toEqual(["1", "2–8 Nov"]);
    expect(link(root)?.props.href.params).toEqual({ week: String(day(10, 2)) });
    expect(texts(link(root) as ReactTestInstance)).toEqual(["Row", "1 lift · 1 record"]);

    // An empty week has nothing to open.
    await act(() => bars(root)[0]?.props.onPress());
    expect(texts(root).slice(0, 2)).toEqual(["0", "none in 28 Sep – 4 Oct"]);
    expect(root.findAllByType("Link" as never)).toHaveLength(0);

    // A week later the picked week has left the chart, so the new week under way is shown.
    const nextWeek = today + 7 * 24 * 60 * 60 * 1000;
    await act(() =>
      screen?.update(
        createElement(RecordRhythm, { records, names, today: nextWeek, firstWeekday: MONDAY }),
      ),
    );
    expect(bars(root).at(-1)?.props.accessibilityState).toEqual({ selected: true });
    expect(texts(root).slice(0, 2)).toEqual(["0", "none yet this week"]);
  });
});
