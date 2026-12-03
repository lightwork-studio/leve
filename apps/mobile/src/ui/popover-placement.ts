/** How far a popover keeps from the bars over and under the screen's content. */
const MARGIN = 8;

/**
 * Where a popover under a calendar date goes, so its rows stay clear of the bars floating over the
 * screen (the week bar above, the tabs and main action below). Below the date when it fits; else
 * the list scrolls up as far as it can (keeping the date in view) to make room; else it opens above
 * the date when it fits there; else it takes the roomier side and its rows scroll inside it, never
 * shorter than `minHeight` (or its own height, when that is less).
 *
 * All positions are in window points. `scrollRoom` is how much further the list can scroll down.
 */
export function dayPopoverPlacement({
  anchor,
  height,
  gap,
  visible,
  scrollRoom,
  minHeight = 0,
}: {
  /** The date's cell. */
  anchor: { top: number; bottom: number };
  /** The popover's full height. */
  height: number;
  /** The space between the date and the popover, for its arrow. */
  gap: number;
  /** The part of the screen the bars leave uncovered. */
  visible: { top: number; bottom: number };
  scrollRoom: number;
  /** The least it shows when its rows scroll inside it: its heading and a row. */
  minHeight?: number;
}): {
  /** How far to scroll the list up first. */
  scrollBy: number;
  /** Whether it opens above the date. */
  up: boolean;
  /** Its height when its rows must scroll inside it, or null when it shows them all. */
  maxHeight: number | null;
} {
  const bottom = visible.bottom - MARGIN;
  const top = visible.top + MARGIN;
  const overflow = anchor.bottom + gap + height - bottom;
  if (overflow <= 0) return { scrollBy: 0, up: false, maxHeight: null };
  const scrollBy = Math.max(0, Math.min(overflow, scrollRoom, anchor.top - top));
  if (scrollBy >= overflow) return { scrollBy, up: false, maxHeight: null };
  const above = anchor.top - gap - top;
  if (above >= height) return { scrollBy: 0, up: true, maxHeight: null };
  const below = bottom - (anchor.bottom - scrollBy) - gap;
  const least = Math.min(height, minHeight);
  return above > below
    ? { scrollBy: 0, up: true, maxHeight: Math.max(least, above) }
    : { scrollBy, up: false, maxHeight: Math.max(least, below) };
}
