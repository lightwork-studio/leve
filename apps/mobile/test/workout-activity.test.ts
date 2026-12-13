import { afterEach, describe, expect, it, vi } from "vitest";
import { activityDelivery } from "../src/activity/delivery.ts";
import {
  type ActivityFrame,
  type ActivityMemory,
  buildActivityMemory,
  framePublisher,
  logActionDelta,
  type WorkoutContent,
  workoutSession,
} from "../src/activity/session.ts";
import {
  clearLiveActivityReps,
  readLiveActivityReps,
  readLiveActivityRest,
} from "../src/data/live-activity-rest";

vi.mock("../src/data/live-activity-rest", () => ({
  readLiveActivityRest: vi.fn(() => null),
  readLiveActivityReps: vi.fn(() => null),
  clearLiveActivityReps: vi.fn(),
}));

function frame(): ActivityFrame {
  return {
    workoutId: "session-A",
    selection: "set-A",
    binding: "session-A/set-A/version-1/50x8",
    act: vi.fn(() => true),
    display: {
      title: "Push A",
      exercise: "Press",
      set: "Set 2",
      compact: "50×8",
      measurements: "50 kg × 8 reps",
      previous: "47.5 × 8",
      volume: "400 kg",
      started: 1,
      done: 1,
      total: 3,
      restStart: 0,
      restEnd: 0,
      interactive: true,
      canLog: true,
      reps: 8,
      repsLead: "50 kg × ",
      repsDelta: 0,
      finish: false,
      appearance: "system",
    },
  };
}
/** What the phone keeps across launches: the workout it last showed an activity for. */
function phoneMemory(): ActivityMemory {
  let shown: string | undefined;
  return {
    shown: () => shown,
    remember: (id) => {
      shown = id;
    },
    forget: () => {
      shown = undefined;
    },
  };
}
function harness(scheme = "leve-preview") {
  const memory = phoneMemory();
  const handle = {
    getId: () => "island-A",
    update: vi.fn(async (_props: WorkoutContent) => {}),
    end: vi.fn(async (_policy: "immediate") => {
      visible = false;
    }),
  };
  let visible = true;
  const factory = {
    getInstances: () => (visible ? [handle] : []),
    start: vi.fn((_props: WorkoutContent, _url: string, _stale?: Date) => {
      visible = true;
      return handle;
    }),
  };
  return {
    handle,
    factory,
    memory,
    session: workoutSession(factory, scheme, memory),
    dismiss: () => {
      visible = false;
    },
  };
}

