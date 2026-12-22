import { act, createElement } from "react";
import { create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChartTabs } from "../src/ui/chart-controls.tsx";

// Host elements stand in for the native views, so the test sees which one holds the tabs.
vi.mock("react-native", () => ({
  useColorScheme: () => "dark",
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  View: "View",
  ScrollView: "ScrollView",
}));
vi.mock("react-native-reanimated", () => ({
  default: { View: "AnimatedView", Text: "AnimatedText" },
  interpolateColor: () => "",
  useAnimatedStyle: () => ({}),
  useSharedValue: (value: unknown) => ({ value }),
  withSpring: (value: unknown) => value,
}));
vi.mock("../src/ui/tap.tsx", () => ({ Tap: "Tap" }));
vi.mock("../src/ui/haptics.ts", () => ({ haptic: { select: () => {} } }));
vi.mock("../src/ui/motion.ts", () => ({ spring: {} }));

const VIEWS = [
  { value: "month", label: "Month" },
  { value: "year", label: "Year" },
] as const;

let screen: ReactTestRenderer | undefined;
beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(async () => {
  await act(() => screen?.unmount());
  screen = undefined;
  vi.unstubAllGlobals();
});

async function tabs(quiet: boolean) {
  const picked: string[] = [];
  await act(() => {
    screen = create(
      createElement(ChartTabs<"month" | "year">, {
        options: VIEWS,
        value: "month",
        onChange: (next) => picked.push(next),
        quiet,
      }),
    );
  });
  const root = screen?.root;
  if (!root) throw Error("Did not mount");
  const list = root.find((n) => n.props.accessibilityRole === "tablist");
  const tab = (label: string) =>
    root
      .findAllByType("Tap" as never)
      .find((n: ReactTestInstance) => n.findAll((child) => child.props.label === label).length);
  if (!tab("Month") || !tab("Year")) throw Error("Missing a tab");
  return { root, list, tab, picked };
}

it("holds a card heading's tabs still in a row, where a drag can't scroll them", async () => {
  const { root, list, tab, picked } = await tabs(true);
  expect(list.type).toBe("View");
  expect(root.findAllByType("ScrollView" as never)).toHaveLength(0);
  expect(Object.assign({}, ...list.props.style)).toMatchObject({ flexDirection: "row" });
  expect(list.findAll((n) => n.props.accessibilityRole === "tab")).toHaveLength(2);

  await act(() => tab("Year")?.props.onPress());
  await act(() => tab("Month")?.props.onPress());
  expect(picked).toEqual(["year"]);
});

it("still lets a chart's full-width tabs scroll when they run out of room", async () => {
  const { list } = await tabs(false);
  expect(list.type).toBe("ScrollView");
  expect(list.props.horizontal).toBe(true);
  expect(list.findAll((n) => n.props.accessibilityRole === "tab")).toHaveLength(2);
});
