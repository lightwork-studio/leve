import { act, createElement as h } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  now: 0,
  focused: true,
  trained: true,
  push: vi.fn(),
}));
const prefs = vi.hoisted(() => new Map<string, unknown>());
const platform = vi.hoisted(() => ({ OS: "android" }));
vi.mock("react-native", () => ({
  useColorScheme: () => "dark",
  View: "View",
  Text: "Text",
  Platform: platform,
  StyleSheet: { create: (s: object) => s },
}));
vi.mock("expo-router", () => ({
  router: { push: state.push },
  useIsFocused: () => state.focused,
}));
vi.mock("../src/data/app-data.tsx", () => ({
  useAppData: () => ({ store: {}, historyVersion: 0 }),
}));
// Records the moment it was asked up to, which must reach past the start of today.
const asked = vi.hoisted(() => ({ now: 0 }));
vi.mock("../src/data/read.ts", () => ({
  trainedIn: (_store: unknown, _year: number, now: number) => {
    asked.now = now;
    return state.trained;
  },
}));
vi.mock("../src/data/device-preferences", () => ({
  loadDevicePreference: (key: string) => prefs.get(key),
  saveDevicePreference: (key: string, value: unknown) => {
    prefs.set(key, value);
    return true;
  },
}));
vi.mock("../src/ui/use-now.ts", () => ({ useNow: () => state.now }));
vi.mock("../src/ui/dialog.tsx", () => ({ Dialog: "Dialog" }));
vi.mock("../src/ui/buttons.tsx", () => ({ Button: "Button" }));
vi.mock("../src/ui/tap.tsx", () => ({ Tap: "Tap" }));
vi.mock("../src/ui/icons.tsx", () => ({ ChevronIcon: "ChevronIcon", PlayIcon: "PlayIcon" }));
vi.mock("../src/ui/haptics.ts", () => ({ haptic: { tap: vi.fn() } }));

const { WrappedCard, WrappedHint } = await import("../src/ui/wrapped/wrapped-entry.tsx");
const { forgetDevicePreferences } = await import("../src/data/device-preference-store.ts");

const at = (month: number, day: number, hour = 12, year = 2026) =>
  new Date(year, month, day, hour).getTime();

let root: ReactTestRenderer;
function render(element: ReturnType<typeof h>) {
  act(() => {
    root = create(element);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  prefs.clear();
  forgetDevicePreferences();
  Object.assign(state, { now: at(11, 26), focused: true, trained: true });
  platform.OS = "android";
  state.push.mockClear();
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

const dialog = () => root.root.findAllByType("Dialog" as never)[0];

it("offers the year on Progress from December, marked new until opened", () => {
  vi.setSystemTime(at(11, 1, 9));
  render(h(WrappedCard, { today: at(11, 1, 0) }));
  // A workout this morning counts: the year is read up to now, not to the start of today.
  expect(asked.now).toBe(at(11, 1, 9));
  const card = root.root.findByType("Tap" as never);
  expect(card.props.accessibilityLabel).toBe("Your 2026 in Leve. Year in review, new.");
  act(() => card.props.onPress());
  expect(state.push).toHaveBeenCalledWith({ pathname: "/wrapped", params: { year: "2026" } });
  // Opened (the screen marks it seen): no longer new.
  act(() => {
    prefs.set("wrappedSeen:2026", true);
    forgetDevicePreferences();
    root.update(h(WrappedCard, { today: at(11, 2, 0) }));
  });
  expect(root.root.findByType("Tap" as never).props.accessibilityLabel).toBe(
    "Your 2026 in Leve. Year in review.",
  );
});

it("keeps the card away outside December and January, and without a workout that year", () => {
  render(h(WrappedCard, { today: at(10, 30, 0) }));
  expect(root.root.findAllByType("Tap" as never)).toHaveLength(0);
  act(() => root.update(h(WrappedCard, { today: at(0, 20, 0, 2027) })));
  expect(root.root.findByType("Tap" as never).props.accessibilityLabel).toContain("2026");
  state.trained = false;
  act(() => root.update(h(WrappedCard, { today: at(0, 21, 0, 2027) })));
  expect(root.root.findAllByType("Tap" as never)).toHaveLength(0);
});

it("reminds in the last week of the year, a moment after the tabs show", () => {
  render(h(WrappedHint));
  expect(dialog()).toBeUndefined();
  act(() => vi.advanceTimersByTime(1200));
  expect(dialog()?.props.label).toBe("Your 2026 in Leve");
  const [play] = root.root.findAllByType("Button" as never);
  act(() => play?.props.onPress());
  expect(state.push).toHaveBeenCalledWith({ pathname: "/wrapped", params: { year: "2026" } });
});

it("on iOS, lets the reminder leave before opening the year over it", () => {
  platform.OS = "ios";
  render(h(WrappedHint));
  act(() => vi.advanceTimersByTime(1200));
  const [play] = root.root.findAllByType("Button" as never);
  act(() => play?.props.onPress());
  expect(state.push).not.toHaveBeenCalled();
  expect(dialog()?.props.visible).toBe(false);
  act(() => dialog()?.props.onDismiss());
  expect(state.push).toHaveBeenCalledWith({ pathname: "/wrapped", params: { year: "2026" } });
});

it("doesn't open the year when the reminder goes for Later", () => {
  platform.OS = "ios";
  render(h(WrappedHint));
  act(() => vi.advanceTimersByTime(1200));
  const onDismiss = dialog()?.props.onDismiss;
  act(() => dialog()?.props.onClose());
  act(() => onDismiss?.());
  expect(state.push).not.toHaveBeenCalled();
});

it("puts the reminder off until tomorrow with Later", () => {
  vi.setSystemTime(at(11, 26, 20));
  state.now = at(11, 26, 20);
  render(h(WrappedHint));
  act(() => vi.advanceTimersByTime(1200));
  act(() => dialog()?.props.onClose());
  expect(dialog()).toBeUndefined();
  expect(prefs.get("wrappedSnoozedOn")).toBe("2026-12-26");
  // The next day it comes back.
  state.now = at(11, 27, 9);
  act(() => root.update(h(WrappedHint)));
  act(() => vi.advanceTimersByTime(1200));
  expect(dialog()).toBeDefined();
});

it("stays quiet before the last week, once seen, and over other screens", () => {
  state.now = at(11, 24, 20);
  render(h(WrappedHint));
  act(() => vi.advanceTimersByTime(5000));
  expect(dialog()).toBeUndefined();
  state.now = at(11, 28);
  state.focused = false;
  act(() => root.update(h(WrappedHint)));
  act(() => vi.advanceTimersByTime(5000));
  expect(dialog()).toBeUndefined();
  state.focused = true;
  act(() => {
    prefs.set("wrappedSeen:2026", true);
    forgetDevicePreferences();
    root.update(h(WrappedHint));
  });
  act(() => vi.advanceTimersByTime(5000));
  expect(dialog()).toBeUndefined();
});
