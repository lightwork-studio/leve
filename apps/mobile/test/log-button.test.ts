import { act, type ComponentProps, createElement } from "react";
import { create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { LogButton } from "../src/ui/live/log-button.tsx";

// The dial's gesture, driven through the handlers React Native would call: the button's own press
// events (Pressable) and the responder around it that takes the touch once the dial is open.

vi.mock("react-native", () => ({
  View: "View",
  Text: "Text",
  // The responder's handlers become the wrapper's props, so a test can call them.
  PanResponder: { create: (config: object) => ({ panHandlers: config }) },
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: "AnimatedView" },
  useAnimatedStyle: () => ({}),
  useReducedMotion: () => true,
  useSharedValue: (value: unknown) => ({ value }),
  withTiming: (value: unknown) => value,
}));
vi.mock("../src/ui/tap.tsx", () => ({ Tap: "Tap" }));
vi.mock("../src/ui/themed.ts", () => ({
  themedStyles: (make: unknown) => make,
  useStyles: () => new Proxy({}, { get: () => ({}) }),
}));
vi.mock("../src/theme.ts", () => ({ font: { monoSemi: {} }, type: { meta: {} } }));
vi.mock("../src/ui/motion.ts", () => ({ easeOut: undefined }));
vi.mock("../src/ui/haptics.ts", () => ({ haptic: { tap: () => {}, select: () => {} } }));

let screen: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(() => screen?.unmount());
  screen = undefined;
  vi.unstubAllGlobals();
});

function button(reps: number | null, onLog: (delta: number) => void) {
  // The children follow as createElement's own argument.
  const props = { accessibilityLabel: "Log set 1 of Bench Press", reps, onLog };
  return createElement(LogButton, props as ComponentProps<typeof LogButton>, "✓");
}

async function mount(reps: number | null) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const onLog = vi.fn();
  await act(() => {
    screen = create(button(reps, onLog));
  });
  if (!screen) throw Error("Did not mount");
  const root = screen.root;
  const tap = () => root.findByType("Tap" as never) as ReactTestInstance;
  const wrapper = () => root.find((n) => typeof n.props.onPanResponderRelease === "function");
  const at = (pageX: number, pageY: number) => ({ nativeEvent: { pageX, pageY } });
  // What the dial above the button shows: its values left to right, or its cancel note.
  const strip = () =>
    root
      .findAll((n) => (n.type as unknown) === "AnimatedView")
      .flatMap((view) => view.findAll((n) => (n.type as unknown) === "Text"))
      .map((n) => n.props.children);
  return {
    onLog,
    strip,
    rerender: (next: number | null) => act(() => screen?.update(button(next, onLog))),
    pressIn: (x = 100, y = 500) => act(() => tap().props.onPressIn(at(x, y))),
    hold: () => act(() => tap().props.onLongPress?.()),
    // A tap: what Pressable calls when the finger lifts without the dial taking the touch.
    press: () => act(() => tap().props.onPress()),
    // The first movement after the hold, which the dial takes from the button.
    slide: async (x: number, y = 500) => {
      expect(wrapper().props.onMoveShouldSetPanResponderCapture()).toBe(true);
      await act(() => {
        wrapper().props.onPanResponderGrant();
        // Taking the touch ends the button's own press.
        tap().props.onPressOut();
      });
      await act(() => wrapper().props.onPanResponderMove(at(x, y)));
    },
    move: (x: number, y = 500) => act(() => wrapper().props.onPanResponderMove(at(x, y))),
    release: () => act(() => wrapper().props.onPanResponderRelease()),
    terminate: () => act(() => wrapper().props.onPanResponderTerminate()),
    // Letting go without moving: Pressable ends the press; the button's long press skips onPress.
    letGo: async () => {
      await act(async () => {
        tap().props.onPressOut();
        await Promise.resolve();
      });
    },
    capturing: () => wrapper().props.onMoveShouldSetPanResponderCapture(),
  };
}

it("logs the target on a tap and never takes the touch from the button", async () => {
  const dial = await mount(10);
  await dial.pressIn();
  expect(dial.capturing()).toBe(false);
  await dial.press();
  await dial.letGo();
  expect(dial.onLog.mock.calls).toEqual([[0]]);
});

it("logs the target once when held and let go without sliding", async () => {
  const dial = await mount(10);
  await dial.pressIn();
  await dial.hold();
  expect(dial.strip()).toEqual([8, 9, 10, 11, 12]);
  await dial.letGo();
  expect(dial.onLog.mock.calls).toEqual([[0]]);
  // A stray tap event for the same press (as iOS sends if the hold stopped counting) adds nothing.
  await dial.press();
  expect(dial.onLog.mock.calls).toEqual([[0]]);
});

it("logs the value shown under the finger when let go after sliding", async () => {
  const dial = await mount(10);
  await dial.pressIn(100);
  await dial.hold();
  await dial.slide(100 - 24 * 2);
  expect(dial.strip()).toEqual([6, 7, 8, 9, 10]);
  await dial.move(100 + 24);
  await dial.move(100 - 24);
  expect(dial.strip()).toEqual([7, 8, 9, 10, 11]);
  // The press ending under the dial doesn't log on its own.
  expect(dial.onLog).not.toHaveBeenCalled();
  await dial.release();
  expect(dial.onLog.mock.calls).toEqual([[-1]]);
});

it("logs nothing when slid up off the button, interrupted, or the set changes while held", async () => {
  const cancelled = await mount(10);
  await cancelled.pressIn(100, 500);
  await cancelled.hold();
  await cancelled.slide(148, 450);
  expect(cancelled.strip()).toEqual(["Let go to cancel"]);
  await cancelled.release();
  expect(cancelled.onLog).not.toHaveBeenCalled();
  await act(() => screen?.unmount());

  const interrupted = await mount(10);
  await interrupted.pressIn();
  await interrupted.hold();
  await interrupted.slide(148);
  await interrupted.terminate();
  await interrupted.release();
  expect(interrupted.onLog).not.toHaveBeenCalled();
  await act(() => screen?.unmount());

  const changed = await mount(10);
  await changed.pressIn();
  await changed.hold();
  await changed.slide(148);
  // A sync changes the set's target under the open dial.
  await changed.rerender(12);
  await changed.release();
  expect(changed.onLog).not.toHaveBeenCalled();
  await act(() => screen?.unmount());

  // The set stops counting reps while held still: iOS then reports the lift as a tap.
  const timed = await mount(10);
  await timed.pressIn();
  await timed.hold();
  await timed.rerender(null);
  await timed.press();
  await timed.letGo();
  expect(timed.onLog).not.toHaveBeenCalled();
});

it("keeps a plain button for a set without reps", async () => {
  const dial = await mount(null);
  await dial.pressIn();
  await dial.hold();
  expect(dial.strip()).toEqual([]);
  expect(dial.capturing()).toBe(false);
  await dial.press();
  await dial.letGo();
  expect(dial.onLog.mock.calls).toEqual([[0]]);
});
