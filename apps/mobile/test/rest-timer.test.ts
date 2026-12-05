import type { DeviceStore } from "@leve/storage";
import { act, createElement } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activityUpdates } from "../src/activity/delivery.ts";
import { readLiveActivityRest } from "../src/data/live-activity-rest";
import {
  adjustRest,
  readWorkoutRest,
  relaunchRestTimer,
  restProgress,
  restTimer,
  useRest,
} from "../src/data/rest-timer.ts";
import { files } from "./support/expo-file-system.ts";

describe("rest timer adjustments", () => {
  const rest = { endsAt: 60000, totalSeconds: 60, label: "Bench Press" };

  it("skips 15 seconds of progress at second two without changing the pace", () => {
    const shortened = adjustRest(rest, -15, 2000);
    expect(shortened.totalSeconds).toBe(60);
    const after = restProgress(shortened, 2000);
    expect(after.left).toBe(43000);
    expect(after.fraction).toBeCloseTo(17 / 60);
    expect(restProgress(shortened, 3000).fraction).toBeCloseTo(18 / 60);
  });

  it("finishes immediately when the reduction exceeds the time left", () => {
    expect(restProgress(adjustRest(rest, -15, 55000), 55000)).toEqual({ left: 0, fraction: 1 });
  });

  it("still extends the interval when time is added", () => {
    const extended = adjustRest(rest, 15, 2000);
    expect(extended.totalSeconds).toBe(75);
    expect(restProgress(extended, 2000).left).toBe(73000);
  });
});

it("never shows more than the configured rest when the screen clock is one tick behind", () => {
  expect(restProgress({ endsAt: 121500, totalSeconds: 120 }, 700)).toEqual({
    left: 120000,
    fraction: 0,
  });
});

vi.mock("../src/data/live-activity-rest", () => ({
  readLiveActivityRest: vi.fn(() => null),
  readLiveActivityReps: vi.fn(() => null),
  clearLiveActivityReps: vi.fn(),
}));

function RestProbe({
  store,
  show,
}: {
  store: DeviceStore;
  show(rest: ReturnType<typeof useRest>): void;
}) {
  show(useRest(store, "workout", 0));
  return null;
}

