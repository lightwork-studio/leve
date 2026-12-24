import {
  type EffortScale,
  type ExerciseType,
  METRICS_BY_TYPE,
  type SetDistanceUnit,
  type SetMetric,
} from "@leve/core";
import { router, useNavigation } from "expo-router";
import {
  type ComponentRef,
  memo,
  type ReactNode,
  type RefCallback,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AccessibilityInfo,
  BackHandler,
  Keyboard,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from "react-native";
import Animated, { useReducedMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { takeActivityLoggedSet } from "../../src/data/activity-logged-set.ts";
import { useAppData } from "../../src/data/app-data.tsx";
import { liveWorkoutNotes } from "../../src/data/live-workout-notes.ts";
import { hasUnread, useSeenComments } from "../../src/data/note-seen.ts";
import { useLive, useLiveRecords, usePastWorkouts } from "../../src/data/queries.ts";
import { displayedSet } from "../../src/data/read.ts";
import { restProgress, restTimer, useRest } from "../../src/data/rest-timer.ts";
import {
  deleteHeldSet,
  heldSet,
  holdSetRemoval,
  undoSetRemoval,
} from "../../src/data/set-removal.ts";
import { useShowTargets } from "../../src/data/show-targets.ts";
import { canChangeTrackRir, useTrackRir } from "../../src/data/track-rir.ts";
import {
  addSelectedExercises,
  addSet,
  canRecordSetReserve,
  exerciseRemovalSnapshot,
  leaveWorkoutSuperset,
  logSet,
  moveWorkoutExercise,
  removeWorkoutExercise,
  replaceWorkoutExercise,
  setExerciseRest,
  supersetWithPrevious,
  unlogSet,
  updateSet,
  WorkoutActionError,
} from "../../src/data/workout-actions.ts";
import {
  discardReviewedActiveWorkout,
  workoutDeletionSnapshot,
} from "../../src/data/workout-review.ts";
import { padTrace } from "../../src/diagnostics/pad-trace.ts";
import {
  effortCaption,
  effortField,
  effortLabel,
  effortValue,
  setEffortScale,
} from "../../src/model/effort.ts";
import {
  fieldOrder,
  nextField,
  type PadKey,
  stepLabel,
  stepSize,
  stepText,
  typeKey,
} from "../../src/model/inline-edit.ts";
import {
  hintTarget,
  type PreviousSet,
  routineTarget,
  setProgress,
  topOfRepRanges,
} from "../../src/model/live.ts";
import { correctionValues, parseTyped } from "../../src/model/log-values.ts";
import type { WorkoutRecord } from "../../src/model/progress.ts";
import {
  currentPop,
  justReached,
  loggedSets,
  type ReachedRecords,
  type RecordsSeen,
  recordsBySet,
} from "../../src/model/record-pop.ts";
import {
  asksRir,
  countsReps,
  showsRirColumn,
  stepRir,
  stepRpe,
  typedRpe,
  typeRir,
  typeRpe,
} from "../../src/model/rir.ts";
import {
  roundRestIndex,
  type SupersetPlace,
  supersetCards,
  supersetMemberships,
  supersetRound,
} from "../../src/model/supersets.ts";
import type { NoteComment, WorkoutPlan } from "../../src/model/types.ts";
import { countsTowardTotals } from "../../src/model/volume.ts";
import type { ExerciseCardNotes as CardNotes } from "../../src/model/workout-notes.ts";
import { SyncLine, SyncLineOverSheet } from "../../src/sync/sync-note.tsx";
import { font, gutter, numeral, radius, space, touch, type } from "../../src/theme.ts";
import { ABOVE_MODAL } from "../../src/ui/above-modal.ts";
import { ActionSheet, DestructiveButton, useConfirmation } from "../../src/ui/action-sheet.tsx";
import { afterFeedback } from "../../src/ui/after-feedback.ts";
import { CommitButton } from "../../src/ui/commit-button.tsx";
import { Enter, StillOnOpen } from "../../src/ui/enter.tsx";
import { ExerciseCardNotes } from "../../src/ui/exercise-card-notes.tsx";
import { ExerciseThumb } from "../../src/ui/exercise-image.tsx";
import { useExerciseMove } from "../../src/ui/exercise-move.ts";
import { ExercisePicker } from "../../src/ui/exercise-picker.tsx";
import { announce, lastFocusMove, moveFocus, outOfReach } from "../../src/ui/focus.ts";
import { foldedFigure, foldedSets, foldScroll } from "../../src/ui/folded-exercise.ts";
import {
  type DistancePreferences,
  distanceSuffix,
  durationLabel,
  workoutEffort,
} from "../../src/ui/format.ts";
import { haptic } from "../../src/ui/haptics.ts";
import {
  ArrowIcon,
  CheckIcon,
  ChevronIcon,
  ForwardIcon,
  LinkIcon,
  MoreIcon,
  PlusIcon,
  SwapIcon,
  TimerIcon,
  TrashIcon,
  UnlinkIcon,
} from "../../src/ui/icons.tsx";
import { SheetKeyboardAccessory } from "../../src/ui/keyboard-accessory.tsx";
import { KeyboardRoom } from "../../src/ui/keyboard-room.tsx";
import {
  DockLine,
  EditHeader,
  Keypad,
  RestSlab,
  SetStrip,
  Strong,
} from "../../src/ui/live/dock.tsx";
import { EditingRest, RestCompletion } from "../../src/ui/live/editing-rest.tsx";
import { WorkoutNotesTile } from "../../src/ui/live/notes-tile.tsx";
import { RECORD_POP_MS, RecordPop, recordPopMessage } from "../../src/ui/live/record-pop.tsx";
import { RestDialog } from "../../src/ui/live/rest-dialog.tsx";
import { RirPicks, RirQuestion } from "../../src/ui/live/rir.tsx";
import { SetEditorDock } from "../../src/ui/live/set-editor-dock.tsx";
import {
  type FieldView,
  fieldView,
  logValues,
  metricsOf,
  previousText,
  setDefaults,
  targetCaption,
  typedNumber,
  valuesLine,
} from "../../src/ui/live/set-fields.ts";
import { useSheetDrag } from "../../src/ui/live/sheet-drag.ts";
import { SwipeRow } from "../../src/ui/live/swipe-row.tsx";
import {
  afterLog,
  type DockTarget,
  dockTarget,
  type Entry,
  entryDistanceUnit,
  exerciseAfterLog,
  type LiveSet,
  labelOf,
  pendingAsk,
  previousForWorkout,
  restAfterLog,
} from "../../src/ui/live/targets.ts";
import { UndoToast } from "../../src/ui/live/undo-toast.tsx";
import { layout } from "../../src/ui/motion.ts";
import { WorkoutMuscleSummary } from "../../src/ui/muscle-map.tsx";
import { goHome } from "../../src/ui/navigation.ts";
import { showToast } from "../../src/ui/notice.tsx";
import { type Anchor, PopoverMenu, useAnchor } from "../../src/ui/popover-menu.tsx";
import { RecordMark } from "../../src/ui/record-mark.tsx";
import { revealInList, revealUnlessShown, showsEnough } from "../../src/ui/reveal.ts";
import { sameData } from "../../src/ui/same-data.ts";
import { SetChip, setNumbers } from "../../src/ui/set-chip.tsx";
import { SetSyncReview } from "../../src/ui/set-sync-review.tsx";
import { recordColumn } from "../../src/ui/set-table.tsx";
import { inputValue, weightSign } from "../../src/ui/set-values.ts";
import { SheetOutline, sheetBorderWidth } from "../../src/ui/sheet-outline.tsx";
import { SheetPageHost } from "../../src/ui/sheet-page.tsx";
import { Tap } from "../../src/ui/tap.tsx";
import { themedStyles, useColors, useStyles } from "../../src/ui/themed.ts";
import {
  clearSetStopwatch,
  readSetStopwatch,
  useSetStopwatch,
  writeSetStopwatch,
} from "../../src/ui/use-set-stopwatch.ts";
import { useSettled } from "../../src/ui/use-settled.ts";
import { clock, useTicker } from "../../src/ui/use-ticker.ts";
import { type SetDrafts, useWorkoutInputs } from "../../src/ui/use-workout-inputs.ts";
import { holdPickWhile, useWorkoutSelection } from "../../src/ui/use-workout-selection.ts";
import { WorkoutDetailsEditor } from "../../src/ui/workout-details-editor.tsx";
import { WorkoutNotesPanel } from "../../src/ui/workout-notes-panel.tsx";

type Unit = "kg" | "lbs";
type Opened = NonNullable<Parameters<typeof updateSet>[3]>;

const setCount = (n: number) => `${n} ${n === 1 ? "set" : "sets"}`;

/** A column's heading: KG, REPS, TIME, KM… */
const HEADINGS: Record<SetMetric, (unit: Unit, distanceUnit: SetDistanceUnit) => string> = {
  weight: (unit) => unit.toUpperCase(),
  reps: () => "REPS",
  duration: () => "TIME",
  distance: (_, distanceUnit) => distanceSuffix(distanceUnit).toUpperCase(),
  count: () => "COUNT",
};

/** A field's name in a sentence. */
function fieldName(metric: SetMetric, type: string): string {
  if (metric === "count") return type === "steps_duration" ? "steps" : "floors";
  if (metric === "duration") return "time";
  return metric;
}

/**
 * The field being typed on the dock's number pad: one at a time, anywhere in the list. `from` says
 * whether it was opened from the list (Next walks on through the workout) or from the dock's own
 * strip (Next goes through that set's fields, then closes).
 */
interface Editing {
  entryId: string;
  setId: string;
  metric: SetMetric;
  /** Just opened: the first key replaces what it shows. */
  fresh: boolean;
  from: "list" | "dock";
  /** For a logged set, the correction typed so far, and the set as it was when opened. */
  correction?: { text: string | undefined; opened: Opened };
}

/** Effort being typed on the pad (after RIR 5+ or RPE 6−), for one set. */
interface RirTyping {
  setId: string;
  scale: EffortScale;
  text: string;
  /** Just opened: the first key replaces what it shows. */
  fresh: boolean;
}

/** How long Undo stays after a set is removed, unless something else is done first. */
const UNDO_MS = 8000;
/** How long a released check stays painted while the web's click, which logs it, is on its way. */
const CLICK_AFTER_RELEASE_MS = 150;
/** How long it stays while a screen reader is running on a phone, to reach and hear it. */
const UNDO_READING_MS = 10 * UNDO_MS;
/** Said once the workout is left, when a set removed just before it changed and so was kept. */
const REMOVAL_KEPT = "A removed set changed, so it was kept.";
/** Said instead when it couldn't be deleted for another reason. */
const REMOVAL_NOT_DELETED = "A removed set couldn't be deleted, so it was kept.";
/** How many frames bringing a log's next exercise into view waits for a card folding to lay out. */
const FOLD_WAIT_FRAMES = 10;

/** A screen reader's way to remove a set, on every part of its row. */
const REMOVE_ACTIONS = [{ name: "remove", label: "Remove set" }];

interface FieldProblem {
  setId: string;
  metric?: SetMetric;
  message: string;
}

export default function ActiveWorkoutScreen() {
  const styles = useStyles(sheet);
  const c = useColors();
  const data = useLive();
  // A cold history read waits until the screen has slid in.
  const settled = useSettled();
  const history = usePastWorkouts(settled && !!data);
  const { change, store, version, historyVersion } = useAppData();
  const discardReview = useRef<ReturnType<typeof workoutDeletionSnapshot>>(null);
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();

  const workoutId = data?.tree.workout.id;
  const { drafts, latestDrafts, setDrafts, distanceUnits, chooseDistanceUnit } = useWorkoutInputs(
    store,
    workoutId,
  );
  const { focusIndex, pickedSetId, focusExercise, focusSet } = useWorkoutSelection(
    store,
    data?.tree,
  );
  // Every set's stopwatch can change what the list and the dock show.
  useSetStopwatch(store, workoutId ?? "");
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const scrollY = useRef(0);
  const headings = useRef(new Map<string, ComponentRef<typeof View>>());
  const rows = useRef(new Map<string, ComponentRef<typeof View>>());
  /** Each set's own control (its number), for focus to come back to. */
  const setControls = useRef(new Map<string, ComponentRef<typeof View>>());
  const cancelFocus = useRef<() => void>(undefined);
  useEffect(() => () => cancelFocus.current?.(), []);
  /** The exercise picker, open on a workout: adding to it, or replacing one of its exercises. */
  const [picker, setPicker] = useState<{
    workoutId: string;
    replace?: { entryId: string; exerciseId: string };
  } | null>(null);
  const picking = picker !== null && picker.workoutId === workoutId;
  const replacing = picking ? picker.replace : undefined;
  useEffect(() => {
    setPicker((open) => (open?.workoutId === workoutId ? open : null));
  }, [workoutId]);
  const togglePicker = (id: string) => {
    if (picking) return setPicker(null);
    // The picker covers the set being typed: it is saved (or stays, saying why) first.
    if (!commitTyping()) return;
    closeEditors();
    // Nor does the keyboard stay up for a note field it covers.
    Keyboard.dismiss();
    setPicker({ workoutId: id });
  };
  const addButton = useRef<ComponentRef<typeof View>>(null);
  const [editingDetails, setEditingDetails] = useState<string | null>(null);
  const [editing, showEditing] = useState<Editing | null>(null);
  /**
   * The field being typed as of the last key, ahead of the render that shows it. Taps that arrive
   * together reach their handlers before React renders again, so each key builds on this rather
   * than on what was rendered: otherwise all but the last of them would be lost.
   */
  const editingNow = useRef<Editing | null>(null);
  const setEditing = (next: Editing | null) => {
    editingNow.current = next;
    showEditing(next);
  };
  const [accepted, setAccepted] = useState<ReadonlySet<string>>(new Set());
  const [fieldProblem, setFieldProblem] = useState<FieldProblem | null>(null);
  /** The exercise whose rest is being changed, its rest when the dialog opened, and whether the rest running now changes too. */
  const [restFor, setRestFor] = useState<{
    entryId: string;
    running: boolean;
    originalSeconds: number;
  } | null>(null);
  const revealCard = useRef<string | null>(
    focusIndex > 0 ? (data?.tree.entries[focusIndex]?.entry.id ?? null) : null,
  );
  const cardPositions = useRef(new Map<string, number>());
  const cardHeights = useRef(new Map<string, number>());
  /** Each exercise's place in the list, with its superset's header over the first one. */
  const cardViews = useRef(new Map<string, ComponentRef<typeof View>>());
  /** Cards that have just folded, waiting for their new height to scroll the list by. */
  const folding = useRef(new Set<string>());
  /** Whether each card was finished when the list last showed. */
  const wasFinished = useRef(new Map<string, boolean>());
  /** Whether each card is folded, as it last said. */
  const foldedCards = useRef(new Map<string, boolean>());
  // After every showing (no deps), for the next one to tell which cards have just changed.
  useEffect(() => {
    for (const { entry, sets } of data?.tree.entries ?? [])
      wasFinished.current.set(
        entry.id,
        sets.length > 0 && sets.every((set) => set.content.completedAt !== null),
      );
  });
  const revealPendingCard = useCallback(() => {
    const id = revealCard.current;
    const y = id ? cardPositions.current.get(id) : undefined;
    if (y === undefined || !scroll.current) return;
    scroll.current.scrollTo({ y, animated: false });
    revealCard.current = null;
  }, []);
  useEffect(() => {
    if (picking || !revealCard.current) return;
    const frame = requestAnimationFrame(revealPendingCard);
    return () => cancelAnimationFrame(frame);
  }, [picking, revealPendingCard]);
  /** How tall the list's view is, as it last said. */
  const viewHeight = useRef(0);
  /**
   * Scrolls the list so an exercise's card starts at its top. With `unlessShown`, it stays put
   * while the list shows enough of the card (see `showsEnough`), judged at `offset` when given: where
   * the list is scrolling to.
   */
  const revealExercise = (id: string, unlessShown?: { offset?: number }) => {
    const card = cardViews.current.get(id);
    if (Platform.OS === "web" && card) {
      // An earlier card may have grown without a new layout for this one.
      const element = card as unknown as HTMLElement;
      if (unlessShown)
        revealUnlessShown(element, cardHeights.current.get(id) ?? 0, unlessShown.offset);
      else revealInList(element, "start");
      return;
    }
    if (unlessShown) {
      const top = cardPositions.current.get(id);
      const height = cardHeights.current.get(id);
      if (top === undefined || height === undefined || viewHeight.current <= 0) return;
      const offset = unlessShown.offset ?? scrollY.current;
      if (showsEnough(top - offset, height, viewHeight.current)) return;
    }
    revealCard.current = id;
    revealPendingCard();
  };
  /**
   * The exercise a log has just selected, to bring into view once the list shows the log, and
   * where the list is scrolling to meanwhile when a card that folded moved it (see onLayout).
   */
  const logReveal = useRef<{ id: string; offset?: number } | null>(null);
  const logRevealFrame = useRef<number | undefined>(undefined);
  const revealLogged = (frames = 0) => {
    logRevealFrame.current = undefined;
    const pending = logReveal.current;
    if (!pending) return;
    // A card folding with the log moves the cards after it and may scroll the list to keep the
    // lifter's place. That comes first, so this judges where everything ends up and doesn't
    // scroll against it. Only for a few frames, in case a fold is never laid out.
    if (folding.current.size > 0 && frames < FOLD_WAIT_FRAMES) {
      logRevealFrame.current = requestAnimationFrame(() => revealLogged(frames + 1));
      return;
    }
    logReveal.current = null;
    revealExercise(pending.id, { offset: pending.offset });
  };
  // After every showing (no deps), so a log waits for the list to show it.
  useEffect(() => {
    if (logReveal.current && logRevealFrame.current === undefined)
      logRevealFrame.current = requestAnimationFrame(() => revealLogged());
  });
  useEffect(
    () => () => {
      if (logRevealFrame.current !== undefined) cancelAnimationFrame(logRevealFrame.current);
    },
    [],
  );
  /** Brings an exercise's card to the top of the list and selects it. */
  const jumpTo = (id: string) => {
    const heading = headings.current.get(id);
    if (Platform.OS !== "web") Keyboard.dismiss();
    logReveal.current = null;
    revealExercise(id);
    focusExercise(id);
    cancelFocus.current?.();
    cancelFocus.current = moveFocus(heading);
  };
  /**
   * What went wrong last, and where: on the card of the exercise it went wrong for (by its foot,
   * for a set added there), so it is seen where the lifter is; anything else at the top of the list.
   */
  const [shownProblem, setShownProblem] = useState<{
    message: string;
    at: ProblemPlace | null;
  } | null>(null);
  const problem = shownProblem?.message ?? null;
  const setProblem = (message: string | null, at: ProblemPlace | null = null) =>
    setShownProblem(message === null ? null : { message, at });
  const [trackRir] = useTrackRir();
  const showTargets = useShowTargets();
  /** The set whose editor the dock is showing (its type, and Remove set). */
  const [setEditor, setSetEditor] = useState<string | null>(null);
  /** The row slid open to show Remove. */
  const [swiped, setSwiped] = useState<string | null>(null);
  /** A set just removed, which Undo can still bring back. */
  const [removed, setRemoved] = useState<{
    setId: string;
    entryId: string;
    message: string;
  } | null>(null);
  const undoRef = useRef<ComponentRef<typeof View>>(null);
  /** The removal whose Undo the person moved keyboard focus to: it waits while it has. */
  const [undoFocused, setUndoFocused] = useState<string | null>(null);
  /** Where focus goes once the screen has drawn what changed (the set Undo brought back...). */
  const focusNext = useRef<(() => ComponentRef<typeof View> | undefined) | null>(null);
  /** The set just logged that is asked for its reps in reserve. */
  const [rirAsk, setRirAsk] = useState<string | null>(null);
  /** Whether the rest has run while asking: once it ends, the question goes. */
  const askedDuringRest = useRef(false);
  /** Asks about a set the Live Activity logged, as the screen as last drawn sees it. */
  const askAfterActivityLog = useRef<(setId: string) => void>(() => {});
  const [rirPicker, setRirPicker] = useState<{ setId: string; from: "list" | "dock" } | null>(null);
  const [rirTyping, showRirTyping] = useState<RirTyping | null>(null);
  /** Effort being typed as of the last key, ahead of the render (see `editingNow`). */
  const rirTypingNow = useRef<RirTyping | null>(null);
  const setRirTyping = (next: RirTyping | null) => {
    rirTypingNow.current = next;
    showRirTyping(next);
  };
  const rirPickerNow = useRef(rirPicker);
  rirPickerNow.current = rirPicker;
  // Leaving the app drops a picked set, but not one still being typed or chosen here: back in the
  // app, the editor and the dock still show the same set. The lock screen keeps to the order.
  useEffect(
    () =>
      holdPickWhile(
        store,
        (setId) =>
          editingNow.current?.setId === setId ||
          rirTypingNow.current?.setId === setId ||
          rirPickerNow.current?.setId === setId,
      ),
    [store],
  );
  const previous =
    data && history
      ? previousForWorkout(history, data.tree, data.settings, data.initialPlan)
      : null;

  const notes = workoutId ? liveWorkoutNotes(store, workoutId, version, historyVersion) : null;
  const journal = notes?.journal;
  const carried = journal?.carried ?? [];
  const needsReview =
    !!journal &&
    (journal.problems.length > 0 || carried.some(({ note }) => journal.rejectedIds.has(note.id)));
  const seenComments = useSeenComments();
  const [notesOpen, setNotesOpen] = useState(false);
  const notesUnread =
    !!journal &&
    [...carried.map(({ note }) => note), ...journal.notes].some((note) =>
      hasUnread(journal.comments.get(note.id), seenComments),
    );
  const rest = useRest(store, workoutId, version);
  useRestEnd(rest);

  // Personal records, worked out again as each set is logged: a brass mark on the set holding
  // one, and a short pop-up when a set just logged takes one.
  const liveRecords = useLiveRecords(data?.tree);
  const recordSets = useMemo(() => recordsBySet(liveRecords ?? []), [liveRecords]);
  const [recordPop, setRecordPop] = useState<ReachedRecords | null>(null);
  const shownPop = useMemo(
    () => recordPop && currentPop(recordPop, recordSets.get(recordPop.setId)),
    [recordPop, recordSets],
  );
  /** The records held and sets logged when last looked at, so only a newly taken one pops up. */
  const recordsSeen = useRef<{ workoutId: string; seen: RecordsSeen } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: records change with every logged set.
  useEffect(() => {
    if (!liveRecords || !data) return;
    const id = data.tree.workout.id;
    const before = recordsSeen.current?.workoutId === id ? recordsSeen.current.seen : null;
    recordsSeen.current = {
      workoutId: id,
      seen: { records: liveRecords, logged: loggedSets(data.tree, before?.logged) },
    };
    // The records already held when the workout opens (or the history is first read) don't pop.
    if (!before) return;
    const reached = justReached(before, liveRecords, data.tree, Date.now());
    if (!reached) return;
    setRecordPop(reached);
    haptic.success();
    announce(recordPopMessage(reached, data.settings.weightUnit, data.settings));
  }, [liveRecords]);
  useEffect(() => {
    if (!recordPop) return;
    const timer = setTimeout(() => setRecordPop(null), RECORD_POP_MS);
    return () => clearTimeout(timer);
  }, [recordPop]);
  // Removing a set ends the pop-up, so Undo doesn't bring it back to play again; so does a
  // correction that takes its records away, so correcting back doesn't either.
  useEffect(() => {
    if (removed || (recordPop && !shownPop)) setRecordPop(null);
  }, [removed, recordPop, shownPop]);

  // A field the minimised workout couldn't log without opens for typing.
  // biome-ignore lint/correctness/useExhaustiveDependencies: taken once, when the workout opens.
  useEffect(() => {
    if (!workoutId) return;
    const ask = pendingAsk.take(store, workoutId);
    if (!ask) return;
    setEditing({
      entryId: ask.entryId,
      setId: ask.setId,
      metric: ask.metric,
      fresh: true,
      from: "list",
    });
    setFieldProblem({ setId: ask.setId, metric: ask.metric, message: ask.message });
  }, [workoutId]);

  /**
   * Runs a change, showing what went wrong instead of failing silently: `at` that exercise's card
   * when the change is to one.
   */
  const run = (fn: Parameters<typeof change>[0], at?: ProblemPlace): boolean => {
    try {
      change(fn, "active-workout");
      setProblem(null);
      return true;
    } catch (error) {
      haptic.warning();
      setProblem((error as Error).message, at);
      return false;
    }
  };
  /**
   * Deletes the set removed last, now that its Undo has gone (it was only held back until now, so
   * an undone removal never reaches sync). When the workout is being left, a deletion it refuses
   * is told in a toast, since this screen and its problem are going away. Returns whether nothing
   * was refused.
   */
  const settleRemoval = (leaving = false): boolean => {
    if (removed) setRemoved(null);
    const held = heldSet(store);
    if (!held) return true;
    // A refused deletion shows on the card the set came back to.
    if (!leaving)
      return run((db) => deleteHeldSet(db), { entryId: held.opened.values.workoutExerciseId });
    try {
      change((db) => deleteHeldSet(db), "active-workout");
      return true;
    } catch (error) {
      haptic.warning();
      showToast(error instanceof WorkoutActionError ? REMOVAL_KEPT : REMOVAL_NOT_DELETED);
      return false;
    }
  };
  const settle = useRef(settleRemoval);
  settle.current = settleRemoval;
  /** Runs a change after settling a removal: anything else done ends its Undo. */
  const attempt = (fn: Parameters<typeof change>[0], at?: ProblemPlace): boolean => {
    settleRemoval();
    return run(fn, at);
  };
  /**
   * An undo tapped on a set's check. Its check clears at once and the undo is written a frame later,
   * as the write redraws the whole workout. Anything done meanwhile writes it first, so taps still
   * apply in the order they were made.
   */
  const pendingUndo = useRef<{ setId: string; cancel: () => void; write: () => void } | null>(null);
  const latestUnlog = useRef<(setId: string) => void>(() => {});
  const writeUndo = () => {
    const pending = pendingUndo.current;
    if (!pending) return;
    pendingUndo.current = null;
    pending.cancel();
    pending.write();
  };
  const undoSoon = (setId: string, settled: () => void) => {
    writeUndo();
    const write = () => {
      settled();
      latestUnlog.current(setId);
    };
    pendingUndo.current = { setId, write, cancel: afterFeedback(writeUndo) };
  };
  // Leaving the screen writes it too: its check already showed it undone.
  const undoOnLeave = useRef(writeUndo);
  undoOnLeave.current = writeUndo;
  useEffect(() => () => undoOnLeave.current(), []);
  /**
   * Comes first in every tap: a row slid open closes, and that is all the tap does; otherwise a
   * removal can no longer be undone. Returns whether the tap is used up.
   */
  const gate = (): boolean => {
    writeUndo();
    if (swiped) {
      setSwiped(null);
      return true;
    }
    // A refused deletion uses up the tap too, so what it says stays in view.
    return !settleRemoval();
  };
  /**
   * The gate for a tap that opens another screen: a removal it ends that is refused also uses up
   * the tap, so the lifter stays where the problem shows instead of leaving it behind.
   */
  const gateLeaving = (): boolean => {
    writeUndo();
    if (swiped) {
      setSwiped(null);
      return true;
    }
    return !settleRemoval();
  };
  /**
   * Whether focus is still on Undo (or nowhere), so it would be lost with it. A browser can tell;
   * a phone can't, so there it is whether Undo is the last place focus was sent.
   */
  const focusOnUndo = () => {
    if (Platform.OS !== "web") return !!undoRef.current && lastFocusMove() === undoRef.current;
    const active = document.activeElement;
    const undo = undoRef.current as unknown as Node | null;
    return !active || active === document.body || !!undo?.contains(active);
  };
  /** Undo has gone by itself: focus still on it moves to its exercise's heading. */
  const expireRemoval = () => {
    const entryId = removed?.entryId;
    const moveOn = focusOnUndo();
    settleRemoval();
    if (entryId && moveOn) focusNext.current = () => headings.current.get(entryId);
  };
  const expire = useRef(expireRemoval);
  expire.current = expireRemoval;
  // Undo goes after a while (longer with a screen reader, and not while it has focus), and when
  // the workout is left.
  const waiting = !!removed && undoFocused !== removed.setId;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new removal starts its own wait.
  useEffect(() => {
    if (!waiting) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let live = true;
    const wait = (reading: boolean) => {
      if (live) timer = setTimeout(() => expire.current(), reading ? UNDO_READING_MS : UNDO_MS);
    };
    // Browsers always say a screen reader runs: there, keyboard focus on Undo is what holds it.
    if (Platform.OS === "web") wait(false);
    else AccessibilityInfo.isScreenReaderEnabled().then(wait, () => wait(false));
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [waiting, removed]);
  // Focus moves once what it moves to is on the screen.
  useEffect(() => {
    const next = focusNext.current;
    if (!next) return;
    focusNext.current = null;
    cancelFocus.current?.();
    cancelFocus.current = moveFocus(next());
  });
  useEffect(
    () => () => {
      settle.current(true);
    },
    [],
  );
  // The question about reps in reserve goes once the rest it was asked in has ended.
  const resting = !!rest && restProgress(rest, Date.now()).left > 0;
  useEffect(() => {
    if (!rirAsk) return;
    if (resting) askedDuringRest.current = true;
    else if (askedDuringRest.current) setRirAsk(null);
  }, [rirAsk, resting]);
  // A set logged from the Live Activity is asked about as if logged here, once the workout shows
  // with its rest still running. Checked after every render: the log redraws the screen.
  useEffect(() => {
    if (!data) return;
    const setId = takeActivityLoggedSet();
    if (setId && resting && rest?.source.setId === setId) askAfterActivityLog.current(setId);
  });
  // Leaving the workout, in any way, closes the rest dialog first, so it never stays on top of
  // the screen that comes next.
  const navigation = useNavigation();
  // A way out that doesn't close the pad first, such as the Live Activity's link to the summary,
  // saves the correction typed there, or says why it can't be.
  const leaveTyping = useRef(() => {});
  useEffect(
    () =>
      navigation.addListener("blur", () => {
        setRestFor(null);
        leaveTyping.current();
        settle.current(true);
      }),
    [navigation],
  );
  const leave = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  };
  /**
   * Minimises the workout, unless a correction being typed can't be saved: then it stays, saying
   * why. Notes being typed never hold it up (see `note-drafts.ts`).
   */
  const minimise = (): boolean => {
    writeUndo();
    if (!commitTyping()) return false;
    setRestFor(null);
    settleRemoval(true);
    leave();
    return true;
  };
  const drag = useSheetDrag(minimise);
  // A page inside the sheet drags it by its bar, as the header does.
  const pageHost = useMemo(() => ({ dragHandlers: drag.handlers }), [drag.handlers]);

  // Keeps the field being typed in sight above the dock as the pad opens or Next moves on.
  const editingSet = editing?.setId ?? rirTyping?.setId;
  useEffect(() => {
    if (!editingSet) return;
    const frame = requestAnimationFrame(() => {
      const row = rows.current.get(editingSet);
      if (!row) return;
      if (Platform.OS === "web") {
        revealInList(row as unknown as HTMLElement, "nearest");
        return;
      }
      row.measureInWindow?.((_x, y, _w, height) => {
        // The viewport is already laid out at its final size while the dock is animating.
        scroll.current?.measureInWindow?.((_sx, top, _sw, viewportHeight) => {
          const below = y + height + space.sm - (top + viewportHeight);
          if (below > 0)
            scroll.current?.scrollTo({ y: scrollY.current + below, animated: !reduced });
        });
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [editingSet, reduced]);

  // A computer keyboard types into the pad too, in browsers.
  const keys = useRef<(event: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    if (Platform.OS !== "web" || !(editing || rirTyping) || typeof document === "undefined") return;
    const listener = (event: KeyboardEvent) => keys.current(event);
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, [editing, rirTyping]);

  // Android's back button closes what is open first: a panel in the dock, then the workout, each the
  // way its own button does, so a correction being typed is saved. Pages and sheets take it before
  // this. With no workout there is nothing to save or close, only the screen to leave.
  const back = useRef<() => void>(() => {});
  back.current = leave;
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      // A screen opened from the workout, such as its notes, goes back by itself.
      if (!navigation.isFocused()) return false;
      back.current();
      return true;
    });
    return () => listener.remove();
  }, [navigation]);

  if (!data) {
    return (
      <View style={[styles.emptyGround, { paddingTop: insets.top }]}>
        <SyncLine />
        <View style={styles.empty}>
          <Text style={styles.emptyText}>No workout is in progress.</Text>
          <Tap accessibilityRole="button" onPress={goHome} style={styles.primary}>
            <Text style={styles.primaryLabel}>Back to Train</Text>
          </Tap>
        </View>
      </View>
    );
  }

  const { tree, settings, initialPlan, summary, volumes } = data;
  const unit = settings.weightUnit;
  const ready = previous !== null;
  const plannedTimedSession =
    tree.entries.length > 0 &&
    tree.entries.every(({ entry }) =>
      METRICS_BY_TYPE[entry.content.exerciseType as ExerciseType]?.includes("duration"),
    );
  const effort = workoutEffort(summary, unit, plannedTimedSession);
  const groupIds = tree.entries.map(({ entry }) => entry.content.supersetId);
  const groups = supersetMemberships(groupIds);
  const cards = supersetCards(groupIds);
  /** The rest after an exercise's sets: in a superset, after each round (its last member's). */
  const restOf = (entryId: string) => {
    const index = tree.entries.findIndex(({ entry }) => entry.id === entryId);
    if (index < 0) return 0;
    return tree.entries[roundRestIndex(groupIds, index)]?.entry.content.restSeconds ?? 0;
  };
  const groupOf = (entryId: string) =>
    groups[tree.entries.findIndex(({ entry }) => entry.id === entryId)]?.label;
  const progress = setProgress(tree);
  const finished = (entry: (typeof tree.entries)[number]) =>
    entry.sets.length > 0 && entry.sets.every((set) => set.content.completedAt !== null);
  // A card wholly above the view that may change size now, out of sight: one whose finish just
  // changed, or a finished one that is open, which folds once whatever keeps it open ends. Then
  // nothing animates, so the list can keep what is in view where it is as it folds (onLayout).
  const still = tree.entries.some((entry) => {
    const id = entry.entry.id;
    const top = cardPositions.current.get(id);
    const height = cardHeights.current.get(id);
    if (top === undefined || height === undefined || top + height > scrollY.current) return false;
    const was = wasFinished.current.get(id);
    return (
      (was !== undefined && was !== finished(entry)) ||
      (finished(entry) && foldedCards.current.get(id) === false)
    );
  });
  const countedSets = tree.entries.reduce(
    (sum, { sets }) =>
      sum + sets.filter((set) => countsTowardTotals(set.content, settings.countWarmups)).length,
    0,
  );
  const title = tree.workout.content.title || "Workout";
  const target = dockTarget(tree, focusIndex, pickedSetId);
  const effortScale = initialPlan?.effortScale ?? "rir";
  const scaleFor = (set: LiveSet) => setEffortScale(set.content, initialPlan?.effortScale);
  const canStore = {
    rir: canRecordSetReserve(store),
    rpe: canRecordSetReserve(store, "rpe"),
  };
  const canStoreEffort = (set: LiveSet) => canStore[scaleFor(set)];
  // The question also needs Track RIR to be changeable here: a server that can store RIR but not
  // the setting hides the switch, and the question must not keep asking with no way to stop it.
  const asksForRir = canStore[effortScale] && canChangeTrackRir(store);

  // ---- Reading a field ----
  const distanceUnitOf = (entry: Entry) =>
    entryDistanceUnit(entry.entry.content.exerciseType, distanceUnits[entry.entry.id], settings);
  const find = (setId: string) => {
    for (const entry of tree.entries) {
      const setIndex = entry.sets.findIndex((set) => set.id === setId);
      const set = entry.sets[setIndex];
      if (set) return { entry, set, setIndex };
    }
    return null;
  };
  /**
   * A set and its exercise, with every set as stored now. A handler can run before the render
   * that shows a set logged or corrected earlier in the same burst of taps; what it reads of the
   * sets then agrees with what it reads of the typing (`now()`).
   */
  const findNow = (setId: string) => {
    const found = find(setId);
    if (!found) return null;
    const entry: Entry = {
      ...found.entry,
      sets: found.entry.sets.map((set) => {
        const record = store.get("workout_set", set.id);
        return record?.content && !record.deleted ? displayedSet(record) : set;
      }),
    };
    return { entry, set: entry.sets[found.setIndex] ?? found.set, setIndex: found.setIndex };
  };
  /**
   * What is being typed, and the unlogged sets' drafts. The screen shows them as rendered; a
   * handler reads them as of the last key (`now()`), since the render may not have caught up.
   */
  type Typed = { editing: Editing | null; drafts: SetDrafts };
  const shown: Typed = { editing, drafts };
  const now = (): Typed => ({ editing: editingNow.current, drafts: latestDrafts() });
  const defaultsOf = (entry: Entry, index: number, { editing, drafts }: Typed = shown) => {
    const text = editing?.correction?.text;
    const corrected = editing && entry.sets.slice(0, index).find((s) => s.id === editing.setId);
    const correction =
      editing &&
      corrected &&
      text?.trim() &&
      text !== inputValue(corrected.content, editing.metric, unit, distanceUnitOf(entry))
        ? { setId: corrected.id, draft: { [editing.metric]: text } }
        : undefined;
    return setDefaults(
      entry,
      index,
      drafts,
      unit,
      previous?.get(entry.entry.id)?.sets[index],
      initialPlan,
      correction,
    );
  };
  const viewOf = (
    entry: Entry,
    set: LiveSet,
    setIndex: number,
    metric: SetMetric,
    typed: Typed = shown,
  ): FieldView => {
    const { editing, drafts } = typed;
    const distanceUnit = distanceUnitOf(entry);
    const view = fieldView({
      set: set.content,
      metric,
      type: entry.entry.content.exerciseType,
      unit,
      distanceUnit,
      draft: drafts[set.id],
      timer: readSetStopwatch(store, tree.workout.id, set.id),
      previous: defaultsOf(entry, setIndex, typed),
      target: routineTarget(initialPlan, set.content),
      ready,
    });
    const on = editing?.setId === set.id && editing.metric === metric;
    const text = on ? editing.correction?.text : undefined;
    if (text !== undefined)
      return {
        ...view,
        text,
        firm: true,
        missing: false,
        // − and + move on from what is typed; with nothing typed, from what was logged.
        value: text.trim() ? typedNumber(metric, text, unit, distanceUnit) : view.value,
      };
    if (!view.firm && accepted.has(`${set.id}:${metric}`)) return { ...view, firm: true };
    return view;
  };
  const textOf = (
    entry: Entry,
    set: LiveSet,
    metric: SetMetric,
    { editing, drafts }: Typed = shown,
  ) => {
    if (set.content.completedAt !== null) {
      if (editing?.setId === set.id && editing.metric === metric)
        return (
          editing.correction?.text ?? inputValue(set.content, metric, unit, distanceUnitOf(entry))
        );
      return inputValue(set.content, metric, unit, distanceUnitOf(entry));
    }
    if (metric === "duration") {
      const timer = readSetStopwatch(store, tree.workout.id, set.id);
      return timer?.seconds === undefined ? (timer?.text ?? "") : durationLabel(timer.seconds);
    }
    return drafts[set.id]?.[metric] ?? "";
  };

  // ---- Writing a field ----
  /** Something typed into a field answers the problem shown for it. */
  const typedInto = (setId: string, metric: SetMetric, text: string) => {
    if (
      fieldProblem?.setId === setId &&
      (!fieldProblem.metric || fieldProblem.metric === metric) &&
      text.trim()
    )
      setFieldProblem(null);
  };
  /** Writes what is typed for an unlogged set: kept on this device until Log records it. */
  const writeDraft = (entry: Entry, set: LiveSet, metric: SetMetric, text: string) => {
    typedInto(set.id, metric, text);
    if (metric === "duration") {
      writeSetStopwatch(store, tree.workout.id, set.id, { text });
      return;
    }
    const distanceUnit = distanceUnitOf(entry);
    setDrafts((d) => ({
      ...d,
      [set.id]: {
        ...d[set.id],
        [metric]: text,
        ...(metric === "weight" ? { weightUnit: unit } : {}),
        ...(metric === "distance" ? { distanceUnit } : {}),
      },
    }));
  };
  /**
   * Saves a correction typed for a logged set, through the same path as the set editor. A field
   * left empty clears that value and the set stays logged; a cleared value the set needs (its
   * reps, time or distance) is then asked for in its row. If it can't be saved, the pad stays open
   * and says why, where the lifter is typing.
   */
  const commit = (at: Editing): boolean => {
    const text = at.correction?.text;
    if (!at.correction || text === undefined) return true;
    const found = findNow(at.setId);
    if (!found) return true;
    const distanceUnit = distanceUnitOf(found.entry);
    if (text === inputValue(found.set.content, at.metric, unit, distanceUnit)) return true;
    const opened = at.correction.opened;
    settleRemoval();
    try {
      change(
        (db) =>
          updateSet(
            db,
            at.setId,
            correctionValues({ [at.metric]: text }, unit, distanceUnit),
            opened,
          ),
        "active-workout",
      );
    } catch (error) {
      haptic.warning();
      setFieldProblem({ setId: at.setId, metric: at.metric, message: (error as Error).message });
      return false;
    }
    setProblem(null);
    if (fieldProblem?.setId === at.setId) setFieldProblem(null);
    return true;
  };
  /** Saves what is being typed, if anything: false when it can't be (and the pad says why). */
  const commitTyping = (): boolean => {
    const at = editingNow.current;
    return !at || commit(at);
  };
  leaveTyping.current = () => {
    const at = editingNow.current;
    if (at?.correction?.text === undefined) return;
    // Its workout was discarded: the correction went with it.
    const set = store.get("workout_set", at.setId);
    if (!set?.content || set.deleted) return;
    if (commit(at)) setEditing(null);
    else showToast("Your correction isn’t saved. Go back to the workout to fix it.");
  };
  const open = (entry: Entry, shownSet: LiveSet, metric: SetMetric, from: Editing["from"]) => {
    writeUndo();
    // The pad types into the field, not a note still holding the keyboard: leaving the note
    // saves it. Even a field that stays open, saying why it can't be saved, is typed on the pad.
    Keyboard.dismiss();
    const at = editingNow.current;
    if (at && !(at.setId === shownSet.id && at.metric === metric) && !commit(at)) return;
    const set = findNow(shownSet.id)?.set ?? shownSet;
    const logged = set.content.completedAt !== null;
    if (logged) focusExercise(entry.entry.id);
    else focusSet(entry.entry.id, set.id);
    setSetEditor(null);
    setRirPicker(null);
    setRirTyping(null);
    setEditing({
      entryId: entry.entry.id,
      setId: set.id,
      metric,
      fresh: true,
      from,
      ...(logged
        ? {
            correction: {
              text: undefined,
              opened: {
                id: set.id,
                values: set.content,
                parent: store.get("workout_exercise", entry.entry.id)?.content ?? null,
                exerciseType: entry.entry.content.exerciseType,
              },
            },
          }
        : {}),
    });
  };
  const close = () => {
    const at = editingNow.current;
    if (at && commit(at)) setEditing(null);
  };
  const press = (key: PadKey) => {
    const typed = now();
    const at = typed.editing;
    if (!at) return padTrace.outcome("no field");
    const found = findNow(at.setId);
    if (!found) {
      padTrace.outcome("no set");
      return setEditing(null);
    }
    const { entry, set } = found;
    const running = readSetStopwatch(store, tree.workout.id, set.id)?.startedAt !== undefined;
    if (at.metric === "duration" && running && !at.correction)
      return padTrace.outcome("timer running");
    const next = typeKey(at.metric, textOf(entry, set, at.metric, typed), key, at.fresh);
    if (next === null) return padTrace.outcome("refused");
    padTrace.outcome("typed");
    if (at.correction) {
      typedInto(set.id, at.metric, next);
      setEditing({ ...at, fresh: false, correction: { ...at.correction, text: next } });
    } else {
      writeDraft(entry, set, at.metric, next);
      setEditing({ ...at, fresh: false });
    }
  };
  /** − or + on a field: moves it one step from what it stands for now. Returns whether it did. */
  const step = (setId: string, metric: SetMetric, direction: -1 | 1): boolean => {
    const found = findNow(setId);
    if (!found) return false;
    const { entry, set, setIndex } = found;
    const distanceUnit = distanceUnitOf(entry);
    const typed = now();
    const at = typed.editing;
    const view = viewOf(entry, set, setIndex, metric, typed);
    const text = stepText(metric, view.value, direction, unit, distanceUnit);
    const on = at?.setId === set.id && at.metric === metric;
    if (set.content.completedAt !== null) {
      if (!(on && at.correction)) return false;
      haptic.select();
      typedInto(set.id, metric, text);
      setEditing({ ...at, fresh: true, correction: { ...at.correction, text } });
      return true;
    }
    if (
      metric === "duration" &&
      readSetStopwatch(store, tree.workout.id, set.id)?.startedAt !== undefined
    )
      return false;
    haptic.select();
    writeDraft(entry, set, metric, text);
    if (on) setEditing({ ...at, fresh: true });
    return true;
  };
  /** − or + on the pad: steps the field being typed as of the last key (Next may have moved it). */
  const stepTyping = (direction: -1 | 1) => {
    const at = editingNow.current;
    if (at) step(at.setId, at.metric, direction);
  };
  const order = fieldOrder(
    tree.entries.map((entry) => ({
      metrics: metricsOf(entry.entry.content.exerciseType),
      sets: entry.sets,
    })),
    (setId) => !!find(setId)?.set.needsSyncReview,
  );
  /** Where Next goes from the field being typed. */
  const nextOf = (at: Editing) => {
    const found = find(at.setId);
    if (!found) return null;
    if (at.from === "dock") {
      const metrics = metricsOf(found.entry.entry.content.exerciseType);
      const metric = metrics[metrics.indexOf(at.metric) + 1];
      return metric
        ? {
            entryIndex: tree.entries.indexOf(found.entry),
            setIndex: found.setIndex,
            setId: at.setId,
            metric,
          }
        : null;
    }
    return nextField(order, at);
  };
  const nextName = (at: Editing): string | null => {
    const next = nextOf(at);
    if (!next) return null;
    const entry = tree.entries[next.entryIndex];
    if (!entry) return null;
    if (next.setId === at.setId) return fieldName(next.metric, entry.entry.content.exerciseType);
    const set = `set ${labelOf(entry, next.setIndex)}`;
    if (entry.entry.id === at.entryId) return set;
    return `${entry.entry.content.exerciseName.split(" ")[0]} · ${set}`;
  };
  const goNext = () => {
    const typed = now();
    const editing = typed.editing;
    if (!editing) return;
    if (!commit(editing)) return;
    const found = findNow(editing.setId);
    // Next on a suggestion takes it as it is: it shows as entered from now on.
    if (found && editing.fresh && !editing.correction) {
      const key = `${editing.setId}:${editing.metric}`;
      if (!textOf(found.entry, found.set, editing.metric, typed).trim())
        setAccepted((known) => new Set(known).add(key));
    }
    const next = nextOf(editing);
    const shown = next && tree.entries[next.entryIndex]?.sets[next.setIndex];
    const latest = shown && findNow(shown.id);
    if (!next || !latest) return setEditing(null);
    const { entry, set } = latest;
    const logged = set.content.completedAt !== null;
    if (logged) focusExercise(entry.entry.id);
    else focusSet(entry.entry.id, set.id);
    setEditing({
      entryId: entry.entry.id,
      setId: set.id,
      metric: next.metric,
      fresh: true,
      from: editing.from,
      ...(logged
        ? {
            correction: {
              text: undefined,
              opened: {
                id: set.id,
                values: set.content,
                parent: store.get("workout_exercise", entry.entry.id)?.content ?? null,
                exerciseType: entry.entry.content.exerciseType,
              },
            },
          }
        : {}),
    });
  };
  keys.current = (event) => {
    writeUndo();
    // The picker covers the sets: typing goes to it, not to a set behind it.
    if (picking) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest?.('input, textarea, [role="dialog"], [role="alertdialog"]')) return;
    // The compact timer adds controls outside the keypad. Leave Tab and Shift+Tab to the browser
    // so they can reach those controls without committing the field. Enter still advances it.
    if (resting && event.key === "Tab") return;
    if (rirTypingNow.current) {
      if (/^[0-9]$/.test(event.key)) pressRir(event.key as PadKey);
      else if (event.key === "Backspace") pressRir("delete");
      else if (event.key === "Enter" || event.key === "Tab") doneRir();
      else if (event.key === "Escape") cancelRir();
      else return;
      event.preventDefault();
      return;
    }
    if (/^[0-9]$/.test(event.key)) press(event.key as PadKey);
    else if (event.key === "." || event.key === ",") press(".");
    else if (event.key === "Backspace") press("delete");
    else if (event.key === "Enter" || event.key === "Tab") goNext();
    else if (event.key === "Escape") close();
    else return;
    event.preventDefault();
  };

  /** Goes on to the summary, unless a correction being typed can't be saved. */
  const finish = () => {
    if (!commitTyping()) return;
    closeEditors();
    setRestFor(null);
    router.push("/workout/finish");
  };

  back.current = () => {
    // Any of these is left behind when its exercise goes, with nothing to close.
    if (rirTypingNow.current && find(rirTypingNow.current.setId)) cancelRir();
    else if (editingNow.current && find(editingNow.current.setId)) close();
    else if (rirPicker && find(rirPicker.setId)) setRirPicker(null);
    else if (setEditor && find(setEditor)) setSetEditor(null);
    else minimise();
  };

  // ---- Logging ----
  const logOne = (shown: LiveSet) => {
    writeUndo();
    if (!ready) return;
    if (!commitTyping()) return;
    const found = findNow(shown.id);
    // A second tap on Log, before the screen shows the first, finds the set logged: nothing to do.
    if (!found || found.set.content.completedAt !== null) return;
    const { entry, set, setIndex } = found;
    const typed = now();
    const timer = readSetStopwatch(store, tree.workout.id, set.id);
    const result = logValues({
      set: set.content,
      type: entry.entry.content.exerciseType,
      unit,
      distanceUnit: distanceUnitOf(entry),
      draft: typed.drafts[set.id],
      timer,
      previous: defaultsOf(entry, setIndex, typed),
      target: routineTarget(initialPlan, set.content),
    });
    if (result === null) return;
    if ("error" in result) {
      haptic.warning();
      setFieldProblem({ setId: set.id, metric: result.missing, message: result.error });
      // The row stays open and asks for what is missing.
      if (result.missing) open(entry, set, result.missing, "list");
      return;
    }
    if (!attempt((db) => logSet(db, set.id, result.values))) return;
    setEditing(null);
    setSetEditor(null);
    setRirPicker(null);
    setRirTyping(null);
    setFieldProblem(null);
    const next = exerciseAfterLog(tree, entry.entry.id);
    focusExercise(next);
    // In a superset the next exercise may be off screen: it is brought into view once laid out.
    logReveal.current = next === entry.entry.id ? null : { id: next };
    haptic.tap();
    afterLog(store, tree.workout.id, set.id, restAfterLog(tree, entry.entry.id, next), setDrafts);
    askAfterLog(entry, set);
  };
  /** Asks for a just-logged set's reps in reserve, when it takes them. */
  const askAfterLog = (entry: Entry, set: LiveSet) => {
    // Asked about this set now; a question about an earlier one goes unanswered.
    askedDuringRest.current = false;
    setRirAsk(
      asksRir({
        trackRir,
        canStore: asksForRir,
        type: entry.entry.content.exerciseType,
        set: set.content,
        scale: scaleFor(set),
      })
        ? set.id
        : null,
    );
  };
  askAfterActivityLog.current = (setId) => {
    // As stored now: the screen can be drawn before it shows the set logged.
    const found = findNow(setId);
    if (found && found.set.content.completedAt !== null) askAfterLog(found.entry, found.set);
  };
  const unlogOne = (entry: Entry, set: LiveSet) => {
    if (editingNow.current?.setId === set.id) setEditing(null);
    if (rirAsk === set.id) setRirAsk(null);
    focusExercise(entry.entry.id);
    if (!attempt((db) => unlogSet(db, set.id))) return;
    haptic.select();
    clearSetStopwatch(store, tree.workout.id, set.id);
    setFieldProblem(null);
    setDrafts((d) => {
      const { [set.id]: _, ...remaining } = d;
      return remaining;
    });
  };
  latestUnlog.current = (setId) => {
    const found = findNow(setId);
    if (found && found.set.content.completedAt !== null) unlogOne(found.entry, found.set);
  };

  // ---- A set's editor, and removing ----
  /** "Set 2", or "Warm-up". */
  const setName = (entry: Entry, set: LiveSet) =>
    set.content.type === "warmup" ? "Warm-up" : `Set ${labelOf(entry, entry.sets.indexOf(set))}`;
  const closeEditors = () => {
    setEditing(null);
    setSetEditor(null);
    setRirPicker(null);
    setRirTyping(null);
  };
  const openSetEditor = (entry: Entry, set: LiveSet) => {
    if (gate()) return;
    if (!commitTyping()) return;
    closeEditors();
    focusExercise(entry.entry.id);
    setSetEditor(set.id);
  };
  /** Gives a set another type, then returns the dock to logging. */
  const chooseType = (entry: Entry, set: LiveSet, kind: LiveSet["content"]["type"]) => {
    if (
      kind === set.content.type ||
      attempt((db) =>
        updateSet(
          db,
          set.id,
          { type: kind },
          {
            id: set.id,
            values: set.content,
            parent: store.get("workout_exercise", entry.entry.id)?.content ?? null,
            exerciseType: entry.entry.content.exerciseType,
          },
        ),
      )
    ) {
      haptic.select();
      setSetEditor(null);
    }
  };
  /**
   * Takes a set out at once, with Undo above the dock. It is only deleted once Undo has gone (see
   * set-removal.ts); a set removed before this one goes for good now.
   */
  const removeSet = (entry: Entry, set: LiveSet) => {
    setSwiped(null);
    settleRemoval();
    if (editingNow.current?.setId === set.id) setEditing(null);
    if (setEditor === set.id) setSetEditor(null);
    if (rirPicker?.setId === set.id) setRirPicker(null);
    if (rirTypingNow.current?.setId === set.id) setRirTyping(null);
    if (rirAsk === set.id) setRirAsk(null);
    const message = `${setName(entry, set)} removed`;
    const hold: Parameters<typeof change>[0] = (db) =>
      holdSetRemoval(db, tree.workout.id, { set, entry: entry.entry });
    if (!run(hold, { entryId: entry.entry.id })) return;
    haptic.select();
    setRemoved({ setId: set.id, entryId: entry.entry.id, message });
  };
  /** Brings the removed set back exactly as it was, where it was. */
  const undoRemove = () => {
    const setId = removed?.setId;
    const undone = run((db) => {
      undoSetRemoval(db);
    });
    setRemoved(null);
    haptic.select();
    // Focus goes to the set that came back, instead of being lost with Undo.
    if (undone && setId) focusNext.current = () => setControls.current.get(setId);
  };

  // ---- Reps in reserve ----
  const recordRir = (set: LiveSet, value: number | null): boolean => {
    const scale = scaleFor(set);
    if (effortValue(set.content, scale) === value) return true;
    return attempt((db) => updateSet(db, set.id, { [effortField(scale)]: value }));
  };
  /** A pick from the strip: records it and closes the strip (and the question). */
  const pickRir = (set: LiveSet, value: number) => {
    if (!recordRir(set, value)) return;
    haptic.select();
    if (rirAsk === set.id) setRirAsk(null);
    setRirPicker(null);
  };
  /**
   * RIR 5+ or RPE 6−: opens the pad on the set's value (RIR 5 or RPE 6 when it has none), for any
   * RIR up to 10 or any RPE from 1 to 10. Nothing is recorded until Done.
   */
  const moreRir = (entry: Entry, set: LiveSet) => {
    if (!commitTyping()) return;
    closeEditors();
    Keyboard.dismiss();
    if (set.content.completedAt === null) focusSet(entry.entry.id, set.id);
    else focusExercise(entry.entry.id);
    const scale = scaleFor(set);
    const value = effortValue(set.content, scale);
    const text = value === null ? (scale === "rpe" ? "6" : "5") : String(value);
    setRirTyping({ setId: set.id, scale, text, fresh: true });
  };
  const toggleRirPicker = (entry: Entry, set: LiveSet, from: "list" | "dock") => {
    if (gate()) return;
    if (!commitTyping()) return;
    const opening = rirPicker?.setId !== set.id || rirPicker.from !== from;
    closeEditors();
    if (set.content.completedAt === null) focusSet(entry.entry.id, set.id);
    else focusExercise(entry.entry.id);
    if (!opening) return;
    // Manual editing also answers the dock's question for this set.
    if (rirAsk === set.id) setRirAsk(null);
    setRirPicker({ setId: set.id, from });
  };
  const pressRir = (key: PadKey) => {
    const rirTyping = rirTypingNow.current;
    if (!rirTyping) return padTrace.outcome("no field");
    const type = rirTyping.scale === "rpe" ? typeRpe : typeRir;
    const next = type(rirTyping.text, key, rirTyping.fresh);
    if (next === null) {
      padTrace.outcome("refused");
      haptic.warning();
      return;
    }
    padTrace.outcome("typed");
    setRirTyping({ ...rirTyping, text: next, fresh: false });
  };
  /** − or + on the effort pad. */
  const stepRirTyping = (direction: -1 | 1) => {
    const rirTyping = rirTypingNow.current;
    if (!rirTyping) return;
    const stepEffort = rirTyping.scale === "rpe" ? stepRpe : stepRir;
    setRirTyping({ ...rirTyping, text: stepEffort(rirTyping.text, direction), fresh: true });
  };
  /** Done records what the pad shows (a value left as it opened is left as it is). */
  const doneRir = () => {
    const rirTyping = rirTypingNow.current;
    if (!rirTyping) return;
    const found = find(rirTyping.setId);
    const text = rirTyping.text.trim();
    const value = rirTyping.scale === "rpe" ? typedRpe(text) : text === "" ? null : Number(text);
    if (value === undefined) {
      haptic.warning();
      return;
    }
    if (found && !recordRir(found.set, value)) return;
    if (rirAsk === rirTyping.setId) setRirAsk(null);
    setRirTyping(null);
  };
  /** Closes the pad without recording anything. */
  const cancelRir = () => setRirTyping(null);

  // ---- Rest ----
  /**
   * Sets an exercise's rest for its next sets (refused if it changed since the dialog opened) and,
   * from the countdown, the running rest too.
   */
  const changeRest = (
    entryId: string,
    seconds: number,
    originalSeconds: number,
    running: ReturnType<typeof useRest>,
  ) => {
    const saved = attempt((db) =>
      setExerciseRest(db, tree.workout.id, entryId, String(seconds), originalSeconds),
    );
    if (saved && running) restTimer.retime(store, running, seconds);
    if (saved) setRestFor(null);
  };

  const editingFound = editing ? find(editing.setId) : null;
  /** The just-logged set asked for its reps in reserve, while Track RIR is on and it can be stored. */
  const asked = rirAsk && trackRir && asksForRir ? find(rirAsk) : null;
  const askedAbout = ({ entry, set, setIndex }: NonNullable<typeof asked>) =>
    `${setName(entry, set).toLowerCase()} · ${fieldsLine(entry, set, setIndex)}`;
  const rirPicks = ({ entry, set }: { entry: Entry; set: LiveSet }, tone: "bone" | "plain") => {
    const scale = scaleFor(set);
    return (
      <RirPicks
        tone={tone}
        scale={scale}
        label={`${scale === "rir" ? "Reps in reserve" : "RPE"} for ${setName(entry, set).toLowerCase()} of ${entry.entry.content.exerciseName}`}
        target={showTargets ? effortValue(routineTarget(initialPlan, set.content), scale) : null}
        value={effortValue(set.content, scale)}
        onPick={(value) => {
          if (!gate()) pickRir(set, value);
        }}
        onMore={() => {
          if (!gate()) moreRir(entry, set);
        }}
      />
    );
  };
  const manualRirPicks = (entry: Entry, set: LiveSet) => (
    <>
      {rirPicks({ entry, set }, "plain")}
      {effortValue(set.content, scaleFor(set)) !== null && (
        <Tap
          accessibilityRole="button"
          accessibilityLabel="Clear effort"
          onPress={() => {
            if (!gate() && recordRir(set, null)) setRirPicker(null);
          }}
        >
          <Text style={styles.target}>Clear effort</Text>
        </Tap>
      )}
    </>
  );
  const fieldsLine = (entry: Entry, set: LiveSet, setIndex: number) =>
    valuesLine(
      metricsOf(entry.entry.content.exerciseType).map((metric) => ({
        metric,
        view: viewOf(entry, set, setIndex, metric),
      })),
      unit,
    );
  const previousLine = (entry: Entry, setIndex: number) =>
    previousText(
      previous?.get(entry.entry.id)?.sets[setIndex],
      entry.entry.content.exerciseType,
      unit,
      distanceUnitOf(entry),
    );

  const typing = rirTyping ? find(rirTyping.setId) : null;
  const editorFound = setEditor ? find(setEditor) : null;
  const dockRir = rirPicker?.from === "dock" ? find(rirPicker.setId) : null;
  const typingFromDock = editing?.from === "dock" && editing.setId === target?.set.id;
  const editorOpen =
    (editing?.from === "list" && editingFound) ||
    typingFromDock ||
    typing ||
    editorFound ||
    dockRir;
  // Keep the slab in the same dock slot as an editor opens so the countdown can resize in place.
  const fullRest = !editorOpen && rest && resting ? rest : null;
  const dockRest = editorOpen ? rest : fullRest;
  const dockContent = (): ReactNode => {
    // Typing a set from the list: the dock becomes the pad.
    if (editing && editing.from === "list" && editingFound) {
      const { entry, set, setIndex } = editingFound;
      const label = labelOf(entry, setIndex);
      const logged = set.content.completedAt !== null;
      const name = fieldName(editing.metric, entry.entry.content.exerciseType);
      const view = viewOf(entry, set, setIndex, editing.metric);
      const setName = set.content.type === "warmup" ? "Warm-up" : `Set ${label}`;
      const problemHere = fieldProblem?.setId === set.id ? fieldProblem.message : null;
      return (
        <>
          <EditHeader
            chip={label}
            logged={logged}
            exercise={entry.entry.content.exerciseName}
            detail={[
              setName,
              name,
              logged ? "logged" : null,
              `last ${previousLine(entry, setIndex)}`,
            ]
              .filter(Boolean)
              .join(" · ")}
            announcement={`${entry.entry.content.exerciseName}, ${setName}, ${name}: ${view.text}`}
            onDone={close}
          />
          {problemHere && (
            <Text accessibilityRole="alert" style={styles.dockProblem}>
              {problemHere}
            </Text>
          )}
          <Keypad
            tall
            metric={editing.metric}
            step={stepLabel(editing.metric, unit, distanceUnitOf(entry))}
            next={{ to: nextName(editing) }}
            onKey={press}
            onStep={stepTyping}
            onNext={goNext}
          />
        </>
      );
    }
    // Effort after RIR 5+ or RPE 6−: the pad, for whole RIR up to 10 or RPE from 1 to 10 in half
    // steps, with one Done (its last key).
    if (rirTyping && typing) {
      const { entry, set, setIndex } = typing;
      const name = setName(entry, set);
      const rpe = rirTyping.scale === "rpe";
      const effortName = rpe ? "RPE" : "reps in reserve";
      return (
        <>
          <EditHeader
            chip={labelOf(entry, setIndex)}
            logged={set.content.completedAt !== null}
            exercise={entry.entry.content.exerciseName}
            detail={`${name} · ${effortName} · ${rpe ? "1 to 10" : "0 to 10"}`}
            announcement={`${entry.entry.content.exerciseName}, ${name}, ${effortName}: ${rirTyping.text || "empty"}`}
            onCancel={cancelRir}
          />
          <Keypad
            tall
            metric="reps"
            trace="effort"
            decimal={rpe}
            step={rpe ? "0.5" : "1"}
            next={{ to: null }}
            onKey={pressRir}
            onStep={stepRirTyping}
            onNext={doneRir}
          />
        </>
      );
    }
    if (dockRir) {
      const { entry, set, setIndex } = dockRir;
      const name = entry.entry.content.exerciseName;
      const detail = `${setName(entry, set)} · ${effortLabel(scaleFor(set))}`;
      return (
        <>
          <EditHeader
            chip={labelOf(entry, setIndex)}
            logged={set.content.completedAt !== null}
            exercise={name}
            detail={detail}
            announcement={`${name}, ${detail}`}
            onCancel={() => setRirPicker(null)}
          />
          {manualRirPicks(entry, set)}
        </>
      );
    }
    // The set's own editor, from its number: its type, its effort, and Remove set.
    if (editorFound) {
      const { entry, set, setIndex } = editorFound;
      const logged = set.content.completedAt !== null;
      const scale = scaleFor(set);
      const reserve = effortValue(set.content, scale);
      const effortTile = canStoreEffort(set) && countsReps(entry.entry.content.exerciseType);
      return (
        <SetEditorDock
          chip={labelOf(entry, setIndex)}
          logged={logged}
          exercise={entry.entry.content.exerciseName}
          detail={[
            setName(entry, set),
            logged ? `logged · ${fieldsLine(entry, set, setIndex)}` : "not logged",
            // With the effort tile, the effort is shown there.
            !effortTile && reserve != null ? `${effortLabel(scale)} ${reserve}` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
          value={set.content.type}
          onType={(kind) => chooseType(entry, set, kind)}
          effort={
            effortTile
              ? {
                  name: effortLabel(scale),
                  value: reserve === null ? null : String(reserve),
                  label: `Edit ${effortLabel(scale)}`,
                  onPress: () => toggleRirPicker(entry, set, "dock"),
                }
              : undefined
          }
          onRemove={() => removeSet(entry, set)}
          onDone={() => setSetEditor(null)}
        />
      );
    }
    if (fullRest) return null;
    if (!target) {
      if (tree.entries.length === 0)
        return (
          <Tap
            accessibilityRole="button"
            onPress={() => togglePicker(tree.workout.id)}
            style={styles.dockAdd}
          >
            <View>
              <Text style={styles.dockAddLabel}>Add exercise</Text>
              <Text style={styles.dockAddDetail}>From the library</Text>
            </View>
            <PlusIcon color={c.bg} size={24} />
          </Tap>
        );
      return (
        <>
          <View style={styles.dockDone}>
            <Text style={styles.dockDoneCount}>{progress.done}</Text>
            <Text style={styles.dockDoneText}>
              {`${progress.done === 1 ? "set" : "sets"} logged · ${effort.amount}${effort.unit ? ` ${effort.unit}` : ""}`}
            </Text>
          </View>
          <CommitButton
            label="Finish workout"
            detail="Review, then save"
            icon={<ForwardIcon color={c.commitInk} size={26} />}
            onPress={() => {
              if (settleRemoval()) finish();
            }}
          />
        </>
      );
    }
    // The strip: the set's fields with ± and the check that logs it.
    const { entry, set, setIndex, label } = target;
    const type = entry.entry.content.exerciseType;
    const distanceUnit = distanceUnitOf(entry);
    const fromDock = typingFromDock ? editing : null;
    const timer = readSetStopwatch(store, tree.workout.id, set.id);
    const planned = showTargets
      ? hintTarget(initialPlan, set.content, previous?.get(entry.entry.id)?.sets[setIndex])
      : undefined;
    const scale = scaleFor(set);
    const currentEffort = effortValue(set.content, scale);
    const plannedEffort = effortCaption(planned, initialPlan?.effortScale);
    const fields = metricsOf(type).map((metric) => {
      const view = viewOf(entry, set, setIndex, metric);
      const size = stepSize(metric, unit, distanceUnit);
      return {
        metric,
        name: fieldName(metric, type),
        text: view.text,
        firm: view.firm,
        target: targetCaption(planned, metric, unit, distanceUnit) ?? undefined,
        unit:
          metric === "weight"
            ? unit
            : metric === "duration"
              ? "m:ss"
              : metric === "distance"
                ? distanceSuffix(distanceUnit)
                : fieldName(metric, type),
        ...(metric === "weight" ? { step: stepLabel(metric, unit, distanceUnit) } : {}),
        steps: (view.value ?? 0) / size,
        editing: fromDock?.metric === metric,
        onStep: (direction: -1 | 1) => !gate() && step(set.id, metric, direction),
        onEdit: () => {
          if (!gate()) open(entry, set, metric, "dock");
        },
      };
    });
    const what = set.content.type === "warmup" ? "warm-up" : `set ${label}`;
    return (
      <>
        <DockLine
          marker={{ label, onPress: () => openSetEditor(entry, set) }}
          left={
            <Text>
              <Strong>{entry.entry.content.exerciseName}</Strong>
              {fromDock
                ? ` · typing ${fieldName(fromDock.metric, type)}`
                : set.content.type === "warmup"
                  ? " · warm-up"
                  : ` · of ${setCount(entry.sets.filter((s) => s.content.type !== "warmup").length)}`}
            </Text>
          }
          right={
            <Text>
              {"Last "}
              <Strong>{previousLine(entry, setIndex)}</Strong>
            </Text>
          }
        />
        <SetStrip
          fields={fields}
          effort={
            countsReps(type) && (plannedEffort !== null || currentEffort !== null)
              ? {
                  label: effortLabel(scale),
                  value: currentEffort,
                  target: plannedEffort,
                  onEdit: canStoreEffort(set)
                    ? () => toggleRirPicker(entry, set, "dock")
                    : undefined,
                }
              : undefined
          }
          logLabel={`Log ${what} of ${entry.entry.content.exerciseName}`}
          canLog={ready && timer?.startedAt === undefined}
          onLog={() => {
            if (!gate()) logOne(set);
          }}
        />
        {fromDock && fieldProblem?.setId === set.id && (
          <Text accessibilityRole="alert" style={styles.dockProblem}>
            {fieldProblem.message}
          </Text>
        )}
        {fromDock && (
          <Keypad
            metric={fromDock.metric}
            step={stepLabel(fromDock.metric, unit, distanceUnit)}
            next={{ to: nextName(fromDock) }}
            onKey={press}
            onStep={stepTyping}
            onNext={goNext}
          />
        )}
      </>
    );
  };
  /** Without a rest timer, the question sits above the logging strip. */
  const askAbove =
    asked && !resting && !editing && !rirTyping && !setEditor && !dockRir ? (
      <View style={styles.ask}>
        <RirQuestion scale={effortScale} about={askedAbout(asked)} onSkip={() => setRirAsk(null)} />
        {rirPicks(asked, "plain")}
      </View>
    ) : null;
  const restEntry = restFor ? tree.entries.find((e) => e.entry.id === restFor.entryId) : undefined;
  const restGroup = restEntry && groupOf(restEntry.entry.id);
  const runningRest =
    restFor?.running && rest && rest.source.entryId === restFor.entryId ? rest : null;

  const restNext = target
    ? `${target.entry.entry.content.exerciseName} · ${setOf(target)} · ${fieldsLine(target.entry, target.set, target.setIndex)}`
    : "All sets logged";
  const editingRest = (
    <EditingRest key={tree.workout.id} workoutId={tree.workout.id} next={restNext} />
  );
  const top = Math.max(insets.top, space.sm);
  const screen = (
    <StillOnOpen>
      <View
        // Any touch on the screen writes an undo still waiting for its frame first, whatever it
        // lands on, so it applies after the undo, as tapped.
        onStartShouldSetResponderCapture={() => {
          writeUndo();
          return false;
        }}
        style={[styles.ground, { paddingTop: top }]}
      >
        {/* This screen covers the app's own sync note: a question waiting, sync paused. */}
        <View {...outOfReach(picking)}>
          <SyncLineOverSheet top={top} />
        </View>
        <Animated.View style={[styles.screen, drag.style]}>
          <View {...drag.handlers} {...outOfReach(picking)} style={styles.header}>
            <View style={styles.grab} />
            <View style={styles.headerRow}>
              <Tap
                accessibilityRole="button"
                accessibilityLabel="Minimise workout"
                onPress={minimise}
                style={styles.iconButton}
              >
                <ChevronIcon direction="down" color={c.fg} />
              </Tap>
              <Tap
                accessibilityRole="button"
                accessibilityLabel={
                  data.needsDetailReview ? "Review workout sync issue" : "Edit workout details"
                }
                style={styles.titleButton}
                onPress={() => {
                  if (!gate()) setEditingDetails(tree.workout.id);
                }}
              >
                <Text style={styles.headerTitle} numberOfLines={1}>
                  {title}
                </Text>
                {data.needsDetailReview ? (
                  <Text style={styles.reviewLabel}>Review sync issue</Text>
                ) : (
                  <Subline
                    startedAt={tree.workout.content.startedAt}
                    sets={`${progress.done}/${progress.total} sets`}
                    effort={
                      effort.label === "Volume"
                        ? `${effort.amount}${effort.unit ? ` ${effort.unit}` : ""}`
                        : `${effort.label} ${effort.amount}`
                    }
                  />
                )}
              </Tap>
              {editingDetails === tree.workout.id && (
                <WorkoutDetailsEditor
                  mode="active"
                  workout={tree.workout}
                  onClose={() => setEditingDetails(null)}
                />
              )}
              <Tap
                accessibilityRole="button"
                onPress={() => {
                  if (!gateLeaving()) finish();
                }}
                style={styles.finish}
              >
                <Text style={styles.finishLabel}>Finish</Text>
              </Tap>
            </View>
            {tree.entries.length > 0 && (
              <View style={styles.segments}>
                {tree.entries.map((entry, index) => {
                  const done = entry.sets.filter((s) => s.content.completedAt !== null).length;
                  const current = target?.entryIndex === index;
                  return (
                    <Tap
                      key={entry.entry.id}
                      accessibilityRole="button"
                      accessibilityLabel={`Jump to ${entry.entry.content.exerciseName}, ${done} of ${setCount(entry.sets.length)} done`}
                      hitSlop={{ top: 10, bottom: 10 }}
                      onPress={() => {
                        if (!gate()) jumpTo(entry.entry.id);
                      }}
                      scaleTo={1}
                      style={styles.segmentHit}
                    >
                      <View style={[styles.segment, current && styles.segmentCurrent]}>
                        <View
                          style={[
                            styles.segmentFill,
                            {
                              width: `${(entry.sets.length ? done / entry.sets.length : 0) * 100}%`,
                            },
                          ]}
                        />
                      </View>
                    </Tap>
                  );
                })}
              </View>
            )}
          </View>

          {/* The list, with the pop-ups floating at its foot just above the dock. They sit outside
              the dock, which clips what overflows it while it resizes, so they are never cut off
              or drawn under what the dock shows. */}
          <View style={styles.listArea}>
            <KeyboardRoom>
              <ScrollView
                ref={scroll}
                {...outOfReach(picking)}
                keyboardShouldPersistTaps="handled"
                scrollEventThrottle={32}
                onScroll={({ nativeEvent }) => {
                  scrollY.current = nativeEvent.contentOffset.y;
                }}
                onLayout={({ nativeEvent }) => {
                  viewHeight.current = nativeEvent.layout.height;
                }}
                contentContainerStyle={styles.scrollContent}
              >
                {/* What is there when the screen opens is just there; only later changes move. */}
                <StillOnOpen>
                  <View style={styles.body}>
                    {/* The whole workout: its muscles so far, and its notes. */}
                    <View style={styles.topRow}>
                      <WorkoutMuscleSummary amounts={data.muscleSets} sets={countedSets} />
                      <WorkoutNotesTile
                        count={carried.length + (journal?.notes.length ?? 0)}
                        unread={notesUnread}
                        needsReview={needsReview}
                        open={notesOpen}
                        onPress={() => {
                          if (needsReview) {
                            // A note with a sync issue is reviewed on the notes screen.
                            if (gateLeaving()) return;
                            setRestFor(null);
                            router.push({
                              pathname: "/workout/notes/[id]",
                              params: { id: tree.workout.id, ...ABOVE_MODAL },
                            });
                          } else setNotesOpen(!notesOpen);
                        }}
                      />
                    </View>
                    {notesOpen && journal && <WorkoutNotesPanel journal={journal} />}
                    {problem &&
                      !tree.entries.some((e) => e.entry.id === shownProblem?.at?.entryId) && (
                        <Enter leaves>
                          <Text accessibilityRole="alert" style={styles.problem}>
                            {problem}
                          </Text>
                        </Enter>
                      )}
                    {tree.entries.map((entry, index) => {
                      const group = groups[index];
                      const place = cards[index];
                      return (
                        <Animated.View
                          key={entry.entry.id}
                          ref={(node: ComponentRef<typeof View> | null) => {
                            if (node) cardViews.current.set(entry.entry.id, node);
                            else cardViews.current.delete(entry.entry.id);
                          }}
                          // Moves with a card above as it folds or opens, rather than jumping.
                          layout={still ? undefined : layout}
                          // A superset's exercises stay siblings of the others and only close up, so
                          // joining or leaving one keeps what is open or being typed on a card.
                          style={place && !place.first && styles.joined}
                          onLayout={({ nativeEvent }) => {
                            const id = entry.entry.id;
                            const top = cardPositions.current.get(id);
                            const height = cardHeights.current.get(id);
                            cardPositions.current.set(id, nativeEvent.layout.y);
                            cardHeights.current.set(id, nativeEvent.layout.height);
                            if (
                              folding.current.delete(id) &&
                              top !== undefined &&
                              height !== undefined
                            ) {
                              const to = foldScroll(
                                { top, height },
                                nativeEvent.layout.height,
                                scrollY.current,
                              );
                              if (to) {
                                scroll.current?.scrollTo({
                                  y: to.y,
                                  animated: !to.still && !reduced,
                                });
                                // A log's next exercise is judged where this scroll ends.
                                if (logReveal.current) logReveal.current.offset = to.y;
                              }
                            }
                            if (!picking && revealCard.current === id) revealPendingCard();
                          }}
                        >
                          {group && place?.first && (
                            <SupersetHeader
                              label={group.label}
                              round={supersetRound(
                                tree.entries.slice(index, index + place.size).map(({ sets }) => ({
                                  done: sets.filter((set) => set.content.completedAt !== null)
                                    .length,
                                  total: sets.length,
                                })),
                              )}
                              rest={restOf(entry.entry.id)}
                              onRest={() => {
                                if (gate()) return;
                                setRestFor({
                                  entryId: entry.entry.id,
                                  running: false,
                                  originalSeconds: restOf(entry.entry.id),
                                });
                              }}
                            />
                          )}
                          <EntryCard
                            recordSets={recordSets}
                            volumeKg={volumes.get(entry.entry.id) ?? 0}
                            countWarmups={settings.countWarmups}
                            distancePrefs={settings}
                            animate={!still}
                            onFolded={(nowFolded) => {
                              const id = entry.entry.id;
                              if (nowFolded && foldedCards.current.get(id) === false)
                                folding.current.add(id);
                              foldedCards.current.set(id, nowFolded);
                            }}
                            notes={notes?.exerciseNotes.byExercise.get(
                              entry.entry.content.exerciseId,
                            )}
                            noteComments={notes?.exerciseNotes.comments}
                            scroll={scroll}
                            problem={
                              shownProblem?.at?.entryId === entry.entry.id
                                ? { message: shownProblem.message, foot: !!shownProblem.at.foot }
                                : null
                            }
                            headingRef={(node) => {
                              if (node) headings.current.set(entry.entry.id, node);
                              else headings.current.delete(entry.entry.id);
                            }}
                            rowRef={(setId, node) => {
                              if (node) rows.current.set(setId, node);
                              else rows.current.delete(setId);
                            }}
                            controlRef={(setId, node) => {
                              if (node) setControls.current.set(setId, node);
                              else setControls.current.delete(setId);
                            }}
                            index={index}
                            count={tree.entries.length}
                            group={group?.label}
                            place={place}
                            rest={restOf(entry.entry.id)}
                            previousName={
                              group
                                ? undefined
                                : tree.entries[index - 1]?.entry.content.exerciseName
                            }
                            onPair={() => {
                              const previous = tree.entries[index - 1];
                              if (!previous) return;
                              attempt(
                                (db) =>
                                  supersetWithPrevious(
                                    db,
                                    tree.workout.id,
                                    entry.entry.id,
                                    previous.entry.id,
                                  ),
                                { entryId: entry.entry.id },
                              );
                            }}
                            onLeave={() =>
                              attempt(
                                (db) =>
                                  leaveWorkoutSuperset(
                                    db,
                                    tree.workout.id,
                                    entry.entry.id,
                                    entry.entry.content.supersetId ?? null,
                                  ),
                                { entryId: entry.entry.id },
                              )
                            }
                            entry={entry}
                            unit={unit}
                            distanceUnit={distanceUnitOf(entry)}
                            otherDistanceUnit={
                              distanceUnitOf(entry) === settings.distanceUnit
                                ? settings.shortDistanceUnit
                                : settings.distanceUnit
                            }
                            drafts={drafts}
                            workoutId={tree.workout.id}
                            plan={initialPlan}
                            previousTopOfRange={previous?.get(entry.entry.id)?.topOfRange ?? null}
                            effortScale={effortScale}
                            showTargets={showTargets}
                            legacyRoutine={!!tree.workout.content.routineId && !initialPlan}
                            ready={ready}
                            currentSetId={target?.set.id}
                            editing={editing}
                            // The pad shows the problem of the set it is open on.
                            fieldProblem={
                              editing?.setId === fieldProblem?.setId ? null : fieldProblem
                            }
                            viewOf={(set, setIndex, metric) => viewOf(entry, set, setIndex, metric)}
                            previousLine={(setIndex) => previousLine(entry, setIndex)}
                            previousSet={(setIndex) =>
                              previous?.get(entry.entry.id)?.sets[setIndex]
                            }
                            showRir={showsRirColumn({
                              trackRir,
                              type: entry.entry.content.exerciseType,
                              sets: entry.sets,
                              ...(initialPlan?.effortScale && { scale: initialPlan.effortScale }),
                              hasTarget:
                                showTargets &&
                                entry.sets.some(
                                  ({ content }) =>
                                    effortCaption(
                                      routineTarget(initialPlan, content),
                                      initialPlan?.effortScale,
                                    ) !== null,
                                ),
                            })}
                            canStoreRir={canStoreEffort}
                            rirRowId={rirPicker?.from === "list" ? rirPicker.setId : null}
                            rirTyping={rirTyping}
                            rirPicks={(set) => manualRirPicks(entry, set)}
                            swipedId={swiped}
                            canSwipe={!editing && !setEditor && !rirTyping && !rirPicker}
                            editorSetId={setEditor ?? rirTyping?.setId ?? null}
                            onSwipe={(set, opened) => {
                              if (opened) settleRemoval();
                              setSwiped(opened ? set.id : null);
                            }}
                            onRemoveSet={(set) => removeSet(entry, set)}
                            onEditSet={(set) => openSetEditor(entry, set)}
                            onRirCell={(set) => toggleRirPicker(entry, set, "list")}
                            onGate={gate}
                            onInteract={() => focusExercise(entry.entry.id)}
                            onPick={(set) => {
                              if (gate()) return;
                              if (!commitTyping()) return;
                              closeEditors();
                              if (set.content.completedAt === null)
                                focusSet(entry.entry.id, set.id);
                            }}
                            onCell={(set, metric) => {
                              if (!gate()) open(entry, set, metric, "list");
                            }}
                            onLog={(set) => {
                              if (!gate()) logOne(set);
                            }}
                            onUnlog={(set, settled) => {
                              if (gate()) return false;
                              undoSoon(set.id, settled);
                              return true;
                            }}
                            onChooseDistanceUnit={(chosen) =>
                              chooseDistanceUnit(entry.entry.id, chosen)
                            }
                            onRest={() =>
                              setRestFor({
                                entryId: entry.entry.id,
                                running: false,
                                originalSeconds: restOf(entry.entry.id),
                              })
                            }
                            onOpen={() => {
                              if (gateLeaving()) return;
                              focusExercise(entry.entry.id);
                              router.push({
                                pathname: "/exercise/[id]",
                                params: {
                                  id: entry.entry.content.exerciseId,
                                  activeEntryId: entry.entry.id,
                                  ...ABOVE_MODAL,
                                },
                              });
                            }}
                            onMove={(direction) =>
                              attempt(
                                (db) =>
                                  moveWorkoutExercise(
                                    db,
                                    tree.workout.id,
                                    entry.entry.id,
                                    direction,
                                  ),
                                { entryId: entry.entry.id },
                              )
                            }
                            onReplace={() => {
                              if (!commitTyping()) return;
                              closeEditors();
                              Keyboard.dismiss();
                              setPicker({
                                workoutId: tree.workout.id,
                                replace: {
                                  entryId: entry.entry.id,
                                  exerciseId: entry.entry.content.exerciseId,
                                },
                              });
                            }}
                            onRemove={(reviewed) =>
                              attempt(
                                (db) =>
                                  removeWorkoutExercise(
                                    db,
                                    tree.workout.id,
                                    entry.entry.id,
                                    reviewed,
                                  ),
                                { entryId: entry.entry.id },
                              )
                            }
                            onAddSet={() =>
                              attempt((db) => addSet(db, entry.entry.id), {
                                entryId: entry.entry.id,
                                foot: true,
                              })
                            }
                            onTimer={(set) => {
                              setFieldProblem(null);
                              focusExercise(entry.entry.id);
                              const timer = readSetStopwatch(store, tree.workout.id, set.id);
                              if (timer?.startedAt !== undefined)
                                writeSetStopwatch(store, tree.workout.id, set.id, {
                                  seconds: Math.max(
                                    0,
                                    Math.floor((Date.now() - timer.startedAt) / 1000),
                                  ),
                                });
                              else {
                                writeSetStopwatch(store, tree.workout.id, set.id, {
                                  startedAt: Date.now(),
                                });
                                restTimer.skip(store, tree.workout.id);
                              }
                            }}
                            onSyncResolved={(set) => {
                              clearSetStopwatch(store, tree.workout.id, set.id);
                              setDrafts((d) => {
                                const { [set.id]: _, ...remaining } = d;
                                return remaining;
                              });
                            }}
                          />
                        </Animated.View>
                      );
                    })}
                    {tree.entries.length === 0 && (
                      <View style={styles.emptyCard}>
                        <Text style={styles.emptyTitle}>Empty workout</Text>
                        <Text style={styles.emptyText}>Add an exercise to start logging.</Text>
                      </View>
                    )}

                    <Tap
                      ref={addButton}
                      accessibilityRole="button"
                      accessibilityState={{ expanded: picking && !replacing }}
                      onPress={() => {
                        if (!gate()) togglePicker(tree.workout.id);
                      }}
                      style={styles.secondary}
                    >
                      <PlusIcon color={c.fg} size={16} />
                      <Text style={styles.secondaryLabel}>Add exercise</Text>
                    </Tap>
                    <DestructiveButton
                      key={tree.workout.id}
                      label="Discard workout"
                      message="This workout and everything logged in it will be deleted. This can’t be undone."
                      keep="Keep training"
                      busyLabel="Discarding…"
                      onAsk={() => {
                        // Opening the sheet ends a removal’s Undo, so the workout it shows is the one
                        // discarded, and a change made to it meanwhile refuses the discard.
                        settleRemoval();
                        discardReview.current = workoutDeletionSnapshot(store, tree.workout.id);
                      }}
                      capture
                      onConfirm={() => {
                        if (
                          attempt((db) =>
                            discardReviewedActiveWorkout(
                              db,
                              tree.workout.id,
                              discardReview.current,
                            ),
                          )
                        ) {
                          restTimer.skip(store, tree.workout.id);
                          setRestFor(null);
                          goHome();
                        }
                      }}
                    />
                  </View>
                </StillOnOpen>
              </ScrollView>
            </KeyboardRoom>
            <View {...outOfReach(picking)} pointerEvents="box-none" style={styles.popLayer}>
              {shownPop && !removed && (
                <RecordPop key={shownPop.setId} reached={shownPop} unit={unit} prefs={settings} />
              )}
              {removed && (
                <UndoToast
                  key={removed.setId}
                  message={removed.message}
                  undoRef={undoRef}
                  onUndo={undoRemove}
                  onFocusChange={(focused) => {
                    const id = removed.setId;
                    setUndoFocused((now) => (focused ? id : now === id ? null : now));
                  }}
                />
              )}
            </View>
          </View>
          <Animated.View
            {...outOfReach(picking)}
            layout={dockRest && Platform.OS !== "web" ? layout : undefined}
            style={[
              styles.dock,
              dockRest && Platform.OS !== "web" && styles.clipDock,
              { paddingBottom: Math.max(insets.bottom, space.md) + space.sm },
            ]}
          >
            {askAbove}
            {fullRest &&
              (asked ? (
                <RirQuestion
                  scale={effortScale}
                  about={askedAbout(asked)}
                  onSkip={() => setRirAsk(null)}
                />
              ) : (
                <DockLine
                  left={
                    target ? (
                      <Text>
                        {"Up next · "}
                        <Strong>{target.entry.entry.content.exerciseName}</Strong>
                        {` · ${setOf(target)}`}
                      </Text>
                    ) : (
                      "All sets logged"
                    )
                  }
                  right={
                    target ? (
                      <Strong>{fieldsLine(target.entry, target.set, target.setIndex)}</Strong>
                    ) : undefined
                  }
                />
              ))}
            {dockRest && (
              <RestSlab
                key={`timer-${tree.workout.id}`}
                rest={dockRest}
                style={[styles.dockTimer, !fullRest && styles.restAboveEditor]}
                band={fullRest && asked ? rirPicks(asked, "bone") : undefined}
                onTime={
                  fullRest
                    ? () =>
                        setRestFor({
                          entryId: fullRest.source.entryId,
                          running: true,
                          originalSeconds: restOf(fullRest.source.entryId),
                        })
                    : undefined
                }
                onAdjust={(seconds) => restTimer.adjust(store, dockRest, seconds)}
                onSkip={() => restTimer.skip(store, tree.workout.id, dockRest.source)}
              />
            )}
            {editorOpen && (
              <RestCompletion
                key={`rest-end-${tree.workout.id}`}
                rest={rest}
                next={restNext}
                style={styles.restAboveEditor}
              />
            )}
            {dockContent()}
          </Animated.View>
          {picking && (
            // The picker is a page inside this sheet, never a second sheet over it.
            // Taps go through to the workout wherever the page isn't, as it slides away.
            <View style={styles.pageLayer} pointerEvents="box-none">
              <SheetPageHost.Provider value={pageHost}>
                {replacing ? (
                  <ExercisePicker
                    presentation="page"
                    backLabel="Workout"
                    title="Replace exercise"
                    pickVerb="Replace with"
                    replacing={replacing.exerciseId}
                    // Choosing the exercise being replaced changes nothing, so it isn't marked added.
                    included={tree.entries
                      .filter((e) => e.entry.id !== replacing.entryId)
                      .map((e) => e.entry.content.exerciseId)}
                    onClose={() => {
                      setPicker(null);
                      focusNext.current = () => headings.current.get(replacing.entryId);
                    }}
                    onPick={(exercise) => {
                      const { entryId, exerciseId } = replacing;
                      const before = tree.entries.find((e) => e.entry.id === entryId);
                      setPicker(null);
                      const replaced = attempt(
                        (db) =>
                          replaceWorkoutExercise(
                            db,
                            tree.workout.id,
                            entryId,
                            exerciseId,
                            exercise,
                          ),
                        { entryId },
                      );
                      if (!replaced || !before) return;
                      if (before.entry.content.exerciseId !== exercise.id) {
                        // What was typed or timed was for the exercise replaced.
                        const ids = new Set(before.sets.map((set) => set.id));
                        for (const id of ids) clearSetStopwatch(store, tree.workout.id, id);
                        setDrafts((d) =>
                          Object.fromEntries(Object.entries(d).filter(([id]) => !ids.has(id))),
                        );
                        // So was a suggestion taken with Next (its key is `${setId}:${metric}`).
                        setAccepted(
                          (known) =>
                            new Set(
                              [...known].filter(
                                (key) => !ids.has(key.slice(0, key.lastIndexOf(":"))),
                              ),
                            ),
                        );
                      }
                      focusExercise(entryId);
                      focusNext.current = () => headings.current.get(entryId);
                    }}
                  />
                ) : (
                  <ExercisePicker
                    presentation="page"
                    backLabel="Workout"
                    included={tree.entries.map((e) => e.entry.content.exerciseId)}
                    onClose={() => {
                      setPicker(null);
                      focusNext.current = () => addButton.current ?? undefined;
                    }}
                    onPickMany={(exercises) => {
                      const added = change(
                        (db) =>
                          addSelectedExercises(
                            db,
                            tree.workout.id,
                            exercises,
                            settings.defaultRestSeconds,
                          ),
                        "active-workout",
                      );
                      const first = added[0];
                      if (first) {
                        focusExercise(first);
                        revealCard.current = first;
                      }
                      setProblem(null);
                      setPicker(null);
                    }}
                  />
                )}
              </SheetPageHost.Provider>
            </View>
          )}
          <SheetOutline radius={radius.hero} sides />
        </Animated.View>
        {restFor && restEntry && (
          <RestDialog
            title={restGroup ?? restEntry.entry.content.exerciseName}
            note={
              runningRest
                ? `This rest, and the next ones for this ${restGroup ? "superset" : "exercise"}`
                : restGroup
                  ? "After each round of this superset"
                  : "After each set of this exercise"
            }
            initialSeconds={runningRest ? runningRest.totalSeconds : restOf(restEntry.entry.id)}
            left={
              runningRest ? clock(restProgress(runningRest, Date.now()).left / 1000) : undefined
            }
            onClose={() => setRestFor(null)}
            onSet={(seconds) =>
              changeRest(restEntry.entry.id, seconds, restFor.originalSeconds, runningRest)
            }
          />
        )}
      </View>
    </StillOnOpen>
  );
  return (
    <SheetKeyboardAccessory.Provider value={editingRest}>{screen}</SheetKeyboardAccessory.Provider>
  );
}

/** "set 2/3" or "warm-up", for the dock's lines. */
function setOf(target: DockTarget): string {
  if (target.set.content.type === "warmup") return "warm-up";
  const working = target.entry.sets.filter((s) => s.content.type !== "warmup").length;
  return `set ${target.label}/${working}`;
}

/** Ends the rest when its time is up, with a tap felt only if it ends now. */
function useRestEnd(rest: ReturnType<typeof useRest>) {
  const { store } = useAppData();
  const now = useTicker(rest !== null);
  const remaining = rest ? Math.ceil(restProgress(rest, now).left / 1000) : 0;
  useEffect(() => {
    if (rest && remaining <= 0) {
      // Only a rest that ends now is felt; one that ended while this screen was closed isn't.
      if (restTimer.expire(store, rest) && Date.now() - rest.endsAt < 2000) haptic.success();
    }
  }, [rest, remaining, store]);
}

/**
 * The line under the title: the running duration, sets done and the work so far. The clock ticks
 * on its own, so the rest of the screen doesn't render again every second.
 */
function Subline({ startedAt, sets, effort }: { startedAt: string; sets: string; effort: string }) {
  const styles = useStyles(sheet);
  const now = useTicker();
  const elapsed = clock((now - Date.parse(startedAt)) / 1000);
  return (
    <View
      accessible
      accessibilityLabel={`Duration ${elapsed}, ${sets}, ${effort}`}
      style={styles.subline}
    >
      <View style={styles.liveDot} />
      <Text style={styles.sublineText} numberOfLines={1}>
        {`${elapsed} · ${sets} · ${effort}`}
      </Text>
    </View>
  );
}

function EntryCard({
  recordSets,
  notes,
  noteComments,
  headingRef,
  scroll,
  problem,
  rowRef,
  controlRef,
  index,
  count,
  group,
  place,
  rest,
  previousName,
  entry,
  unit,
  distanceUnit,
  otherDistanceUnit,
  drafts,
  workoutId,
  plan,
  previousTopOfRange,
  effortScale,
  showTargets,
  legacyRoutine,
  ready,
  currentSetId,
  editing,
  fieldProblem,
  viewOf,
  previousLine,
  previousSet,
  showRir,
  canStoreRir,
  rirRowId,
  rirTyping,
  rirPicks,
  swipedId,
  canSwipe,
  editorSetId,
  onSwipe,
  onRemoveSet,
  onEditSet,
  onRirCell,
  onGate,
  onInteract,
  onPick,
  onCell,
  onLog,
  onUnlog,
  onChooseDistanceUnit,
  onRest,
  onOpen,
  onMove,
  onPair,
  onLeave,
  onReplace,
  onRemove,
  onAddSet,
  onTimer,
  onSyncResolved,
  volumeKg,
  countWarmups,
  distancePrefs,
  animate,
  onFolded,
}: {
  /** The personal records each set holds so far, by set id. */
  recordSets: ReadonlyMap<string, readonly WorkoutRecord[]>;
  notes: CardNotes | undefined;
  noteComments: ReadonlyMap<string, NoteComment[]> | undefined;
  headingRef: RefCallback<ComponentRef<typeof View>>;
  /** The workout's list, which a moved card is scrolled into view in. */
  scroll: RefObject<ComponentRef<typeof ScrollView> | null>;
  /** What went wrong with a change to this exercise, by its head or (adding a set) its foot. */
  problem: { message: string; foot: boolean } | null;
  rowRef: (setId: string, node: ComponentRef<typeof View> | null) => void;
  controlRef: (setId: string, node: ComponentRef<typeof View> | null) => void;
  index: number;
  count: number;
  group: string | undefined;
  /** Its place in its superset's card; none on its own, or with its partners elsewhere in the list. */
  place: SupersetPlace | undefined;
  /** The rest after this exercise's sets: in a superset, after each round. */
  rest: number;
  /** The exercise just before, which this one can make a superset with (none while in one). */
  previousName: string | undefined;
  entry: Entry;
  unit: Unit;
  distanceUnit: SetDistanceUnit;
  otherDistanceUnit: SetDistanceUnit;
  drafts: SetDrafts;
  workoutId: string;
  plan: WorkoutPlan | null;
  previousTopOfRange: number | null;
  effortScale: EffortScale;
  showTargets: boolean;
  legacyRoutine: boolean;
  ready: boolean;
  /** The set the dock logs next. */
  currentSetId: string | undefined;
  editing: Editing | null;
  fieldProblem: FieldProblem | null;
  viewOf: (set: LiveSet, setIndex: number, metric: SetMetric) => FieldView;
  previousLine: (setIndex: number) => string;
  /** Last time's values for a set, when there were any. */
  previousSet: (setIndex: number) => PreviousSet | undefined;
  /** Whether the sets show a reps in reserve column. */
  showRir: boolean;
  /** Whether reps in reserve can be changed (the account can store it). */
  canStoreRir: (set: LiveSet) => boolean;
  /** The set with the reps in reserve strip open under its row. */
  rirRowId: string | null;
  /** Reps in reserve being typed on the pad, shown in its set's cell. */
  rirTyping: RirTyping | null;
  rirPicks: (set: LiveSet) => ReactNode;
  /** The row slid open to show Remove. */
  swipedId: string | null;
  canSwipe: boolean;
  /** The set the dock is editing (its type, or its reps in reserve). */
  editorSetId: string | null;
  onSwipe: (set: LiveSet, open: boolean) => void;
  onRemoveSet: (set: LiveSet) => void;
  onEditSet: (set: LiveSet) => void;
  onRirCell: (set: LiveSet) => void;
  /** Comes first in a tap; true when the tap only closed a row slid open. */
  onGate: () => boolean;
  onInteract: () => void;
  onPick: (set: LiveSet) => void;
  onCell: (set: LiveSet, metric: SetMetric) => void;
  onLog: (set: LiveSet, setIndex: number) => void;
  /** Undoes a logged set, unless the tap is used up; `settled` once it is written or refused. */
  onUnlog: (set: LiveSet, settled: () => void) => boolean;
  onChooseDistanceUnit: (unit: SetDistanceUnit) => void;
  onRest: () => void;
  /** Opens the exercise's page (after the gate for leaving the screen). */
  onOpen: () => void;
  onMove: (direction: -1 | 1) => boolean;
  onPair: () => void;
  onLeave: () => void;
  /** Offers other exercises to do in this one's place. */
  onReplace: () => void;
  onRemove: (reviewed: ReturnType<typeof exerciseRemovalSnapshot>) => void;
  onAddSet: () => void;
  onTimer: (set: LiveSet) => void;
  onSyncResolved: (set: LiveSet) => void;
  /** The volume of the exercise's counted sets, for its folded card. */
  volumeKg: number;
  countWarmups: boolean;
  distancePrefs: DistancePreferences;
  /** Whether a change of size animates (not for a card out of sight above the view). */
  animate: boolean;
  /** Told whether the card is folded as it shows, before a new size is laid out. */
  onFolded: (folded: boolean) => void;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  const { store } = useAppData();
  const removed = useRef<ReturnType<typeof exerciseRemovalSnapshot>>(null);
  const interact = (action: () => void) => {
    if (onGate()) return;
    onInteract();
    action();
  };
  const more = useAnchor();
  const [menu, setMenu] = useState<Anchor | null>(null);
  const move = useExerciseMove({ control: more.ref, index, count, scroll });
  const removal = useConfirmation(
    () => {
      if (removed.current) onRemove(removed.current);
    },
    true,
    () => {
      // The exercise as it is when Remove is chosen: a change made to it meanwhile refuses the
      // removal.
      removed.current = exerciseRemovalSnapshot(store, entry.entry.id);
    },
  );
  const moveExercise = (direction: -1 | 1) => {
    onInteract();
    return onMove(direction);
  };
  const type = entry.entry.content.exerciseType;
  const metrics = metricsOf(type);
  const done = entry.sets.filter((s) => s.content.completedAt !== null).length;
  const numbers = setNumbers(entry.sets);
  const name = entry.entry.content.exerciseName;
  const [showDistanceError, setShowDistanceError] = useState(false);
  const invalidDistance = entry.sets.some(({ id, content, needsSyncReview }) => {
    if (content.completedAt !== null || needsSyncReview) return false;
    const draft = drafts[id];
    return (
      !!draft?.distance &&
      parseTyped("distance", draft.distance, unit, draft.distanceUnit ?? distanceUnit) === "invalid"
    );
  });
  const complete = done === entry.sets.length && entry.sets.length > 0;
  // A finished exercise folds to one line. Opened again, it stays open until folded, or until it
  // is finished once more after a set is undone or added.
  const [opened, setOpened] = useState(false);
  useEffect(() => {
    if (!complete) setOpened(false);
  }, [complete]);
  const [notesBusy, setNotesBusy] = useState(false);
  // Anything open on the card, or a problem shown on it, keeps it unfolded until it is done with.
  const inUse =
    notesBusy ||
    problem !== null ||
    menu !== null ||
    removal.asking ||
    entry.sets.some(
      ({ id, needsSyncReview }) =>
        needsSyncReview ||
        id === editing?.setId ||
        id === rirRowId ||
        id === rirTyping?.setId ||
        id === editorSetId ||
        id === swipedId,
    );
  const folded = complete && !opened && !inUse;
  // Focus goes along to what takes the place of the control used: the line after a fold that
  // follows a press on the card (opening or folding it, logging or removing its last open set,
  // saving a note), its title after opening it. A fold from the dock leaves focus there.
  const line = useRef<ComponentRef<typeof View>>(null);
  const title = useRef<ComponentRef<typeof View>>(null);
  const refocus = useRef(false);
  const pressedAt = useRef(0);
  const pressed = () => {
    pressedAt.current = Date.now();
  };
  const openSets = entry.sets.filter(({ content }) => content.completedAt === null).length;
  const isComplete = useRef(complete);
  isComplete.current = complete;
  const notesWereBusy = useRef(false);
  const onNotesBusy = useCallback((busy: boolean) => {
    // A note finished on a finished card lets it fold; one saved as the dock logs doesn't count.
    if (notesWereBusy.current && !busy && isComplete.current) pressedAt.current = Date.now();
    notesWereBusy.current = busy;
    setNotesBusy(busy);
  }, []);
  useEffect(() => {
    const followsPress = folded && Date.now() - pressedAt.current < PRESS_FOLLOW_MS;
    if (!refocus.current && !followsPress) return;
    refocus.current = false;
    pressedAt.current = 0;
    return moveFocus(folded ? line.current : title.current);
  }, [folded]);
  // The list hears of each fold before the new size is laid out.
  useLayoutEffect(() => {
    onFolded(folded);
  }, [folded, onFolded]);
  const topOfRange = topOfRepRanges(entry, plan);
  const rangeCount = topOfRange ?? previousTopOfRange;
  const labelLegacyEffort =
    !plan?.effortScale && entry.sets.some(({ content }) => content.rpe != null);
  const contents = entry.sets.map(({ content }) => content);
  const foldedLine = folded ? foldedSets(type, contents, unit, distancePrefs) : "";
  const figure = folded
    ? foldedFigure(type, contents, volumeKg, { unit, prefs: distancePrefs, countWarmups })
    : null;
  const figureText = figure && [figure.amount, figure.unit].filter(Boolean).join(" ");
  // In a superset's card, its header says the superset and its rest once for all its exercises.
  const letter = place && (
    <Text style={styles.letter} accessibilityElementsHidden aria-hidden>
      {place.letter}
    </Text>
  );
  const groupOnLine = place ? undefined : group;
  return (
    // A different exercise slides in; its rows start in place and move only as sets change. Its
    // height changes in step with the cards after it as it folds and opens.
    <Enter
      style={[styles.card, place && styles.cardUnder, place && !place.last && styles.cardOver]}
      layout={animate ? layout : undefined}
    >
      {folded && (
        <Enter>
          <Tap
            ref={(node) => {
              line.current = node;
              headingRef(node);
            }}
            accessibilityRole="button"
            accessibilityLabel={`${name}, done`}
            accessibilityValue={{
              text: [foldedLine, figureText, group].filter(Boolean).join(", "),
            }}
            accessibilityHint="Shows its sets"
            accessibilityState={{ expanded: false }}
            onPress={() => {
              if (onGate()) return;
              refocus.current = true;
              setOpened(true);
            }}
            scaleTo={1}
            style={styles.fold}
          >
            <View style={styles.foldMark}>
              <CheckIcon color={c.bg} size={18} strokeWidth={3} />
            </View>
            <View style={styles.foldTitle}>
              <View style={styles.foldName}>
                {letter}
                <Text style={styles.exercise} numberOfLines={1}>
                  {name}
                </Text>
              </View>
              <Text style={styles.foldSets} numberOfLines={1}>
                {[foldedLine, groupOnLine].filter(Boolean).join(" · ")}
              </Text>
            </View>
            {figure && (
              <View style={styles.foldFigure}>
                <Text style={styles.foldAmount}>{figure.amount}</Text>
                {!!figure.unit && <Text style={styles.foldUnit}>{figure.unit.toUpperCase()}</Text>}
              </View>
            )}
            <ChevronIcon direction="down" color={c.fg3} size={15} strokeWidth={2.2} />
          </Tap>
        </Enter>
      )}
      {/* Folded, the card stays as it was under its line, so nothing being typed on it is lost. */}
      <View style={folded && styles.hidden}>
        <StillOnOpen>
          <View style={styles.cardHead}>
            {/* The exercise's picture; without one, its number. A finished exercise shows a check. */}
            <ExerciseThumb
              exerciseId={entry.entry.content.exerciseId}
              done={complete}
              fallback={
                <Text style={styles.cardIndex}>
                  {complete ? "" : String(index + 1).padStart(2, "0")}
                </Text>
              }
            />
            <View style={styles.cardTitle}>
              {/*
              The whole title area opens the exercise's page. It lies under the name and its line,
              which don't take touches, so the rest button on that line stays its own target.
            */}
              <Tap
                ref={(node) => {
                  title.current = node;
                  if (!folded) headingRef(node);
                }}
                accessibilityRole="link"
                accessibilityLabel={name}
                accessibilityHint="Opens the exercise"
                onPress={onOpen}
                scaleTo={1}
                style={styles.cardLink}
              />
              {/* The chevron after the name says it goes somewhere. */}
              <View
                style={styles.nameRow}
                pointerEvents="none"
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                aria-hidden
              >
                {letter}
                <Text style={styles.exercise} numberOfLines={1}>
                  {name}
                </Text>
                <ChevronIcon direction="right" color={c.fg3} size={15} strokeWidth={2.2} />
              </View>
              {/* The rest time sits under the name, so the name keeps the width of the card. */}
              <View
                style={[styles.cardMeta, place && styles.cardMetaAlone]}
                pointerEvents="box-none"
              >
                <Text
                  style={styles.exerciseLine}
                  numberOfLines={1}
                  pointerEvents="none"
                  // The superset's header shows it for all its exercises; heard alone, each says it.
                  // Browsers only take a name on something with a role.
                  role={place && "group"}
                  accessibilityLabel={
                    place &&
                    `${done} of ${setCount(entry.sets.length)}, ${place.letter} in ${group}`
                  }
                >
                  {[`${done} of ${setCount(entry.sets.length)}`, groupOnLine]
                    .filter(Boolean)
                    .join(" · ")}
                </Text>
                {!place && (
                  <RestChip
                    seconds={rest}
                    after={group ? `after each round of ${group}` : `for ${name}`}
                    onPress={() => interact(onRest)}
                  />
                )}
              </View>
            </View>
            <Tap
              ref={more.ref}
              accessibilityRole="button"
              accessibilityLabel={`Manage ${name}`}
              accessibilityState={{ expanded: menu !== null }}
              onPress={() => interact(() => more.measure(setMenu))}
              style={[styles.chipIcon, styles.cardMore]}
            >
              <MoreIcon color={c.fg2} size={18} />
            </Tap>
          </View>
          {rangeCount !== null && (
            <Text style={styles.rangeResult}>
              {topOfRange === null ? "Last time · " : ""}
              {`Top of range in all ${setCount(rangeCount)}`}
            </Text>
          )}
          {menu && (
            <PopoverMenu
              anchor={menu}
              label={`${name} options`}
              onClose={() => setMenu(null)}
              items={[
                ...(group
                  ? [
                      {
                        label: "Leave superset",
                        icon: (ink: string) => <UnlinkIcon color={ink} size={18} />,
                        onPress: onLeave,
                      },
                    ]
                  : previousName !== undefined
                    ? [
                        {
                          label: `Superset with ${previousName}`,
                          icon: (ink: string) => <LinkIcon color={ink} size={18} />,
                          onPress: onPair,
                        },
                      ]
                    : []),
                {
                  label: "Move up",
                  icon: (ink) => <ArrowIcon direction="up" color={ink} size={18} />,
                  disabled: index === 0,
                  onPress: () => move(-1, moveExercise),
                },
                {
                  label: "Move down",
                  icon: (ink) => <ArrowIcon direction="down" color={ink} size={18} />,
                  disabled: index === count - 1,
                  onPress: () => move(1, moveExercise),
                },
                {
                  label: "Replace",
                  icon: (ink) => <SwapIcon color={ink} size={18} />,
                  // A logged set belongs to the exercise it was done as.
                  disabled: done > 0,
                  ...(done > 0 && { hint: "Undo logged sets to replace" }),
                  onPress: onReplace,
                },
                {
                  label: "Remove",
                  icon: (ink) => <TrashIcon color={ink} size={18} />,
                  destructive: true,
                  apart: true,
                  onPress: removal.ask,
                },
              ]}
            />
          )}
          {removal.asking && (
            <ActionSheet
              message={`${name} and its sets will be removed from this workout.`}
              action="Remove exercise"
              keep="Keep it"
              busy={removal.busy}
              busyLabel="Removing…"
              onConfirm={removal.confirm}
              onClose={removal.cancel}
            />
          )}
          {problem && !problem.foot && (
            <Text accessibilityRole="alert" style={[styles.problem, styles.cardProblem]}>
              {problem.message}
            </Text>
          )}
          <ExerciseCardNotes
            // A draft belongs to its exercise: replacing the exercise leaves it behind.
            key={entry.entry.content.exerciseId}
            exerciseId={entry.entry.content.exerciseId}
            exerciseName={name}
            workoutId={entry.entry.content.workoutId}
            entryId={entry.entry.id}
            notes={notes}
            commentsById={noteComments}
            onInteract={onInteract}
            onBusy={onNotesBusy}
          />
          <View style={styles.sets}>
            <View style={styles.headRow}>
              <Text style={[styles.headCell, styles.setCol, styles.center]}>SET</Text>
              <Text style={[styles.headCell, styles.prevCol]}>PREVIOUS</Text>
              {metrics.map((m) =>
                m === "distance" ? (
                  <Tap
                    key={m}
                    style={[valueWidth(metrics, m, showRir), styles.unitButton]}
                    accessibilityRole="button"
                    accessibilityLabel={`Distance in ${distanceSuffix(distanceUnit)}. Switch to ${distanceSuffix(otherDistanceUnit)}`}
                    onPress={() => {
                      onInteract();
                      if (invalidDistance) {
                        setShowDistanceError(true);
                        return;
                      }
                      setShowDistanceError(false);
                      onChooseDistanceUnit(otherDistanceUnit);
                    }}
                  >
                    <Text style={[styles.headCell, styles.center]}>
                      {HEADINGS[m](unit, distanceUnit)} ⇄
                    </Text>
                  </Tap>
                ) : (
                  <Text
                    key={m}
                    style={[styles.headCell, styles.center, valueWidth(metrics, m, showRir)]}
                  >
                    {/* Assistance and added load keep their sign, as in History (−KG, +KG). */}
                    {`${m === "weight" ? weightSign(type) : ""}${HEADINGS[m](unit, distanceUnit)}`}
                  </Text>
                ),
              )}
              {showRir && (
                <Text
                  aria-label={
                    labelLegacyEffort ? "Effort" : effortScale === "rir" ? "Reps in reserve" : "RPE"
                  }
                  style={[styles.headCell, styles.center, styles.rirCol]}
                >
                  {labelLegacyEffort ? "Effort" : effortLabel(effortScale)}
                </Text>
              )}
              <Text style={[styles.headCell, styles.center, styles.doneCol]}>DONE</Text>
            </View>
            {showDistanceError && invalidDistance && (
              <Text accessibilityRole="alert" style={styles.fieldError}>
                Finish entering the distance before switching units.
              </Text>
            )}
            {entry.sets.map((set, i) =>
              set.needsSyncReview ? (
                <SetSyncReview
                  key={set.id}
                  id={set.id}
                  entryId={entry.entry.id}
                  workoutId={workoutId}
                  label={labelOf(entry, i)}
                  onResolved={() => onSyncResolved(set)}
                />
              ) : (
                <SetRow
                  key={set.id}
                  rowRef={(node) => rowRef(set.id, node)}
                  controlRef={(node) => controlRef(set.id, node)}
                  set={set}
                  records={recordSets.get(set.id)}
                  label={labelOf(entry, i)}
                  number={numbers[i] ?? 0}
                  isCurrent={set.id === currentSetId}
                  metrics={metrics}
                  unit={unit}
                  distanceUnit={distanceUnit}
                  plan={plan}
                  effortScale={setEffortScale(set.content, plan?.effortScale)}
                  labelLegacyEffort={labelLegacyEffort}
                  showTargets={showTargets}
                  ready={ready}
                  running={readSetStopwatch(store, workoutId, set.id)?.startedAt}
                  editing={editing?.setId === set.id ? editing : null}
                  problem={fieldProblem?.setId === set.id ? fieldProblem.message : null}
                  views={metrics.map((m) => viewOf(set, i, m))}
                  previous={previousLine(i)}
                  previousSet={previousSet(i)}
                  showRir={showRir}
                  canStoreRir={canStoreRir(set)}
                  rirOpen={rirRowId === set.id}
                  rirTyped={rirTyping?.setId === set.id ? rirTyping : null}
                  rirPicks={rirRowId === set.id ? rirPicks(set) : null}
                  editorOpen={editorSetId === set.id}
                  swiped={swipedId === set.id}
                  canSwipe={canSwipe}
                  onSwipe={(open) => onSwipe(set, open)}
                  onRemove={() => {
                    if (set.content.completedAt === null && openSets === 1) pressed();
                    onRemoveSet(set);
                  }}
                  onPick={() => onPick(set)}
                  onCell={(metric) => onCell(set, metric)}
                  onRirCell={() => onRirCell(set)}
                  onLog={() => {
                    if (openSets === 1) pressed();
                    onLog(set, i);
                  }}
                  onUnlog={(settled) => onUnlog(set, settled)}
                  onEdit={() => onEditSet(set)}
                  onTimer={() => {
                    if (!onGate()) onTimer(set);
                  }}
                />
              ),
            )}
            {legacyRoutine && <Text style={styles.target}>Original routine targets unknown</Text>}
          </View>
          {/* The full-width footer moves down as a new row appears. */}
          <Animated.View layout={layout}>
            {problem?.foot && (
              <Text accessibilityRole="alert" style={[styles.problem, styles.cardProblem]}>
                {problem.message}
              </Text>
            )}
            <View style={[styles.cardFoot, place && styles.footJoined]}>
              <Tap
                accessibilityRole="button"
                onPress={() => interact(onAddSet)}
                style={place ? [styles.footAction, styles.addSetJoined] : styles.addSet}
              >
                {place ? (
                  <View style={[styles.setCol, styles.center]}>
                    <View style={styles.addSetChip}>
                      <PlusIcon color={c.fg2} size={13} />
                    </View>
                  </View>
                ) : (
                  <PlusIcon color={c.fg2} size={15} />
                )}
                <Text style={place ? styles.footLabel : styles.addSetLabel}>Add set</Text>
              </Tap>
              {/* A finished exercise opened again folds back from its foot. */}
              {complete && opened && !inUse && (
                <Tap
                  accessibilityRole="button"
                  accessibilityLabel={`Fold ${name}`}
                  accessibilityState={{ expanded: true }}
                  onPress={() => {
                    if (onGate()) return;
                    refocus.current = true;
                    setOpened(false);
                  }}
                  style={
                    place
                      ? [styles.footAction, styles.foldJoined]
                      : [styles.addSet, styles.foldButton]
                  }
                >
                  {place && <Text style={styles.footLabel}>Fold</Text>}
                  <View style={place && [styles.doneCol, styles.center, styles.foldArrow]}>
                    <ChevronIcon direction="up" color={c.fg2} size={15} strokeWidth={2.2} />
                  </View>
                  {!place && <Text style={styles.addSetLabel}>Fold</Text>}
                </Tap>
              )}
            </View>
          </Animated.View>
        </StillOnOpen>
      </View>
    </Enter>
  );
}

/** How soon after a press on a card its fold counts as following that press. */
const PRESS_FOLLOW_MS = 1500;

/**
 * How wide a value column is: weights a little wider than reps, one field wider still, and all a
 * little narrower to make room for reps in reserve.
 */
function valueWidth(metrics: readonly SetMetric[], metric: SetMetric, rir = false) {
  if (metrics.length === 1) return { width: 124 };
  if (rir) return { width: metric === "reps" ? 44 : 58 };
  if (metric === "reps") return { width: 50 };
  return { width: metric === "weight" ? 72 : 64 };
}

/** A set row's handlers: always the latest ones, though the row may not have redrawn since. */
const SET_ROW_HANDLERS = [
  "rowRef",
  "controlRef",
  "onSwipe",
  "onRemove",
  "onPick",
  "onCell",
  "onRirCell",
  "onLog",
  "onUnlog",
  "onEdit",
  "onTimer",
] as const satisfies readonly (keyof SetRowProps)[];
type SetRowProps = Parameters<typeof SetRowBody>[0];

/**
 * A set's row, redrawn only when what it shows changes. Every change to the workout reads its sets
 * afresh and redraws the screen, so without this logging one set redrew every row of every
 * exercise. Its handlers reach the screen's latest ones through a ref, so a row that skipped a
 * redraw still acts on the workout as it is now.
 */
function SetRow(props: SetRowProps) {
  const latest = useRef(props);
  latest.current = props;
  const handlers = useMemo(
    () =>
      Object.fromEntries(
        SET_ROW_HANDLERS.map((key) => [
          key,
          (...args: unknown[]) => (latest.current[key] as (...args: unknown[]) => void)(...args),
        ]),
      ) as Pick<SetRowProps, (typeof SET_ROW_HANDLERS)[number]>,
    [],
  );
  return <QuietSetRow {...props} {...handlers} />;
}

const quiet = new Set<string>(SET_ROW_HANDLERS);
/** Whether a row would draw the same: its handlers aside, its props hold the same data. */
function sameSetRow(before: SetRowProps, after: SetRowProps): boolean {
  for (const key of Object.keys(after) as (keyof SetRowProps)[]) {
    if (quiet.has(key)) continue;
    if (!sameData(before[key], after[key])) return false;
  }
  return Object.keys(before).length === Object.keys(after).length;
}

const QuietSetRow = memo(SetRowBody, sameSetRow);

function SetRowBody({
  rowRef,
  controlRef,
  set,
  records,
  label,
  number,
  isCurrent,
  metrics,
  unit,
  distanceUnit,
  plan,
  effortScale,
  labelLegacyEffort,
  showTargets,
  ready,
  running,
  editing,
  problem,
  views,
  previous,
  previousSet,
  showRir,
  canStoreRir,
  rirOpen,
  rirTyped,
  rirPicks,
  editorOpen,
  swiped,
  canSwipe,
  onSwipe,
  onRemove,
  onPick,
  onCell,
  onRirCell,
  onLog,
  onUnlog,
  onEdit,
  onTimer,
}: {
  rowRef: (node: ComponentRef<typeof View> | null) => void;
  /** The set's own control, its number. */
  controlRef: (node: ComponentRef<typeof View> | null) => void;
  set: LiveSet;
  /** The personal records this set holds so far. */
  records: readonly WorkoutRecord[] | undefined;
  label: string;
  number: number;
  isCurrent: boolean;
  metrics: readonly SetMetric[];
  unit: Unit;
  distanceUnit: SetDistanceUnit;
  plan: WorkoutPlan | null;
  effortScale: EffortScale;
  labelLegacyEffort: boolean;
  showTargets: boolean;
  ready: boolean;
  /** When the set's stopwatch started, while it runs. */
  running: number | undefined;
  editing: Editing | null;
  problem: string | null;
  views: FieldView[];
  previous: string;
  previousSet: PreviousSet | undefined;
  showRir: boolean;
  canStoreRir: boolean;
  /** Whether the reps in reserve strip is open under this row. */
  rirOpen: boolean;
  /** Reps in reserve being typed on the pad for this set. */
  rirTyped: RirTyping | null;
  rirPicks: ReactNode;
  /** Whether the dock is editing this set. */
  editorOpen: boolean;
  swiped: boolean;
  canSwipe: boolean;
  onSwipe: (open: boolean) => void;
  onRemove: () => void;
  onPick: () => void;
  onCell: (metric: SetMetric) => void;
  onRirCell: () => void;
  onLog: () => void;
  onUnlog: (settled: () => void) => boolean;
  onEdit: () => void;
  onTimer: () => void;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  const isDone = set.content.completedAt !== null;
  const held = isDone && !!records?.length;
  // The values that set a record are in brass.
  const recordIn = new Set(held ? records.map((record) => recordColumn(record.metric)) : []);
  // Paint the check on contact. Only a completed tap can log a set or start its rest.
  const [checking, setChecking] = useState(false);
  // Clear the check at once on undo; the screen writes it a frame later.
  const [unchecking, setUnchecking] = useState(false);
  // Read by taps of one burst, which all see the same render.
  const undoing = useRef(false);
  const showCheck = (isDone && !unchecking) || checking;
  // On the web the tap arrives as a click after the finger lifts. Keep the check painted until
  // then, so it doesn't vanish before the set is logged. A tap that never completes clears it.
  const releasing = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopReleasing = () => {
    if (releasing.current !== null) clearTimeout(releasing.current);
    releasing.current = null;
  };
  useEffect(
    () => () => {
      if (releasing.current !== null) clearTimeout(releasing.current);
    },
    [],
  );
  const timing = running !== undefined;
  const target = showTargets ? hintTarget(plan, set.content, previousSet) : undefined;
  const highlighted = isCurrent || editing !== null || editorOpen || rirOpen;
  const reserve = effortValue(set.content, effortScale);
  const effortTarget = effortCaption(target, plan?.effortScale);
  const effortName = effortScale === "rir" ? "reps in reserve" : "RPE";
  // While it is typed on the pad, the cell shows what is typed; it is recorded on Done.
  const rirShown = rirTyped ? rirTyped.text || null : reserve == null ? null : String(reserve);
  const displayedEffort =
    labelLegacyEffort && rirShown !== null ? `${effortLabel(effortScale)} ${rirShown}` : rirShown;
  const otherLegacyEffort =
    labelLegacyEffort && effortScale === "rir" && set.content.rpe != null
      ? `RPE ${set.content.rpe}`
      : null;
  const effortDetails = `${displayedEffort ?? "Empty"}${otherLegacyEffort === null ? "" : `, ${otherLegacyEffort}`}${effortTarget === null ? "" : `. Target ${effortTarget}`}`;
  const effortStyle =
    displayedEffort === null
      ? styles.rirEmpty
      : labelLegacyEffort
        ? styles.legacyEffortValue
        : [styles.value, styles.rirValue];
  // Every part of the row offers Remove set to a screen reader, wherever its focus is.
  const removable = {
    accessibilityActions: REMOVE_ACTIONS,
    onAccessibilityAction: ({ nativeEvent }: { nativeEvent: { actionName: string } }) => {
      if (nativeEvent.actionName === "remove") onRemove();
    },
  };
  return (
    <>
      <Enter>
        <SwipeRow open={swiped} enabled={canSwipe} onOpen={onSwipe} onRemove={onRemove}>
          <Pressable
            ref={rowRef}
            accessible={false}
            onPress={onPick}
            style={[
              styles.row,
              highlighted && styles.rowCurrent,
              (editorOpen || rirOpen) && styles.rowEditing,
              rirOpen && styles.rowOpen,
            ]}
          >
            {highlighted && !editorOpen && !rirOpen && <View style={styles.rowMark} />}
            <View style={[styles.setCol, styles.center]}>
              <Tap
                ref={controlRef}
                accessibilityRole="button"
                accessibilityLabel={`Edit set ${label}`}
                accessibilityHint="Its type, or remove it"
                accessibilityState={{ expanded: editorOpen }}
                hitSlop={9}
                onPress={onEdit}
                {...removable}
              >
                <SetChip type={set.content.type} number={number} highlighted={highlighted} />
              </Tap>
              {held && (
                <View
                  accessible
                  accessibilityLabel={`Set ${label}: personal record`}
                  // Beside the chip, without narrowing its tap area or taking the touch.
                  pointerEvents="none"
                  style={styles.recordMark}
                >
                  <RecordMark small />
                </View>
              )}
            </View>
            <Text style={[styles.prev, styles.prevCol]} numberOfLines={1}>
              {previous}
            </Text>
            {metrics.map((metric, i) => {
              const view = views[i];
              if (!view) return null;
              const on = editing?.metric === metric;
              const caption = targetCaption(target, metric, unit, distanceUnit);
              return (
                <Tap
                  key={metric}
                  accessibilityRole="button"
                  accessibilityLabel={`${HEADINGS[metric](unit, distanceUnit).toLowerCase()} for set ${label}`}
                  accessibilityHint={
                    [view.firm ? null : "Suggested", caption && `Target ${caption}`]
                      .filter(Boolean)
                      .join(". ") || undefined
                  }
                  accessibilityState={{ selected: on }}
                  onPress={() => onCell(metric)}
                  scaleTo={0.97}
                  style={[styles.cell, valueWidth(metrics, metric, showRir), on && styles.cellOn]}
                  {...removable}
                >
                  <View style={styles.cellValue}>
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.value,
                        view.firm && !view.missing && styles.valueFirm,
                        isDone && styles.valueFirm,
                        recordIn.has(metric) && !on && styles.valueRecord,
                        view.missing && styles.missing,
                        on && editing.fresh && !view.firm && styles.valueHint,
                      ]}
                    >
                      {view.text}
                    </Text>
                    {on && !editing.fresh && <View style={styles.caret} />}
                  </View>
                  {caption && (
                    <Text numberOfLines={1} style={styles.cellTarget}>
                      {caption}
                    </Text>
                  )}
                  {!on && !isDone && (
                    <View style={[styles.cellRule, caption && styles.cellRuleWithTarget]} />
                  )}
                </Tap>
              );
            })}
            {showRir &&
              (canStoreRir ? (
                <Tap
                  accessibilityRole="button"
                  accessibilityLabel={`${effortName} for set ${label}`}
                  accessibilityHint={effortDetails}
                  accessibilityState={{ expanded: rirOpen }}
                  onPress={onRirCell}
                  scaleTo={0.97}
                  style={[styles.cell, styles.rirCol, (rirOpen || rirTyped) && styles.cellOn]}
                  {...removable}
                >
                  <View style={styles.cellValue}>
                    <Text numberOfLines={1} style={effortStyle}>
                      {displayedEffort ?? "–"}
                    </Text>
                    {rirTyped && !rirTyped.fresh && <View style={styles.caret} />}
                  </View>
                  {otherLegacyEffort && (
                    <Text style={styles.legacyEffortValue}>{otherLegacyEffort}</Text>
                  )}
                  {effortTarget !== null && <Text style={styles.cellTarget}>{effortTarget}</Text>}
                </Tap>
              ) : (
                <View
                  accessible
                  accessibilityLabel={`${effortName} for set ${label}, ${effortDetails}`}
                  style={[styles.cell, styles.rirCol]}
                >
                  <Text numberOfLines={1} style={effortStyle}>
                    {displayedEffort ?? "–"}
                  </Text>
                  {otherLegacyEffort && (
                    <Text style={styles.legacyEffortValue}>{otherLegacyEffort}</Text>
                  )}
                  {effortTarget !== null && <Text style={styles.cellTarget}>{effortTarget}</Text>}
                </View>
              ))}
            <View style={[styles.doneCol, styles.center]}>
              <Tap
                accessibilityRole="checkbox"
                accessibilityLabel={isDone ? `Undo logged set ${label}` : `Log set ${label}`}
                accessibilityState={{ checked: isDone, disabled: !isDone && (!ready || timing) }}
                disabled={!isDone && (!ready || timing)}
                onPressIn={() => {
                  stopReleasing();
                  setChecking(!isDone && !swiped);
                }}
                onPressOut={() => {
                  stopReleasing();
                  if (Platform.OS !== "web") setChecking(false);
                  else
                    releasing.current = setTimeout(() => {
                      releasing.current = null;
                      setChecking(false);
                    }, CLICK_AFTER_RELEASE_MS);
                }}
                onPress={() => {
                  stopReleasing();
                  setChecking(false);
                  if (!isDone) return onLog();
                  // A second tap before the undo is written does nothing more. Refused when
                  // written, the check comes back.
                  if (undoing.current) return;
                  const settled = () => {
                    undoing.current = false;
                    setUnchecking(false);
                  };
                  if (!onUnlog(settled)) return;
                  undoing.current = true;
                  setUnchecking(true);
                }}
                style={styles.checkHit}
                {...removable}
              >
                <View
                  style={[
                    styles.checkBox,
                    isCurrent && styles.checkCurrent,
                    showCheck && styles.checked,
                  ]}
                >
                  {showCheck && <CheckIcon color={c.bg} size={18} strokeWidth={2.6} />}
                </View>
              </Tap>
            </View>
          </Pressable>
        </SwipeRow>
      </Enter>
      {rirOpen && rirPicks && <View style={styles.rirStrip}>{rirPicks}</View>}
      {!isDone && metrics.includes("duration") && (
        <SetStopwatch startedAt={running} onPress={onTimer} />
      )}
      {!isDone && problem && (
        <Text accessibilityRole="alert" style={styles.fieldError}>
          {problem}
        </Text>
      )}
    </>
  );
}

function SetStopwatch({ startedAt, onPress }: { startedAt?: number; onPress: () => void }) {
  const styles = useStyles(sheet);
  const running = startedAt !== undefined;
  const now = useTicker(running);
  return (
    <View style={[styles.stopwatch, running && styles.stopwatchRunning]}>
      <Text style={styles.stopwatchLabel}>
        {running ? clock((now - startedAt) / 1000) : "Set timer"}
      </Text>
      <Tap accessibilityRole="button" onPress={onPress} style={styles.stopwatchButton}>
        <Text style={styles.stopwatchAction}>{running ? "Stop timer" : "Start timer"}</Text>
      </Tap>
    </View>
  );
}

/** The rest after an exercise's sets, or a superset's rounds, which opens to change it. */
function RestChip({
  seconds,
  after,
  onPress,
}: {
  seconds: number;
  after: string;
  onPress: () => void;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  return (
    <Tap
      accessibilityRole="button"
      accessibilityLabel={`Rest ${seconds > 0 ? clock(seconds) : "off"} ${after}. Change it`}
      onPress={onPress}
      style={styles.restHit}
    >
      <View style={styles.chip}>
        <TimerIcon color={c.fg2} size={13} />
        <Text style={styles.chipText}>{seconds > 0 ? clock(seconds) : "Off"}</Text>
      </View>
    </Tap>
  );
}

/** The top of a superset's card: the round it is in, and the rest its exercises share. */
function SupersetHeader({
  label,
  round,
  rest,
  onRest,
}: {
  label: string;
  round: ReturnType<typeof supersetRound>;
  rest: number;
  onRest: () => void;
}) {
  const styles = useStyles(sheet);
  const at = round === "done" ? "done" : round && `round ${round.round} of ${round.of}`;
  return (
    <View style={styles.supersetHead}>
      <Text
        style={styles.supersetLine}
        numberOfLines={1}
        role="group"
        accessibilityLabel={[label, at].filter(Boolean).join(", ")}
      >
        Superset
        {at && (
          <>
            {" · "}
            <Text style={styles.supersetRound}>{at}</Text>
          </>
        )}
      </Text>
      <RestChip seconds={rest} after={`after each round of ${label}`} onPress={onRest} />
    </View>
  );
}

/** Where a problem shows: on an exercise's card, by its head or by its foot (Add set). */
type ProblemPlace = { entryId: string; foot?: boolean };

/** Where the sheet's grabber sits, and how tall it is. */
const GRAB_TOP = 8;
const GRAB_HEIGHT = 5;
/** The space between the list's cards. */
const CARD_GAP = 12;

const sheet = themedStyles((c) => ({
  // Behind the sheet: the screen it rose over, dimmed.
  ground: { flex: 1, backgroundColor: c.scrim },
  screen: {
    flex: 1,
    backgroundColor: c.bg,
    borderTopLeftRadius: radius.hero,
    borderTopRightRadius: radius.hero,
    paddingTop: sheetBorderWidth,
    paddingHorizontal: sheetBorderWidth,
    overflow: "hidden",
  },
  header: { backgroundColor: c.bg, paddingBottom: 10 },
  // Below the grabber, which stays in place as a page slides in over the rest.
  pageLayer: {
    position: "absolute",
    top: sheetBorderWidth + GRAB_TOP + GRAB_HEIGHT,
    left: sheetBorderWidth,
    right: sheetBorderWidth,
    bottom: 0,
    overflow: "hidden",
  },
  grab: {
    width: 40,
    height: GRAB_HEIGHT,
    borderRadius: 3,
    backgroundColor: c.line2,
    alignSelf: "center",
    marginTop: GRAB_TOP,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingTop: 6,
    paddingBottom: 10,
  },
  iconButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  titleButton: {
    flex: 1,
    minHeight: 44,
    minWidth: 0,
    alignItems: "center",
    justifyContent: "center",
  },
  headerTitle: { ...type.cardTitle, color: c.fg, textAlign: "center" },
  reviewLabel: { ...type.meta, color: c.alert, marginTop: 5 },
  subline: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 5 },
  liveDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: c.commit },
  sublineText: { ...type.meta, color: c.fg2, flexShrink: 1 },
  finish: {
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: radius.input,
    borderWidth: 1,
    borderColor: c.line2,
    backgroundColor: c.s1,
    alignItems: "center",
    justifyContent: "center",
  },
  finishLabel: { ...type.action, color: c.fg },
  segments: { flexDirection: "row", gap: 3, marginHorizontal: 16, alignItems: "center" },
  segmentHit: { flex: 1, height: 24, justifyContent: "center" },
  segment: { height: 5, borderRadius: 3, backgroundColor: c.s3, overflow: "hidden" },
  segmentCurrent: { height: 11, borderRadius: 4, borderWidth: 1.5, borderColor: c.fg2 },
  segmentFill: { height: "100%", backgroundColor: c.fg },
  scrollContent: { paddingBottom: space.xl },
  body: { paddingHorizontal: 12, paddingTop: 4, gap: CARD_GAP },
  topRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingTop: 8 },
  emptyGround: { flex: 1, backgroundColor: c.bg },
  empty: { flex: 1, padding: space.xl, gap: space.lg },
  emptyCard: {
    backgroundColor: c.s1,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: c.line,
    padding: space.lg,
    gap: space.xs,
  },
  emptyTitle: { ...type.rowTitle, color: c.fg },
  emptyText: { ...type.body, color: c.fg2 },
  fieldError: { ...font.bodySemi, fontSize: 14, color: c.alert, paddingHorizontal: 8 },
  problem: {
    ...font.bodySemi,
    fontSize: 14,
    color: c.alert,
    backgroundColor: c.s1,
    borderRadius: radius.input,
    padding: space.md,
  },
  cardProblem: { marginHorizontal: 8, marginTop: space.sm },
  card: {
    backgroundColor: c.s1,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: c.line,
    overflow: "hidden",
  },
  // A superset's exercises share one card: its header, then each with a hairline over it.
  joined: { marginTop: -CARD_GAP },
  supersetHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space.sm,
    paddingLeft: 14,
    paddingRight: 10,
    backgroundColor: c.s1,
    borderTopLeftRadius: radius.card,
    borderTopRightRadius: radius.card,
    borderWidth: 1,
    borderBottomWidth: 0,
    borderColor: c.line,
  },
  supersetLine: { ...type.label, color: c.fg3, flexShrink: 1 },
  supersetRound: { color: c.fg },
  cardUnder: { borderTopLeftRadius: 0, borderTopRightRadius: 0 },
  cardOver: { borderBottomLeftRadius: 0, borderBottomRightRadius: 0, borderBottomWidth: 0 },
  letter: { ...font.monoSemi, fontSize: 12, color: c.fg2, marginRight: 5 },
  hidden: { display: "none" },
  // A finished exercise, folded: a bone check, its name over its sets, and its volume.
  fold: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 64,
    paddingVertical: 12,
    paddingLeft: 12,
    paddingRight: 14,
  },
  foldMark: {
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: c.fg,
    alignItems: "center",
    justifyContent: "center",
  },
  foldTitle: { flex: 1, minWidth: 0, gap: 3 },
  foldName: { flexDirection: "row", alignItems: "baseline", gap: 3 },
  foldSets: { ...type.meta, color: c.fg2 },
  foldFigure: { alignItems: "flex-end" },
  foldAmount: { ...numeral(20), color: c.fg },
  foldUnit: { ...type.labelSmall, color: c.fg3, marginTop: 2 },
  // The name lines up with the top of the picture. Centred, the rest button's tall target under
  // it pushed the name above the picture.
  cardHead: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    paddingTop: 10,
    // The rest button's target already leaves room below its line.
    paddingBottom: 0,
    paddingLeft: 10,
    paddingRight: 10,
  },
  cardIndex: { ...font.mono, fontSize: 12, color: c.fg3 },
  cardTitle: { flex: 1, minWidth: 0, minHeight: 48 },
  cardLink: { position: "absolute", top: 0, right: 0, bottom: 0, left: 0 },
  // Pulled up by the line's leading, so the letters rather than the line box meet the picture's top.
  nameRow: { flexDirection: "row", alignItems: "center", gap: 3, marginTop: -3 },
  exercise: { ...type.cardTitle, color: c.fg, flexShrink: 1 },
  // Centred on the 48 pt picture.
  cardMore: { marginTop: 2 },
  // A row as tall as the rest button's target, pulled up so the line sits close to the name.
  cardMeta: { flexDirection: "row", alignItems: "center", gap: space.sm, marginTop: -4 },
  // Without the rest button, the line keeps the same room around it.
  cardMetaAlone: { minHeight: touch },
  exerciseLine: { ...type.label, color: c.fg3, flexShrink: 1 },
  restHit: { minHeight: touch, justifyContent: "center" },
  chip: {
    minHeight: 26,
    paddingHorizontal: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: c.line2,
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  chipText: { ...font.mono, fontSize: 11, color: c.fg2 },
  chipIcon: {
    width: 44,
    minHeight: 44,
    borderRadius: radius.chip,
    borderWidth: 1,
    borderColor: c.line2,
    alignItems: "center",
    justifyContent: "center",
  },
  sets: { paddingHorizontal: 8 },
  headRow: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 28 },
  headCell: { ...type.labelSmall, color: c.fg3 },
  center: { textAlign: "center", alignItems: "center" },
  unitButton: { minHeight: 44, alignItems: "center", justifyContent: "center" },
  setCol: { width: 44, paddingLeft: 6 },
  prevCol: { flex: 1, minWidth: 0 },
  doneCol: { width: 46 },
  // Every row has the same size, current or not, so the list doesn't jump when the dock moves on.
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    minHeight: 52,
    borderRadius: 14,
  },
  rowCurrent: { backgroundColor: c.s2 },
  // Being edited in the dock, or with reps in reserve open under it: lifted, without the mark.
  rowEditing: { backgroundColor: c.s2 },
  rowOpen: { borderBottomLeftRadius: 0, borderBottomRightRadius: 0 },
  rirCol: { width: 44 },
  rirValue: { ...numeral(21, "300"), color: c.fg },
  legacyEffortValue: { ...font.mono, fontSize: 9, lineHeight: 12, color: c.fg },
  rirEmpty: { ...font.mono, fontSize: 15, color: c.fg3 },
  rirStrip: {
    backgroundColor: c.s2,
    borderBottomLeftRadius: 14,
    borderBottomRightRadius: 14,
    paddingHorizontal: 8,
    paddingTop: 4,
    paddingBottom: 10,
    marginBottom: 4,
  },
  rowMark: {
    position: "absolute",
    left: 0,
    top: 11,
    bottom: 11,
    width: 3,
    borderTopRightRadius: 3,
    borderBottomRightRadius: 3,
    backgroundColor: c.fg,
  },
  prev: { ...font.mono, fontSize: 12, color: c.fg3 },
  cell: {
    height: 44,
    borderRadius: 11,
    alignItems: "center",
    justifyContent: "center",
  },
  cellValue: { flexDirection: "row", alignItems: "center", maxWidth: "100%" },
  cellTarget: { ...font.mono, fontSize: 10, lineHeight: 12, color: c.fg2 },
  cellOn: { backgroundColor: c.bg, borderWidth: 1.5, borderColor: c.fg },
  cellRule: {
    position: "absolute",
    left: 13,
    right: 13,
    bottom: 5,
    borderBottomWidth: 1,
    borderStyle: "dashed",
    borderColor: c.line2,
  },
  cellRuleWithTarget: { bottom: 16 },
  value: { ...numeral(24, "300"), color: c.fg3 },
  valueFirm: { color: c.fg },
  valueRecord: { color: c.record },
  // A badge on the chip's corner, clear of the previous values beside it.
  recordMark: { position: "absolute", left: 35, top: 9 },
  valueHint: { color: c.fg2 },
  missing: { ...font.bodySemi, fontSize: 12, color: c.alert, textDecorationLine: "underline" },
  caret: { width: 2, height: 24, marginLeft: 2, backgroundColor: c.fg },
  checkHit: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  checkBox: {
    width: 36,
    height: 36,
    borderRadius: 11,
    borderWidth: 1.5,
    borderColor: c.line2,
    alignItems: "center",
    justifyContent: "center",
  },
  checkCurrent: { borderColor: c.fg },
  checked: { borderColor: c.fg, backgroundColor: c.fg },
  target: { ...type.meta, color: c.fg2, textAlign: "center", marginVertical: space.xs },
  rangeResult: {
    ...type.meta,
    color: c.fg2,
    marginHorizontal: 10,
    marginBottom: space.xs,
    paddingHorizontal: space.sm,
    paddingVertical: space.xs,
    backgroundColor: c.s2,
    borderRadius: radius.chip,
  },
  cardFoot: { flexDirection: "row" },
  addSet: {
    flex: 1,
    marginTop: 4,
    minHeight: 46,
    borderTopWidth: 1,
    borderTopColor: c.line,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
  },
  addSetLabel: { ...type.action, color: c.fg2 },
  foldButton: { borderLeftWidth: 1, borderLeftColor: c.line },
  // In a superset's card, where the hairlines part its exercises, the foot reads as the table's
  // next row: the plus under the set numbers, the arrow under the checks.
  footJoined: { paddingHorizontal: 8, marginBottom: 6 },
  footAction: { minHeight: 44, flexDirection: "row", alignItems: "center" },
  footLabel: { ...font.bodyMedium, fontSize: 13, color: c.fg2 },
  addSetJoined: { flex: 1, gap: 4 },
  // The size of a set's number chip.
  addSetChip: {
    width: 32,
    height: 28,
    borderRadius: 8,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: c.line2,
    alignItems: "center",
    justifyContent: "center",
  },
  foldJoined: { paddingLeft: 14 },
  // Its column is wider than the arrow, so the word moves in beside it.
  foldArrow: { marginLeft: -6 },
  secondary: {
    minHeight: 52,
    borderRadius: radius.button,
    borderWidth: 1,
    borderColor: c.line2,
    backgroundColor: c.s1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: space.sm,
  },
  secondaryLabel: { ...type.action, color: c.fg },
  primary: {
    minHeight: 52,
    borderRadius: radius.card,
    backgroundColor: c.commit,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryLabel: { ...type.commit, color: c.commitInk },
  stopwatch: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginVertical: space.xs,
    paddingLeft: space.md,
    backgroundColor: c.bg,
    borderRadius: radius.input,
  },
  stopwatchRunning: { backgroundColor: c.s3 },
  stopwatchLabel: { ...numeral(17, "400"), color: c.fg },
  stopwatchButton: { minHeight: 44, justifyContent: "center", paddingHorizontal: space.lg },
  stopwatchAction: { ...type.action, color: c.fg },
  dock: {
    paddingTop: 10,
    paddingHorizontal: gutter.group,
    backgroundColor: c.bg,
    borderTopWidth: 1,
    borderTopColor: c.line,
  },
  clipDock: { overflow: "hidden" },
  listArea: { flex: 1 },
  // A line along the list's foot (the dock's top) that pop-ups float up from.
  popLayer: { position: "absolute", left: 0, right: 0, bottom: 0 },
  dockTimer: { zIndex: 1 },
  restAboveEditor: { marginBottom: space.sm },
  // The question about reps in reserve without a rest timer, with a hairline under it.
  ask: {
    paddingBottom: 12,
    marginBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: c.line,
  },
  dockProblem: {
    ...font.bodySemi,
    fontSize: 13,
    color: c.alert,
    paddingHorizontal: 4,
    paddingTop: 8,
  },
  dockDone: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 10,
    paddingHorizontal: 6,
    paddingBottom: 10,
  },
  dockDoneCount: { ...numeral(38), color: c.fg },
  dockDoneText: { ...type.value, color: c.fg2, paddingBottom: 4 },
  dockAdd: {
    minHeight: 56,
    borderRadius: 18,
    backgroundColor: c.fg,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 20,
  },
  dockAddLabel: { ...type.commit, color: c.bg },
  dockAddDetail: { ...type.meta, color: c.bg, opacity: 0.7 },
}));
