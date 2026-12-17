import { LIMITS, type WeightUnit } from "@leve/core";
import { router, useLocalSearchParams, usePreventRemove } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppData } from "../../src/data/app-data.tsx";
import type { DraftSubject } from "../../src/data/note-drafts.ts";
import { useLive } from "../../src/data/queries.ts";
import { finishPreview } from "../../src/data/read.ts";
import { restTimer } from "../../src/data/rest-timer.ts";
import {
  partnerKeys,
  pickedPlan,
  routineUpdate,
  routineUpdateOutcome,
} from "../../src/data/routine-update.ts";
import { saveSettings } from "../../src/data/settings-actions.ts";
import {
  beginRoutineWorkout,
  finishWorkout,
  WorkoutActionError,
} from "../../src/data/workout-actions.ts";
import {
  discardReviewedActiveWorkout,
  workoutDeletionSnapshot,
} from "../../src/data/workout-review.ts";
import { autoTitle, setLabel, setNumbers, setProgress } from "../../src/model/live.ts";
import { measurementName, missingMeasurements } from "../../src/model/log-values.ts";
import { SyncLine } from "../../src/sync/sync-note.tsx";
import { radius, space, type } from "../../src/theme.ts";
import { DestructiveButton } from "../../src/ui/action-sheet.tsx";
import { afterFeedback } from "../../src/ui/after-feedback.ts";
import { ToggleRow } from "../../src/ui/choice-row.tsx";
import { CommitButton } from "../../src/ui/commit-button.tsx";
import { DurationSheet } from "../../src/ui/duration-editor.tsx";
import { Enter } from "../../src/ui/enter.tsx";
import { FieldError, TitleField } from "../../src/ui/field.tsx";
import { outOfReach } from "../../src/ui/focus.ts";
import {
  dayLabel,
  distanceUnitFor,
  readoutMinutes,
  readoutWeight,
  timeLabel,
  workoutEffort,
  workoutMinutesLabel,
} from "../../src/ui/format.ts";
import { Group } from "../../src/ui/group.tsx";
import { haptic } from "../../src/ui/haptics.ts";
import { CheckIcon, ChevronIcon } from "../../src/ui/icons.tsx";
import { KeyboardRoom } from "../../src/ui/keyboard-room.tsx";
import { MuscleStrip } from "../../src/ui/muscle-strip.tsx";
import { goHome } from "../../src/ui/navigation.ts";
import { showToast } from "../../src/ui/notice.tsx";
import { Readouts } from "../../src/ui/readout.tsx";
import { RoutineChanges, RoutineChoice } from "../../src/ui/routine-changes.tsx";
import { BackButton } from "../../src/ui/screen.tsx";
import { SetEditor } from "../../src/ui/set-editor.tsx";
import { SheetOutline, sheetBorderWidth, sheetRadius } from "../../src/ui/sheet-outline.tsx";
import { Tap } from "../../src/ui/tap.tsx";
import { TextInput } from "../../src/ui/text-input.tsx";
import { themedStyles, useColors, useStyles } from "../../src/ui/themed.ts";
import { useNoteDraft } from "../../src/ui/use-note-drafts.ts";
import { useTicker } from "../../src/ui/use-ticker.ts";
import { ExercisesCompared, WorkoutResults } from "../../src/ui/workout-results.tsx";

type TextDraft = { original: string; value: string };

/** The update turned on for the routine no longer applies; saving again keeps the routine. */
class RoutineUpdateRefused extends WorkoutActionError {
  constructor() {
    super(
      "The routine can’t be updated from this workout anymore. Save again to keep it as it is.",
    );
  }
}

/**
 * Finishing a workout: one summary sheet over it. It leads with the records the workout would set
 * (or how it compares with last time), then its figures, the exercises against last time, whether
 * it counts for its routine, whether the routine takes on what changed in it, and notes. Save
 * workout writes it; Discard asks first. Opened with `next` (a routine chosen on Train while this
 * workout ran), saving starts that routine.
 */