describe("workout Live Activity", () => {
  it.each([
    ["leve-dev", "leve-dev:///workout/active", "leve-dev:///workout/finish"],
    ["leve-preview", "leve-preview:///workout/active", "leve-preview:///workout/finish"],
    ["leve", "leve:///workout/active", "leve:///workout/finish"],
  ])("routes the activity and its Finish button back to %s", async (scheme, active, finish) => {
    const { factory, handle, session } = harness(scheme);
    await session.publish(null);
    const next = frame();
    await session.publish(next);
    expect(factory.start.mock.calls[0]?.[1]).toBe(active);
    expect(factory.start.mock.calls[0]?.[0].openUrl).toBe(active);
    await session.publish({ ...next, display: { ...next.display, finish: true } });
    expect(handle.update.mock.calls[0]?.[0].openUrl).toBe(finish);
  });
  it("clears orphaned displays, shares only presentation fields, and ends the activity when the workout disappears", async () => {
    const { handle, factory, session } = harness();
    await session.publish(null);
    const next = frame();
    await session.publish(next);
    expect(handle.end).toHaveBeenCalledExactlyOnceWith("immediate");
    const content = factory.start.mock.calls[0]?.[0];
    expect(content).toEqual({
      ...next.display,
      token: expect.any(String),
      openUrl: "leve-preview:///workout/active",
    });
    expect(JSON.stringify(content)).not.toContain("session-A");
    await session.publish(next);
    expect(handle.update).not.toHaveBeenCalled();
    await session.publish(null);
    expect(handle.end).toHaveBeenCalledTimes(2);
    session.interact("island-A", `${content?.token}:log`);
    expect(next.act).not.toHaveBeenCalled();
  });
  it("rejects duplicate logs, old activities and taps on an identical-looking previous set", async () => {
    const { factory, session, handle } = harness();
    await session.publish(null);
    const next = frame();
    await session.publish(next);
    const first = `${factory.start.mock.calls[0]?.[0].token}:log`;
    session.interact("foreign", first);
    expect(next.act).not.toHaveBeenCalled();
    session.interact("island-A", first);
    session.interact("island-A", first);
    expect(next.act).toHaveBeenCalledExactlyOnceWith("log", 0);
    const second = { ...next, selection: "set-B", binding: "set-B/v1", act: vi.fn(() => true) };
    const updating = session.publish(second);
    session.interact("island-A", first);
    await updating;
    session.interact("island-A", first);
    expect(second.act).not.toHaveBeenCalled();
    session.interact("island-A", `${handle.update.mock.calls[0]?.[0].token}:log`);
    expect(second.act).toHaveBeenCalledExactlyOnceWith("log", 0);
  });
  it("leaves rest controls to the native intent and blocks Log until the deadline", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(100_000);
      const { factory, session } = harness();
      await session.publish(null);
      const next = frame();
      Object.assign(next.display, { restStart: 90_000, restEnd: 115_000 });
      await session.publish(next);
      const start = factory.start.mock.calls[0];
      if (!start) throw Error("Missing resting activity");
      const [props, , stale] = start;
      expect(stale?.getTime()).toBe(115_000);
      for (const action of ["log", "more", "less", "skip"])
        session.interact("island-A", `${props.token}:${action}`);
      vi.setSystemTime(115_001);
      session.interact("island-A", `${props.token}:more`);
      session.interact("island-A", `${props.token}:log`);
      expect(next.act).toHaveBeenCalledExactlyOnceWith("log", 0);
    } finally {
      vi.useRealTimers();
    }
  });
  it.each([100_001, 115_001])(
    "accepts the visible Log ticket after rest ends at %s",
    async (end) => {
      const { session, handle } = harness();
      const next = frame();
      vi.useFakeTimers();
      try {
        vi.setSystemTime(100_000);
        await session.publish({
          ...next,
          display: { ...next.display, restStart: 90_000, restEnd: 115_000 },
        });
        const token = handle.update.mock.calls[0]?.[0].token;
        if (!token) throw Error("Missing published ticket");
        vi.setSystemTime(end);
        await session.publish(next);
        expect(session.interact(handle.getId(), `${token}:more`)).toBe(false);
        expect(session.interact(handle.getId(), `${token}:log`)).toBe(true);
        expect(next.act).toHaveBeenCalledExactlyOnceWith("log", 0);
      } finally {
        vi.useRealTimers();
      }
    },
  );
  it.each(["suspended", "restarted"])(
    "accepts Log after native Skip with the app %s",
    async (mode) => {
      vi.useFakeTimers();
      try {
        vi.setSystemTime(100_000);
        const { session, handle, factory, memory } = harness();
        const next = frame();
        await session.publish({
          ...next,
          display: { ...next.display, restKey: "rest", restStart: 90_000, restEnd: 115_000 },
        });
        const shown = handle.update.mock.calls[0]?.[0].token;
        if (!shown) throw Error("Missing rest ticket");
        const parts = shown.split(".");
        parts[3] = "0";
        const log = `${parts.join(".")}:log`;
        const receiver =
          mode === "restarted" ? workoutSession(factory, "leve-preview", memory) : session;
        if (mode === "restarted") await receiver.publish(next);

        expect(receiver.interact(handle.getId(), `${shown}:log`)).toBe(false);
        if (mode === "suspended") {
          vi.mocked(readLiveActivityRest).mockImplementation((key) =>
            key === "rest" ? { start: 0, end: 0 } : null,
          );
        }
        expect(receiver.interact(handle.getId(), log)).toBe(true);
        expect(receiver.interact(handle.getId(), log)).toBe(true);
        expect(next.act).toHaveBeenCalledExactlyOnceWith("log", 0);
      } finally {
        vi.mocked(readLiveActivityRest).mockReset();
        vi.useRealTimers();
      }
    },
  );
  it.each(["dropped", "displayed"])(
    "accepts the visible Log ticket when an intermediate rest update is %s",
    async (mode) => {
      const { session, handle } = harness();
      const next = frame();
      const resting = { ...next, display: { ...next.display, restEnd: Date.now() + 90_000 } };
      await session.publish(resting);
      const shown = handle.update.mock.calls[0]?.[0].token;
      if (!shown) throw Error("Missing rest ticket");
      const adjusting = session.publish({
        ...resting,
        display: { ...resting.display, restEnd: resting.display.restEnd + 15_000 },
      });
      if (mode === "displayed") await adjusting;
      await session.publish(next);
      await adjusting;
      const log = shown.replace(/\.\d+\.([^.]+)$/, ".0.$1");
      expect(handle.update).toHaveBeenCalledTimes(mode === "displayed" ? 3 : 2);
      expect(session.interact(handle.getId(), `${log}:log`)).toBe(true);
      expect(next.act).toHaveBeenCalledExactlyOnceWith("log", 0);
    },
  );
  it("recovers the identical unlogged set after relaunch and accepts the old tap exactly once", async () => {
    const { session, handle, factory, memory } = harness();
    const next = frame();
    await session.publish(next);
    const old = handle.update.mock.calls[0]?.[0].token;
    const resumed = workoutSession(factory, "leve-preview", memory);
    await resumed.publish(next);
    resumed.interact(handle.getId(), `${old}:log`);
    resumed.interact(handle.getId(), `${old}:log`);
    expect(next.act).toHaveBeenCalledExactlyOnceWith("log", 0);
    expect(factory.start).not.toHaveBeenCalled();
    expect(handle.end).not.toHaveBeenCalled();
  });
  it("keeps a dismissed workout hidden after process replacement", async () => {
    const { factory, session, memory, dismiss } = harness();
    dismiss();
    await session.publish(null);
    await session.publish(frame());
    expect(factory.start).toHaveBeenCalledOnce();
    dismiss();
    const resumed = workoutSession(factory, "leve-preview", memory);
    await resumed.publish(frame());
    expect(factory.start).toHaveBeenCalledOnce();
    await resumed.publish({ ...frame(), workoutId: "new workout" });
    expect(factory.start).toHaveBeenCalledTimes(2);
  });
  it("starts an activity for a workout that was already running when the app launched", async () => {
    const { factory, memory, dismiss } = harness();
    // Begun before this launch (or before Live Activities shipped), so it never had one.
    dismiss();
    const launched = workoutSession(factory, "leve-preview", memory);
    await launched.publish(frame());
    expect(factory.start).toHaveBeenCalledOnce();
    expect(factory.start.mock.calls[0]?.[1]).toBe("leve-preview:///workout/active");
    // Once shown and then dismissed, the next launch leaves it hidden.
    dismiss();
    await workoutSession(factory, "leve-preview", memory).publish(frame());
    expect(factory.start).toHaveBeenCalledOnce();
  });
  it("keeps an activity left from an earlier build hidden once it is dismissed", async () => {
    // Visible at launch, though this phone has no record of showing it.
    const { factory, memory, dismiss } = harness();
    await workoutSession(factory, "leve-preview", memory).publish(frame());
    expect(factory.start).not.toHaveBeenCalled();
    dismiss();
    await workoutSession(factory, "leve-preview", memory).publish(frame());
    expect(factory.start).not.toHaveBeenCalled();
  });
  it("brings the workout's activity back after an app update ended it mid-workout", async () => {
    // The device preference the phone keeps across launches and updates.
    let stored: unknown;
    const preference = {
      read: () => stored,
      write: (value: string) => {
        stored = value;
      },
    };
    const { factory, dismiss } = harness();
    dismiss();
    await workoutSession(factory, "leve-preview", buildActivityMemory(preference, "41")).publish(
      frame(),
    );
    expect(factory.start).toHaveBeenCalledOnce();
    // Installing build 42 ends the activity; the workout is still running when Leve opens.
    dismiss();
    await workoutSession(factory, "leve-preview", buildActivityMemory(preference, "42")).publish(
      frame(),
    );
    expect(factory.start).toHaveBeenCalledTimes(2);
    // Dismissed on build 42, it stays away on build 42's later launches.
    dismiss();
    await workoutSession(factory, "leve-preview", buildActivityMemory(preference, "42")).publish(
      frame(),
    );
    expect(factory.start).toHaveBeenCalledTimes(2);
  });
  it("shows a workout again after the update that first records the build", async () => {
    // Earlier builds kept the bare workout ID, so its build is unknown.
    let stored: unknown = "session-A";
    const memory = buildActivityMemory(
      {
        read: () => stored,
        write: (value) => {
          stored = value;
        },
      },
      "42",
    );
    expect(memory.shown()).toBeUndefined();
    memory.remember("session-A");
    expect(memory.shown()).toBe("session-A");
    memory.forget();
    expect(memory.shown()).toBeUndefined();
    expect(stored).toBe("");
  });
  it("shows the workout again on a later launch when Leve ended its activity itself", async () => {
    const { factory, memory, session } = harness();
    await session.publish(null);
    await session.publish(frame());
    expect(factory.start).toHaveBeenCalledOnce();
    // The next launch can't open the workout's data, so it ends the activity it found.
    await workoutSession(factory, "leve-preview", memory).publish(null, true);
    // The launch after that can, and the workout is still running.
    await workoutSession(factory, "leve-preview", memory).publish(frame());
    expect(factory.start).toHaveBeenCalledTimes(2);
  });
  it("shows the workout again after a relaunch only if Leve, not the user, ended its activity", async () => {
    // Leve ends it (the workout's data closed), then the app is killed mid-workout.
    const ended = harness();
    await ended.session.publish(frame());
    await ended.session.publish(null);
    await workoutSession(ended.factory, "leve-preview", ended.memory).publish(frame());
    expect(ended.factory.start).toHaveBeenCalledOnce();
    // The user dismisses it first: nothing Leve does afterwards brings it back.
    const dismissed = harness();
    dismissed.dismiss();
    await dismissed.session.publish(frame());
    dismissed.dismiss();
    await dismissed.session.publish(null);
    await workoutSession(dismissed.factory, "leve-preview", dismissed.memory).publish(frame());
    expect(dismissed.factory.start).toHaveBeenCalledOnce();
  });
  it("tries again on a later launch when iOS refused the start in the background", async () => {
    const { factory, memory, dismiss } = harness();
    dismiss();
    factory.start.mockImplementationOnce(() => {
      throw Error("background");
    });
    await workoutSession(factory, "leve-preview", memory).publish(frame());
    expect(memory.shown()).toBeUndefined();
    await workoutSession(factory, "leve-preview", memory).publish(frame());
    expect(factory.start).toHaveBeenCalledTimes(2);
  });
  it("retries an unavailable foreground start and respects dismissal for that workout only", async () => {
    const { factory, session, dismiss } = harness();
    await session.publish(null);
    const next = frame();
    factory.start.mockImplementationOnce(() => {
      throw Error("background");
    });
    await session.publish(next);
    await session.publish(next, true);
    expect(factory.start).toHaveBeenCalledTimes(2);
    dismiss();
    await session.publish({ ...next, selection: "set-B" });
    expect(factory.start).toHaveBeenCalledTimes(2);
    await session.publish({ ...next, workoutId: "session-B" });
    expect(factory.start).toHaveBeenCalledTimes(3);
  });
});

