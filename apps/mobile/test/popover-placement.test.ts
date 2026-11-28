import { describe, expect, it } from "vitest";
import { dayPopoverPlacement } from "../src/ui/popover-placement.ts";

// A History calendar date's popover: a heading over rows about 58 pt tall, 9 pt under its date.
const height = (workouts: number) => 40 + workouts * 58;
const gap = 9;
// An iPhone SE (667 pt) with a workout running: the week bar (status bar included) over the top
// 128 pt, the tabs and the mini player over the bottom 148.
const se = { top: 128, bottom: 667 - 148 };
// An iPhone Pro Max (932 pt): a taller week bar under the Dynamic Island, the tabs alone below.
const proMax = { top: 163, bottom: 932 - 96 };
// Calendar cells are 44 pt tall.
const cell = (top: number) => ({ top, bottom: top + 44 });

describe("dayPopoverPlacement", () => {
  it("opens under the date when it fits, on a Pro Max even from the last week", () => {
    expect(
      dayPopoverPlacement({
        anchor: cell(600),
        height: height(2),
        gap,
        visible: proMax,
        scrollRoom: 900,
      }),
    ).toEqual({ scrollBy: 0, up: false, maxHeight: null });
  });

  it("scrolls the list up just enough on an SE when the last week's popover would run under the tabs", () => {
    // 474 + 9 + 98 = 581, 70 pt past the 511 it can reach (519 less an 8 pt margin).
    expect(
      dayPopoverPlacement({
        anchor: cell(430),
        height: height(1),
        gap,
        visible: se,
        scrollRoom: 600,
      }),
    ).toEqual({ scrollBy: 70, up: false, maxHeight: null });
  });

  it("opens above the date when a short history can't scroll far enough", () => {
    expect(
      dayPopoverPlacement({
        anchor: cell(430),
        height: height(2),
        gap,
        visible: se,
        scrollRoom: 30,
      }),
    ).toEqual({ scrollBy: 0, up: true, maxHeight: null });
  });

  it("never scrolls the date itself under the week bar", () => {
    // Five workouts (330 pt) from a date 200 pt down: scrolling 64 pt brings the date to the bar's
    // edge, which isn't enough, and neither side holds it all; below (after that scroll) is roomier.
    expect(
      dayPopoverPlacement({
        anchor: cell(200),
        height: height(5),
        gap,
        visible: se,
        scrollRoom: 2000,
      }),
    ).toEqual({ scrollBy: 64, up: false, maxHeight: 511 - (244 - 64) - gap });
  });

  it("caps a day of many workouts on the roomier side, its rows scrolling inside it", () => {
    // Six workouts (388 pt) from the last week with nothing left to scroll: 28 pt below,
    // 285 above.
    expect(
      dayPopoverPlacement({
        anchor: cell(430),
        height: height(6),
        gap,
        visible: se,
        scrollRoom: 0,
      }),
    ).toEqual({ scrollBy: 0, up: true, maxHeight: 430 - gap - 136 });
    // On a Pro Max from the middle of the calendar it fits under the date.
    expect(
      dayPopoverPlacement({
        anchor: cell(380),
        height: height(6),
        gap,
        visible: proMax,
        scrollRoom: 0,
      }),
    ).toEqual({ scrollBy: 0, up: false, maxHeight: null });
  });

  it("never shrinks a popover below its heading and a row, however little room is left", () => {
    // A landscape-short screen: 5 pt over the date and 89 under it, both less than 100.
    const short = { top: 128, bottom: 300 };
    expect(
      dayPopoverPlacement({
        anchor: cell(150),
        height: height(4),
        gap,
        visible: short,
        scrollRoom: 0,
        minHeight: 100,
      }),
    ).toEqual({ scrollBy: 0, up: false, maxHeight: 100 });
  });
});
