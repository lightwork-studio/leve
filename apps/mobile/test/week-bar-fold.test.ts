import { act, createElement as h } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";

// Which tab is on show. Each stand-in tab has its own navigation, which tells it when it comes
// into view, as the router's does.
let shown = "train";
let rendering = "train";
const focusListeners: Record<string, Set<() => void>> = { train: new Set(), history: new Set() };
const navigations = Object.fromEntries(
  Object.entries(focusListeners).map(([name, listeners]) => [
    name,
    {
      isFocused: () => shown === name,
      addListener: (type: string, listener: () => void) => {
        if (type === "focus") listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  ]),
);
vi.mock("expo-router", () => ({
  useNavigation: () => navigations[rendering],
  // Reading focus this way would draw the whole screen again on every tab switch.
  useIsFocused: () => {
    throw new Error("the fold follows focus without drawing the tab again");
  },
}));
const show = (name: string) =>
  act(() => {
    shown = name;
    for (const listener of focusListeners[name] ?? []) listener();
  });

const { createFoldStore, WeekBarFoldContext, useWeekBarFold } = await import(
  "../src/ui/week-bar-fold.ts"
);

type Fold = ReturnType<typeof useWeekBarFold>;
const tabs: Record<string, Fold> = {};
const draws: Record<string, number> = {};
function Tab({ name }: { name: string }) {
  rendering = name;
  draws[name] = (draws[name] ?? 0) + 1;
  tabs[name] = useWeekBarFold();
  return null;
}
const scroll = (name: string, y: number) =>
  act(() => tabs[name]?.onScroll({ nativeEvent: { contentOffset: { y } } } as never));

it("folds the week for the tab on show, and gives each tab its own state back", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const setFolded = vi.fn();
  const folded = () => setFolded.mock.lastCall?.[0];
  const app = () =>
    h(
      WeekBarFoldContext.Provider,
      { value: { height: 140, covered: 90, setFolded } },
      h(Tab, { name: "train" }),
      h(Tab, { name: "history" }),
    );
  let tree: ReactTestRenderer | undefined;
  try {
    await act(() => {
      tree = create(app());
    });
    // The tabs start their content under the bar.
    expect(tabs.train?.height).toBe(140);
    expect(folded()).toBe(false);

    // Train scrolls: the week folds, and opens again back at the top.
    await scroll("train", 80);
    expect(folded()).toBe(true);
    await scroll("train", 0);
    expect(folded()).toBe(false);
    await scroll("train", 300);
    expect(folded()).toBe(true);

    // History isn't on show: scrolling it down leaves the bar alone.
    setFolded.mockClear();
    await scroll("history", 300);
    expect(setFolded).not.toHaveBeenCalled();
    // Train goes back to its top and opens the week.
    await scroll("train", 0);
    expect(folded()).toBe(false);

    // Switching to History, scrolled down, folds the week; back on Train, at its top, it opens.
    const before = { ...draws };
    await show("history");
    expect(folded()).toBe(true);
    await show("train");
    expect(folded()).toBe(false);
    // And neither tab is drawn again for it: a screen of workouts is slow to draw.
    expect(draws).toEqual(before);
  } finally {
    await act(() => tree?.unmount());
    vi.unstubAllGlobals();
  }
});

it("tells the bar only when folding changes", () => {
  const store = createFoldStore();
  const listener = vi.fn();
  const stop = store.subscribe(listener);
  expect(store.folded()).toBe(false);
  // The tabs report on every scroll that crosses a line, and on focus: repeats change nothing.
  store.set(false);
  expect(listener).not.toHaveBeenCalled();
  store.set(true);
  store.set(true);
  expect(store.folded()).toBe(true);
  expect(listener).toHaveBeenCalledTimes(1);
  stop();
  store.set(false);
  expect(listener).toHaveBeenCalledTimes(1);
});