export default function FinishScreen() {
  const data = useLive();
  const { change, store, version } = useAppData();
  const discardReview = useRef<ReturnType<typeof workoutDeletionSnapshot>>(null);
  const params = useLocalSearchParams<{ next?: string | string[] }>();
  const next = Array.isArray(params.next) ? params.next[0] : params.next;
  const nextRoutine = next ? store.get("routine", next) : null;
  const nextTitle =
    nextRoutine?.content && !nextRoutine.deleted ? String(nextRoutine.content.title) : null;
  const insets = useSafeAreaInsets();
  const styles = useStyles(sheet);
  const c = useColors();

  const [draft, setDraft] = useState<{
    id: string;
    title?: TextDraft;
    /**
     * How long the workout lasted, when the lifter set it (otherwise it ends on saving), and the
     * start it was counted from: saving is refused if the start changed since.
     */
    duration?: { seconds: number; from: string };
  }>();
  const [editingTime, setEditingTime] = useState(false);
  const [countForRoutine, setCountForRoutine] = useState(true);
  // Starts as the setting says, which is the choice saved last time; it only applies when the
  // workout differs from its routine.
  const [updateRoutine, setUpdateRoutine] = useState(
    () => data?.settings.autoUpdateRoutineValues ?? false,
  );
  // The choice the lifter made, remembered on saving. Switching to Keep because the update no
  // longer applies isn't one.
  const chosen = useRef<boolean | null>(null);
  // The changes left out (by key), and whether their ticks are showing.
  const [left, setLeft] = useState<ReadonlySet<string>>(() => new Set());
  const [choosing, setChoosing] = useState(false);
  const choose = (on: boolean) => {
    chosen.current = on;
    setUpdateRoutine(on);
    // Update takes every change again; Keep has none to pick.
    setLeft(new Set());
    setChoosing(false);
  };
  // A note on the whole workout, saved with it as a workout note. It waits with the other notes
  // being typed, so it is still here after going back to log more.
  const noteSubject: DraftSubject = {
    type: "summary",
    about: data?.tree.workout.content.title || "Workout",
    workoutId: data?.tree.workout.id ?? "",
  };
  const note = useNoteDraft(noteSubject, true);
  const pinNote = !!note.draft?.pinned;
  const [problem, setProblem] = useState<string | null>(null);
  const [reviewingId, setReviewingId] = useState<string | null>(null);
  const [refusals, setRefusals] = useState(0);
  const [saving, setSaving] = useState(false);
  const scheduledSave = useRef<(() => void) | null>(null);
  const allowRemoval = usePreventRemove(saving);
  useEffect(() => () => scheduledSave.current?.(), []);
  const counting = countForRoutine && !!data?.tree.workout.content.routineId;
  // What saving would show, worked out from the workout as it stands, before anything is written.
  // biome-ignore lint/correctness/useExhaustiveDependencies: version marks every data change.
  const preview = useMemo(
    () => (data ? finishPreview(store, counting) : null),
    [store, version, counting, data],
  );
  // What updating the routine would change, offered only when the workout differs from it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: version marks every data change.
  const routineChange = useMemo(
    () => (data ? routineUpdate(store, data.tree.workout.id) : null),
    [store, version, data],
  );
  // Whether the update was offered on this summary: an update on by default that never applied
  // (no routine, nothing changed) doesn't stop saving.
  const offered = useRef(false);
  useEffect(() => {
    if (routineChange) offered.current = true;
  }, [routineChange]);

  const back = () => {
    if (scheduledSave.current) return;
    if (router.canGoBack()) router.back();
    else router.replace("/workout/active");
  };

  if (!data) {
    return (
      <View style={[styles.screen, { paddingTop: insets.top }]}>
        <SyncLine />
        <View style={styles.emptyState}>
          <Text style={styles.muted}>No workout is in progress.</Text>
          <CommitButton label="Back to Train" onPress={goHome} />
        </View>
      </View>
    );
  }
  const { tree, summary, settings, initialPlan } = data;
  const routineTitle = initialPlan?.title || tree.workout.content.title || "routine";
  const edits = draft?.id === tree.workout.id ? draft : undefined;
  const title = edits?.title?.value ?? tree.workout.content.title;
  const editTitle = (value: string) =>
    setDraft((current) => {
      const same = current?.id === tree.workout.id ? current : { id: tree.workout.id };
      return {
        ...same,
        title: { original: same.title?.original ?? tree.workout.content.title, value },
      };
    });
  const effort = workoutEffort(summary, settings.weightUnit);
  const progress = setProgress(tree);
  const remaining = progress.total - progress.done;
  const rows = tree.entries.flatMap(({ entry, sets }) => {
    const numbers = setNumbers(sets);
    return sets.map((set, index) => ({
      entry: entry.content,
      set,
      label: setLabel(set.content.type, numbers[index] ?? 0),
      missing: missingMeasurements(entry.content.exerciseType, set.content),
    }));
  });
  const incomplete = rows.filter(({ missing }) => missing.length);
  const first = incomplete[0];
  const reviewing = rows.find(({ set }) => set.id === reviewingId);
  const startedAt = tree.workout.content.startedAt;

  const save = () => {
    if (scheduledSave.current) return;
    setSaving(true);
    setProblem(null);
    scheduledSave.current = afterFeedback(commit);
  };

  const commit = () => {
    let updated: string | null = null;
    const written = note.drafts.get(note.key);
    try {
      change((store) => {
        // Worked out again from the workout as it is now, and saved with it. When the routine
        // can't take it anymore (it changed meanwhile, say), saving stops once to say so.
        // When the workout now matches the routine, there is simply nothing to update.
        const wanted = updateRoutine && (offered.current || !!routineChange);
        const outcome = wanted ? routineUpdateOutcome(store, tree.workout.id) : "unchanged";
        if (outcome === "blocked") throw new RoutineUpdateRefused();
        // Only the changes still ticked, whether or not Done was tapped.
        const plan = typeof outcome === "object" ? pickedPlan(outcome, left) : null;
        const update = typeof outcome === "object" && plan ? { ...outcome, next: plan } : null;
        finishWorkout(
          store,
          tree.workout.id,
          {
            ...(edits?.title && { title: edits.title.value }),
            ...(written && { note: { text: written.text, pinned: counting && written.pinned } }),
            ...(edits?.duration && { durationSeconds: edits.duration.seconds }),
            ...(update && { routineUpdate: update }),
            countForRoutine,
          },
          {
            ...(edits?.title && { title: edits.title.original }),
            ...(edits?.duration && { startedAt: edits.duration.from, endedAt: null }),
          },
        );
        updated = update?.title ?? null;
      });
      // Saved with the workout just now.
      note.drafts.cancel(note.key);
    } catch (error) {
      if (error instanceof RoutineUpdateRefused) setUpdateRoutine(false);
      haptic.warning();
      setProblem((error as Error).message);
      setRefusals((n) => n + 1);
      scheduledSave.current = null;
      setSaving(false);
      return;
    }
    haptic.success();
    // The choice made here is where the next summary starts. Only a nicety: the workout is saved.
    const remembered = chosen.current;
    if (remembered !== null && offered.current && remembered !== settings.autoUpdateRoutineValues)
      try {
        change((store) => saveSettings(store, { autoUpdateRoutineValues: remembered }));
      } catch {}
    restTimer.skip(store, tree.workout.id);
    setSaving(false);
    allowRemoval();
    goHome();
    const saved = updated
      ? `Workout added to History. ${updated} updated.`
      : "Workout added to History";
    // The routine chosen on Train starts now. If it can't, History shows the saved session instead.
    if (next) {
      try {
        change((store) => beginRoutineWorkout(store, next), "active-workout");
        router.push("/workout/active");
        showToast(saved);
        return;
      } catch {
        showToast(
          `Workout added to History.${updated ? ` ${updated} updated.` : ""} ${nextTitle ?? "The chosen routine"} couldn’t be started.`,
        );
      }
    } else showToast(saved);
    // Back to the tabs, on History with the new session picked out.
    router.navigate({ pathname: "/history", params: { saved: tree.workout.id } });
  };

  return (
    <View style={[styles.screen, { paddingTop: insets.top + space.sm }]}>
      {/* This screen covers the app's own sync note: a question waiting, sync paused. */}
      <SyncLine />
      <View style={styles.sheet}>
        <View style={styles.grabber} />
        <View style={styles.bar}>
          <View style={styles.side}>
            <BackButton
              label="Log more"
              accessibilityLabel="Back to the workout"
              disabled={saving}
              onPress={back}
            />
          </View>
          <Text accessibilityRole="header" style={styles.barTitle}>
            Summary
          </Text>
          <View style={styles.side} />
        </View>
        <KeyboardRoom>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={styles.content}
            pointerEvents={saving ? "none" : "auto"}
            {...outOfReach(saving)}
          >
            <View style={styles.hero}>
              <Text style={styles.label}>
                Workout complete · {dayLabel(startedAt)} · {timeLabel(startedAt)}
              </Text>
              <TitleField
                accessibilityLabel="Workout name"
                maxLength={LIMITS.titleLength}
                value={title}
                editable={!saving}
                onChangeText={editTitle}
                placeholder={autoTitle(startedAt)}
              />
            </View>

            {preview && (
              <WorkoutResults
                records={preview.records}
                versus={preview.versus}
                last={preview.last}
                settings={settings}
              />
            )}

            <View style={styles.group}>
              <View style={styles.card}>
                <FinishReadouts
                  startedAt={startedAt}
                  durationSeconds={edits?.duration?.seconds}
                  onTime={() => setEditingTime(true)}
                  effort={effort}
                  volumeKg={summary.volumeKg}
                  unit={settings.weightUnit}
                  sets={summary.sets}
                  setsLabel={summary.sets === progress.done ? "Sets" : "Counted sets"}
                  reps={summary.reps}
                />
                <MuscleStrip
                  amounts={data.muscleSets}
                  label="Muscles worked · sets"
                  height={64}
                  expandable
                />
              </View>
            </View>

            {preview && preview.exercises.length > 0 && (
              <ExercisesCompared
                exercises={preview.exercises}
                bars={preview.bars}
                best={preview.best}
                records={preview.records}
                places={preview.places}
                settings={settings}
              />
            )}

            {routineChange && (
              <RoutineChanges
                update={routineChange}
                on={updateRoutine}
                settings={settings}
                left={left}
                choosing={choosing}
                onChoosing={setChoosing}
                onToggle={(key) => {
                  haptic.select();
                  // Superset partners go together, so each superset saves whole.
                  const keys = partnerKeys(routineChange, key);
                  const out = new Set(left);
                  if (left.has(key)) for (const other of keys) out.delete(other);
                  else for (const other of keys) out.add(other);
                  // Nothing left to save: that's Keep.
                  if (routineChange.exercises.every((change) => out.has(change.key))) choose(false);
                  else setLeft(out);
                }}
              />
            )}

            {editingTime && (
              <DurationSheet
                startedAt={startedAt}
                seconds={
                  edits?.duration?.seconds ??
                  Math.max(0, Math.floor((Date.now() - Date.parse(startedAt)) / 1000))
                }
                onClose={() => setEditingTime(false)}
                onSet={(seconds) => {
                  setDraft((current) => ({
                    ...(current?.id === tree.workout.id ? current : { id: tree.workout.id }),
                    duration: { seconds, from: startedAt },
                  }));
                  setEditingTime(false);
                }}
              />
            )}

            {tree.workout.content.routineId && (
              <Group>
                <ToggleRow
                  label={`Count as ${initialPlan?.title ?? "routine session"}`}
                  hint="Show this session in the routine's history"
                  on={countForRoutine}
                  onChange={setCountForRoutine}
                />
              </Group>
            )}

            <Group
              label="Notes"
              footnote={
                counting && pinNote
                  ? `Saved as a workout note. Shows in every ${routineTitle} until you delete it.`
                  : counting
                    ? `Saved as a workout note. Shows in the next ${routineTitle}, then stays with this one.`
                    : "Saved as a workout note. Shows in your next workout, then stays with this one."
              }
            >
              <TextInput
                accessibilityLabel="Workout note"
                maxLength={LIMITS.noteLength}
                value={note.draft?.text ?? ""}
                editable={!saving}
                onChangeText={(value) => note.drafts.type(noteSubject, note.session, value)}
                multiline
                placeholder="How did it go?"
                placeholderTextColor={c.fg3}
                style={styles.notes}
              />
              {counting && (
                <ToggleRow
                  divider
                  label={`Pin to ${routineTitle}`}
                  disabled={saving}
                  on={pinNote}
                  onChange={(on) => note.drafts.choosePin(noteSubject, on)}
                />
              )}
            </Group>
          </ScrollView>
        </KeyboardRoom>

        <View style={[styles.footer, { paddingBottom: insets.bottom + space.md }]}>
          {remaining > 0 && (
            <Text style={styles.footnote}>
              {progress.done} of {progress.total} sets logged · {remaining} unfinished. Only logged
              sets will be saved.
            </Text>
          )}
          {nextTitle && <Text style={styles.footnote}>{nextTitle} starts after saving.</Text>}
          {first && (
            <Tap
              accessibilityRole="button"
              disabled={saving}
              onPress={() => setReviewingId(first.set.id)}
              scaleTo={0.98}
              style={styles.review}
            >
              <View style={styles.reviewText}>
                <Text style={styles.reviewTitle}>
                  {incomplete.length} {incomplete.length === 1 ? "set has" : "sets have"} missing
                  values
                </Text>
                <Text style={styles.reviewDetail}>
                  {first.entry.exerciseName} · Set {first.label} · Add{" "}
                  {first.missing
                    .map((m) => measurementName(m, first.entry.exerciseType))
                    .join(" and ")}
                </Text>
              </View>
              <ChevronIcon color={c.fg3} size={16} strokeWidth={2} />
            </Tap>
          )}
          {reviewing && (
            <SetEditor
              key={reviewing.set.id}
              scope="active-workout"
              set={reviewing.set}
              focusMetric={reviewing.missing[0]}
              rowLabel={reviewing.label}
              exercise={reviewing.entry.exerciseName}
              exerciseType={reviewing.entry.exerciseType}
              unit={settings.weightUnit}
              distanceUnit={distanceUnitFor(reviewing.set.content.distanceMeters ?? 0, settings)}
              onClose={() => setReviewingId(null)}
            />
          )}
          {routineChange && (
            <RoutineChoice
              update={routineChange}
              on={updateRoutine}
              picked={routineChange.exercises.filter((change) => !left.has(change.key)).length}
              onChange={choose}
              disabled={saving}
            />
          )}
          {problem && (
            // Keyed by the refusal, so each one is shown (and announced) again, even with the same message.
            <Enter key={refusals}>
              <FieldError message={problem} />
            </Enter>
          )}
          <CommitButton
            label={
              saving
                ? "Saving workout…"
                : routineChange && updateRoutine
                  ? `Save and update ${routineChange.title}`
                  : "Save workout"
            }
            detail={[
              [effort.amount, effort.unit].filter(Boolean).join(" "),
              `${summary.sets} ${summary.sets === 1 ? "set" : "sets"}`,
            ].join(" · ")}
            icon={<CheckIcon color={c.commitInk} size={24} strokeWidth={2.4} />}
            busy={saving}
            onPress={save}
          />
          <DestructiveButton
            key={tree.workout.id}
            label="Discard workout"
            disabled={saving}
            message={`This workout and its ${progress.done} logged ${progress.done === 1 ? "set" : "sets"} will be deleted. This can’t be undone.`}
            keep="Keep training"
            busyLabel="Discarding…"
            onAsk={() => {
              discardReview.current = workoutDeletionSnapshot(store, tree.workout.id);
            }}
            capture
            onConfirm={() => {
              if (scheduledSave.current) return;
              try {
                change(
                  (store) =>
                    discardReviewedActiveWorkout(store, tree.workout.id, discardReview.current),
                  "active-workout",
                );
              } catch (error) {
                haptic.warning();
                setProblem((error as Error).message);
                setRefusals((n) => n + 1);
                return;
              }
              restTimer.skip(store, tree.workout.id);
              goHome();
            }}
          />
        </View>
        <SheetOutline />
      </View>
    </View>
  );
}

