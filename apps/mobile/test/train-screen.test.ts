/// <reference lib="dom" />
import { act, createElement } from "react";
import { Text, View } from "react-native";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import TrainScreen from "../app/(tabs)/index.tsx";
import { WeekBarFoldContext } from "../src/ui/week-bar-fold.ts";

let reduced = false;
let activeTitle: string | null = "Bench";
let activeRoutine: string | null = null;
let activeId = "w1";
let upNext: { id: string; title: string } | null = null;
// Replaces the two folders of twenty routines each, for the cases that need other groups.
let groupsOverride: unknown[] | null = null;
let reviews: unknown[] = [];
vi.mock("react-native-reanimated", () => ({ useReducedMotion: () => reduced }));
const push = vi.fn();
const change = vi.fn();
vi.mock("expo-router", () => ({ router: { push: (...args: unknown[]) => push(...args) } }));
vi.mock("react-native", () => ({
  useColorScheme: () => "dark",
  Platform: { OS: "web" },
  View: "View",
  Text: "Text",
  StyleSheet: { create: (s: object) => s },
  useWindowDimensions: () => ({ width: 390, height: 844 }),
}));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 30 }) }));
vi.mock("../src/ui/screen.tsx", async () => {
  const { createContext } = await import("react");
  return { TabScreen: "Screen", BarButton: "BarButton", MainActionHeight: createContext(120) };
});
// The slot draws what a screen offers elsewhere; here the offer stays in the tree to be inspected.
vi.mock("../src/ui/main-action.tsx", () => ({ MainAction: "MainAction", BarAction: "BarAction" }));
vi.mock("../src/ui/commit-button.tsx", () => ({ CommitButton: "CommitButton" }));
vi.mock("../src/ui/enter.tsx", () => ({ Enter: "Enter" }));
vi.mock("../src/ui/tap.tsx", () => ({ Tap: "Tap" }));
vi.mock("../src/ui/new-folder-dialog.tsx", () => ({ NewFolderDialog: "Dialog" }));
// A drag block keeps its gesture callbacks in the tree, and draws its grip as a labelled element.
vi.mock("../src/ui/drag-block.tsx", async () => {
  const { createElement } = await import("react");
  return {
    DragBlock: ({
      children,
      ...props
    }: {
      children: (grip: (label: string) => unknown) => never;
    }) =>
      createElement(
        "DragBlock",
        props,
        children((label: string) => createElement("Grip", { accessibilityLabel: label })),
      ),
  };
});
const announce = vi.fn();
vi.mock("../src/ui/focus.ts", () => ({ announce: (text: string) => announce(text) }));
const moveRoutine = vi.fn();
const moveRoutineToFolder = vi.fn();
vi.mock("../src/data/organize-routine.ts", () => ({
  moveRoutine: (...args: unknown[]) => moveRoutine(...args),
  moveRoutineToFolder: (...args: unknown[]) => moveRoutineToFolder(...args),
}));
vi.mock("../src/ui/train-sync-review.tsx", () => ({ TrainSyncReview: "TrainSyncReview" }));
vi.mock("../src/ui/use-now.ts", () => ({ useNow: () => 0 }));
vi.mock("../src/ui/haptics.ts", () => ({
  haptic: { tap: vi.fn(), select: vi.fn(), warning: vi.fn() },
}));
// The sheet keeps its choices in the tree, to be pressed by name.
vi.mock("../src/ui/action-sheet.tsx", () => ({ ActionSheet: "ActionSheet" }));
// Work after feedback runs at once, unless a test holds it to see the busy state first.
let held: (() => void)[] | null = null;
vi.mock("../src/ui/after-feedback.ts", () => ({
  afterFeedback: (run: () => void) => {
    if (held) held.push(run);
    else run();
    return () => {};
  },
}));
const showToast = vi.fn();
vi.mock("../src/ui/notice.tsx", () => ({ showToast: (text: string) => showToast(text) }));
const skipRest = vi.fn();
vi.mock("../src/data/rest-timer.ts", () => ({
  restTimer: { skip: (...args: unknown[]) => skipRest(...args) },
}));
// Each snapshot differs, so the one discarded can be traced to the tap that opened the sheet.
let snapshots = 0;
const snapshot = vi.fn(() => ({ seen: ++snapshots }));
const replace = vi.fn();
vi.mock("../src/data/workout-review.ts", () => ({
  workoutDeletionSnapshot: (...args: unknown[]) => snapshot(...(args as [])),
  replaceReviewedActiveWorkout: (...args: unknown[]) => replace(...args),
}));
vi.mock("../src/ui/icons.tsx", () => ({
  CheckIcon: "Check",
  ChevronIcon: "Chevron",
  EditIcon: "Edit",
  FolderIcon: "Folder",
  ForwardIcon: "Forward",
  GearIcon: "Gear",
  GripIcon: "Grip",
  MoreIcon: "More",
  PlayIcon: "Play",
  PlusIcon: "Plus",
  TrayIcon: "Tray",
}));
const appStore = { name: "store" };
vi.mock("../src/data/app-data.tsx", () => ({ useAppData: () => ({ change, store: appStore }) }));
const beginWorkout = vi.fn();
vi.mock("../src/data/workout-actions.ts", () => ({
  beginWorkout: (...args: unknown[]) => beginWorkout(...args),
}));
vi.mock("../src/data/queries.ts", () => ({
  // The running workout: one set logged of two.
  useLive: () =>
    activeTitle === null
      ? null
      : {
          tree: {
            workout: { content: { title: activeTitle } },
            entries: [
              { sets: [{ content: { completedAt: "x" } }, { content: { completedAt: null } }] },
            ],
          },
        },
  useTrain: () => ({
    settings: { weightUnit: "kg" },
    reviews,
    upNext,
    active:
      activeTitle === null
        ? null
        : { id: activeId, content: { title: activeTitle, routineId: activeRoutine } },
    groups:
      groupsOverride ??
      ["Home", "Gym"].map((id) => ({
        folder: { id, content: { title: id, position: 1 } },
        routines: Array.from({ length: 20 }, (_, i) => ({
          id: String(i),
          title: `Routine ${i + 1}`,
          exerciseNames: i === 0 ? ["Bench Press"] : [],
          exerciseCount: i === 0 ? 1 : 0,
          daysSinceLast: null,
        })),
      })),
  }),
}));

type RoutineGroupLike = { folder: { id: string } | null };

/** Presses the control with this accessibility label. */
/** Presses the control with this accessibility label (the pressable itself, not a wrapper). */
const press = (root: ReactTestRenderer["root"], label: string) =>
  root
    .find((n) => n.props.accessibilityLabel === label && typeof n.props.onPress === "function")
    .props.onPress();
const labelled = (root: ReactTestRenderer["root"], pattern: RegExp) =>
  root
    .findAll((n) => typeof n.type === "string" && pattern.test(n.props.accessibilityLabel ?? ""))
    .map((n) => n.props.accessibilityLabel);

