import { type DeviceStore, openDeviceStore } from "@leve/storage";
import { createSqlJsEngine } from "@leve/storage/sqljs";
import { Link } from "expo-router";
import { act, createElement, type ReactNode } from "react";
import { FlatList, Text } from "react-native";
import { create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";
import initSqlJs from "sql.js";
import { expect, it, vi } from "vitest";
import ExercisesScreen from "../app/exercises.tsx";
import { type CustomExerciseDraft, createCustomExercise } from "../src/data/custom-exercises.ts";
import { type BuiltInExercise, EXERCISES } from "../src/data/exercises.ts";
import { progressData } from "../src/data/read.ts";
import { addExercise, beginWorkout, finishWorkout, logSet } from "../src/data/workout-actions.ts";
import { CustomExerciseForm } from "../src/ui/custom-exercise-form.tsx";

const push = vi.hoisted(() => vi.fn());
const scopes = vi.hoisted(() => [] as unknown[]);
vi.mock("expo-router", () => ({ Link: "Link", router: { push } }));
vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0 }),
}));
vi.mock("react-native", () => ({
  Platform: { OS: "web" },
  useColorScheme: () => "dark",
  FlatList: ({
    data,
    renderItem,
    keyExtractor,
    ListHeaderComponent,
    ListEmptyComponent,
  }: {
    data: unknown[];
    renderItem: (args: { item: unknown }) => ReactNode;
    keyExtractor: (item: unknown) => string;
    ListHeaderComponent: ReactNode;
    ListEmptyComponent: ReactNode;
  }) =>
    createElement(
      "List",
      null,
      ListHeaderComponent,
      data.length
        ? data.map((item) =>
            createElement("Row", { key: keyExtractor(item) }, renderItem({ item })),
          )
        : ListEmptyComponent,
    ),
  View: "View",
  Text: "Text",
  TextInput: "Input",
  ScrollView: "Scroll",
  StyleSheet: {
    create: (s: object) => s,
    flatten: (s: object[]) => Object.assign({}, ...s.filter(Boolean)),
  },
}));
vi.mock("../src/ui/back-link.tsx", () => ({ BackLink: "Back" }));
vi.mock("../src/ui/tap.tsx", () => ({ Tap: "Tap" }));
vi.mock("../src/ui/screen.tsx", () => ({ HeaderButton: "HeaderButton" }));
vi.mock("../src/ui/muscle-filter.tsx", () => ({ MusclePreview: "Preview" }));
vi.mock("../src/ui/custom-exercise-form.tsx", () => ({ CustomExerciseForm: "Form" }));
vi.mock("../src/ui/bottom-sheet.tsx", () => ({
  BottomSheet: ({ children }: { children: ReactNode }) => createElement("Sheet", null, children),
}));
vi.mock("../src/ui/icons.tsx", () => ({
  ChevronIcon: "Chevron",
  CloseIcon: "Close",
  PlusIcon: "Plus",
  SearchIcon: "Search",
}));
vi.mock("../src/ui/use-now.ts", () => ({ useToday: () => Date.parse("2026-11-12T12:00:00Z") }));

let store: DeviceStore;
vi.mock("../src/data/app-data.tsx", () => ({
  useAppData: () => ({
    store,
    change: <T>(write: (s: DeviceStore) => T, scope?: string) => {
      scopes.push(scope);
      return write(store);
    },
  }),
}));
vi.mock("../src/data/queries.ts", () => ({ useProgress: () => progressData(store) }));

const draft = (name: string, primaryMuscle: CustomExerciseDraft["primaryMuscle"]) => ({
  name,
  type: "weight_reps" as const,
  equipment: "cable" as const,
  primaryMuscle,
  secondaryMuscles: [],
  usesBodyweight: false,
});

/** Logs one set of each exercise in a workout finished at noon on the day. */
function train(day: string, exercises: BuiltInExercise[]) {
  vi.setSystemTime(new Date(`${day}T12:00:00.000Z`));
  const id = beginWorkout(store);
  for (const exercise of exercises) {
    const entry = addExercise(store, id, exercise, 0);
    const set = store.list("workout_set", { parentId: entry })[0];
    if (!set) throw Error("Missing set");
    logSet(store, set.id, { reps: 8, weightKg: 40 });
  }
  finishWorkout(store, id, { countForRoutine: false });
}