/** A Lock Screen that can show several activities, as ActivityKit can. */
function lockScreen() {
  const shown = new Map<string, ReturnType<typeof activity>>();
  function activity(id: string) {
    return {
      getId: () => id,
      update: vi.fn(async (_props: WorkoutContent) => {}),
      end: vi.fn(async (_policy: "immediate") => {
        shown.delete(id);
      }),
    };
  }
  const show = (id: string) => {
    const shownActivity = activity(id);
    shown.set(id, shownActivity);
    return shownActivity;
  };
  let started = 0;
  let hidden = false;
  const factory = {
    getInstances: () => (hidden ? [] : [...shown.values()]),
    start: vi.fn((_props: WorkoutContent, _url: string, _stale?: Date) =>
      show(`started-${++started}`),
    ),
  };
  return {
    factory,
    memory: phoneMemory(),
    show,
    shownIds: () => [...shown.keys()],
    /** iOS leaves the activity out of the lookups while this runs, though it stays on screen. */
    async hiddenDuring(run: () => Promise<unknown>) {
      hidden = true;
      try {
        await run();
      } finally {
        hidden = false;
      }
    },
  };
}

describe("a finished workout's Live Activity", () => {
  it("keeps updating an activity a lookup lost mid-workout, then ends it", async () => {
    const screen = lockScreen();
    const session = workoutSession(screen.factory, "leve-preview", screen.memory);
    await session.publish(null);
    const first = frame();
    await session.publish(first);
    expect(screen.shownIds()).toEqual(["started-1"]);
    await screen.hiddenDuring(() =>
      session.publish({ ...first, selection: "set-B", binding: "session-A/set-B/version-1/50x8" }),
    );
    const next = { ...first, selection: "set-C", binding: "session-A/set-C/version-1/50x8" };
    await session.publish(next);
    expect(screen.factory.start).toHaveBeenCalledOnce();
    expect(screen.factory.getInstances()[0]?.update).toHaveBeenCalledOnce();
    // The workout is saved: the activity it had goes, and a later launch may show a new one.
    await session.publish(null);
    expect(screen.shownIds()).toEqual([]);
    expect(screen.memory.shown()).toBeUndefined();
  });

  it("ends when the workout is saved while a lookup misses it", async () => {
    const screen = lockScreen();
    const session = workoutSession(screen.factory, "leve-preview", screen.memory);
    await session.publish(null);
    await session.publish(frame());
    await screen.hiddenDuring(() => session.publish(null));
    expect(screen.shownIds()).toEqual([]);
  });

  it("ends an activity left beside the one a background Log adopted", async () => {
    const screen = lockScreen();
    // Two activities survived Leve's process, and iOS relaunches it in the background for a Log.
    screen.show("left-over");
    const tapped = screen.show("tapped");
    const session = workoutSession(screen.factory, "leve-preview", screen.memory);
    expect(await session.adoptExisting(frame(), "tapped")).toBe(true);
    const logged = { ...frame(), selection: "set-B", binding: "session-A/set-B/version-1/50x8" };
    await session.publish(logged);
    expect(screen.shownIds()).toEqual(["tapped"]);
    expect(tapped.update).toHaveBeenCalledOnce();
    await session.publish(null);
    expect(screen.shownIds()).toEqual([]);
  });

  it("clears a leftover activity when Leve comes back with no workout running", async () => {
    const screen = lockScreen();
    const session = workoutSession(screen.factory, "leve-preview", screen.memory);
    await session.publish(null);
    screen.memory.remember("session-A");
    screen.show("left-over");
    // Back in the foreground, Leve sends its frame again.
    await session.publish(null, true);
    expect(screen.shownIds()).toEqual([]);
    expect(screen.memory.shown()).toBeUndefined();
  });
});

