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
    screen = create(createElement("View", null, key("1"), key("0")), {
      // The two keys side by side, with a gap between them.
      createNodeMock: (element) => {
        const left = (element.props as { accessibilityLabel?: string }).accessibilityLabel === "1";
        const start = left ? 0 : 120;
        return {
          getBoundingClientRect: () => ({ left: start, right: start + 100, top: 0, bottom: 40 }),
        };
      },
    });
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

it("keeps the ordinary press on web", async () => {
  platform.OS = "web";
  const { pressed, find } = await pad();
  const key = find("1");
  expect(key.type).toBe("Pressable");
  expect(key.props.onTouchStart).toBeUndefined();
  await act(() => key.props.onPress());
  expect(pressed).toEqual(["1"]);
});

// Android sends every later finger to the view the first one landed on, so each event below goes to
// "1" and only the touch's own position tells which key it is for.
const at = { "1": 50, "0": 150, gap: 110 };
const finger = (identifier: number, where: keyof typeof at) => ({
  identifier,
  pageX: at[where],
  pageY: 20,
});
const touches = (changed: object[], down: object[]) => ({
  nativeEvent: { changedTouches: changed, touches: down },
});

async function androidPad(props: { disabled?: boolean } = {}) {
  platform.OS = "android";
  const made = await pad(props);
  const send = (event: "onTouchStart" | "onTouchEnd" | "onTouchCancel", payload: object) =>
    act(() => made.find("1").props[event](payload));
  return { ...made, send };
}

it("gives a second finger on Android to the key under it", async () => {
  const { pressed, send } = await androidPad();
  const [first, second] = [finger(0, "1"), finger(1, "0")];
  await send("onTouchStart", touches([first], [first]));
  await send("onTouchStart", touches([second], [first, second]));
  expect(pressed).toEqual(["1", "0"]);
  await send("onTouchEnd", touches([first], [second]));
  const third = finger(0, "0");
  await send("onTouchStart", touches([third], [second, third]));
  expect(pressed).toEqual(["1", "0", "0"]);
});

it("ignores a later finger on Android that lands on no key", async () => {
  const { pressed, send } = await androidPad();
  const [first, second] = [finger(0, "1"), finger(1, "gap")];
  await send("onTouchStart", touches([first], [first]));
  await send("onTouchStart", touches([second], [first, second]));
  await send("onTouchCancel", touches([first, second], []));
  expect(pressed).toEqual(["1"]);
});

it("presses once for a TalkBack or keyboard click on Android, and not while disabled", async () => {
  const on = await androidPad();
  expect(on.find("0").props.focusable).toBe(true);
  await act(() => on.find("0").props.onClick());
  expect(on.pressed).toEqual(["0"]);
  await act(() => screen?.unmount());
  const off = await androidPad({ disabled: true });
  expect(off.find("0").props.onClick).toBeUndefined();
  const down = finger(0, "1");
  await off.send("onTouchStart", touches([down], [down]));
  expect(off.pressed).toEqual([]);
});