it("lists every exercise done and the user's own, with search, filters and links to each", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  store = await openDeviceStore({
    engine: createSqlJsEngine(await initSqlJs()),
    path: "/exercises.db",
    appVersion: "test",
  });
  let screen: ReactTestRenderer | undefined;
  try {
    vi.useFakeTimers({ toFake: ["Date"] });
    const pulldown = createCustomExercise(store, draft("Latzug eng", "lats"));
    const sled = createCustomExercise(store, draft("Sled push", "quadriceps"));
    const retired = createCustomExercise(store, draft("Old move", "chest"));
    const zercher = createCustomExercise(store, draft("Zercher squat", "quadriceps"));
    train("2026-11-02", [EXERCISES.bench, EXERCISES.pushdown]);
    train("2026-11-09", [EXERCISES.bench, pulldown]);
    train("2026-11-11", [EXERCISES.bench, zercher]);
    vi.useRealTimers();
    const edit = (id: string, change: object) =>
      store.put("custom_exercise", id, { ...store.get("custom_exercise", id)?.content, ...change });
    // One archived before it was ever done, one after; one renamed since it was done.
    edit(retired.id, { archived: true });
    edit(zercher.id, { archived: true });
    edit(pulldown.id, { name: "Close-grip pulldown" });

    await act(() => {
      screen = create(createElement(ExercisesScreen));
    });
    if (!screen) throw Error("Missing Exercises screen");
    const root = screen.root;
    const shown = () => {
      const rows: (
        | { kind: "heading"; title: string }
        | { kind: "exercise"; exercise: { name: string } }
        | { kind: "gap" }
      )[] = root.findByType(FlatList).props.data;
      return rows.flatMap((row) =>
        row.kind === "heading"
          ? [`# ${row.title}`]
          : row.kind === "exercise"
            ? [row.exercise.name]
            : [],
      );
    };
    const texts = (node: ReactTestInstance) =>
      node.findAllByType(Text).map((n) => [n.props.children].flat().join(""));
    const search = (text: string) =>
      act(() =>
        root.findByProps({ accessibilityLabel: "Search exercises" }).props.onChangeText(text),
      );
    const filter = (label: string) =>
      act(() => root.findByProps({ accessibilityLabel: `Show ${label}` }).props.onPress());

    // Most sets first, the more recent first among equals, then the user's own not done yet. The
    // archived ones, done or not, come apart at the end, and a renamed one goes by its new name.
    const all = [
      "# Most done",
      "Bench Press",
      "Close-grip pulldown",
      "Triceps Pushdown",
      "Sled push",
      "# Archived",
      "Old move",
      "Zercher squat",
    ];
    expect(shown()).toEqual(all);
    // Everything done counts, archived or not; the user's own leave out archived ones.
    expect(texts(root)).toContain("4 done · 2 of your own");
    const rows = root.findAllByType(Link).map(texts);
    expect(rows[0]).toEqual(["Bench Press", "Chest · 3 sets · yesterday"]);
    expect(rows[1]).toEqual(["Close-grip pulldown", "Lats · custom · 1 set · 3 days ago"]);
    expect(rows[3]).toEqual(["Sled push", "Quadriceps · custom · not done yet"]);
    // By name, so the one never done comes before the one done, though it was listed after it.
    expect(rows[4]).toEqual(["Old move", "Chest · custom · not done yet"]);
    expect(rows[5]).toEqual(["Zercher squat", "Quadriceps · custom · 1 set · yesterday"]);

    // Each row opens its exercise, the one not done yet and the archived ones included.
    const hrefs = root.findAllByType(Link).map((link) => link.props.href);
    const page = (id: string) => ({ pathname: "/exercise/[id]", params: { id } });
    expect(hrefs).toEqual([
      page(EXERCISES.bench.id),
      page(pulldown.id),
      page(EXERCISES.pushdown.id),
      page(sled.id),
      page(retired.id),
      page(zercher.id),
    ]);

    // Search by name, the current one only, or by muscle.
    await search("close grip");
    expect(shown()).toEqual(["# Most done", "Close-grip pulldown"]);
    await search("latzug");
    expect(shown()).toEqual([]);
    expect(texts(root)).toContain("No matching exercises");
    await search("quadriceps");
    expect(shown()).toEqual(["# Most done", "Sled push", "# Archived", "Zercher squat"]);
    await search("old move");
    expect(shown()).toEqual(["# Archived", "Old move"]);
    await search("");

    // The user's own, archived ones included, then muscle regions by primary muscle.
    await filter("your own exercises");
    expect(shown()).toEqual([
      "# Most done",
      "Close-grip pulldown",
      "Sled push",
      "# Archived",
      "Old move",
      "Zercher squat",
    ]);
    await search("sled");
    expect(shown()).toEqual(["# Most done", "Sled push"]);
    await search("");
    await filter("back");
    expect(shown()).toEqual(["# Most done", "Close-grip pulldown"]);
    await filter("arms");
    expect(shown()).toEqual(["# Most done", "Triceps Pushdown"]);
    await filter("legs");
    expect(shown()).toEqual(["# Most done", "Sled push", "# Archived", "Zercher squat"]);
    await filter("all exercises");
    expect(shown()).toEqual(all);

    // The list is reached from Progress, so back leads there.
    expect(root.findByType("Back" as never).props).toMatchObject({
      label: "Progress",
      fallback: "/progress",
    });
  } finally {
    await act(() => screen?.unmount());
    store.close();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

it("creates an exercise of the user's own from ⊕ and opens its page", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  store = await openDeviceStore({
    engine: createSqlJsEngine(await initSqlJs()),
    path: "/create.db",
    appVersion: "test",
  });
  push.mockClear();
  scopes.length = 0;
  let screen: ReactTestRenderer | undefined;
  try {
    await act(() => {
      screen = create(createElement(ExercisesScreen));
    });
    if (!screen) throw Error("Missing Exercises screen");
    const root = screen.root;
    expect(root.findAllByType(CustomExerciseForm)).toHaveLength(0);
    await act(() => root.findByProps({ label: "New exercise" }).props.onPress());
    await act(() =>
      root.findByType(CustomExerciseForm).props.onSave(draft("Landmine row", "lats")),
    );
    const created = store.list("custom_exercise")[0];
    expect(created?.content).toMatchObject({ name: "Landmine row", archived: false });
    // Written with the default scope, so every screen reading history sees it.
    expect(scopes).toEqual([undefined]);
    expect(push).toHaveBeenCalledWith({
      pathname: "/exercise/[id]",
      params: { id: created?.id },
    });
    expect(root.findAllByType(CustomExerciseForm)).toHaveLength(0);
    // Listed before it is ever logged.
    await act(() => screen?.update(createElement(ExercisesScreen)));
    const names = root
      .findByType(FlatList)
      .props.data.flatMap((row: { kind: string; exercise?: { name: string } }) =>
        row.kind === "exercise" ? [row.exercise?.name] : [],
      );
    expect(names).toEqual(["Landmine row"]);
  } finally {
    await act(() => screen?.unmount());
    store.close();
    vi.unstubAllGlobals();
  }
});