it.each(["same", "changed", "expired"] as const)(
  "drains a %s tap queued before JS is ready",
  async (scenario) => {
    const { session, handle, factory } = harness();
    const before = frame();
    await session.publish(before);
    const token = handle.update.mock.calls[0]?.[0].token;
    if (!token) throw Error("Missing published ticket");
    const tap = {
      id: "tap",
      source: handle.getId(),
      target: `${token}:log`,
      timestamp: Date.now() - (scenario === "expired" ? 121_000 : 20_000),
      reviewOnly: false,
    };
    const records = [tap];
    const acknowledgements = vi.fn();
    let active = false;
    const review = vi.fn();
    const clearLeveLogReview = vi.fn(async () => {});
    const inbox = {
      pendingLeveActivityTaps: async () => records.slice(),
      async finishLeveActivityTap(id: string, applied: boolean, reviewed: boolean) {
        acknowledgements(id, applied, reviewed);
        if (applied || reviewed) records.pop();
        else tap.reviewOnly = true;
      },
      takeLeveReviewRequest: () => false,
      clearLeveLogReview,
    };
    const after = frame();
    if (scenario === "changed") after.binding = "set-A/version-2/50x10";
    const restored = activityDelivery(
      workoutSession(factory, "leve-preview", phoneMemory()),
      inbox,
      () => active,
      review,
    );
    await restored.drain();
    expect(records).toHaveLength(1);
    await restored.publish(after);
    expect(acknowledgements).toHaveBeenCalledExactlyOnceWith("tap", scenario === "same", false);
    expect(review).not.toHaveBeenCalled();
    expect(clearLeveLogReview).not.toHaveBeenCalled();
    active = true;
    // Rejecting a recovered ticket while in the background survives another process exit.
    const reopened = activityDelivery(
      workoutSession(factory, "leve-preview", phoneMemory()),
      inbox,
      () => active,
      review,
    );
    await reopened.publish(frame());
    expect(records).toHaveLength(0);
    expect(clearLeveLogReview).toHaveBeenCalledOnce();
    expect(review).toHaveBeenCalledTimes(scenario === "same" ? 0 : 1);
    if (scenario !== "same") expect(acknowledgements).toHaveBeenLastCalledWith("tap", false, true);
    expect(after.act).toHaveBeenCalledTimes(scenario === "same" ? 1 : 0);
  },
);

