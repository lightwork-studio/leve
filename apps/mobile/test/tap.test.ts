import { act, createElement } from "react";
import { create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Tap } from "../src/ui/tap.tsx";

// A key that presses as the finger lands, driven through the touch events React Native sends each
// view a finger lands on. The responder (which Pressable uses) gives one view a touch at a time.

const platform = vi.hoisted(() => ({ OS: "ios" }));
vi.mock("react-native", () => ({ Platform: platform, Pressable: "Pressable", View: "View" }));
vi.mock("react-native-reanimated", () => ({
  default: { View: "AnimatedView", createAnimatedComponent: (inner: unknown) => inner },
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: unknown) => ({ value }),
  withSpring: (value: unknown) => value,
  withTiming: (value: unknown) => value,
}));
vi.mock("../src/ui/motion.ts", () => ({ emphasised: undefined, pressScale: 0.97, spring: {} }));

let screen: ReactTestRenderer | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  platform.OS = "ios";
});
afterEach(async () => {
  await act(() => screen?.unmount());
  screen = undefined;
  vi.unstubAllGlobals();
});

async function pad(props: { disabled?: boolean } = {}) {
  const pressed: string[] = [];
  const key = (label: string) =>
    createElement(
      Tap,
      {
        key: label,
        pressOnTouch: true,
        accessibilityLabel: label,
        onPress: () => pressed.push(label),
        ...props,
      },
      label,
    );
  await act(() => {
    screen = create(createElement("View", null, key("1"), key("0")));
  });
  const root = screen?.root;
  if (!root) throw Error("Did not mount");
  const find = (label: string) =>
    root.find((n) => n.props.accessibilityLabel === label && typeof n.type === "string");
  const touch = (label: string, event: "onTouchStart" | "onTouchEnd" | "onTouchCancel") =>
    act(() => (find(label) as ReactTestInstance).props[event]?.({ nativeEvent: {} }));
  return { pressed, find, touch };
}

it("counts a key pressed before the last finger lifts", async () => {
  const { pressed, touch } = await pad();
  // "100" typed with two thumbs: each finger lands while the other is still down.
  await touch("1", "onTouchStart");
  await touch("0", "onTouchStart");
  await touch("1", "onTouchEnd");
  await touch("0", "onTouchStart");
  await touch("0", "onTouchEnd");
  await touch("0", "onTouchEnd");
  expect(pressed).toEqual(["1", "0", "0"]);
});

it("presses as the finger lands, and once however long it stays", async () => {
  const { pressed, touch } = await pad();
  await touch("1", "onTouchStart");
  expect(pressed).toEqual(["1"]);
  await touch("1", "onTouchEnd");
  await touch("1", "onTouchCancel");
  expect(pressed).toEqual(["1"]);
});

it("never takes the touch, so another control can be tapped while a key is held", async () => {
  const { find } = await pad();
  const key = find("1");
  expect(key.type).toBe("AnimatedView");
  for (const handler of [
    "onStartShouldSetResponder",
    "onStartShouldSetResponderCapture",
    "onResponderGrant",
    "onResponderRelease",
  ]) {
    expect(key.props[handler]).toBeUndefined();
  }
});

it("presses once for VoiceOver's double tap", async () => {
  const { pressed, find } = await pad();
  await act(() => find("0").props.onAccessibilityTap());
  expect(pressed).toEqual(["0"]);
});

it("does nothing while disabled", async () => {
  const { pressed, find, touch } = await pad({ disabled: true });
  await touch("1", "onTouchStart");
  expect(find("1").props.onAccessibilityTap).toBeUndefined();
  expect(pressed).toEqual([]);
});

it.each(["web", "android"])("keeps the ordinary press on %s", async (os) => {
  // Android sends a second finger to the first finger's view, so a touch-down key there would
  // type the held key again.
  platform.OS = os;
  const { pressed, find } = await pad();
  const key = find("1");
  expect(key.type).toBe("Pressable");
  expect(key.props.onTouchStart).toBeUndefined();
  await act(() => key.props.onPress());
  expect(pressed).toEqual(["1"]);
});