it.each([false, true])(
  "reveals the expanded folder header after layout, renames only open folders, and leaves the main action to the running workout (reduced motion %s)",
  async (preference) => {
    reduced = preference;
    // A routine is up next, but while a workout runs the slot shows that workout instead.
    upNext = { id: "2", title: "Routine 3" };
    change.mockClear();
    push.mockClear();
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    let nextFrame: (() => void) | undefined;
    vi.stubGlobal("requestAnimationFrame", (callback: () => void) => {
      nextFrame = callback;
    });
    let screen: ReactTestRenderer | undefined;
    try {
      // The folded week bar still covers the top 90 pt of the screen.
      const fold = { height: 140, covered: 90, setFolded: () => {} };
      await act(() => {
        screen = create(
          createElement(WeekBarFoldContext.Provider, { value: fold }, createElement(TrainScreen)),
        );
      });
      if (!screen) throw new Error("Train did not mount");
      const root = screen.root;
      const scrollTo = vi.fn();
      root.findByType("Screen" as never).props.scrollRef.current = { scrollTo };
      const layouts = () =>
        root.findAll((n) => n.type === View && typeof n.props.onLayout === "function");
      const layout = (y: number, height: number) => ({ nativeEvent: { layout: { y, height } } });
      layouts()[0]?.props.onLayout(layout(270, 2500));
      // Folders are renamed while editing, and only an open one, beside its header; a closed one
      // is opened first.
      expect(labelled(root, /^Edit .* folder$/)).toEqual([]);
      await act(() => press(root, "Edit routines"));
      expect(labelled(root, /^Edit .* folder$/)).toEqual(["Edit Home folder"]);
      await act(() => press(root, "Edit Home folder"));
      const openFolderDialog = root.findByProps({ initialName: "Home" });
      expect(nextFrame).toBeUndefined();
      await act(() => openFolderDialog.props.onFinish(null));
      await act(() => press(root, "Done editing routines"));
      await act(() =>
        root.find((n) => n.props.accessibilityState?.expanded === false).props.onPress(),
      );
      // The last open folder's own frame, not its card's within it.
      const groupFrames = () =>
        layouts().filter((n) =>
          n.children.some(
            (child) => typeof child !== "string" && child.type === ("Enter" as never),
          ),
        );
      groupFrames().at(-1)?.props.onLayout(layout(1050, 1300));
      expect(scrollTo).not.toHaveBeenCalled();
      nextFrame?.();
      // The header lands just below the folded bar, not under it.
      expect(scrollTo).toHaveBeenCalledWith({ y: 1222, animated: !preference });
      await act(() => press(root, "Edit routines"));
      await act(() => press(root, "Edit Gym folder"));
      expect(root.findByProps({ initialName: "Gym" })).toBeDefined();
      expect(root.findAll((n) => n.props.accessibilityState?.expanded === true)).toHaveLength(2);
      // While a workout runs, the slot shows it (with its own Resume), so Train offers no start.
      expect(root.findByType("MainAction" as never).props.children).toBeNull();
      expect(root.findAllByProps({ accessibilityLabel: "Start empty workout" })).toHaveLength(0);
      expect(root.findAllByProps({ accessibilityLabel: "Start Routine 3, up next" })).toHaveLength(
        0,
      );
      expect(push).not.toHaveBeenCalled();
      expect(change).not.toHaveBeenCalled();
    } finally {
      upNext = null;
      await act(() => screen?.unmount());
      vi.unstubAllGlobals();
    }
  },
);

it.each([null, "Strength and conditioning with a long accessory circuit"])(
  "offers settings beside the week, and a start only when no workout runs (%s)",
  async (title) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    activeTitle = title;
    change.mockClear();
    push.mockClear();
    let screen: ReactTestRenderer | undefined;
    try {
      await act(() => {
        screen = create(createElement(TrainScreen));
      });
      if (!screen) throw new Error("Train did not mount");
      // The week itself is drawn over the tabs; Train offers settings beside it.
      const settings = screen.root
        .findByType("BarAction" as never)
        .findByType("BarButton" as never);
      expect(settings.props.label).toBe("Settings");
      settings.props.onPress();
      expect(push).toHaveBeenCalledWith("/settings");
      push.mockClear();
      const offered = screen.root.findByType("MainAction" as never).props.children;
      if (title) {
        expect(offered).toBeNull();
        return;
      }
      const action = screen.root.findByProps({ accessibilityLabel: "Start empty workout" });
      expect(action.props).toMatchObject({
        variant: "slot",
        label: "Start",
        title: "Empty workout",
      });
      await act(() => action.props.onPress());
      expect(change).toHaveBeenCalledTimes(1);
      expect(push).toHaveBeenCalledWith("/workout/active");
    } finally {
      activeTitle = "Bench";
      await act(() => screen?.unmount());
      vi.unstubAllGlobals();
    }
  },
);

/** The nearest thing above a routine's title that does something when tapped. */
const rowAction = (root: ReactTestRenderer["root"], title: string) => {
  const text = root.find((n) => n.type === Text && n.props.children === title);
  let target = text.parent;
  while (target && typeof target.props.onPress !== "function") target = target.parent;
  return target;
};
it("starts a routine from a tap on its row, its only action outside editing", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  activeTitle = null;
  change.mockClear();
  push.mockClear();
  beginWorkout.mockClear();
  let screen: ReactTestRenderer | undefined;
  try {
    await act(() => {
      screen = create(createElement(TrainScreen));
    });
    if (!screen) throw Error("Train did not mount");
    const root = screen.root;
    const row = rowAction(root, "Routine 1");
    if (!row) throw Error("Routine row has no action");
    expect(row.props.accessibilityLabel).toBe(
      "Start Routine 1, Bench Press, 1 exercise · not done yet",
    );
    // No pencil, grip or folder rename competes with starting.
    expect(labelled(root, /^Edit |^Drag /)).toEqual(["Edit routines"]);
    await act(() => row.props.onPress());
    // The tap begins a workout from this routine and opens it, as the start button did.
    expect(change).toHaveBeenCalledTimes(1);
    const [apply, scope] = change.mock.calls[0] ?? [];
    apply({});
    expect(scope).toBe("active-workout");
    expect(beginWorkout).toHaveBeenCalledWith({}, "0");
    expect(push.mock.calls).toEqual([["/workout/active"]]);

    // Screen readers reach the editor from the row's Edit routine action, which starts nothing.
    expect(row.props.accessibilityActions).toEqual([{ name: "edit", label: "Edit routine" }]);
    await act(() => row.props.onAccessibilityAction({ nativeEvent: { actionName: "edit" } }));
    expect(push.mock.calls[1]).toEqual([{ pathname: "/routine/[id]", params: { id: "0" } }]);
    expect(change).toHaveBeenCalledTimes(1);
  } finally {
    activeTitle = "Bench";
    await act(() => screen?.unmount());
    vi.unstubAllGlobals();
  }
});