it("adopts lock-screen changes on resume without echoing background taps", () => {
  const store = {
    get(kind: string) {
      if (kind === "workout") return { content: { endedAt: null } };
      if (kind === "workout_exercise") return { content: { workoutId: "workout" } };
      return { content: { workoutExerciseId: "entry", completedAt: "done" } };
    },
    syncState: () => ({ server: null, account: null, lineage: null }),
    list: () => [{ id: "set", content: { completedAt: "done" } }],
  } as unknown as DeviceStore;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(100_000);
  let view: ReactTestRenderer | undefined;
  let shown: ReturnType<typeof useRest> = null;
  const snapshot = () => shown;
  let active = false;
  const refreshActivity = vi.fn();
  const drain = vi.fn();
  const updates = activityUpdates({
    isActive: () => active,
    refreshRest: restTimer.refresh,
    saveRest: () => restTimer.save(store),
    refreshActivity,
    drain,
  });
  const restTap = { target: "LeveRestChanged" };
  try {
    restTimer.start(store, "workout", "set", 60);
    act(() => {
      view = create(
        createElement(RestProbe, {
          store,
          show: (rest) => {
            shown = rest;
          },
        }),
      );
    });
    const initial = snapshot();
    if (!initial) throw Error("Missing rest");
    let change = { start: 85_000, end: 145_000 };
    vi.mocked(readLiveActivityRest).mockImplementation((key) =>
      key === initial.key ? change : null,
    );
    act(() => updates.interacted(restTap));
    expect(snapshot()).toBe(initial);
    expect(refreshActivity).not.toHaveBeenCalled();
    expect(drain).not.toHaveBeenCalled();
    updates.interacted({ target: "leve1.ticket:log" });
    expect(drain).toHaveBeenCalledOnce();

    active = true;
    act(() => updates.appStateChanged("active"));
    expect(refreshActivity).toHaveBeenCalledOnce();
    expect(snapshot()).toMatchObject({ key: initial.key, endsAt: 145_000, totalSeconds: 60 });
    expect(restTimer.expire(store, initial)).toBe(false);

    change = { start: 0, end: 0 };
    act(() => updates.interacted(restTap));
    expect(refreshActivity).toHaveBeenCalledOnce();
    expect(snapshot()).toBeNull();
    act(() => restTimer.start(store, "workout", "set", 90));
    expect(snapshot()).toMatchObject({ endsAt: 190_000, totalSeconds: 90 });
    expect(snapshot()?.key).not.toBe(initial.key);
  } finally {
    act(() => view?.unmount());
    vi.mocked(readLiveActivityRest).mockReset();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

describe("a rest across a restart", () => {
  const SAVED = "document/leve-rest-timer.json";
  const PREFERENCES = "document/leve-device-preferences.json";
  // One phone's data. Each launch opens it as a new store, as a restarted app does.
  let completedAt = "done";
  let endedAt: string | null = null;
  let account: string | null = null;
  const open = () =>
    ({
      get(kind: string) {
        if (kind === "workout") return { content: { endedAt } };
        if (kind === "workout_exercise") return { content: { workoutId: "workout" } };
        return { content: { workoutExerciseId: "entry", completedAt } };
      },
      syncState: () => ({ server: null, account, lineage: null }),
      list: () => [{ id: "set", content: { completedAt } }],
    }) as unknown as DeviceStore;
  const launch = () => {
    relaunchRestTimer();
    return open();
  };

  beforeEach(() => {
    files.clear();
    completedAt = "done";
    endedAt = null;
    account = null;
    vi.useFakeTimers();
    vi.setSystemTime(100_000);
  });
  afterEach(() => {
    vi.mocked(readLiveActivityRest).mockReset();
    vi.useRealTimers();
  });

  /** A lock-screen tap while Leve is in the background, which iOS then ends. */
  function tapInBackground(store: DeviceStore, change: { start: number; end: number }) {
    const rest = readWorkoutRest(store, "workout");
    if (!rest) throw Error("Missing rest");
    vi.mocked(readLiveActivityRest).mockImplementation((key) => (key === rest.key ? change : null));
    const updates = activityUpdates({
      isActive: () => false,
      refreshRest: restTimer.refresh,
      saveRest: () => restTimer.save(store),
      refreshActivity: vi.fn(),
      drain: vi.fn(),
    });
    updates.interacted({ target: "LeveRestChanged" });
    // The change lived only in that process.
    vi.mocked(readLiveActivityRest).mockReset();
  }

  it("carries on with the same rest when Leve opens again", () => {
    const before = launch();
    restTimer.start(before, "workout", "set", 90);
    const started = readWorkoutRest(before, "workout");
    if (!started) throw Error("Missing rest");
    restTimer.adjust(before, started, 15);
    const adjusted = readWorkoutRest(before, "workout");

    vi.setSystemTime(130_000);
    const after = launch();
    const restored = readWorkoutRest(after, "workout");
    expect(restored).toEqual(adjusted);
    expect(restored).toMatchObject({ endsAt: 205_000, totalSeconds: 105 });
    if (!restored) throw Error("Missing rest");
    expect(restProgress(restored, 130_000).left).toBe(75_000);

    // Skipping it there ends it for the next launch too.
    restTimer.skip(after, "workout", restored.source);
    expect(readWorkoutRest(launch(), "workout")).toBeNull();
  });

  it("lets a later launch skip the rest before anything reads it", () => {
    restTimer.start(launch(), "workout", "set", 90);
    // Finishing or switching workouts ends the rest without reading it first.
    restTimer.skip(launch(), "workout");
    expect(readWorkoutRest(launch(), "workout")).toBeNull();
  });

  it("keeps a lock-screen skip or adjustment made while Leve was in the background", () => {
    const skipped = launch();
    restTimer.start(skipped, "workout", "set", 120);
    tapInBackground(skipped, { start: 0, end: 0 });
    expect(readWorkoutRest(launch(), "workout")).toBeNull();

    const shortened = launch();
    restTimer.start(shortened, "workout", "set", 120);
    tapInBackground(shortened, { start: 100_000, end: 205_000 });
    expect(readWorkoutRest(launch(), "workout")).toMatchObject({
      endsAt: 205_000,
      totalSeconds: 105,
    });
  });

  it("follows a lock-screen tap that no JavaScript saw, which iOS keeps for the next launch", () => {
    restTimer.start(launch(), "workout", "set", 120);
    const key = readWorkoutRest(launch(), "workout")?.key;
    // Skipped, then +15 s on a later rest that ran past its saved end.
    vi.mocked(readLiveActivityRest).mockImplementation((k) =>
      k === key ? { start: 0, end: 0 } : null,
    );
    expect(readWorkoutRest(launch(), "workout")).toBeNull();
    expect(files.get(SAVED)).toBe("");

    restTimer.start(launch(), "workout", "set", 60);
    const later = readWorkoutRest(launch(), "workout");
    vi.mocked(readLiveActivityRest).mockImplementation((k) =>
      k === later?.key ? { start: 100_000, end: 175_000 } : null,
    );
    vi.setSystemTime(165_000);
    expect(readWorkoutRest(launch(), "workout")).toMatchObject({
      endsAt: 175_000,
      totalSeconds: 75,
    });
  });

  it("keeps a new length, and a new sync owner's controls, for the next launch", () => {
    const before = launch();
    restTimer.start(before, "workout", "set", 90);
    const started = readWorkoutRest(before, "workout");
    if (!started) throw Error("Missing rest");
    restTimer.retime(before, started, 120);
    expect(readWorkoutRest(launch(), "workout")).toMatchObject({
      endsAt: 220_000,
      totalSeconds: 120,
    });
    // Signing in keeps the countdown but replaces the controls the activity was given.
    account = "account";
    const signedIn = readWorkoutRest(before, "workout");
    expect(signedIn?.key).not.toBe(started.key);
    expect(readWorkoutRest(launch(), "workout")?.key).toBe(signedIn?.key);
  });

  it("drops a rest that ran out while Leve was closed", () => {
    restTimer.start(launch(), "workout", "set", 60);
    vi.setSystemTime(160_000);
    expect(readWorkoutRest(launch(), "workout")).toBeNull();
    expect(files.get(SAVED) ?? "").toBe("");
  });

  it("doesn't show a rest whose set or workout changed while Leve was closed", () => {
    restTimer.start(launch(), "workout", "set", 60);
    // The set was unlogged and logged again, from another phone.
    completedAt = "later";
    expect(readWorkoutRest(launch(), "workout")).toBeNull();
    completedAt = "done";
    endedAt = "finished";
    expect(readWorkoutRest(launch(), "workout")).toBeNull();
    endedAt = null;
    expect(readWorkoutRest(launch(), "other workout")).toBeNull();
  });

  it("starts without a rest when the saved one can't be read", () => {
    // A write cut short, other shapes, and a rest missing its set.
    for (const saved of ['{"endsAt": 16', "[]", "null", "7", JSON.stringify({ endsAt: 160_000 })]) {
      files.set(SAVED, saved);
      expect(readWorkoutRest(launch(), "workout")).toBeNull();
      expect(files.get(SAVED)).toBe("");
    }
  });

  it("gives the saved rest back only to the first store a launch uses", () => {
    restTimer.start(launch(), "workout", "set", 90);
    const first = launch();
    expect(readWorkoutRest(first, "workout")).not.toBeNull();
    // Opened after it in the same launch, over the same data: starting over, say.
    expect(readWorkoutRest(open(), "workout")).toBeNull();
    expect(readWorkoutRest(first, "workout")).not.toBeNull();
  });

  it("leaves the device preferences alone", () => {
    const preferences = JSON.stringify({ appearance: "dark", "sync.paused": true });
    files.set(PREFERENCES, preferences);
    restTimer.start(launch(), "workout", "set", 60);
    restTimer.skip(launch(), "workout");
    expect(files.get(PREFERENCES)).toBe(preferences);
  });
});