/**
 * The workout's figures: its time so far (or the duration set for it), its volume (or logged
 * time), sets and reps. Tapping the time sets the duration. The time ticks here on its own, so the
 * form doesn't render again every second.
 */
function FinishReadouts({
  startedAt,
  durationSeconds,
  onTime,
  effort,
  volumeKg,
  unit,
  sets,
  setsLabel,
  reps,
}: {
  startedAt: string;
  durationSeconds: number | undefined;
  onTime: () => void;
  effort: ReturnType<typeof workoutEffort>;
  volumeKg: number;
  unit: WeightUnit;
  sets: number;
  setsLabel: string;
  reps: number;
}) {
  const now = useTicker(durationSeconds === undefined);
  const minutes = Math.max(
    0,
    Math.round(
      durationSeconds === undefined ? (now - Date.parse(startedAt)) / 60_000 : durationSeconds / 60,
    ),
  );
  const time = readoutMinutes(minutes);
  const volume = effort.label === "Volume";
  return (
    <Readouts
      cells={[
        {
          label: "Time",
          value: time.value,
          unit: time.unit,
          accessibilityLabel: `Time ${workoutMinutesLabel(minutes)}. Change the duration`,
          onPress: onTime,
        },
        {
          label: effort.label,
          value: volume ? readoutWeight(volumeKg, unit) : effort.amount,
          unit: effort.unit,
          width: 1.35,
          accessibilityLabel: `${effort.label} ${[effort.amount, effort.unit].filter(Boolean).join(" ")}`,
        },
        { label: setsLabel, value: String(sets), width: 0.8 },
        { label: "Reps", value: String(reps), width: 0.85 },
      ]}
    />
  );
}

