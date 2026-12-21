import { act, createElement as h, useState } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// Whether a screen reader is on, as the story asks at mount.
const reader = vi.hoisted(() => ({ on: false, announce: vi.fn() }));
vi.mock("react-native", () => ({
  View: "View",
  Text: "Text",
  Pressable: "Pressable",
  Platform: { OS: "ios" },
  StyleSheet: { create: (s: object) => s, absoluteFill: {} },
  useWindowDimensions: () => ({ width: 400, height: 800 }),
  AccessibilityInfo: {
    isScreenReaderEnabled: () => Promise.resolve(reader.on),
    addEventListener: () => ({ remove: () => {} }),
    announceForAccessibility: reader.announce,
  },
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: "AnimatedView" },
  Easing: { linear: null },
  cancelAnimation: () => {},
  useAnimatedStyle: (style: () => object) => style(),
  useSharedValue: (value: number) => ({ value }),
  withTiming: (value: number) => value,
}));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 40, bottom: 20 }),
}));
vi.mock("expo-status-bar", () => ({ StatusBar: "StatusBar" }));
vi.mock("../src/ui/tap.tsx", () => ({ Tap: "Tap" }));
vi.mock("../src/ui/icons.tsx", () => ({ CloseIcon: "CloseIcon" }));
vi.mock("../src/ui/haptics.ts", () => ({ haptic: { select: vi.fn() } }));

const { Story } = await import("../src/ui/wrapped/story.tsx");
type Slide = import("../src/ui/wrapped/story.tsx").Slide;

const ground = { bg: "#000", fg: "#fff", fg2: "#aaa", accent: "#f00", dark: true };
const slide = (key: string, duration = 5000): Slide => ({
  key,
  ground,
  duration,
  spoken: `Slide ${key}`,
  render: () => h("Text", null, key),
});
const SLIDES = [slide("a"), slide("b", 8000), slide("c")];

let root: ReactTestRenderer;
const onClose = vi.fn();

function Harness({ start = 0 }: { start?: number }) {
  const [index, setIndex] = useState(start);
  return h(Story, { slides: SLIDES, index, onIndex: setIndex, onClose });
}

async function render(start = 0) {
  await act(async () => {
    root = create(h(Harness, { start }));
  });
}

const shown = () =>
  root.root.findByType("Pressable" as never).findByType("Text" as never).props.children;
const stage = () => root.root.findByType("Pressable" as never);
const tap = (pageX: number) => act(() => stage().props.onPress({ nativeEvent: { pageX } }));
const wait = (ms: number) =>
  act(async () => {
    vi.advanceTimersByTime(ms);
  });

beforeEach(() => {
  vi.useFakeTimers();
  reader.on = false;
  reader.announce.mockClear();
  onClose.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

it("moves on by itself after each slide's time, and stays on the last", async () => {
  await render();
  expect(shown()).toBe("a");
  expect(stage().props.accessibilityLabel).toBe("Year in review, 1 of 3. Slide a");
  await wait(4999);
  expect(shown()).toBe("a");
  await wait(1);
  expect(shown()).toBe("b");
  // The second slide has its own, longer time.
  await wait(5000);
  expect(shown()).toBe("b");
  await wait(3000);
  expect(shown()).toBe("c");
  await wait(60_000);
  expect(shown()).toBe("c");
  expect(onClose).not.toHaveBeenCalled();
});

it("goes on with a tap on the right and back with one on the left", async () => {
  await render();
  await tap(380);
  expect(shown()).toBe("b");
  await tap(40);
  expect(shown()).toBe("a");
  // There is nothing before the first.
  await tap(40);
  expect(shown()).toBe("a");
  // A tap restarts the slide's time.
  await wait(3000);
  await tap(380);
  await wait(7999);
  expect(shown()).toBe("b");
});

it("closes on a tap past the last slide", async () => {
  await render(2);
  await tap(380);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it("pauses while held and resumes where it stopped", async () => {
  await render();
  await wait(2000);
  await act(() => stage().props.onLongPress());
  await wait(10_000);
  expect(shown()).toBe("a");
  await act(() => stage().props.onPressOut());
  await wait(2999);
  expect(shown()).toBe("a");
  await wait(1);
  expect(shown()).toBe("b");
});

it("waits for a screen reader, which steps with swipes up and down", async () => {
  reader.on = true;
  await render();
  await wait(60_000);
  expect(shown()).toBe("a");
  const action = (actionName: string) =>
    act(() => stage().props.onAccessibilityAction({ nativeEvent: { actionName } }));
  await action("increment");
  expect(shown()).toBe("b");
  // Said as it changes: a screen reader reads the adjusted element before it draws again.
  expect(reader.announce).toHaveBeenLastCalledWith("Year in review, 2 of 3. Slide b");
  expect(stage().props.accessibilityLabel).toBe("Year in review, 2 of 3. Slide b");
  await action("decrement");
  expect(shown()).toBe("a");
});

it("closes from its button", async () => {
  await render();
  const close = root.root.findByProps({ accessibilityLabel: "Close year in review" });
  act(() => close.props.onPress());
  expect(onClose).toHaveBeenCalledTimes(1);
});
