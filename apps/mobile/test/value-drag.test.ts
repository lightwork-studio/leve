import { describe, expect, it } from "vitest";
import {
  beginValueDrag,
  DRAG_SLOP,
  DRAG_STEP,
  isValueDrag,
  moveValueDrag,
  refusedValueDrag,
  type ValueDrag,
} from "../src/ui/live/value-drag.ts";

/** Moves the finger through `dxs` in turn: the steps each move takes, and the ruler after it. */
function follow(drag: ValueDrag, dxs: number[]) {
  const moves: { steps: number; shown: number }[] = [];
  let at = drag;
  for (const dx of dxs) {
    const next = moveValueDrag(at, dx);
    at = next.drag;
    moves.push({ steps: next.steps, shown: Math.round(next.shown * 100) / 100 });
  }
  return moves;
}

describe("dragging a value in the dock", () => {
  it("starts only on a clear sideways move, so taps and vertical drags stay theirs", () => {
    expect(DRAG_SLOP).toBe(8);
    // A tap's tremble types the value as before.
    expect(isValueDrag(6, 0)).toBe(false);
    expect(isValueDrag(-9, 2)).toBe(true);
    expect(isValueDrag(9, -2)).toBe(true);
    // Pulling the sheet down, or scrolling, is mostly vertical and isn't taken.
    expect(isValueDrag(9, 12)).toBe(false);
    expect(isValueDrag(-9, -9)).toBe(false);
    expect(isValueDrag(0, 40)).toBe(false);
  });

  it("steps up as the finger carries the ruler left, and back down across the same steps", () => {
    expect(DRAG_STEP).toBe(10);
    // 60 kg in 2.5 kg steps, taken over 9 pt into the touch.
    const drag = beginValueDrag(24, -9);
    expect(follow(drag, [-13, -16, -34, -21, -9])).toEqual([
      // Under a step and a bit: the ruler moves, the value doesn't yet.
      { steps: 0, shown: 24.4 },
      { steps: 1, shown: 24.7 },
      // A fast move crosses two at once; each is taken on its own by the caller.
      { steps: 2, shown: 26.5 },
      // Back to the right steps back down.
      { steps: -2, shown: 25.2 },
      { steps: -1, shown: 24 },
    ]);
  });

  it("doesn't step back and forth on a finger held at a step's edge", () => {
    const drag = beginValueDrag(8, 0);
    expect(follow(drag, [-7, -4.5, -7, -4.5, -6]).map((move) => move.steps)).toEqual([
      1, 0, 0, 0, 0,
    ]);
  });

  it("stops at zero, and steps up again as soon as the finger turns back", () => {
    // 2 reps, dragged far to the right.
    const drag = beginValueDrag(2, 0);
    expect(follow(drag, [35, 60, 53])).toEqual([
      { steps: -2, shown: 0 },
      { steps: 0, shown: 0 },
      { steps: 1, shown: 0.7 },
    ]);
  });

  it("reaches zero from a typed value between steps, as − does", () => {
    // 1 kg typed, with 2.5 kg steps: one step down is zero.
    const drag = beginValueDrag(0.4, 0);
    expect(follow(drag, [3, 4, 30])).toEqual([
      { steps: 0, shown: 0.1 },
      { steps: -1, shown: 0 },
      { steps: 0, shown: 0 },
    ]);
  });

  it("holds still at zero after reaching it from a value between steps", () => {
    // 1 kg typed, with 2.5 kg steps, then a finger trembling at zero: no flicker to 2.5 kg.
    const drag = beginValueDrag(0.4, 0);
    expect(follow(drag, [4, 3.4, 4, 3.4]).map((move) => move.steps)).toEqual([-1, 0, 0, 0]);
    // Turning back steps up from zero, as + does.
    expect(follow(drag, [4, -3])).toEqual([
      { steps: -1, shown: 0 },
      { steps: 1, shown: 0.7 },
    ]);
  });

  it("carries on from where the value stopped when a step is refused", () => {
    // 60 kg; a move of three steps whose first step the screen refused.
    const before = beginValueDrag(24, -9);
    const after = refusedValueDrag(before, 0, -34);
    expect(moveValueDrag(after, -34)).toMatchObject({ steps: 0, shown: 24 });
    expect(moveValueDrag(after, -44)).toMatchObject({ steps: 1, shown: 25 });
    // Refused after one step was taken: the ruler stays one step on.
    expect(refusedValueDrag(before, 1, -34).start).toBe(25);
  });
});