it("opens the requested foreground review even when the native inbox cannot be read", async () => {
  const { session } = harness();
  const review = vi.fn();
  const clearLeveLogReview = vi.fn(async () => {});
  const delivery = activityDelivery(
    session,
    {
      pendingLeveActivityTaps: async () => {
        throw Error("unavailable");
      },
      finishLeveActivityTap: vi.fn(),
      takeLeveReviewRequest: () => true,
      clearLeveLogReview,
    },
    () => true,
    review,
  );
  await delivery.publish(frame());
  expect(review).toHaveBeenCalledOnce();
  // Log comes back on the Lock Screen only once the waiting taps can be handled.
  expect(clearLeveLogReview).not.toHaveBeenCalled();
});

it("still hands waiting taps to review when the Lock Screen Review can't be cleared", async () => {
  const { session } = harness();
  const review = vi.fn();
  const finishLeveActivityTap = vi.fn(async () => {});
  const delivery = activityDelivery(
    session,
    {
      pendingLeveActivityTaps: async () => [
        { id: "tap", source: "x", target: "y", timestamp: Date.now(), reviewOnly: true },
      ],
      finishLeveActivityTap,
      takeLeveReviewRequest: () => false,
      clearLeveLogReview: async () => {
        throw Error("unavailable");
      },
    },
    () => true,
    review,
  );
  await delivery.publish(frame());
  expect(review).toHaveBeenCalledOnce();
  expect(finishLeveActivityTap).toHaveBeenCalledExactlyOnceWith("tap", false, true);
});