it("edits routines in edit mode: a tap opens one, its grip reorders the folder, Done goes back", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  activeTitle = null;
  upNext = { id: "2", title: "Routine 3" };
  for (const mock of [change, push, moveRoutine, showToast, announce]) mock.mockReset();
  let screen: ReactTestRenderer | undefined;
  try {
    await act(() => {
      screen = create(createElement(TrainScreen));
    });
    if (!screen) throw Error("Train did not mount");
    const root = screen.root;
    const slot = () => root.findByType("MainAction" as never).props.children;
    const banner = () =>
      root.findAll(
        (n) => n.type === Text && n.props.children === "Drag ⠿ to reorder, or onto another folder.",
      );
    const scrolls = () => root.findByType("Screen" as never).props.scrollEnabled;
    expect(slot()).not.toBeNull();
    expect(banner()).toHaveLength(0);
    // Edit is a small pill beside the heading, the word alone.
    expect(root.findByProps({ label: "Edit" }).props).toMatchObject({ compact: true, on: false });

    // Holding a routine is a way in too; it starts nothing.
    await act(() => rowAction(root, "Routine 2")?.props.onLongPress());
    expect(announce).toHaveBeenCalledWith("Editing routines");
    expect(change).not.toHaveBeenCalled();
    expect(root.findByProps({ accessibilityLabel: "Done editing routines" })).toBeDefined();
    // Starting steps aside, the banner says what to do, and each row has a grip.
    expect(slot()).toBeNull();
    expect(banner()).toHaveLength(1);
    expect(labelled(root, /^Drag to reorder Routine [12]$/)).toEqual([
      "Drag to reorder Routine 1",
      "Drag to reorder Routine 2",
    ]);
    expect(labelled(root, /^Edit .* folder$/)).toEqual(["Edit Home folder"]);

    // A tap opens the routine's editor, even the routine up next, and starts nothing.
    const row = rowAction(root, "Routine 3");
    expect(row?.props.accessibilityLabel).toBe("Edit Routine 3, 0 exercises · not done yet");
    await act(() => row?.props.onPress());
    expect(push.mock.calls).toEqual([[{ pathname: "/routine/[id]", params: { id: "2" } }]]);
    expect(change).not.toHaveBeenCalled();

    // Dragging Routine 1 down past two rows of 80 moves it to third place, as the folder showed.
    const seen = Array.from({ length: 20 }, (_, i) => String(i));
    const blocks = () => root.findAllByType("DragBlock" as never);
    expect(blocks()).toHaveLength(20);
    for (const block of blocks())
      block
        .find((n) => n.type === View && typeof n.props.onLayout === "function")
        .props.onLayout({ nativeEvent: { layout: { height: 80 } } });
    await act(() => blocks()[0]?.props.onGrab());
    expect(scrolls()).toBe(false);
    await act(() => blocks()[0]?.props.onMove(170));
    expect(
      blocks()
        .slice(0, 4)
        .map((b) => [b.props.lifted, b.props.offset]),
    ).toEqual([
      [true, 170],
      [false, -80],
      [false, -80],
      [false, 0],
    ]);
    // No line rides above the lifted row, and Routine 2, now at the top, drops its line too.
    const lines = () =>
      blocks()
        .slice(0, 4)
        .map((block) => {
          const row = block.find((n) => n.type === View && typeof n.props.onLayout === "function");
          const style = Object.assign({}, ...[row.props.style].flat(3).filter(Boolean));
          if (!style.borderTopWidth) return "none";
          return style.borderTopColor === "transparent" ? "hidden" : "line";
        });
    expect(lines()).toEqual(["none", "hidden", "line", "line"]);
    const store = { name: "store" };
    await act(() => blocks()[0]?.props.onEnd(170));
    expect(scrolls()).toBe(true);
    expect(blocks()[0]?.props).toMatchObject({ lifted: false, offset: 0 });
    expect(lines()).toEqual(["none", "line", "line", "line"]);
    expect(change).toHaveBeenCalledTimes(1);
    change.mock.calls[0]?.[0](store);
    expect(moveRoutine.mock.calls).toEqual([[store, "0", seen, 2]]);
    expect(announce).toHaveBeenLastCalledWith("Routine 1 moved to position 3 of 20");

    // A row lifted from further down floats without its own line; the first row keeps its place.
    await act(() => blocks()[2]?.props.onMove(-170));
    expect(lines()).toEqual(["none", "line", "hidden", "line"]);
    await act(() => blocks()[2]?.props.onEnd(undefined));

    // A short drag, or one cancelled, moves nothing.
    await act(() => blocks()[1]?.props.onGrab());
    await act(() => blocks()[1]?.props.onEnd(20));
    await act(() => blocks()[1]?.props.onGrab());
    await act(() => blocks()[1]?.props.onEnd(undefined));
    expect(change).toHaveBeenCalledTimes(1);
    expect(scrolls()).toBe(true);

    // Screen readers move a routine a place at a time; the last one can't move down.
    const actions = (title: string) => rowAction(root, title)?.props;
    expect(actions("Routine 1")?.accessibilityActions).toEqual([
      { name: "moveDown", label: "Move down" },
    ]);
    expect(actions("Routine 20")?.accessibilityActions).toEqual([
      { name: "moveUp", label: "Move up" },
    ]);
    await act(() =>
      actions("Routine 2")?.onAccessibilityAction({ nativeEvent: { actionName: "moveUp" } }),
    );
    change.mock.calls[1]?.[0](store);
    expect(moveRoutine.mock.calls[1]).toEqual([store, "1", seen, 0]);

    // A refused move says why.
    change.mockImplementationOnce(() => {
      throw Error("Your routines changed. Try moving it again.");
    });
    await act(() =>
      actions("Routine 2")?.onAccessibilityAction({ nativeEvent: { actionName: "moveDown" } }),
    );
    expect(showToast).toHaveBeenCalledWith("Your routines changed. Try moving it again.");

    // Ending editing while a grip is held lets go of the page.
    await act(() => blocks()[3]?.props.onGrab());
    expect(scrolls()).toBe(false);
    // Done ends editing: rows start again and the start buttons come back.
    await act(() => press(root, "Done editing routines"));
    expect(scrolls()).toBe(true);
    expect(slot()).not.toBeNull();
    expect(banner()).toHaveLength(0);
    expect(labelled(root, /^Drag /)).toEqual([]);
    expect(rowAction(root, "Routine 1")?.props.accessibilityLabel).toMatch(/^Start Routine 1, /);
  } finally {
    activeTitle = "Bench";
    upNext = null;
    change.mockReset();
    await act(() => screen?.unmount());
    vi.unstubAllGlobals();
  }
});

