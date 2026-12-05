import { act, createElement as h } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";

// The data version the app is on, and the progress index read for each version so far.
let historyVersion = 1;
const built = new Map<number, { index: { exercises: { exerciseId: string }[] } }>();
const sharedProgress = vi.fn((_store: unknown, version: number) => {
  const data = built.get(version) ?? { index: { exercises: [{ exerciseId: `v${version}` }] } };
  built.set(version, data);
  return data;
});
const idle: (() => void)[] = [];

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
vi.mock("../src/data/read.ts", () => ({
  cachedProgress: (_store: unknown, version: number) => built.get(version) ?? null,
  sharedProgress: (store: unknown, version: number) => sharedProgress(store, version),
}));

const { useDoneExercises } = await import("../src/data/done-exercises.ts");

let shown: readonly { exerciseId: string }[] = [];
function Done({ wanted }: { wanted: boolean }) {
  shown = useDoneExercises(wanted);
  return null;
}

let tree: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(() => tree?.unmount());
  vi.unstubAllGlobals();
});

it("reads the exercises done at idle when the history is cold, keeping the last ones meanwhile", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await act(() => {
    tree = create(h(Done, { wanted: true }));
  });
  // Opened cold: none yet, and no whole-history read in the render.
  expect(shown).toEqual([]);
  expect(sharedProgress).not.toHaveBeenCalled();
  expect(idle).toHaveLength(1);
  await act(() => idle.shift()?.());
  expect(sharedProgress).toHaveBeenCalledTimes(1);
  expect(shown).toEqual([{ exerciseId: "v1" }]);

  // A change to finished workouts makes the index cold again: the last list stays until idle.
  historyVersion = 2;
  await act(() => tree?.update(h(Done, { wanted: true })));
  expect(shown).toEqual([{ exerciseId: "v1" }]);
  expect(sharedProgress).toHaveBeenCalledTimes(1);
  await act(() => idle.shift()?.());
  expect(shown).toEqual([{ exerciseId: "v2" }]);
  expect(idle).toHaveLength(0);
});

it("reads nothing when not wanted", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  historyVersion = 3;
  sharedProgress.mockClear();
  await act(() => {
    tree = create(h(Done, { wanted: false }));
  });
  expect(shown).toEqual([]);
  expect(idle).toHaveLength(0);
  expect(sharedProgress).not.toHaveBeenCalled();
});
