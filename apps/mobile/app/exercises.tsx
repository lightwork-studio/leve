import type { MuscleRegion } from "@leve/core";
import { Link, router } from "expo-router";
import { memo, useMemo, useRef, useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppData } from "../src/data/app-data.tsx";
import { choiceLabel, createCustomExercise } from "../src/data/custom-exercises.ts";
import {
  type CatalogExercise,
  type CatalogFilter,
  findCatalogExercises,
} from "../src/data/exercises.ts";
import { useProgress } from "../src/data/queries.ts";
import { calendarDaysBetween } from "../src/model/time.ts";
import { lastDoneLabel } from "../src/model/train.ts";
import { radius, space, type } from "../src/theme.ts";
import { BackLink } from "../src/ui/back-link.tsx";
import { BottomSheet } from "../src/ui/bottom-sheet.tsx";
import { CustomExerciseForm } from "../src/ui/custom-exercise-form.tsx";
import { EmptyState } from "../src/ui/empty-state.tsx";
import { ExerciseResults } from "../src/ui/exercise-results.tsx";
import { ExerciseSearch, keepExerciseSearchFocused } from "../src/ui/exercise-search.tsx";
import { ChevronIcon, PlusIcon } from "../src/ui/icons.tsx";
import { KeyboardRoom } from "../src/ui/keyboard-room.tsx";
import { MusclePreview } from "../src/ui/muscle-filter.tsx";
import { HeaderButton } from "../src/ui/screen.tsx";
import { Chip, ChipRow } from "../src/ui/search-field.tsx";
import { Tap } from "../src/ui/tap.tsx";
import { themedStyles, useColors, useStyles } from "../src/ui/themed.ts";
import { useToday } from "../src/ui/use-now.ts";

const exerciseKey = (exercise: CatalogExercise) => exercise.exerciseId;

/** The muscle regions offered as filters, after All and Yours. */
const REGIONS: readonly MuscleRegion[] = ["back", "chest", "shoulders", "arms", "legs", "core"];

const FILTERS: { value: CatalogFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "yours", label: "Yours" },
  ...REGIONS.map((region) => ({ value: region, label: choiceLabel(region) })),
];

const openExercise = (id: string) => router.push({ pathname: "/exercise/[id]", params: { id } });

/**
 * Every exercise the user has logged, most done first, their own ones not logged yet, and their
 * archived ones at the end. A search by name or muscle and filters for their own exercises and
 * each muscle region narrow it; each row opens the exercise's records and history. ⊕ creates an
 * exercise of their own and opens it.
 */
export default function ExercisesScreen() {
  const { catalog } = useProgress();
  const { change } = useAppData();
  const styles = useStyles(sheet);
  const c = useColors();
  const [query, setQuery] = useState("");
  const [focused, setFocused] = useState(false);
  const [filter, setFilter] = useState<CatalogFilter>("all");
  const [creating, setCreating] = useState(false);
  // On iOS the sheet's modal leaves before the new exercise's page is pushed.
  const [closing, setClosing] = useState(false);
  const created = useRef<string | null>(null);
  const dismissed = () => {
    setCreating(false);
    setClosing(false);
    const id = created.current;
    created.current = null;
    if (id) openExercise(id);
  };
  const matching = useMemo(
    () => findCatalogExercises(query, filter, catalog),
    [query, filter, catalog],
  );
  // Archived exercises of the user's own come last, apart, so they can be opened and restored.
  const sections = useMemo(
    () => [
      { key: "most", title: "Most done", data: matching.filter((exercise) => !exercise.archived) },
      {
        key: "archived",
        title: "Archived",
        data: matching.filter((exercise) => exercise.archived),
      },
    ],
    [matching],
  );
  // Everything ever logged counts as done, archived or not; "your own" leaves out archived ones.
  const done = catalog.filter((exercise) => exercise.lastDone !== null).length;
  const own = catalog.filter((exercise) => exercise.custom && !exercise.archived).length;
  const insets = useSafeAreaInsets();
  // Rows change with the day ("yesterday"), not the minute.
  const now = useToday();
  const region = filter !== "all" && filter !== "yours" ? choiceLabel(filter).toLowerCase() : "";
  return (
    <>
      <KeyboardRoom>
        <ExerciseResults
          {...keepExerciseSearchFocused(focused, setFocused)}
          style={styles.scroll}
          contentContainerStyle={[styles.content, { paddingTop: insets.top + space.md }]}
          keyboardShouldPersistTaps="handled"
          automaticallyAdjustKeyboardInsets
          sections={sections}
          exerciseKey={exerciseKey}
          sectionGap={22}
          ListEmptyComponent={
            catalog.length ? (
              <EmptyState
                inset={false}
                label="Exercises"
                title="No matching exercises"
                textTyped={!!query.trim()}
                text={
                  query.trim()
                    ? `Nothing matches “${query.trim()}”. Try another name or muscle, or show all.`
                    : filter === "yours"
                      ? "Exercises you create show up here. Tap + to make one."
                      : `None of your exercises work the ${region} yet.`
                }
              />
            ) : undefined
          }
          ListHeaderComponent={
            <View style={styles.header}>
              <View style={styles.nav}>
                <BackLink label="Progress" fallback="/progress" />
                <HeaderButton label="New exercise" onPress={() => setCreating(true)}>
                  <PlusIcon color={c.fg2} size={19} strokeWidth={2} />
                </HeaderButton>
              </View>
              {!focused && (
                <View style={styles.titles}>
                  <Text style={styles.eyebrow}>Your exercises</Text>
                  <Text accessibilityRole="header" style={styles.title}>
                    Exercises
                  </Text>
                  <Text style={styles.subtitle}>
                    {catalog.length === 0
                      ? "Exercises you log or create show up here, with their records."
                      : `${done} done${own ? ` · ${own} of your own` : ""}`}
                  </Text>
                </View>
              )}
              {catalog.length > 0 && (
                <>
                  <ExerciseSearch
                    value={query}
                    placeholder={`Search ${catalog.length} ${catalog.length === 1 ? "exercise" : "exercises"}`}
                    onChange={setQuery}
                    onFocusChange={setFocused}
                  />
                  <View style={styles.filters}>
                    <ChipRow label="Exercise filters">
                      {FILTERS.map((option) => (
                        <Chip
                          key={option.value}
                          label={option.label}
                          accessibilityLabel={`Show ${option.value === "all" ? "all exercises" : option.value === "yours" ? "your own exercises" : option.label.toLowerCase()}`}
                          on={filter === option.value}
                          onPress={() => setFilter(option.value)}
                        />
                      ))}
                    </ChipRow>
                  </View>
                </>
              )}
            </View>
          }
          renderExercise={({ exercise, first, last }) => (
            <ExerciseRow exercise={exercise} first={first} last={last} now={now} />
          )}
          ListFooterComponent={
            catalog.length > 0 ? (
              <Text style={styles.credit}>
                Most equipment and muscle data from free-exercise-db, under the Unlicense.
              </Text>
            ) : undefined
          }
        />
      </KeyboardRoom>
      {creating && (
        <BottomSheet
          title="New exercise"
          size="large"
          scroll={false}
          visible={!closing}
          onDismiss={dismissed}
          onClose={() => setCreating(false)}
        >
          <CustomExerciseForm
            initial={{ name: query }}
            onSave={(draft) => {
              const saved = change((db) => createCustomExercise(db, draft));
              created.current = saved.id;
              if (Platform.OS === "ios") setClosing(true);
              else dismissed();
            }}
          />
        </BottomSheet>
      )}
    </>
  );
}