describe("shared frame publisher", () => {
  it("gives every surface the same ticket and logs a set only once across them", async () => {
    const frames = framePublisher();
    const island = harness();
    const other = harness();
    const first = workoutSession(island.factory, "leve-preview", island.memory, frames);
    const second = workoutSession(other.factory, "leve-preview", other.memory, frames);
    const next = frame();
    await first.publish(next);
    await second.publish(next);
    const token = island.handle.update.mock.calls[0]?.[0].token;
    expect(other.handle.update.mock.calls[0]?.[0].token).toBe(token);
    expect(first.interact("island-A", `${token}:log`)).toBe(true);
    expect(second.interact("island-A", `${token}:log`)).toBe(true);
    expect(next.act).toHaveBeenCalledExactlyOnceWith("log", 0);
  });
  it("issues and honours tickets for a surface without an ActivityKit handle", async () => {
    const frames = framePublisher();
    const island = harness();
    // The person dismissed the workout's Live Activity.
    island.dismiss();
    island.memory.remember("session-A");
    const activity = workoutSession(island.factory, "leve-preview", island.memory, frames);
    const next = frame();
    await activity.publish(next);
    expect(island.factory.start).not.toHaveBeenCalled();
    // Another surface shows the same frame.
    const scheduled = frames.set(next);
    const ticket = await frames.ticket(next, scheduled);
    if (!ticket) throw Error("Missing ticket");
    frames.shown(next, ticket, scheduled);
    expect(activity.interact("island-A", `${ticket.token}:log`)).toBe(false);
    expect(frames.interact(`${ticket.token}:log`)).toBe(true);
    expect(frames.interact(`${ticket.token}:log`)).toBe(true);
    expect(next.act).toHaveBeenCalledExactlyOnceWith("log", 0);
    // A changed set retires the ticket before any surface shows the new one.
    const changed = { ...next, binding: "session-A/set-A/version-2/50x10", act: vi.fn(() => true) };
    frames.set(changed);
    expect(frames.interact(`${ticket.token}:log`)).toBe(false);
    expect(changed.act).not.toHaveBeenCalled();
  });
  it("keeps a newer frame another surface shows when a slow Live Activity update finishes late", async () => {
    const frames = framePublisher();
    const island = harness();
    const session = workoutSession(island.factory, "leve-preview", island.memory, frames);
    const first = frame();
    await session.publish(first);
    let started = false;
    let release = () => {};
    island.handle.update.mockImplementationOnce(() => {
      started = true;
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    });
    const slow = session.publish({ ...first, selection: "set-B", binding: "set-B/v1" });
    await vi.waitFor(() => expect(started).toBe(true));
    // Another surface shows the next frame, then the person swipes the Live Activity away.
    const third = { ...first, selection: "set-C", binding: "set-C/v1", act: vi.fn(() => true) };
    const scheduled = frames.set(third);
    const ticket = await frames.ticket(third, scheduled);
    if (!ticket) throw Error("Missing ticket");
    frames.shown(third, ticket, scheduled);
    const latest = session.publish(third);
    island.dismiss();
    release();
    await slow;
    await latest;
    expect(frames.interact(`${ticket.token}:log`)).toBe(true);
    expect(third.act).toHaveBeenCalledExactlyOnceWith("log", 0);
  });
  it("keeps another surface's ticket when the Live Activity can't start for a new workout", async () => {
    const frames = framePublisher();
    const island = harness();
    const session = workoutSession(island.factory, "leve-preview", island.memory, frames);
    await session.publish(frame());
    let ending = false;
    let release = () => {};
    island.handle.end.mockImplementationOnce(() => {
      ending = true;
      return new Promise<void>((resolve) => {
        release = () => {
          island.dismiss();
          resolve();
        };
      });
    });
    island.factory.start.mockImplementationOnce(() => {
      throw Error("background");
    });
    const next = { ...frame(), workoutId: "session-B", act: vi.fn(() => true) };
    const publishing = session.publish(next);
    await vi.waitFor(() => expect(ending).toBe(true));
    const scheduled = frames.set(next);
    const ticket = await frames.ticket(next, scheduled);
    if (!ticket) throw Error("Missing ticket");
    frames.shown(next, ticket, scheduled);
    release();
    await publishing;
    expect(island.factory.start).toHaveBeenCalledOnce();
    expect(frames.interact(`${ticket.token}:log`)).toBe(true);
    expect(next.act).toHaveBeenCalledExactlyOnceWith("log", 0);
  });
  it("refuses a ticket minted for a frame that was replaced while it was being made", async () => {
    const frames = framePublisher();
    const next = frame();
    const scheduled = frames.set(next);
    const pending = frames.ticket(next, scheduled);
    frames.set({ ...next, selection: "set-B" });
    expect(await pending).toBeUndefined();
  });
});

it.each([true, false])(
  "handles a recovered Log when the live countdown allows it=%s",
  async (allowed) => {
    const { session, handle } = harness();
    const next = frame();
    await session.publish(next);
    const props = handle.update.mock.calls[0]?.[0];
    if (!props) throw Error("Missing activity ticket");
    const pending = {
      id: "tap",
      source: handle.getId(),
      target: `${props.token}:log`,
      timestamp: Date.now(),
      reviewOnly: false,
    };
    const order: string[] = [];
    const delivery = activityDelivery(
      session,
      {
        pendingLeveActivityTaps: async () => [pending],
        finishLeveActivityTap: async (id, applied) => {
          expect(id).toBe("tap");
          expect(applied).toBe(allowed);
          order.push("acknowledge");
        },
        takeLeveReviewRequest: () => false,
        canLogLeveActivity: () => allowed,
      },
      () => false,
      vi.fn(),
    );
    await delivery.recover(next, handle.getId(), async () => {
      expect(next.act).toHaveBeenCalledExactlyOnceWith("log", 0);
      order.push("publish");
    });
    expect(order).toEqual(allowed ? ["publish", "acknowledge"] : ["acknowledge"]);
    expect(next.act).toHaveBeenCalledTimes(allowed ? 1 : 0);
    expect(handle.update).toHaveBeenCalledOnce();
  },
);