it("asks what to do with the running workout before starting another routine", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // Routine 2 is the one running.
  activeRoutine = "1";
  for (const mock of [change, push, snapshot, replace, skipRest, showToast]) mock.mockClear();
  let screen: ReactTestRenderer | undefined;
  try {
    await act(() => {
      screen = create(createElement(TrainScreen));
    });
    if (!screen) throw Error("Train did not mount");
    const root = screen.root;
    const sheet = () => root.findAllByType("ActionSheet" as never)[0];
    const tap = (title: string) => act(() => rowAction(root, title)?.props.onPress());
    // The sheet replaces the note that used to explain why nothing happened.
    expect(
      root.findAll((n) => n.type === Text && /Finish or discard/.test(String(n.props.children))),
    ).toHaveLength(0);

    // The running routine's own row opens that workout again; the others ask first.
    expect(rowAction(root, "Routine 2")?.props.accessibilityLabel).toMatch(/^Resume Routine 2, /);
    expect(rowAction(root, "Routine 1")?.props).toMatchObject({
      accessibilityLabel: expect.stringMatching(/^Start Routine 1, /),
      accessibilityHint: "Asks what to do with the running workout first",
    });
    await tap("Routine 2");
    expect(push.mock.calls).toEqual([["/workout/active"]]);
    expect(sheet()).toBeUndefined();

    await tap("Routine 1");
    expect(sheet()?.props).toMatchObject({
      message: "Bench is still running, with 1 logged set. Discarding it can’t be undone.",
      action: "Discard and start Routine 1",
    });
    expect(sheet()?.props.choices.map((c: { label: string }) => c.label)).toEqual([
      "Resume Bench",
      "Finish, then start Routine 1",
    ]);
    // What the person is shown is noted as the sheet opens; nothing is written yet.
    expect(snapshot).toHaveBeenCalledWith(appStore, "w1");
    expect(change).not.toHaveBeenCalled();

    await act(() => sheet()?.props.choices[0].onPress());
    expect(sheet()).toBeUndefined();
    await tap("Routine 1");
    await act(() => sheet()?.props.choices[1].onPress());
    await tap("Routine 1");
    await act(() => sheet()?.props.onClose());
    expect(sheet()).toBeUndefined();
    expect(push.mock.calls.slice(1)).toEqual([
      ["/workout/active"],
      [{ pathname: "/workout/finish", params: { next: "0" } }],
    ]);
    expect(change).not.toHaveBeenCalled();

    // Discarding replaces the workout as it was shown with the routine, then opens it. The sheet
    // shows it is busy for a frame first, and a second press meanwhile does nothing.
    await tap("Routine 1");
    const seen = snapshot.mock.results.at(-1)?.value;
    const taken = snapshot.mock.calls.length;
    held = [];
    await act(() => sheet()?.props.onConfirm());
    await act(() => sheet()?.props.onConfirm());
    expect(sheet()?.props.busy).toBe(true);
    expect(held).toHaveLength(1);
    expect(change).not.toHaveBeenCalled();
    const queued = held;
    held = null;
    await act(() => {
      for (const run of queued) run();
    });
    expect(change).toHaveBeenCalledTimes(1);
    const [apply, scope] = change.mock.calls[0] ?? [];
    expect(scope).toBe("active-workout");
    apply(appStore);
    expect(snapshot).toHaveBeenCalledTimes(taken);
    expect(replace).toHaveBeenCalledWith(appStore, "w1", seen, "0");
    expect(skipRest).toHaveBeenCalledWith(appStore, "w1");
    expect(push.mock.calls.at(-1)).toEqual(["/workout/active"]);
    expect(sheet()).toBeUndefined();

    // A refusal (the workout changed meanwhile) says why and starts nothing.
    push.mockClear();
    skipRest.mockClear();
    change.mockImplementationOnce(() => {
      throw Error("The active workout changed. Review it before discarding.");
    });
    await tap("Routine 3");
    await act(() => sheet()?.props.onConfirm());
    expect(showToast).toHaveBeenCalledWith(
      "The active workout changed. Review it before discarding.",
    );
    expect(push).not.toHaveBeenCalled();
    expect(skipRest).not.toHaveBeenCalled();
    expect(sheet()).toBeUndefined();

    // A sheet opened for a workout that has since ended isn't shown for the next one.
    await tap("Routine 3");
    expect(sheet()).toBeDefined();
    activeId = "w2";
    await act(() => screen?.update(createElement(TrainScreen)));
    expect(sheet()).toBeUndefined();
    push.mockClear();

    // Editing still works while a workout runs, without asking first.
    await act(() => press(root, "Edit routines"));
    await act(() => rowAction(root, "Routine 1")?.props.onPress());
    expect(sheet()).toBeUndefined();
    expect(push.mock.calls).toEqual([[{ pathname: "/routine/[id]", params: { id: "0" } }]]);
  } finally {
    activeRoutine = null;
    activeId = "w1";
    held = null;
    await act(() => screen?.unmount());
    vi.unstubAllGlobals();
  }
});

it("drops against the folder as it was grabbed, lets go when the routine goes, and ends editing with nothing left", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  activeTitle = null;
  for (const mock of [change, moveRoutine]) mock.mockReset();
  const row = (id: string) => ({
    id,
    title: `Routine ${id}`,
    exerciseNames: [],
    exerciseCount: 0,
    daysSinceLast: null,
  });
  const folder = { id: "Home", content: { title: "Home", position: 1 } };
  const show = (ids: string[]) => {
    groupsOverride = [{ folder, routines: ids.map(row) }];
  };
  show(["a", "b", "c", "d"]);
  let screen: ReactTestRenderer | undefined;
  try {
    await act(() => {
      screen = create(createElement(TrainScreen));
    });
    if (!screen) throw Error("Train did not mount");
    const root = screen.root;
    const rerender = () => act(() => screen?.update(createElement(TrainScreen)));
    const blocks = () => root.findAllByType("DragBlock" as never);
    const block = (id: string) => {
      const found = blocks().find(
        (b) =>
          b.findAll((n) => n.props.accessibilityLabel === `Drag to reorder Routine ${id}`).length,
      );
      if (!found) throw Error(`No grip for ${id}`);
      return found;
    };
    const measure = () => {
      for (const b of blocks())
        b.find((n) => n.type === View && typeof n.props.onLayout === "function").props.onLayout({
          nativeEvent: { layout: { height: 80 } },
        });
    };
    const scrolls = () => root.findByType("Screen" as never).props.scrollEnabled;
    await act(() => press(root, "Edit routines"));
    measure();

    // A sync puts d first while a is held: the drop is checked against the order a was grabbed
    // in, so the store refuses it rather than placing a somewhere the person never saw.
    await act(() => block("a").props.onGrab());
    await act(() => block("a").props.onMove(170));
    show(["d", "a", "b", "c"]);
    await rerender();
    expect(block("a").props.lifted).toBe(true);
    await act(() => block("a").props.onEnd(170));
    const store = { name: "store" };
    change.mock.calls[0]?.[0](store);
    expect(moveRoutine.mock.calls).toEqual([[store, "a", ["a", "b", "c", "d"], 2]]);
    expect(scrolls()).toBe(true);

    // The held routine leaves the folder mid-drag: its grip is gone, so the page lets go of it.
    await act(() => block("b").props.onGrab());
    await act(() => block("b").props.onMove(90));
    expect(scrolls()).toBe(false);
    show(["d", "a", "c"]);
    await rerender();
    expect(scrolls()).toBe(true);
    expect(blocks().map((b) => [b.props.lifted, b.props.offset])).toEqual([
      [false, 0],
      [false, 0],
      [false, 0],
    ]);
    expect(change).toHaveBeenCalledTimes(1);

    // A folder with no routines left: the note speaks only of the folder's pencil.
    show([]);
    await rerender();
    expect(
      root.findAll(
        (n) => n.type === Text && /pencil beside its name/.test(String(n.props.children)),
      ),
    ).toHaveLength(1);

    // With nothing left at all, editing ends; it doesn't return with the next routine.
    groupsOverride = [];
    await rerender();
    show(["e"]);
    await rerender();
    expect(root.findAllByProps({ accessibilityLabel: "Done editing routines" })).toHaveLength(0);
    expect(rowAction(root, "Routine e")?.props.accessibilityLabel).toMatch(/^Start Routine e, /);
  } finally {
    activeTitle = "Bench";
    groupsOverride = null;
    change.mockReset();
    await act(() => screen?.unmount());
    vi.unstubAllGlobals();
  }
});

