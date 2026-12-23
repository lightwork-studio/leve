import { act, createElement as h } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";

// The data version the app is on, and the progress index read for each version so far.
let historyVersion = 1;
const snapshot = (version: number) => ({ index: { version, exercises: [`strength-${version}`] } });
const built = new Map<number, ReturnType<typeof snapshot>>();
const sharedProgress = vi.fn((_store: unknown, version: number) => {
  const data = built.get(version) ?? snapshot(version);
  built.set(version, data);
  return data;
});
const idle: (() => void)[] = [];
// How often the bar's weeks were read, which goes through every workout.
let reads = 0;

// Whether the tabs are on show, and what to tell when they come back.
let focused = true;
const listeners: { type: string; listener: () => void }[] = [];
vi.mock("expo-router", () => ({
  useNavigation: () => navigation,
}));
const navigation = {
  isFocused: () => focused,
  addListener: (type: string, listener: () => void) => {
    const entry = { type, listener };
    listeners.push(entry);
    return () => listeners.splice(listeners.indexOf(entry), 1);
  },
};
vi.mock("../src/data/app-data.tsx", () => ({
  useAppData: () => ({ store: "store", historyVersion }),
}));
vi.mock("../src/ui/when-idle.ts", () => ({
  whenIdle: (fn: () => void) => {
    idle.push(fn);
    return () => idle.splice(idle.indexOf(fn), 1);
  },
}));
vi.mock("../src/model/progress.ts", () => ({
  // A workout's records, marked with the version of the index they came from.
  recordsByWorkout: (index: { version: number }) => new Map([["w", [index.version]]]),
}));
vi.mock("../src/data/read.ts", () => ({
  cachedProgress: (_store: unknown, version: number) => built.get(version) ?? null,
  sharedProgress: (store: unknown, version: number) => sharedProgress(store, version),
  weekBarData: (
    _store: unknown,
    _today: number,
    held: Map<string, number[]> | null,
    exercises: string[] | undefined,
  ) => {
    reads += 1;
    return { records: held?.get("w") ?? null, exercises };
  },
}));

const { useWeekBar } = await import("../src/data/queries.ts");

let shown: unknown;
let shownStrength: unknown;
function Bar({ mode = "train" }: { mode?: "train" | "history" | "progress" }) {
  // The mocked weekBarData hands back the records and exercises it was given.
  const result = useWeekBar(0, mode) as unknown as { records: unknown; exercises: unknown };
  shown = result.records;
  shownStrength = result.exercises;
  return null;
}

it("never reads the whole history in the render that follows an edit", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let tree: ReactTestRenderer | undefined;
  try {
    await act(() => {
      tree = create(h(Bar));
    });
    // The bar opens without records, and reads them once the app is idle.
    expect(shown).toBeNull();
    expect(sharedProgress).not.toHaveBeenCalled();
    expect(idle).toHaveLength(1);
    await act(() => idle.shift()?.());
    expect(sharedProgress).toHaveBeenCalledTimes(1);
    expect(shown).toEqual([1]);

    // An edit: the bar keeps the records it had and reads the history again later.
    historyVersion = 2;
    await act(() => tree?.update(h(Bar)));
    expect(sharedProgress).toHaveBeenCalledTimes(1);
    expect(shown).toEqual([1]);
    await act(() => idle.shift()?.());
    expect(sharedProgress).toHaveBeenLastCalledWith("store", 2);
    expect(shown).toEqual([2]);

    // Another screen read the index for the next edit already: the bar takes it at once.
    historyVersion = 3;
    sharedProgress("store", 3);
    await act(() => tree?.update(h(Bar)));
    expect(shown).toEqual([3]);
    expect(idle).toHaveLength(0);

    // On a tab that shows no records, an edit reads nothing, now or later.
    historyVersion = 4;
    await act(() => tree?.update(h(Bar, { mode: "history" })));
    expect(idle).toHaveLength(0);
    // Nor does one made on a screen over the tabs, until the tabs are back on show.
    focused = false;
    await act(() => tree?.update(h(Bar)));
    expect(idle).toHaveLength(0);
    expect(shown).toEqual([3]);
    focused = true;
    await act(() => {
      for (const entry of listeners) if (entry.type === "focus") entry.listener();
    });
    expect(idle).toHaveLength(1);
    await act(() => idle.shift()?.());
    expect(shown).toEqual([4]);

    // The Progress header reuses the cache and catches up if the screen warms it after render.
    await act(() => tree?.update(h(Bar, { mode: "progress" })));
    expect(shownStrength).toEqual(["strength-4"]);
    expect(idle).toHaveLength(0);
    historyVersion = 5;
    await act(() => tree?.update(h(Bar, { mode: "progress" })));
    expect(shownStrength).toBeUndefined();
    expect(idle).toHaveLength(1);
    const warmed = snapshot(5);
    built.set(5, warmed);
    await act(() => idle.shift()?.());
    expect(shownStrength).toBe(warmed.index.exercises);
    // Progress reads the records too, to mark the lifts that set them.
    expect(shown).toEqual([5]);

    // Switching tabs reads nothing again: every tab draws its marks from the same weeks.
    const before = reads;
    for (const mode of ["train", "history", "progress"] as const) {
      await act(() => tree?.update(h(Bar, { mode })));
      expect(shown).toEqual([5]);
      expect(shownStrength).toBe(warmed.index.exercises);
    }
    expect(reads).toBe(before);
  } finally {
    await act(() => tree?.unmount());
    vi.unstubAllGlobals();
  }
});