it("times each stage of a Lock Screen Log under fixed names only", async () => {
  const { session, handle } = harness();
  const next = frame();
  await session.publish(next);
  const token = handle.update.mock.calls[0]?.[0].token;
  if (!token) throw Error("Missing activity ticket");
  const logLeveActivityTiming = vi.fn();
  const delivery = activityDelivery(
    session,
    {
      pendingLeveActivityTaps: async () => [
        {
          id: "tap",
          source: handle.getId(),
          target: `${token}:log`,
          timestamp: Date.now() - 40,
          reviewOnly: false,
        },
      ],
      finishLeveActivityTap: async () => {},
      takeLeveReviewRequest: () => false,
      canLogLeveActivity: () => true,
      logLeveActivityTiming,
    },
    () => false,
    vi.fn(),
  );
  await delivery.recover(next, handle.getId(), async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(next.act).toHaveBeenCalledOnce();
  const stages = logLeveActivityTiming.mock.calls.map(([stage]) => stage);
  expect(stages).toEqual(["js tap age", "js apply", "js refresh"]);
  const ms = Object.fromEntries(logLeveActivityTiming.mock.calls);
  expect(ms["js tap age"]).toBeGreaterThanOrEqual(40);
  expect(ms["js refresh"]).toBeGreaterThanOrEqual(15);
  // Nothing from the ticket or the set reaches the log.
  expect(JSON.stringify(logLeveActivityTiming.mock.calls)).not.toContain(token.split(".")[1]);
});

describe("reps adjusted on the Live Activity", () => {
  const digestOf = (token: string | undefined) => token?.split(".")[4];
  async function shown(next: ActivityFrame = frame()) {
    const visible = harness();
    await visible.session.publish(next);
    const token = visible.handle.update.mock.calls.at(-1)?.[0].token;
    if (!token) throw Error("Missing ticket");
    return { ...visible, next, token };
  }
  /** What the widget extension kept for the shown set after −1 and +1. */
  function nativeDelta(token: string, delta: number | null) {
    vi.mocked(readLiveActivityReps).mockImplementation((digest) =>
      digest === digestOf(token) ? delta : null,
    );
  }
  afterEach(() => {
    vi.mocked(readLiveActivityReps).mockReset();
    vi.mocked(clearLiveActivityReps).mockReset();
  });

  it.each([
    ["log", 0],
    ["log+1", 1],
    ["log+5", 5],
    ["log-2", -2],
    ["log-5", -5],
    ["log+6", null],
    ["log-6", null],
    ["log+0", null],
    ["log-0", null],
    ["log+02", null],
    ["log+1.5", null],
    ["log+", null],
    ["log1", null],
    ["logs", null],
    ["fewer", null],
    ["extra", null],
    ["more", null],
    [undefined, null],
  ])("reads the Log action %s as adjustment %s", (action, delta) => {
    expect(logActionDelta(action)).toBe(delta);
  });

  it("logs the count the activity shows, once", async () => {
    const { session, handle, next, token } = await shown();
    nativeDelta(token, 2);
    expect(session.interact(handle.getId(), `${token}:log+2`)).toBe(true);
    expect(session.interact(handle.getId(), `${token}:log+2`)).toBe(true);
    expect(next.act).toHaveBeenCalledExactlyOnceWith("log", 2);
  });

  it("spends the adjustment once Log records it, so opening Leve doesn't type it in again", async () => {
    const keepReps = vi.fn(() => true);
    const { session, handle, next, token } = await shown({ ...frame(), keepReps });
    nativeDelta(token, 2);
    expect(session.interact(handle.getId(), `${token}:log+2`)).toBe(true);
    expect(clearLiveActivityReps).toHaveBeenCalledExactlyOnceWith(digestOf(token));
    // Before the logged set's frame is replaced, the app comes to the foreground.
    expect(session.keepReps()).toBe(false);
    expect(keepReps).not.toHaveBeenCalled();
  });

  it("still logs a Log tap made before −1 and +1 existed", async () => {
    const { session, handle, next, token } = await shown();
    expect(session.interact(handle.getId(), `${token}:log`)).toBe(true);
    expect(next.act).toHaveBeenCalledExactlyOnceWith("log", 0);
  });

  it.each([
    ["drawn before a later +1", 2, "log+1"],
    ["drawn before any −1 or +1", 2, "log"],
    ["made after the app took the adjustment", null, "log+2"],
    ["beyond what −1 and +1 reach", 6, "log+6"],
    ["with a second action", 2, "log+2:log"],
    ["for −1 itself", 2, "fewer"],
  ])("logs nothing for a tap %s", async (_case, delta, action) => {
    const { session, handle, next, token } = await shown();
    nativeDelta(token, delta);
    expect(session.interact(handle.getId(), `${token}:${action}`)).toBe(false);
    expect(next.act).not.toHaveBeenCalled();
  });

  it("never adjusts a set without reps", async () => {
    const timed = frame();
    timed.display = { ...timed.display, reps: null, repsLead: "", measurements: "1:30" };
    const { session, handle, next, token } = await shown(timed);
    nativeDelta(token, 1);
    expect(session.interact(handle.getId(), `${token}:log+1`)).toBe(false);
    expect(next.act).not.toHaveBeenCalled();
    expect(session.interact(handle.getId(), `${token}:log`)).toBe(true);
    expect(next.act).toHaveBeenCalledExactlyOnceWith("log", 0);
  });

  it("keeps the set's ticket digest when the app republishes it, and changes it for another set", async () => {
    // The widget extension restores an adjustment under this digest, so it survives the first
    // republish and not the second.
    const { session, handle, next, token } = await shown();
    await session.publish({ ...next, display: { ...next.display, appearance: "dark" } });
    const republished = handle.update.mock.calls.at(-1)?.[0];
    expect(republished?.token).not.toBe(token);
    expect(digestOf(republished?.token)).toBe(digestOf(token));
    // The app never sends an adjustment of its own.
    expect(republished?.repsDelta).toBe(0);
    await session.publish({ ...next, selection: "set-B", binding: "set-B/v1" });
    expect(digestOf(handle.update.mock.calls.at(-1)?.[0].token)).not.toBe(digestOf(token));
  });

  it("types an adjustment left on the activity into the set's draft, then clears it", async () => {
    const keepReps = vi.fn(() => true);
    const { session, token } = await shown({ ...frame(), keepReps });
    expect(session.keepReps()).toBe(false);
    expect(keepReps).not.toHaveBeenCalled();
    nativeDelta(token, -2);
    expect(session.keepReps()).toBe(true);
    expect(keepReps).toHaveBeenCalledExactlyOnceWith(-2);
    expect(clearLiveActivityReps).toHaveBeenCalledExactlyOnceWith(digestOf(token));
  });

  it("leaves the adjustment on the activity when the app can't take it", async () => {
    const keepReps = vi.fn(() => false);
    const { session, token } = await shown({ ...frame(), keepReps });
    nativeDelta(token, 3);
    expect(session.keepReps()).toBe(false);
    expect(keepReps).toHaveBeenCalledExactlyOnceWith(3);
    expect(clearLiveActivityReps).not.toHaveBeenCalled();
  });

  it("leaves the adjustment while a newer frame is still being published", async () => {
    const keepReps = vi.fn(() => true);
    const { session, next, token } = await shown({ ...frame(), keepReps });
    nativeDelta(token, 1);
    const publishing = session.publish({ ...next, selection: "set-B", binding: "set-B/v1" });
    expect(session.keepReps()).toBe(false);
    await publishing;
    expect(keepReps).not.toHaveBeenCalled();
    expect(clearLiveActivityReps).not.toHaveBeenCalled();
  });

  it("logs nothing from the set once the app took its adjustment, until the draft shows", async () => {
    const keepReps = vi.fn(() => true);
    const { session, handle, next, token } = await shown({ ...frame(), keepReps });
    nativeDelta(token, 2);
    expect(session.keepReps()).toBe(true);
    // The activity was cleared natively; a plain Log on the old frame would record the target.
    nativeDelta(token, null);
    expect(session.interact(handle.getId(), `${token}:log`)).toBe(false);
    expect(session.interact(handle.getId(), `${token}:log+2`)).toBe(false);
    expect(next.act).not.toHaveBeenCalled();
  });

  it("logs the set again once a later frame shows it, even with the same values", async () => {
    const keepReps = vi.fn(() => true);
    const { session, handle, next, token } = await shown({ ...frame(), keepReps });
    nativeDelta(token, 2);
    expect(session.keepReps()).toBe(true);
    nativeDelta(token, null);
    // The draft's frame shows, then the reps are typed back to the count the activity first had.
    await session.publish({ ...next, binding: "set-A/v1 with 12 reps" });
    await session.publish(next);
    const fresh = handle.update.mock.calls.at(-1)?.[0].token;
    if (!fresh) throw Error("Missing ticket");
    expect(digestOf(fresh)).toBe(digestOf(token));
    expect(session.interact(handle.getId(), `${fresh}:log`)).toBe(true);
    expect(next.act).toHaveBeenCalledExactlyOnceWith("log", 0);
  });

  it.each([
    ["the adjustment it shows", 2, true],
    ["a different adjustment", 1, false],
  ])("after a relaunch, logs an old adjusted tap only for %s", async (_case, stored, logs) => {
    const { handle, factory, memory, next, token } = await shown();
    const resumed = workoutSession(factory, "leve-preview", memory);
    await resumed.publish(next);
    nativeDelta(token, stored);
    expect(resumed.interact(handle.getId(), `${token}:log+2`)).toBe(logs);
    expect(resumed.interact(handle.getId(), `${token}:log+2`)).toBe(logs);
    if (logs) expect(next.act).toHaveBeenCalledExactlyOnceWith("log", 2);
    else expect(next.act).not.toHaveBeenCalled();
  });

  it.each([
    ["matches", 2, true],
    ["no longer matches", 1, false],
  ])(
    "logs a recovered adjusted tap without a scene only when the adjustment %s",
    async (_case, stored, logs) => {
      const { session, handle, next, token } = await shown();
      nativeDelta(token, stored);
      const acknowledged: boolean[] = [];
      const delivery = activityDelivery(
        session,
        {
          pendingLeveActivityTaps: async () => [
            {
              id: "tap",
              source: handle.getId(),
              target: `${token}:log+2`,
              timestamp: Date.now(),
              reviewOnly: false,
            },
          ],
          finishLeveActivityTap: async (_id, applied) => {
            acknowledged.push(applied);
          },
          takeLeveReviewRequest: () => false,
          // The extension let the tap through; the app still checks the adjustment.
          canLogLeveActivity: () => true,
        },
        () => false,
        vi.fn(),
      );
      await delivery.recover(next, handle.getId(), async () => {});
      expect(acknowledged).toEqual([logs]);
      if (logs) expect(next.act).toHaveBeenCalledExactlyOnceWith("log", 2);
      else expect(next.act).not.toHaveBeenCalled();
    },
  );
});