it("starts a suggested routine from the main button and an empty workout from the tile", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const { StartActions } = await import("../src/ui/start-actions.tsx");
  const onStart = vi.fn();
  let actions: ReactTestRenderer | undefined;
  try {
    await act(() => {
      actions = create(
        createElement(StartActions, { suggested: { id: "r1", title: "Pull" }, onStart }),
      );
    });
    if (!actions) throw Error("Start actions did not mount");
    const main = actions.root.findByProps({ accessibilityLabel: "Start Pull, up next" });
    expect(main.props).toMatchObject({ label: "Start · up next", title: "Pull" });
    await act(() => main.props.onPress());
    await act(() =>
      actions?.root.findByProps({ accessibilityLabel: "Start empty workout" }).props.onPress(),
    );
    expect(onStart.mock.calls).toEqual([["r1"], []]);
  } finally {
    await act(() => actions?.unmount());
    vi.unstubAllGlobals();
  }
});

it("offers the routine up next when idle and starts it just as its card does", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  activeTitle = null;
  upNext = { id: "2", title: "Routine 3" };
  change.mockClear();
  push.mockClear();
  beginWorkout.mockClear();
  const store = { name: "store" };
  // Runs each change against a stand-in store, so the start it makes can be compared.
  const started = () =>
    change.mock.calls.map(([apply, scope]) => {
      beginWorkout.mockClear();
      apply(store);
      return [scope, ...beginWorkout.mock.calls];
    });
  let screen: ReactTestRenderer | undefined;
  try {
    await act(() => {
      screen = create(createElement(TrainScreen));
    });
    if (!screen) throw Error("Train did not mount");
    const root = screen.root;
    const main = root.findByProps({ accessibilityLabel: "Start Routine 3, up next" });
    expect(main.props).toMatchObject({
      variant: "slot",
      label: "Start · up next",
      title: "Routine 3",
    });
    await act(() => main.props.onPress());
    // The same routine's card: the first folder is open, so its third row is on show.
    const card = rowAction(root, "Routine 3");
    expect(card?.props.accessibilityLabel).toMatch(/^Start Routine 3, /);
    await act(() => card?.props.onPress());
    await act(() =>
      root.findByProps({ accessibilityLabel: "Start empty workout" }).props.onPress(),
    );
    expect(started()).toEqual([
      ["active-workout", [store, "2"]],
      ["active-workout", [store, "2"]],
      ["active-workout", [store, undefined]],
    ]);
    expect(push.mock.calls).toEqual([
      ["/workout/active"],
      ["/workout/active"],
      ["/workout/active"],
    ]);
  } finally {
    activeTitle = "Bench";
    upNext = null;
    await act(() => screen?.unmount());
    vi.unstubAllGlobals();
  }
});

/** The card a row sits in: the nearest `Enter` (closed folders) or `View` above it. */
const cardOf = (root: ReactTestRenderer["root"], label: string) => {
  let node = root.findByProps({ accessibilityLabel: label }).parent;
  while (node && node.type !== ("Enter" as never) && node.type !== View) node = node.parent;
  return node;
};

it("adds a routine at the end of each open folder, and a folder after the closed ones", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  change.mockClear();
  push.mockClear();
  let screen: ReactTestRenderer | undefined;
  try {
    await act(() => {
      screen = create(createElement(TrainScreen));
    });
    if (!screen) throw Error("Train did not mount");
    const root = screen.root;
    // The heading holds no add button, and no row has a ⋯ menu.
    expect(root.findAll((n) => /options$|^Add routine or folder$/.test(n.props.label))).toEqual([]);
    // Home starts open and ends with its own add row; Gym is closed, so it offers none yet.
    expect(labelled(root, /^Add routine/)).toEqual(["Add routine to Home"]);
    await act(() => press(root, "Add routine to Home"));
    expect(push.mock.calls).toEqual([[{ pathname: "/routine/new", params: { folder: "Home" } }]]);

    // New folder ends the card of closed folders, right under Gym.
    const closed = cardOf(root, "New folder");
    expect(closed?.type).toBe("Enter");
    expect(
      closed?.findAll(
        (n) => n.type === ("Tap" as never) && n.props.accessibilityState?.expanded === false,
      ),
    ).toHaveLength(1);
    await act(() => press(root, "New folder"));
    const dialog = root.findByType("Dialog" as never);
    expect(dialog.props.initialName).toBeUndefined();
    await act(() => dialog.props.onFinish(null));

    // With Gym open too, each folder ends with its own add row, and New folder ends the section.
    await act(() =>
      root.find((n) => n.props.accessibilityState?.expanded === false).props.onPress(),
    );
    expect(labelled(root, /^Add routine/)).toEqual(["Add routine to Home", "Add routine to Gym"]);
    expect(labelled(root, /^New folder$/)).toHaveLength(1);
    expect(cardOf(root, "New folder")?.findAllByType("Tap" as never)).toHaveLength(1);
    push.mockClear();
    await act(() => press(root, "Add routine to Gym"));
    expect(push.mock.calls).toEqual([[{ pathname: "/routine/new", params: { folder: "Gym" } }]]);
    expect(change).not.toHaveBeenCalled();
  } finally {
    await act(() => screen?.unmount());
    vi.unstubAllGlobals();
  }
});

it.each([
  ["no routines or folders yet", [], "Or start with a folder"],
  [
    "only routines outside a folder",
    [
      {
        folder: null,
        routines: [
          { id: "r", title: "Full body", exerciseNames: [], exerciseCount: 0, daysSinceLast: null },
        ],
      },
    ],
    "New folder",
  ],
])(
  "still offers both adds with %s, filing the routine in no folder",
  async (_, groups, folderLabel) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    groupsOverride = groups;
    push.mockClear();
    let screen: ReactTestRenderer | undefined;
    try {
      await act(() => {
        screen = create(createElement(TrainScreen));
      });
      if (!screen) throw Error("Train did not mount");
      const root = screen.root;
      // There is no folder to edit.
      expect(labelled(root, /^Edit .* folder$/)).toEqual([]);
      expect(labelled(root, /^Add routine|^New folder$|folder$/)).toEqual([
        "Add routine",
        folderLabel,
      ]);
      // With nothing yet, the two adds are an empty state's actions, not rows of one card.
      const empty = root.findAll((n) => n.type === Text && n.props.children === "No routines yet");
      expect(empty).toHaveLength(groups.length === 0 ? 1 : 0);
      await act(() => press(root, "Add routine"));
      expect(push.mock.calls).toEqual([["/routine/new"]]);
      await act(() => press(root, folderLabel));
      expect(root.findByType("Dialog" as never).props.initialName).toBeUndefined();
    } finally {
      groupsOverride = null;
      await act(() => screen?.unmount());
      vi.unstubAllGlobals();
    }
  },
);

