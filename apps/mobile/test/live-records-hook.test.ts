import { act, createElement as h } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";

// The progress index read for each history version, and the live workout's records judged
// against it.
let historyVersion = 1;
const built = new Map<number, { index: string }>();
const sharedProgress = vi.fn(() => {
  const data = { index: `finished workouts v${historyVersion}` };
  built.set(historyVersion, data);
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
const liveWorkoutRecords = vi.fn(
  (_store: unknown, progress: { index: string }, tree: { id: string }) => [
    { judged: progress.index, tree: tree.id },
  ],
);
vi.mock("../src/data/read.ts", () => ({
  cachedProgress: (_store: unknown, version: number) => built.get(version) ?? null,
  sharedProgress: () => sharedProgress(),
  liveWorkoutRecords: (store: unknown, progress: { index: string }, tree: { id: string }) =>
    liveWorkoutRecords(store, progress, tree),
}));

const { useLiveRecords } = await import("../src/data/queries.ts");

let shown: unknown = "unset";
function Records({ tree }: { tree: { id: string } | undefined }) {
  // biome-ignore lint/suspicious/noExplicitAny: a stand-in tree.
  shown = useLiveRecords(tree as any);
  return null;
}

let renderer: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(() => renderer?.unmount());
  vi.unstubAllGlobals();
});

it("waits for idle to read a cold history, and judges each logged set without reading again", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const first = { id: "one set logged" };
  await act(() => {
    renderer = create(h(Records, { tree: first }));
  });
  // Not known yet (rather than "no records"), and nothing read in the render.
  expect(shown).toBeNull();
  expect(sharedProgress).not.toHaveBeenCalled();
  expect(idle).toHaveLength(1);
  await act(() => idle.shift()?.());
  expect(sharedProgress).toHaveBeenCalledTimes(1);
  expect(shown).toEqual([{ judged: "finished workouts v1", tree: "one set logged" }]);

  // Logging another set changes the tree, not the history: judged again from the same index.
  const second = { id: "two sets logged" };
  await act(() => renderer?.update(h(Records, { tree: second })));
  expect(shown).toEqual([{ judged: "finished workouts v1", tree: "two sets logged" }]);
  expect(sharedProgress).toHaveBeenCalledTimes(1);
  expect(idle).toHaveLength(0);
  // The same tree isn't judged twice.
  const calls = liveWorkoutRecords.mock.calls.length;
  await act(() => renderer?.update(h(Records, { tree: second })));
  expect(liveWorkoutRecords.mock.calls.length).toBe(calls);
  // A sync pull changes the history: the last index stays in use, so the records never drop out,
  // until the idle read catches up.
  historyVersion = 2;
  await act(() => renderer?.update(h(Records, { tree: second })));
  expect(shown).toEqual([{ judged: "finished workouts v1", tree: "two sets logged" }]);
  expect(idle).toHaveLength(1);
  await act(() => idle.shift()?.());
  expect(shown).toEqual([{ judged: "finished workouts v2", tree: "two sets logged" }]);
});

it("reads nothing without a workout in progress", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  historyVersion = 3;
  sharedProgress.mockClear();
  await act(() => {
    renderer = create(h(Records, { tree: undefined }));
  });
  expect(shown).toBeNull();
  expect(idle).toHaveLength(0);
});
