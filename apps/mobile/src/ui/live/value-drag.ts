// Dragging a value in the dock's strip sideways, like scrolling the ruler under it. The ruler
// slides left as + steps a value up (its ticks sit at `(n - steps) * tick`), so a finger moving
// left carries the ruler with it and steps the value up, and one moving right steps it down. That
// way the ruler moves the same way under a drag as it does under − and +.

/**
 * How far the finger travels per step: a little more than the ruler's 7 pt ticks, so a resting
 * finger's tremble doesn't step and a short flick still moves a step or two. The ruler follows at
 * a tick per step, so it and the value always agree.
 */
export const DRAG_STEP = 10;
/** How far sideways a touch goes before it is a drag and no longer a tap. */
export const DRAG_SLOP = 8;
/**
 * How far past a step's midpoint the finger must go to change it, so a finger held still at the
 * boundary doesn't step back and forth (with a haptic tick each time).
 */
const HOLD = 0.15;

/**
 * Whether a move is a drag of the value: past the slop sideways, and more sideways than up or
 * down. Anything else stays a tap (which types the value) or a scroll.
 */
export function isValueDrag(dx: number, dy: number): boolean {
  return Math.abs(dx) > DRAG_SLOP && Math.abs(dx) > Math.abs(dy);
}

/** A drag under way. */
export interface ValueDrag {
  /** How many steps from zero the value was when the drag began. */
  start: number;
  /** The finger's travel (dx) that counts as no change; it moves along at zero. */
  origin: number;
  /** The steps taken so far, up less down. */
  taken: number;
}

/** Starts a drag of a value `steps` from zero, with the finger `dx` from where it touched. */
export function beginValueDrag(steps: number, dx: number): ValueDrag {
  return { start: Math.max(0, steps), origin: dx, taken: 0 };
}

/**
 * The finger now at `dx`: the steps to take now (positive up, negative down; each one a
 * separate step, in order), the drag as it stands after them, and where the ruler is drawn (in
 * steps from zero, between whole steps while the finger is). Values stop at zero, as − does:
 * dragging further down takes no steps, and turning back steps up again at once.
 */
export function moveValueDrag(
  drag: ValueDrag,
  dx: number,
): { steps: number; drag: ValueDrag; shown: number } {
  let origin = drag.origin;
  let moved = (origin - dx) / DRAG_STEP;
  if (drag.start + moved <= 0) {
    moved = -drag.start;
    origin = dx - drag.start * DRAG_STEP;
  }
  const atZero = drag.start + moved <= 0;
  // At zero every step down that − would take has been taken (a value between steps, typed,
  // takes one more to reach zero).
  const taken = atZero
    ? -Math.ceil(drag.start - 1e-9)
    : Math.abs(moved - drag.taken) > 0.5 + HOLD
      ? Math.round(moved) || 0
      : drag.taken;
  return {
    steps: taken - drag.taken,
    drag: { start: drag.start, origin, taken },
    shown: drag.start + moved,
  };
}