it("deletes a folder from its edit dialog, shows where its routines went, and hands a refusal back", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  change.mockReset();
  const row = (id: string, title: string) => ({
    id,
    title,
    exerciseNames: [],
    exerciseCount: 0,
    daysSinceLast: null,
  });
  groupsOverride = [
    {
      folder: { id: "Home", content: { title: "Home", position: 1 } },
      routines: [row("h", "Push")],
    },
    { folder: null, routines: [row("l", "Full body")] },
  ];
  let screen: ReactTestRenderer | undefined;
  try {
    await act(() => {
      screen = create(createElement(TrainScreen));
    });
    if (!screen) throw Error("Train did not mount");
    const root = screen.root;
    const dialog = () => root.findAllByType("Dialog" as never);
    // Not in a folder starts closed.
    expect(labelled(root, /^Add routine$/)).toEqual([]);
    await act(() => press(root, "Edit routines"));
    await act(() => press(root, "Edit Home folder"));
    expect(dialog()[0]?.props.routineCount).toBe(1);
    // A refusal from the store reaches the dialog to show, and the dialog stays open.
    change.mockImplementationOnce(() => {
      throw new Error("Resolve the sync issue on this folder before deleting it.");
    });
    await act(async () =>
      expect(() => dialog()[0]?.props.onDelete()).toThrow(/sync issue on this folder/),
    );
    expect(dialog()).toHaveLength(1);
    // The deletion runs against the folder the dialog was opened for, then the dialog closes.
    const deleted: string[] = [];
    change.mockImplementationOnce((write: (store: unknown) => void) =>
      write({
        get: (kind: string, id: string) =>
          kind === "routine_folder"
            ? { id, content: { title: id, position: 1 }, deleted: false }
            : null,
        delete: (kind: string, id: string) => deleted.push(`${kind}:${id}`),
      }),
    );
    await act(() => dialog()[0]?.props.onDelete());
    expect(deleted).toEqual(["routine_folder:Home"]);
    expect(dialog()).toHaveLength(0);
    // Not in a folder opens, where the folder's routines now are.
    expect(labelled(root, /^Add routine$/)).toEqual(["Add routine"]);
  } finally {
    groupsOverride = null;
    change.mockReset();
    await act(() => screen?.unmount());
    vi.unstubAllGlobals();
  }
});

it("offers Add routine in an open empty folder, and New folder once after a closed run between open ones", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const folder = (id: string, position: number) => ({ id, content: { title: id, position } });
  groupsOverride = [
    { folder: folder("Arms", 1), routines: [] },
    {
      folder: folder("Legs", 2),
      routines: [
        { id: "l", title: "Squat day", exerciseNames: [], exerciseCount: 0, daysSinceLast: null },
      ],
    },
    { folder: folder("Mobility", 3), routines: [] },
  ];
  let screen: ReactTestRenderer | undefined;
  try {
    await act(() => {
      screen = create(createElement(TrainScreen));
    });
    if (!screen) throw Error("Train did not mount");
    const root = screen.root;
    // Arms starts open with nothing in it: its card still holds the row that fills it.
    expect(cardOf(root, "Add routine to Arms")?.findAllByType("Tap" as never)).toHaveLength(1);
    // Open Mobility, leaving Legs as a closed run between two open folders.
    const closed = () =>
      root.findAll(
        (n) => n.type === ("Tap" as never) && n.props.accessibilityState?.expanded === false,
      );
    expect(closed()).toHaveLength(2);
    await act(() => closed()[1]?.props.onPress());
    expect(closed()).toHaveLength(1);
    expect(labelled(root, /^Add routine/)).toEqual([
      "Add routine to Arms",
      "Add routine to Mobility",
    ]);
    // New folder ends the section on its own, not the card of Legs in the middle.
    expect(labelled(root, /^New folder$/)).toHaveLength(1);
    expect(cardOf(root, "New folder")?.findAllByType("Tap" as never)).toHaveLength(1);
  } finally {
    groupsOverride = null;
    await act(() => screen?.unmount());
    vi.unstubAllGlobals();
  }
});

it("shows each routine or folder waiting for sync review, with nothing else yet too", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const routine = { kind: "routine", id: "r", deleted: true, status: "conflict" };
  const folder = { kind: "routine_folder", id: "r", deleted: false, status: "conflict" };
  reviews = [routine, folder];
  groupsOverride = [];
  let screen: ReactTestRenderer | undefined;
  try {
    await act(() => {
      screen = create(createElement(TrainScreen));
    });
    if (!screen) throw Error("Train did not mount");
    const root = screen.root;
    // A routine and a folder may share an id: each is its own card.
    expect(root.findAllByType("TrainSyncReview" as never).map((card) => card.props.record)).toEqual(
      [routine, folder],
    );
    expect(
      root.findAll((n) => n.type === Text && n.props.children === "No routines yet"),
    ).toHaveLength(1);
  } finally {
    reviews = [];
    groupsOverride = null;
    await act(() => screen?.unmount());
    vi.unstubAllGlobals();
  }
});

