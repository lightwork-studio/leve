import { act, createElement, type ReactNode, useRef } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DragBlock } from "../src/ui/drag-block.tsx";
import { edgeSpeed, type ScrollPlace, useEdgeScroll } from "../src/ui/edge-scroll.ts";

// A grip's gesture handlers are its responder's config, so a test can drive the drag.
const platform = vi.hoisted(() => ({ OS: "ios" }));
vi.mock("react-native", () => ({
  useColorScheme: () => "dark",
  PanResponder: { create: (config: object) => ({ panHandlers: config }) },
  Platform: platform,
  StyleSheet: { create: (s: object) => s },
  View: "View",
}));
vi.mock("../src/ui/haptics.ts", () => ({ haptic: { tap: () => {} } }));
vi.mock("../src/ui/icons.tsx", () => ({ GripIcon: "GripIcon" }));

const visible = { top: 100, bottom: 700 };

it("scrolls faster towards an edge, and only the way the finger moved", () => {
  expect(edgeSpeed(400, 50, visible)).toBe(0);
  const near = edgeSpeed(640, 50, visible);
  const nearer = edgeSpeed(690, 50, visible);
  expect(near).toBeGreaterThan(0);
  expect(nearer).toBeGreaterThan(near);
  // Past the edge, over the tabs, it goes no faster than at it.
  expect(edgeSpeed(800, 50, visible)).toBe(edgeSpeed(700, 50, visible));
  expect(edgeSpeed(110, -50, visible)).toBeLessThan(0);
  // A grip taken near the bottom and moved up doesn't run off downwards, nor the other way.
  expect(edgeSpeed(690, -10, visible)).toBe(0);
  expect(edgeSpeed(110, 10, visible)).toBe(0);
});

let frames: ((now: number) => void)[] = [];
let now = 0;
/** Draws `count` frames, 20 ms apart. */
const draw = (count: number) =>
  act(() => {
    for (let i = 0; i < count; i++) {
      now += 20;
      for (const frame of frames.splice(0)) frame(now);
    }
  });
let screen: ReactTestRenderer | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  frames = [];
  now = 0;
  vi.stubGlobal("requestAnimationFrame", (frame: (now: number) => void) => {
    frames.push(frame);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    frames = [];
  });
});
afterEach(async () => {
  platform.OS = "ios";
  await act(() => screen?.unmount());
  screen = undefined;
  vi.unstubAllGlobals();
});

interface PageProps {
  place: { current: ScrollPlace };
  scrollTo: (to: { y: number; animated: boolean }) => void;
  /** How tall a browser finds the content. */
  measured: number;
  onMove: (dy: number) => void;
  onEnd: (dy?: number) => void;
}
function Page({ place, scrollTo, measured, onMove, onEnd }: PageProps) {
  const getInnerViewNode = () => ({ offsetHeight: measured });
  const scroll = useRef({ scrollTo, getInnerViewNode } as never);
  const edge = useEdgeScroll(scroll, place, visible);
  return createElement(DragBlock, {
    lifted: false,
    offset: 0,
    onGrab: () => {},
    onMove,
    onEnd,
    edge,
    // biome-ignore lint/correctness/noChildrenProp: its children are a function, not a node.
    children: (grip: (label: string) => ReactNode) => grip("Drag"),
  });
}

/** A drag block on a page 600 points tall over `content` points, scrolled to `y`. */
async function page(y: number, content: number, measured = content) {
  const place = { current: { y, viewport: 600, content } as ScrollPlace };
  const scrollTo = vi.fn();
  const moves: number[] = [];
  const onEnd = vi.fn();
  await act(() => {
    screen = create(
      createElement(Page, { place, scrollTo, measured, onMove: (dy) => moves.push(dy), onEnd }),
    );
  });
  const grip = screen?.root.findByProps({ accessibilityLabel: "Drag" }).props;
  if (!grip) throw Error("Missing the grip");
  /** Moves the finger to `moveY`, `dy` from where it took hold. */
  const move = (moveY: number, dy: number) =>
    act(() => grip.onPanResponderMove({}, { dx: 0, dy, moveY }));
  return { place, scrollTo, moves, onEnd, grip, move };
}

it("carries a held block on as the page scrolls, to the end of the page and no further", async () => {
  const { place, scrollTo, moves, onEnd, grip, move } = await page(50, 1000);
  await act(() => grip.onPanResponderStart());
  await move(500, 100);
  await draw(5);
  expect(scrollTo).not.toHaveBeenCalled();
  expect(moves).toEqual([100]);
  // Held still at the bottom edge: each frame scrolls the page and moves the block as far.
  await move(700, 300);
  await draw(4);
  expect(scrollTo.mock.calls.length).toBeGreaterThan(1);
  const reached = scrollTo.mock.lastCall?.[0];
  expect(reached.animated).toBe(false);
  expect(reached.y).toBeGreaterThan(50);
  expect(moves.at(-1)).toBeCloseTo(300 + reached.y - 50);
  // The page ends at 400 (1000 less the 600 that show).
  await draw(100);
  expect(scrollTo.mock.lastCall?.[0].y).toBe(400);
  expect(moves.at(-1)).toBe(300 + 350);
  const calls = scrollTo.mock.calls.length;
  // Another finger touching the screen starts nothing over.
  place.current.y = 400;
  await act(() => grip.onPanResponderStart());
  // Away from the edge the page rests, and what it scrolled still counts.
  await move(400, 0);
  await draw(5);
  expect(scrollTo).toHaveBeenCalledTimes(calls);
  expect(moves.at(-1)).toBe(350);
  await act(() => grip.onPanResponderRelease({}, { dy: 10 }));
  expect(onEnd).toHaveBeenCalledWith(360);
  expect(frames).toHaveLength(0);
  // Taken again, it starts from no distance.
  await act(() => grip.onPanResponderStart());
  await move(400, 20);
  expect(moves.at(-1)).toBe(20);
});

it("stops where a browser's page ends, when the reported height is out of date", async () => {
  platform.OS = "web";
  // The page was reported 80 points taller, before the main action left it.
  const { scrollTo, moves, grip, move } = await page(0, 951, 873);
  await act(() => grip.onPanResponderStart());
  await move(700, 300);
  await draw(100);
  expect(scrollTo.mock.lastCall?.[0].y).toBe(273);
  expect(moves.at(-1)).toBe(300 + 273);
});

it("scrolls back up to the top of the page, and stops as the block is let go or goes", async () => {
  const { place, scrollTo, moves, grip, move, onEnd } = await page(30, 2000);
  await act(() => grip.onPanResponderStart());
  // A last scroll event from before the grip was taken.
  place.current.y = 40;
  await move(100, -200);
  await draw(100);
  expect(scrollTo.mock.lastCall?.[0].y).toBe(0);
  expect(moves.at(-1)).toBe(-240);
  // Cancelled, it lands nowhere and nothing scrolls on.
  await act(() => grip.onPanResponderTerminate());
  expect(onEnd).toHaveBeenCalledWith(undefined);
  expect(frames).toHaveLength(0);
  // Taken again, it starts from no distance.
  place.current.y = 0;
  await act(() => grip.onPanResponderStart());
  await move(300, 20);
  expect(moves.at(-1)).toBe(20);
  // Gone while held at the edge, as when its routine is deleted elsewhere.
  await move(700, 300);
  expect(frames).toHaveLength(1);
  await act(() => screen?.unmount());
  screen = undefined;
  expect(frames).toHaveLength(0);
});