/** A row's mono line: its main muscle, whether it is the user's own, its sets and when last done. */
function detailLine(exercise: CatalogExercise, now: number) {
  const muscle = exercise.targets?.primaryMuscles[0];
  const parts = muscle ? [choiceLabel(muscle)] : [];
  if (exercise.custom) parts.push("custom");
  if (exercise.lastDone === null) parts.push("not done yet");
  else {
    const days = Math.max(0, calendarDaysBetween(exercise.lastDone, now));
    parts.push(`${exercise.sets} ${exercise.sets === 1 ? "set" : "sets"}`);
    parts.push(lastDoneLabel(days).toLowerCase());
  }
  return parts.join(" · ");
}

const ExerciseRow = memo(function ExerciseRow({
  exercise,
  first,
  last,
  now,
}: {
  exercise: CatalogExercise;
  first: boolean;
  last: boolean;
  now: number;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  return (
    <Link href={{ pathname: "/exercise/[id]", params: { id: exercise.exerciseId } }} asChild>
      <Tap
        accessibilityRole="link"
        scaleTo={0.98}
        // A link's child takes one style object: on the web, Link rejects a list of styles.
        style={StyleSheet.flatten([
          styles.row,
          first && styles.rowFirst,
          last && styles.rowLast,
          !first && styles.divider,
        ])}
      >
        <MusclePreview exerciseId={exercise.exerciseId} targets={exercise.targets} />
        <View style={styles.flex}>
          <Text style={styles.name} numberOfLines={1}>
            {exercise.name}
          </Text>
          <Text style={styles.line} numberOfLines={1}>
            {detailLine(exercise, now)}
          </Text>
        </View>
        <ChevronIcon color={c.fg3} size={16} strokeWidth={2} />
      </Tap>
    </Link>
  );
});

const sheet = themedStyles((c) => ({
  flex: { flex: 1, minWidth: 0 },
  scroll: { flex: 1, backgroundColor: c.bg },
  content: { paddingHorizontal: 14, paddingBottom: space.xxl },
  header: { gap: space.md, marginBottom: 22 },
  nav: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  titles: { paddingHorizontal: 6, gap: 9, marginTop: space.sm },
  eyebrow: { ...type.label, color: c.fg3 },
  title: { ...type.title, color: c.fg },
  subtitle: { ...type.meta, color: c.fg3 },
  // The chips scroll to the screen's edges, past the list's margins.
  filters: { marginHorizontal: -14 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    // The picture sits closer to the card's edge than the text would.
    paddingLeft: 10,
    paddingRight: space.lg,
    paddingVertical: 8,
    minHeight: 64,
    backgroundColor: c.s1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: c.line,
  },
  rowFirst: {
    borderTopWidth: 1,
    borderTopLeftRadius: radius.card,
    borderTopRightRadius: radius.card,
  },
  rowLast: {
    borderBottomWidth: 1,
    borderBottomLeftRadius: radius.card,
    borderBottomRightRadius: radius.card,
  },
  divider: { borderTopWidth: 1, borderTopColor: c.line },
  name: { ...type.rowTitle, color: c.fg },
  line: { ...type.meta, color: c.fg3, marginTop: 4 },
  credit: { ...type.caption, color: c.fg3, textAlign: "center", paddingHorizontal: 20 },
}));