it("drags a routine onto another folder, open or closed, and back over its own to reorder", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  activeTitle = null;
  for (const mock of [change, moveRoutine, moveRoutineToFolder, announce, showToast])
    mock.mockReset();
  const row = (id: string) => ({
    id,
    title: `Routine ${id}`,
    exerciseNames: [],
    exerciseCount: 0,
    daysSinceLast: null,
  });
  const folder = (id: string, position: number) => ({ id, content: { title: id, position } });
  groupsOverride = [
    { folder: folder("Home", 1), routines: ["a", "b", "c"].map(row) },
    { folder: folder("Gym", 2), routines: ["x", "y"].map(row) },
  ];
  let screen: ReactTestRenderer | undefined;
  try {
    // Where each group's view really is in the section, as measuring it says when a drag starts.
    const positions = new Map<string, { y: number; height: number }>([
      ["Home", { y: 100, height: 340 }],
      ["Gym", { y: 452, height: 58 }],
    ]);
    const measures: (() => void)[] = [];
    const arrive = () =>
      act(() => {
        for (const done of measures.splice(0)) done();
      });
    await act(() => {
      screen = create(createElement(TrainScreen), {
        createNodeMock: (element) => ({
          measureLayout: (
            _within: unknown,
            done: (x: number, y: number, width: number, height: number) => void,
          ) => {
            // An open folder's view holds its entrance, which holds the group; a closed folder's
            // row holds its title.
            type Node = {
              type?: unknown;
              props?: { children?: unknown; group?: RoutineGroupLike };
            };
            const props = element.props as Node["props"];
            const entrance = props?.children as Node | undefined;
            const open = (entrance?.props?.children as Node | undefined)?.props?.group?.folder?.id;
            const closed = [props?.children]
              .flat(3)
              .map((child) => (child as Node | undefined)?.props?.children)
              .find((text) => typeof text === "string");
            const id = open ?? (typeof closed === "string" ? closed : undefined);
            const at = id === undefined ? undefined : positions.get(id);
            // Measures arrive later, as in a browser.
            if (at) measures.push(() => done(0, at.y, 398, at.height));
          },
        }),
      });
    });
    if (!screen) throw Error("Train did not mount");
    const root = screen.root;
    const store = { name: "store" };
    const frame = (y: number, height: number) => ({ nativeEvent: { layout: { y, height } } });
    const block = (id: string) =>
      root
        .findAllByType("DragBlock" as never)
        .find(
          (b) =>
            b.findAll((n) => n.props.accessibilityLabel === `Drag to reorder Routine ${id}`).length,
        );
    const offsets = (ids: string[]) =>
      ids.map((id) => [block(id)?.props.lifted, block(id)?.props.offset]);
    const gym = () =>
      root.find(
        (n) =>
          n.type === ("Tap" as never) &&
          n.props.accessibilityState?.expanded === false &&
          n.findAll((t) => t.type === Text && t.props.children === "Gym").length > 0,
      );
    const dropLines = () =>
      root.findAll((n) => n.type === View && n.props.pointerEvents === "none");
    // Each open folder's frame, its card under a 44-point header, and 80-point rows.
    const layOut = (key: string, y: number, height: number) => {
      const group = root.find(
        (n) =>
          n.type === View &&
          typeof n.props.onLayout === "function" &&
          // The folder's own frame holds just its entrance; the section holds every group.
          n.children.length === 1 &&
          n.children.some(
            (child) => typeof child !== "string" && child.type === ("Enter" as never),
          ) &&
          n.findAll((t) => t.type === Text && t.props.children === key).length > 0,
      );
      group.props.onLayout(frame(y, height));
      group
        .find(
          (n) =>
            n.type === View &&
            typeof n.props.onLayout === "function" &&
            // The card holds the rows' drag blocks.
            n.children.some((child) => typeof child !== "string" && "lifted" in child.props),
        )
        .props.onLayout(frame(44, 0));
      for (const b of group.findAllByType("DragBlock" as never))
        b.find((n) => n.type === View && typeof n.props.onLayout === "function").props.onLayout(
          frame(0, 80),
        );
    };
    await act(() => press(root, "Edit routines"));
    expect(
      root.findAll(
        (n) => n.type === Text && n.props.children === "Drag ⠿ to reorder, or onto another folder.",
      ),
    ).toHaveLength(1);
    // Home is open from y 100 (rows from 144), and Gym is closed below it, at 452 to 510. Gym's row
    // is only measured as a drag starts.
    layOut("Home", 100, 340);

    // Routine a's middle starts at 184: dragged 296 it is over Gym. As in a browser, the grip is
    // taken without a grab and the first move comes before Gym's measure arrives, so the routine
    // is over no folder yet.
    const marked = () =>
      [gym().props.style]
        .flat()
        .some((s: { backgroundColor?: string } | false) => !!s && !!s.backgroundColor);
    await act(() => block("a")?.props.onStart());
    await act(() => block("a")?.props.onMove(296));
    expect(marked()).toBe(false);
    // Once Gym's real place arrives, the routine is placed again, over Gym, without moving.
    await arrive();
    expect(marked()).toBe(true);
    expect(gym().props.style).toContainEqual(
      expect.objectContaining({ backgroundColor: expect.any(String) }),
    );
    expect(offsets(["a", "b", "c"])).toEqual([
      [true, 296],
      [false, 0],
      [false, 0],
    ]);
    // The lifted routine shrinks there, so Gym shows around it.
    expect(block("a")?.props.shrunk).toBe(true);
    expect(block("b")?.props.shrunk).toBe(false);
    // Let go there, it moves to the end of Gym as Gym was shown, and Gym opens to show it.
    await act(() => block("a")?.props.onEnd(296));
    expect(change).toHaveBeenCalledTimes(1);
    change.mock.calls[0]?.[0](store);
    expect(moveRoutineToFolder.mock.calls).toEqual([
      [store, "a", ["a", "b", "c"], "Gym", ["x", "y"], 2],
    ]);
    expect(moveRoutine).not.toHaveBeenCalled();
    expect(announce).toHaveBeenLastCalledWith("Routine a moved to Gym");
    expect(root.findAll((n) => n.props.accessibilityState?.expanded === true)).toHaveLength(2);
    expect(offsets(["a"])).toEqual([[false, 0]]);

    // Now open, Gym lies at 452, its rows from 496. Routine b's middle starts at 264: dragged 312
    // it is at 576, past Routine x's middle and short of y's, so a line shows above y.
    layOut("Gym", 452, 260);
    positions.set("Gym", { y: 452, height: 260 });
    await act(() => block("b")?.props.onGrab());
    await act(() => block("b")?.props.onMove(312));
    expect(dropLines()).toHaveLength(1);
    expect(
      block("y")?.findAll((n) => n.type === View && n.props.pointerEvents === "none"),
    ).toHaveLength(1);
    // Back over Home, it reorders there again: the line goes and the rows it passes step aside.
    await act(() => block("b")?.props.onMove(90));
    expect(dropLines()).toHaveLength(0);
    expect(offsets(["a", "b", "c"])).toEqual([
      [false, 0],
      [true, 90],
      [false, -80],
    ]);
    await act(() => block("b")?.props.onMove(312));
    await act(() => block("b")?.props.onEnd(312));
    expect(dropLines()).toHaveLength(0);
    change.mock.calls[1]?.[0](store);
    expect(moveRoutineToFolder.mock.calls[1]).toEqual([
      store,
      "b",
      ["a", "b", "c"],
      "Gym",
      ["x", "y"],
      1,
    ]);

    // A refusal says why and moves nothing.
    change.mockImplementationOnce(() => {
      throw Error("Your routines changed. Try moving it again.");
    });
    await act(() => block("c")?.props.onMove(150));
    await act(() => block("c")?.props.onEnd(150));
    expect(showToast).toHaveBeenCalledWith("Your routines changed. Try moving it again.");
    expect(moveRoutine).not.toHaveBeenCalled();

    // Editing ending while it is over another folder leaves no folder marked when it comes back.
    await act(() => block("b")?.props.onMove(312));
    expect(dropLines()).toHaveLength(1);
    await act(() => press(root, "Done editing routines"));
    await act(() => press(root, "Edit routines"));
    expect(dropLines()).toHaveLength(0);
    expect(change).toHaveBeenCalledTimes(3);

    // Let go below every folder, it falls back to its own folder's last place.
    await act(() => block("a")?.props.onMove(900));
    expect(dropLines()).toHaveLength(0);
    await act(() => block("a")?.props.onEnd(900));
    change.mock.calls.at(-1)?.[0](store);
    expect(moveRoutine.mock.calls).toEqual([[store, "a", ["a", "b", "c"], 2]]);
    expect(moveRoutineToFolder).toHaveBeenCalledTimes(2);

    // Gym loses a routine (a sync) while b is held still over it: the drop asks for the place
    // shown, checked against Gym as shown, so the store refuses it rather than placing b
    // somewhere never marked.
    await act(() => block("b")?.props.onMove(312));
    groupsOverride = [
      { folder: folder("Home", 1), routines: ["a", "b", "c"].map(row) },
      { folder: folder("Gym", 2), routines: ["x"].map(row) },
    ];
    await act(() => screen?.update(createElement(TrainScreen)));
    await act(() => block("b")?.props.onEnd(312));
    change.mock.calls.at(-1)?.[0](store);
    expect(moveRoutineToFolder.mock.calls.at(-1)).toEqual([
      store,
      "b",
      ["a", "b", "c"],
      "Gym",
      ["x", "y"],
      1,
    ]);

    // Gym goes altogether: the drop still asks for Gym, so it is refused too.
    groupsOverride = [
      { folder: folder("Home", 1), routines: ["a", "b", "c"].map(row) },
      { folder: folder("Gym", 2), routines: ["x", "y"].map(row) },
    ];
    await act(() => screen?.update(createElement(TrainScreen)));
    await act(() => block("b")?.props.onMove(312));
    groupsOverride = [{ folder: folder("Home", 1), routines: ["a", "b", "c"].map(row) }];
    await act(() => screen?.update(createElement(TrainScreen)));
    await act(() => block("b")?.props.onEnd(312));
    change.mock.calls.at(-1)?.[0](store);
    expect(moveRoutineToFolder.mock.calls.at(-1)).toEqual([
      store,
      "b",
      ["a", "b", "c"],
      "Gym",
      ["x", "y"],
      1,
    ]);
    expect(moveRoutine).toHaveBeenCalledTimes(1);
  } finally {
    activeTitle = "Bench";
    groupsOverride = null;
    change.mockReset();
    await act(() => screen?.unmount());
    vi.unstubAllGlobals();
  }
});

