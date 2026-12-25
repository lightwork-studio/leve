import { type ComponentRef, type RefObject, useEffect, useRef, useState } from "react";
import { Platform, type ScrollView } from "react-native";

/** Where a scrolling page is: its offset, how much of it shows, and how tall its content is. */
export interface ScrollPlace {
  y: number;
  viewport: number;
  content: number;
}

/** How near the top or bottom of the page's uncovered part the finger starts scrolling it. */
const REACH = 80;
/** How fast the page scrolls with the finger right at the edge, or past it, in points a second. */
const FASTEST = 900;
/** The longest a frame counts for, so a stall doesn't make the page jump. */
const LONGEST_FRAME = 50;

/**
 * How fast to scroll the page, in points a second (down is positive), for a finger at `y` that has
 * moved `dy` since it took hold. It speeds up towards the edge. A grip taken near an edge doesn't
 * scroll towards it until the finger moves that way.
 */
export function edgeSpeed(y: number, dy: number, visible: { top: number; bottom: number }): number {
  const up = (visible.top + REACH - y) / REACH;
  const down = (y - (visible.bottom - REACH)) / REACH;
  if (dy < 0 && up > 0) return -FASTEST * Math.min(1, up);
  if (dy > 0 && down > 0) return FASTEST * Math.min(1, down);
  return 0;
}

/** Scrolls the page while something dragged is held near its top or bottom. */
export interface EdgeScroll {
  /** A grip is taken. */
  start: () => void;
  /** The finger is at `y` on screen, `dy` from where it took hold. `moved` runs after each scroll. */
  follow: (y: number, dy: number, moved: () => void) => void;
  /** How far the page has scrolled under the finger since the grip was taken. */
  scrolled: () => number;
  /** The grip is let go. */
  stop: () => void;
}

export function createEdgeScroll(page: {
  place: () => ScrollPlace;
  /** The part of the screen nothing covers the page in. */
  visible: () => { top: number; bottom: number };
  scrollTo: (y: number) => void;
}): EdgeScroll {
  // Kept here rather than read back from the page, whose scroll events arrive late.
  let from = 0;
  let at = 0;
  let speed = 0;
  let last: number | null = null;
  let frame: number | null = null;
  let moved = () => {};
  const step = (now: number) => {
    const elapsed = last === null ? 0 : Math.min(now - last, LONGEST_FRAME);
    last = now;
    const { content, viewport } = page.place();
    const end = Math.max(0, content - viewport);
    const next = Math.max(0, Math.min(at + (speed * elapsed) / 1000, end));
    frame = requestAnimationFrame(step);
    if (next === at) return;
    at = next;
    page.scrollTo(at);
    moved();
  };
  const rest = () => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    last = null;
  };
  const start = () => {
    rest();
    from = page.place().y;
    at = from;
  };
  return {
    start,
    follow(y, dy, onMoved) {
      moved = onMoved;
      speed = edgeSpeed(y, dy, page.visible());
      if (speed === 0) return rest();
      if (frame !== null) return;
      // A last scroll event can arrive after the grip was taken.
      if (at === from) start();
      frame = requestAnimationFrame(step);
    },
    scrolled: () => at - from,
    stop: rest,
  };
}

/** Edge scrolling for the page `scroll`, whose `place` its screen keeps up to date. */
export function useEdgeScroll(
  scroll: RefObject<ComponentRef<typeof ScrollView> | null>,
  place: RefObject<ScrollPlace>,
  visible: { top: number; bottom: number },
): EdgeScroll {
  const uncovered = useRef(visible);
  uncovered.current = visible;
  const [edge] = useState(() =>
    createEdgeScroll({
      place: () => {
        // Browsers don't report a change in the page's padding (the main action going, say), so
        // the content is measured there.
        const inner =
          Platform.OS === "web"
            ? (scroll.current?.getInnerViewNode() as unknown as HTMLElement | undefined)
            : undefined;
        return inner ? { ...place.current, content: inner.offsetHeight } : place.current;
      },
      visible: () => uncovered.current,
      scrollTo: (y) => scroll.current?.scrollTo({ y, animated: false }),
    }),
  );
  useEffect(() => edge.stop, [edge]);
  return edge;
}
