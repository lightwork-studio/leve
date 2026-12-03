import { act, createElement as h } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";

// The data version the app is on, and the progress index read for each version so far.
let historyVersion = 1;
const built = new Map<number, { index: { version: number } }>();
const sharedProgress = vi.fn((_store: unknown, version: number) => {
  const data = built.get(version) ?? { index: { version } };
  built.set(version, data);
  return data;
});
const idle: (() => void)[] = [];

vi.mock("expo-router", () => ({ useNavigation: () => ({}) }));
vi.mock("../src/data/app-data.tsx", () => ({
  useAppData: () => ({ store: "store", historyVersion }),
}));
vi.mock("../src/ui/when-idle.ts", () => ({
  whenIdle: (fn: () => void) => {
    idle.push(fn);
    return () => {
      const at = idle.indexOf(fn);
      if (at >= 0) idle.splice(at, 1);
    };
  },
}));
vi.mock("../src/model/progress.ts", () => ({
  // Workout "w" holds one record, marked with the version of the index it came from.
  heldRecords: (index: { version: number }, id: string) => ({
    records: id === "w" ? [{ exerciseId: "bench", version: index.version }] : [],
    firsts: new Set(),
  }),
  recordsByWorkout: () => new Map(),
}));
vi.mock("../src/data/read.ts", () => ({
  cachedProgress: (_store: unknown, version: number) => built.get(version) ?? null,
  sharedProgress: (store: unknown, version: number) => sharedProgress(store, version),
}));

const { useWorkoutRecords } = await import("../src/data/queries.ts");

let shown: readonly unknown[] = [];
function Records({ id, ended = true }: { id: string; ended?: boolean }) {
  shown = useWorkoutRecords(id, ended).records;
  return null;
}

let tree: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(() => tree?.unmount());
  vi.unstubAllGlobals();
});

it("reads a workout's records at idle when the history is cold, keeping the last ones meanwhile", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await act(() => {
    tree = create(h(Records, { id: "w" }));
  });
  // Opened cold: no records yet and no whole-history read in the render.
  expect(shown).toEqual([]);
  expect(sharedProgress).not.toHaveBeenCalled();
  expect(idle).toHaveLength(1);
  await act(() => idle.shift()?.());
  expect(sharedProgress).toHaveBeenCalledTimes(1);
  expect(shown).toEqual([{ exerciseId: "bench", version: 1 }]);

  // An edit makes the index cold again: the records stay up until the idle read catches up.
  historyVersion = 2;
  await act(() => tree?.update(h(Records, { id: "w" })));
  expect(shown).toEqual([{ exerciseId: "bench", version: 1 }]);
  expect(sharedProgress).toHaveBeenCalledTimes(1);
  await act(() => idle.shift()?.());
  expect(shown).toEqual([{ exerciseId: "bench", version: 2 }]);

  // Another workout never shows this one's records, and one without records shows none.
  await act(() => tree?.update(h(Records, { id: "other" })));
  expect(shown).toEqual([]);
  expect(idle).toHaveLength(0);
});

it("reads nothing for a workout still in progress", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  historyVersion = 3;
  sharedProgress.mockClear();
  await act(() => {
    tree = create(h(Records, { id: "w", ended: false }));
  });
  expect(shown).toEqual([]);
  expect(idle).toHaveLength(0);
  expect(sharedProgress).not.toHaveBeenCalled();
});