it("offers Not in a folder while a routine is dragged, when every routine is in a folder", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  activeTitle = null;
  for (const mock of [change, moveRoutineToFolder, announce]) mock.mockReset();
  const row = (id: string) => ({
    id,
    title: `Routine ${id}`,
    exerciseNames: [],
    exerciseCount: 0,
    daysSinceLast: null,
  });
  const home = { folder: { id: "Home", content: { title: "Home", position: 1 } } };
  groupsOverride = [{ ...home, routines: ["a", "b"].map(row) }];
  let screen: ReactTestRenderer | undefined;
  try {
    // Home is open at 100, its rows from 144; the row for no folder comes at 400.
    await act(() => {
      screen = create(createElement(TrainScreen), {
        createNodeMock: (element) => ({
          measureLayout: (_within: unknown, done: (...at: number[]) => void) => {
            const { accessibilityState } = element.props as {
              accessibilityState?: { expanded?: boolean };
            };
            if (accessibilityState?.expanded === false) done(0, 400, 398, 58);
            else done(0, 100, 398, 260);
          },
        }),
      });
    });
    if (!screen) throw Error("Train did not mount");
    const root = screen.root;
    const store = { name: "store" };
    const frame = (y: number, height: number) => ({ nativeEvent: { layout: { y, height } } });
    const block = (id: string) =>
      root
        .findAllByType("DragBlock" as never)
        .find(
          (b) =>
            b.findAll((n) => n.props.accessibilityLabel === `Drag to reorder Routine ${id}`).length,
        );
    const unfiled = () =>
      root.findAll(
        (n) =>
          n.type === ("Tap" as never) &&
          n.props.accessibilityState?.expanded === false &&
          n.findAll((t) => t.type === Text && t.props.children === "Not in a folder").length > 0,
      );
    await act(() => press(root, "Edit routines"));
    // Nothing to drop until something is dragged.
    expect(unfiled()).toHaveLength(0);
    for (const b of root.findAllByType("DragBlock" as never))
      b.find((n) => n.type === View && typeof n.props.onLayout === "function").props.onLayout(
        frame(0, 80),
      );
    root
      .find(
        (n) =>
          n.type === View &&
          typeof n.props.onLayout === "function" &&
          n.children.some((child) => typeof child !== "string" && "lifted" in child.props),
      )
      .props.onLayout(frame(44, 0));

    const grab = async () => {
      await act(() => block("a")?.props.onStart());
      await act(() => block("a")?.props.onGrab());
      expect(unfiled()).toHaveLength(1);
      // It is measured as it lays out.
      await act(() => unfiled()[0]?.parent?.parent?.props.onLayout(frame(400, 58)));
    };
    const marked = () =>
      [unfiled()[0]?.props.style]
        .flat()
        .some((s: { backgroundColor?: string } | false) => !!s && !!s.backgroundColor);
    // Let go elsewhere, it goes again and nothing moved.
    await grab();
    expect(marked()).toBe(false);
    await act(() => block("a")?.props.onEnd(0));
    expect(unfiled()).toHaveLength(0);
    expect(change).not.toHaveBeenCalled();

    // Routine a's middle starts at 184: dragged 240 it is over the row.
    await grab();
    // Held at the main action (120 tall), it scrolls the page it is on.
    const frames: ((now: number) => void)[] = [];
    vi.stubGlobal("requestAnimationFrame", (run: (now: number) => void) => frames.push(run));
    vi.stubGlobal("cancelAnimationFrame", () => frames.splice(0));
    const page = root.findByType("Screen" as never).props;
    const scrollTo = vi.fn();
    page.scrollRef.current = { scrollTo, getInnerViewNode: () => ({ offsetHeight: 2000 }) };
    Object.assign(page.place.current, { y: 10, viewport: 844, content: 2000 });
    const { edge } = block("a")?.props ?? {};
    edge.start();
    edge.follow(724, 240, () => {});
    for (const now of [20, 40]) frames.shift()?.(now);
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ y: 28, animated: false });
    edge.stop();
    await act(() => block("a")?.props.onMove(240));
    expect(marked()).toBe(true);
    await act(() => block("a")?.props.onEnd(240));
    change.mock.calls[0]?.[0](store);
    expect(moveRoutineToFolder.mock.calls).toEqual([[store, "a", ["a", "b"], null, [], 0]]);
    expect(announce).toHaveBeenLastCalledWith("Routine a moved out of its folder");
    // The routines not in a folder now show in their own right, open, and only once.
    groupsOverride = [
      { ...home, routines: [row("b")] },
      { folder: null, routines: [row("a")] },
    ];
    await act(() => screen?.update(createElement(TrainScreen)));
    await act(() => block("b")?.props.onGrab());
    expect(unfiled()).toHaveLength(0);
    expect(
      root.findAll((n) => n.type === Text && n.props.children === "Not in a folder"),
    ).toHaveLength(1);
  } finally {
    activeTitle = "Bench";
    groupsOverride = null;
    change.mockReset();
    await act(() => screen?.unmount());
    vi.unstubAllGlobals();
  }
});

it("places a dragged routine by each row's own height after the rows change places", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  activeTitle = null;
  for (const mock of [change, moveRoutine]) mock.mockReset();
  const row = (id: string) => ({
    id,
    title: `Routine ${id}`,
    exerciseNames: [],
    exerciseCount: 0,
    daysSinceLast: null,
  });
  const folder = { id: "Home", content: { title: "Home", position: 1 } };
  groupsOverride = [{ folder, routines: ["a", "b", "c"].map(row) }];
  let screen: ReactTestRenderer | undefined;
  try {
    await act(() => {
      screen = create(createElement(TrainScreen));
    });
    if (!screen) throw Error("Train did not mount");
    const root = screen.root;
    const block = (id: string) =>
      root
        .findAllByType("DragBlock" as never)
        .find(
          (b) =>
            b.findAll((n) => n.props.accessibilityLabel === `Drag to reorder Routine ${id}`).length,
        );
    await act(() => press(root, "Edit routines"));
    // a is a tall row (120), b and c are 80.
    for (const [id, height] of [
      ["a", 120],
      ["b", 80],
      ["c", 80],
    ] as const)
      block(id)
        ?.find((n) => n.type === View && typeof n.props.onLayout === "function")
        .props.onLayout({ nativeEvent: { layout: { height } } });
    // A sync moves a to the end. A browser measures no row again, as none changed size.
    groupsOverride = [{ folder, routines: ["b", "c", "a"].map(row) }];
    await act(() => screen?.update(createElement(TrainScreen)));
    // b's middle starts at 40: dragged 90 it is at 130, past c's middle (120), so it takes c's
    // place. Heights kept by place would put c's middle at 160 and move nothing.
    await act(() => block("b")?.props.onMove(90));
    await act(() => block("b")?.props.onEnd(90));
    const store = { name: "store" };
    change.mock.calls[0]?.[0](store);
    expect(moveRoutine.mock.calls).toEqual([[store, "b", ["b", "c", "a"], 1]]);
  } finally {
    activeTitle = "Bench";
    groupsOverride = null;
    change.mockReset();
    await act(() => screen?.unmount());
    vi.unstubAllGlobals();
  }
});