const sheet = themedStyles((c) => ({
  screen: { flex: 1, backgroundColor: c.bg },
  emptyState: { padding: space.xl, gap: space.lg },
  sheet: {
    flex: 1,
    backgroundColor: c.bg,
    borderTopLeftRadius: sheetRadius,
    borderTopRightRadius: sheetRadius,
    paddingTop: sheetBorderWidth,
    overflow: "hidden",
  },
  grabber: {
    alignSelf: "center",
    width: 40,
    height: 5,
    borderRadius: 3,
    marginTop: 8,
    backgroundColor: c.line2,
  },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 56,
    paddingTop: 6,
    paddingBottom: 4,
    paddingHorizontal: 12,
  },
  side: { minWidth: 96, flexDirection: "row" },
  barTitle: { flex: 1, textAlign: "center", ...type.rowTitle, fontSize: 15, color: c.fg },
  muted: { ...type.caption, color: c.fg2 },
  content: { paddingBottom: space.lg },
  hero: { paddingTop: 2, paddingBottom: 16, paddingHorizontal: space.xl },
  label: { ...type.label, color: c.fg3 },
  group: { marginHorizontal: 14, marginBottom: 22 },
  card: {
    backgroundColor: c.s1,
    borderWidth: 1,
    borderColor: c.line,
    borderRadius: radius.card,
    overflow: "hidden",
  },
  notes: {
    minHeight: 84,
    paddingVertical: 14,
    paddingHorizontal: space.lg,
    textAlignVertical: "top",
    ...type.body,
    color: c.fg,
  },
  footnote: { ...type.caption, fontSize: 12, color: c.fg3, paddingHorizontal: 6 },
  review: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    minHeight: 52,
    paddingVertical: 10,
    paddingLeft: 14,
    paddingRight: 12,
    borderRadius: radius.button,
    backgroundColor: c.s1,
    borderWidth: 1,
    borderColor: c.line2,
    borderLeftWidth: 3,
    borderLeftColor: c.alert,
  },
  reviewText: { flex: 1, minWidth: 0, gap: 3 },
  reviewTitle: { ...type.rowTitle, fontSize: 14.5, color: c.fg },
  reviewDetail: { ...type.meta, color: c.fg2 },
  footer: {
    paddingHorizontal: 14,
    paddingTop: 10,
    gap: space.sm,
    borderTopWidth: 1,
    borderTopColor: c.line,
    backgroundColor: c.bg,
  },
}));
