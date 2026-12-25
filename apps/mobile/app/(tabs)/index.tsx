import { router } from "expo-router";
import {
  type ComponentRef,
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { Platform, type ScrollView, Text, useWindowDimensions, View } from "react-native";
import { useReducedMotion } from "react-native-reanimated";
import { useAppData } from "../../src/data/app-data.tsx";
import {
  deleteFolder,
  finishFolderCreation,
  finishFolderRename,
} from "../../src/data/folder-actions.ts";
import { moveRoutine, moveRoutineToFolder } from "../../src/data/organize-routine.ts";
import { useLive, useTrain } from "../../src/data/queries.ts";
import { restTimer } from "../../src/data/rest-timer.ts";
import { beginWorkout } from "../../src/data/workout-actions.ts";
import {
  replaceReviewedActiveWorkout,
  workoutDeletionSnapshot,
} from "../../src/data/workout-review.ts";
import { setProgress } from "../../src/model/live.ts";
import { dropPlace } from "../../src/model/plan-order.ts";
import { type DropZone, dropZone } from "../../src/model/routine-drop.ts";
import { lastDoneLabel, type RoutineCard, type RoutineGroup } from "../../src/model/train.ts";
import { font, radius, space, touch, type } from "../../src/theme.ts";
import { ActionSheet } from "../../src/ui/action-sheet.tsx";
import { afterFeedback } from "../../src/ui/after-feedback.ts";
import { Button } from "../../src/ui/buttons.tsx";
import { DragBlock } from "../../src/ui/drag-block.tsx";
import { type EdgeScroll, type ScrollPlace, useEdgeScroll } from "../../src/ui/edge-scroll.ts";
import { EmptyState } from "../../src/ui/empty-state.tsx";
import { Enter } from "../../src/ui/enter.tsx";
import { announce } from "../../src/ui/focus.ts";
import { haptic } from "../../src/ui/haptics.ts";
import {
  ChevronIcon,
  EditIcon,
  FolderIcon,
  GearIcon,
  PlusIcon,
  TrayIcon,
} from "../../src/ui/icons.tsx";
import { BarAction, MainAction } from "../../src/ui/main-action.tsx";
import { ModeTile } from "../../src/ui/mode-tile.tsx";
import { NewFolderDialog } from "../../src/ui/new-folder-dialog.tsx";
import { showToast } from "../../src/ui/notice.tsx";
import { BarButton, MainActionHeight, TabScreen } from "../../src/ui/screen.tsx";
import { StartActions } from "../../src/ui/start-actions.tsx";
import { Tap } from "../../src/ui/tap.tsx";
import { themedStyles, useColors, useStyles } from "../../src/ui/themed.ts";
import { TrainSyncReview } from "../../src/ui/train-sync-review.tsx";
import { useNow } from "../../src/ui/use-now.ts";
import { WeekBarFoldContext } from "../../src/ui/week-bar-fold.ts";

export default function TrainScreen() {
  const now = useNow();
  const reduced = useReducedMotion();
  const styles = useStyles(sheet);
  const c = useColors();
  const { groups, upNext, active, reviews } = useTrain(now);
  const { change, store } = useAppData();
  // The routine tapped while another workout runs, and that workout as it was then: discarding it
  // is refused if it changed while the sheet was open.
  const [switching, setSwitching] = useState<{
    routineId: string;
    workoutId: string;
    reviewed: ReturnType<typeof workoutDeletionSnapshot>;
  } | null>(null);
  const [discarding, setDiscarding] = useState(false);
  // Set at once, so a second press before the next render can't discard again.
  const discardingNow = useRef(false);
  // The routine the running workout came from: null for an empty workout, undefined when none runs.
  const runningRoutine = active
    ? ((active.content as { routineId?: string | null } | null)?.routineId ?? null)
    : undefined;
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [renaming, setRenaming] = useState<RoutineGroup["folder"]>(null);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const routinesY = useRef(0);
  // A header scrolled to the top lands under the folded week bar, so it stops that much short.
  const { covered } = useContext(WeekBarFoldContext);
  const reveal = useRef<string | null>(null);
  // A routine dragged near the week bar, or near the tabs and main action, scrolls the page.
  const place = useRef<ScrollPlace>({ y: 0, viewport: 0, content: 0 });
  const { height: screenHeight } = useWindowDimensions();
  const edge = useEdgeScroll(scroll, place, {
    top: covered,
    bottom: screenHeight - useContext(MainActionHeight),
  });
  // A device runs one workout at a time. Tapping the running routine opens it again; tapping
  // another asks what to do with the running one first.
  // Stable callbacks, so rows that didn't change skip rendering again.
  const start = useCallback(
    (routineId?: string) => {
      if (active && routineId !== undefined && routineId !== runningRoutine) {
        haptic.select();
        setSwitching({
          routineId,
          workoutId: active.id,
          reviewed: workoutDeletionSnapshot(store, active.id),
        });
        return;
      }
      if (!active) change((store) => beginWorkout(store, routineId), "active-workout");
      haptic.tap();
      router.push("/workout/active");
    },
    [active, runningRoutine, change, store],
  );
  // Asked only while the workout it was opened for still runs.
  const pending = switching && switching.workoutId === active?.id ? switching : null;
  const switchTitle =
    pending &&
    groups.flatMap((group) => group.routines).find((routine) => routine.id === pending.routineId)
      ?.title;
  const closeSwitch = () => {
    if (discardingNow.current) return;
    setSwitching(null);
  };
  const discardAndStart = () => {
    if (!pending || discardingNow.current) return;
    const { workoutId, routineId, reviewed } = pending;
    discardingNow.current = true;
    setDiscarding(true);
    afterFeedback(() => {
      try {
        change(
          (store) => replaceReviewedActiveWorkout(store, workoutId, reviewed, routineId),
          "active-workout",
        );
      } catch (error) {
        haptic.warning();
        showToast((error as Error).message);
        return;
      } finally {
        discardingNow.current = false;
        setDiscarding(false);
        setSwitching(null);
      }
      restTimer.skip(store, workoutId);
      haptic.tap();
      afterSheet(() => router.push("/workout/active"));
    });
  };
  // The first folder starts open, as the place most routines live; the rest start closed.
  const [open, setOpen] = useState<Set<string>>(
    () => new Set(groups[0] ? [groupKey(groups[0])] : []),
  );
  const toggle = useCallback(
    (key: string) => {
      haptic.select();
      reveal.current = open.has(key) ? null : key;
      setOpen((current) => {
        const next = new Set(current);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
    },
    [open],
  );
  // Editing is for arranging: a tap on a routine opens its editor instead of starting it, its
  // grip drags it within its folder or onto another one, and folders can be renamed. Starting
  // steps aside meanwhile.
  const [editingMode, setEditing] = useState(false);
  const editing = editingMode && groups.length > 0;
  // With nothing left to edit, editing ends, rather than waiting to come back with the next routine.
  useEffect(() => {
    if (groups.length === 0) setEditing(false);
  }, [groups.length]);
  // While a grip is held the page stays still under the finger.
  const [gripHeld, setGripHeld] = useState(false);
  const toggleEditing = useCallback(() => {
    haptic.select();
    setEditing((current) => !current);
  }, []);
  // Holding a routine is the shortcut in, for someone who reaches for a routine to move it.
  const startEditing = useCallback(() => {
    haptic.select();
    setEditing(true);
    announce("Editing routines");
  }, []);
  const move = useCallback(
    (routine: RoutineCard, seen: readonly string[], to: number) => {
      try {
        change((store) => moveRoutine(store, routine.id, seen, to));
      } catch (error) {
        haptic.warning();
        showToast((error as Error).message);
        return;
      }
      haptic.select();
      announce(`${routine.title} moved to position ${to + 1} of ${seen.length}`);
    },
    [change],
  );
  const groupRuns = runs(groups, (g) => open.has(groupKey(g)));
  // Where each group sits in the section, kept as it lays out, for where a routine dragged out of
  // its folder lands.
  const [layout] = useState(newLayout);
  // The latest groups, for the drag callbacks, which stay the same so unchanged groups don't render.
  const latest = useRef({ groups, groupRuns });
  latest.current = { groups, groupRuns };
  // A drag under way: the group it came from, and the group and place it would land in while it
  // is over another one.
  const [drop, setDrop] = useState<Drop | null>(null);
  const dropNow = useRef<Drop | null>(null);
  // The section and the views of its groups, to measure where they are as a drag starts.
  const section = useRef<ComponentRef<typeof View>>(null);
  const [nodes] = useState(() => ({
    groups: new Map<string, ComponentRef<typeof View>>(),
    rows: new Map<string, ComponentRef<typeof View>>(),
  }));
  // Each closed folder's row, measured against the section as a drag starts: its card has no
  // place of its own to measure, as an entrance that leaves wraps it.
  const closedNode = useCallback(
    (key: string, node: ComponentRef<typeof View> | null) => {
      if (node) nodes.rows.set(key, node);
      else nodes.rows.delete(key);
    },
    [nodes],
  );
  // Where the routine being dragged was last, to place it again once the groups are measured.
  const lastHover = useRef<{ key: string; id: string; dy: number } | null>(null);
  const rehover = useRef(() => {});
  /**
   * Measures where the groups sit as a drag starts. Something laid out above them moves them
   * without a layout event in browsers, which report only a change of size. The measures arrive
   * later, so the routine being dragged is placed again as each one does.
   */
  const remeasure = useCallback(() => {
    const within = section.current;
    if (!within) return;
    const ignore = () => {};
    for (const [key, node] of nodes.groups)
      node.measureLayout?.(
        within,
        (_x, y, _w, height) => {
          layout.groups.set(key, { y, height });
          rehover.current();
        },
        ignore,
      );
    for (const [key, node] of nodes.rows)
      node.measureLayout?.(
        within,
        (_x, y, _w, height) => {
          layout.rows.set(key, { y, height });
          rehover.current();
        },
        ignore,
      );
  }, [layout, nodes]);
  /** The groups on show, as places to drop a routine, from where they last laid out. */
  const zones = useCallback((): DropZone[] => {
    const result: DropZone[] = [];
    for (const run of latest.current.groupRuns) {
      for (const group of run.groups) {
        const key = groupKey(group);
        const count = group.routines.length;
        if (run.open) {
          const frame = layout.groups.get(key);
          const card = layout.cards.get(key);
          if (!frame || !card) continue;
          let top = frame.y + card.y;
          const rows = group.routines.map((routine) => {
            const height = card.heights.get(routine.id) ?? 0;
            const row = { top, height };
            top += height;
            return row;
          });
          result.push({ key, top: frame.y, bottom: frame.y + frame.height, count, rows });
        } else {
          const row = layout.rows.get(key);
          if (!row) continue;
          result.push({ key, top: row.y, bottom: row.y + row.height, count });
        }
      }
    }
    return result;
  }, [layout]);
  /**
   * The other group that routine `id` of group `key`, dragged `dy`, is over: its place there, and
   * that group's routines as shown, which the drop is checked against.
   */
  const overOther = useCallback(
    (key: string, id: string, dy: number) => {
      const frame = layout.groups.get(key);
      const card = layout.cards.get(key);
      const own = latest.current.groups.find((g) => groupKey(g) === key);
      if (!frame || !card || !own) return null;
      let top = frame.y + card.y;
      for (const routine of own.routines) {
        if (routine.id === id) break;
        top += card.heights.get(routine.id) ?? 0;
      }
      const middle = top + dy + (card.heights.get(id) ?? 0) / 2;
      const target = dropZone(zones(), middle, space.md);
      const there = target && latest.current.groups.find((g) => groupKey(g) === target.key);
      if (!target || !there || target.key === key) return null;
      return { ...target, seen: there.routines.map((r) => r.id) };
    },
    [layout, zones],
  );
  const hover = useCallback(
    (key: string, id: string, dy: number | null) => {
      const current = dropNow.current;
      // Letting go clears only a drag from this group.
      if (dy === null && current?.from !== key) return;
      lastHover.current = dy === null ? null : { key, id, dy };
      // "Not in a folder", shown only while dragging, is measured afresh each time.
      if (dy === null) layout.rows.delete(UNFILED_KEY);
      const target = dy === null ? null : overOther(key, id, dy);
      const next: Drop | null =
        dy === null
          ? null
          : {
              from: key,
              to: target?.key ?? null,
              place: target?.place ?? 0,
              seen: target?.seen ?? [],
            };
      if (
        current?.from === next?.from &&
        current?.to === next?.to &&
        current?.place === next?.place &&
        current?.seen.join() === next?.seen.join()
      )
        return;
      // A tick as it reaches another folder.
      if (next?.to && next.to !== current?.to) haptic.select();
      dropNow.current = next;
      setDrop(next);
    },
    [overOther, layout],
  );
  rehover.current = () => {
    const last = lastHover.current;
    if (last) hover(last.key, last.id, last.dy);
  };
  /**
   * Lets go of a routine dragged from group `key`: over another group, it moves to the place shown
   * there and this is true; anywhere else this is false, for its own folder to place it.
   */
  const dropElsewhere = useCallback(
    (key: string, routine: RoutineCard, seen: readonly string[]) => {
      const target = dropNow.current;
      if (target?.from !== key || target.to === null) return false;
      const to = target.to;
      // It asks for the folder and place shown, checked against that folder as shown: one that
      // changed or went since is refused, never filled somewhere else.
      const there = latest.current.groups.find((g) => groupKey(g) === to);
      const folderId = to === UNFILED_KEY ? null : to;
      try {
        change((store) =>
          moveRoutineToFolder(store, routine.id, seen, folderId, target.seen, target.place),
        );
      } catch (error) {
        haptic.warning();
        showToast((error as Error).message);
        return true;
      }
      haptic.select();
      // A folder taking it while closed opens, to show where it went.
      setOpen((current) => new Set(current).add(to));
      announce(
        there?.folder
          ? `${routine.title} moved to ${there.folder.content.title}`
          : `${routine.title} moved out of its folder`,
      );
      return true;
    },
    [change],
  );
  // A drag from a group no longer on show, or left as editing ended, lands nowhere.
  const shownDrop =
    drop &&
    editing &&
    groupRuns.some((run) => run.open && run.groups.some((g) => groupKey(g) === drop.from))
      ? drop
      : null;
  // With every routine in a folder, "Not in a folder" shows while one is dragged, to take it out.
  const unfiling = shownDrop !== null && groups.every((group) => group.folder);
  if (unfiling)
    latest.current = {
      groups: [...groups, UNFILED],
      groupRuns: [...groupRuns, { open: false, groups: [UNFILED] }],
    };
  const newFolder = useCallback(() => setCreatingFolder(true), []);
  const routineCount = groups.reduce((sum, group) => sum + group.routines.length, 0);
  const folderCount = groups.filter((group) => group.folder).length;

  return (
    <TabScreen scrollRef={scroll} place={place} scrollEnabled={!gripHeld}>
      {/* Settings sit beside the week over the tabs while Train is on show. */}
      <BarAction>
        <BarButton label="Settings" onPress={openSettings}>
          <GearIcon color={c.fg2} size={18} />
        </BarButton>
      </BarAction>
      {/* Starting sits in the main-action slot above the tabs, offering the routine next in
          rotation beside an empty workout. While a workout runs, the slot shows that workout
          instead, so Train offers nothing; nor does it while the routines are being edited. */}
      <MainAction>
        {active || editing ? null : <StartActions suggested={upNext} onStart={start} />}
      </MainAction>

      <View
        ref={section}
        style={styles.routines}
        onLayout={(event) => {
          routinesY.current = event.nativeEvent.layout.y;
        }}
      >
        <View style={styles.sectionRow}>
          <View style={styles.sectionTitle}>
            <Text accessibilityRole="header" style={styles.section}>
              Routines
            </Text>
            <Text style={styles.sectionAside}>
              {routineCount}
              {folderCount > 0
                ? ` · ${folderCount} ${folderCount === 1 ? "folder" : "folders"}`
                : ""}
            </Text>
          </View>
          {groups.length > 0 && (
            // A small pill, so it doesn't outweigh the heading it sits beside.
            <ModeTile
              compact
              on={editing}
              label="Edit"
              accessibilityLabel="Edit routines"
              doneAccessibilityLabel="Done editing routines"
              onToggle={toggleEditing}
            />
          )}
        </View>
        {editing && (
          <View style={styles.banner}>
            <Text style={styles.bannerText}>
              {routineCount > 0 ? (
                <>
                  <Text style={styles.bannerStrong}>
                    Drag ⠿ to reorder, or onto another folder.
                  </Text>{" "}
                  Tap a routine to edit it.
                </>
              ) : (
                "Rename or delete a folder with the pencil beside its name."
              )}
            </Text>
          </View>
        )}
        {/* Routines and folders the server didn't take as this device had them, to settle here. */}
        {reviews.map((record) => (
          <TrainSyncReview key={`${record.kind}/${record.id}`} record={record} />
        ))}
        {pending && switchTitle && (
          <SwitchSheet
            routine={switchTitle}
            busy={discarding}
            onResume={() => {
              if (discardingNow.current) return;
              closeSwitch();
              haptic.tap();
              afterSheet(() => router.push("/workout/active"));
            }}
            onFinish={() => {
              if (discardingNow.current) return;
              const next = pending.routineId;
              closeSwitch();
              afterSheet(() => router.push({ pathname: "/workout/finish", params: { next } }));
            }}
            onDiscard={discardAndStart}
            onClose={closeSwitch}
          />
        )}
        {renaming && (
          <NewFolderDialog
            initialName={renaming.content.title}
            routineCount={groups.find((g) => g.folder?.id === renaming.id)?.routines.length ?? 0}
            onFinish={(name) => {
              finishFolderRename(change, renaming, name);
              setRenaming(null);
            }}
            onDelete={() => {
              change((store) => deleteFolder(store, renaming));
              haptic.tap();
              // Its routines join the ones not in a folder: open that group to show them there.
              if (groups.some((g) => g.folder?.id === renaming.id && g.routines.length > 0))
                setOpen((current) => new Set(current).add(UNFILED_KEY));
              setRenaming(null);
            }}
          />
        )}
        {creatingFolder && (
          <NewFolderDialog
            onFinish={(name) => {
              finishFolderCreation(change, name);
              setCreatingFolder(false);
            }}
          />
        )}
        {/* Adding happens where the new thing will appear: "Add routine" ends each open folder,
            and "New folder" ends the list of closed folders, or the section when none is closed. */}
        {groupRuns.map((run, r) =>
          run.open ? (
            run.groups.map((group) => (
              <View
                key={groupKey(group)}
                ref={(node) => {
                  if (node) nodes.groups.set(groupKey(group), node);
                  else nodes.groups.delete(groupKey(group));
                }}
                // A routine lifted from this folder floats over the groups after it.
                style={shownDrop?.from === groupKey(group) && styles.lifting}
                onLayout={({ nativeEvent }) => {
                  const key = groupKey(group);
                  const { y, height } = nativeEvent.layout;
                  layout.groups.set(key, { y, height });
                  if (reveal.current !== key) return;
                  requestAnimationFrame(() => {
                    if (reveal.current !== key) return;
                    reveal.current = null;
                    scroll.current?.scrollTo({
                      y: Math.max(0, routinesY.current + y - covered - space.sm),
                      animated: !reduced,
                    });
                  });
                }}
              >
                <Enter leaves>
                  <OpenGroup
                    editing={editing}
                    onRename={setRenaming}
                    group={group}
                    onToggle={toggle}
                    onStart={start}
                    onStartEditing={startEditing}
                    onMove={move}
                    onGripHeld={setGripHeld}
                    onHover={hover}
                    onDragStart={remeasure}
                    edge={edge}
                    onDropElsewhere={dropElsewhere}
                    layout={layout}
                    dropAt={shownDrop?.to === groupKey(group) ? shownDrop.place : null}
                    away={shownDrop?.from === groupKey(group) && shownDrop.to !== null}
                    running={runningRoutine}
                  />
                </Enter>
              </View>
            ))
          ) : (
            // Closed folders next to each other share one card, one row each.
            <Enter key={runKey(run.groups)} leaves style={styles.card}>
              {run.groups.map((group, i) => (
                <ClosedGroup
                  key={groupKey(group)}
                  group={group}
                  first={i === 0}
                  onToggle={toggle}
                  onNode={closedNode}
                  dropping={shownDrop?.to === groupKey(group)}
                />
              ))}
              {r === groupRuns.length - 1 && <NewFolderRow onPress={newFolder} />}
            </Enter>
          ),
        )}
        {groups.length === 0 ? (
          // Nothing yet: adding a routine is the way in. A folder only helps once there are
          // routines to file, so it is offered quietly underneath.
          <EmptyState
            inset={false}
            title="No routines yet"
            text="Plan the exercises you repeat, then start them in one tap."
            action={
              <View style={styles.emptyActions}>
                <Button label="Add routine" onPress={() => newRoutine()} />
                <Button rank="text" label="Or start with a folder" onPress={newFolder} />
              </View>
            }
          />
        ) : (
          groupRuns.at(-1)?.open && (
            <Enter leaves style={styles.card}>
              <NewFolderRow first onPress={newFolder} />
            </Enter>
          )
        )}
        {/* Last, so nothing moves under the finger as it comes and goes. */}
        {unfiling && (
          <View style={styles.card} onLayout={remeasure}>
            <ClosedGroup
              group={UNFILED}
              first
              onToggle={toggle}
              onNode={closedNode}
              dropping={shownDrop.to === UNFILED_KEY}
            />
          </View>
        )}
      </View>
    </TabScreen>
  );
}

/**
 * Tapping a routine while another workout runs: carry on with the running one, finish it and then
 * start the routine, or discard it and start the routine now.
 */
function SwitchSheet({
  routine,
  busy,
  onResume,
  onFinish,
  onDiscard,
  onClose,
}: {
  routine: string;
  busy: boolean;
  onResume: () => void;
  onFinish: () => void;
  onDiscard: () => void;
  onClose: () => void;
}) {
  const live = useLive();
  if (!live) return null;
  const title = live.tree.workout.content.title || "Workout";
  const { done } = setProgress(live.tree);
  return (
    <ActionSheet
      message={`${title} is still running, with ${done} logged ${done === 1 ? "set" : "sets"}. Discarding it can’t be undone.`}
      choices={[
        { label: `Resume ${title}`, onPress: onResume },
        { label: `Finish, then start ${routine}`, onPress: onFinish },
      ]}
      action={`Discard and start ${routine}`}
      busy={busy}
      busyLabel="Discarding…"
      onConfirm={onDiscard}
      onClose={onClose}
    />
  );
}

/** iOS can't show another screen while a sheet is still closing. */
const afterSheet = (go: () => void) => {
  if (Platform.OS === "ios") setTimeout(go, 320);
  else go();
};

const openSettings = () => router.push("/settings");
/** Opens the new routine form, filed in `folderId` to start with when one is given. */
const newRoutine = (folderId?: string) =>
  router.push(
    folderId ? { pathname: "/routine/new", params: { folder: folderId } } : "/routine/new",
  );

/** The key of the routines not in a folder, among the folders' ids. */
const UNFILED_KEY = "unfiled";
const groupKey = (group: RoutineGroup) => group.folder?.id ?? UNFILED_KEY;
/** The routines not in a folder, while there are none. */
const UNFILED: RoutineGroup = { folder: null, routines: [] };
const runKey = (groups: RoutineGroup[]) => groups.map(groupKey).join("+");

interface Frame {
  y: number;
  height: number;
}
/** Where the groups sit in the routines section, each part as it last laid out. */
interface TrainLayout {
  /** Each open group's frame. */
  groups: Map<string, Frame>;
  /** Each open group's card top, within the group, and its rows' heights by routine. */
  cards: Map<string, { y: number; heights: Map<string, number> }>;
  /** Each closed group's row, as measured when a drag starts. */
  rows: Map<string, Frame>;
}
const newLayout = (): TrainLayout => ({
  groups: new Map(),
  cards: new Map(),
  rows: new Map(),
});
/**
 * A routine being dragged from group `from`, over group `to` at `place` when that is another,
 * whose routines were `seen` as shown then.
 */
interface Drop {
  from: string;
  to: string | null;
  place: number;
  seen: readonly string[];
}
const groupTitle = (group: RoutineGroup) => group.folder?.content.title ?? "Not in a folder";

/** Splits the groups into runs of open and closed ones, keeping their order. */
function runs(groups: RoutineGroup[], isOpen: (group: RoutineGroup) => boolean) {
  const result: { open: boolean; groups: RoutineGroup[] }[] = [];
  for (const group of groups) {
    const open = isOpen(group);
    const last = result.at(-1);
    if (last && last.open === open) last.groups.push(group);
    else result.push({ open, groups: [group] });
  }
  return result;
}

const OpenGroup = memo(function OpenGroup({
  group,
  editing,
  onToggle,
  onStart,
  onStartEditing,
  onMove,
  onGripHeld,
  onHover,
  onDragStart,
  onDropElsewhere,
  edge,
  layout,
  dropAt,
  away,
  running,
  onRename,
}: {
  onRename: (folder: NonNullable<RoutineGroup["folder"]>) => void;
  group: RoutineGroup;
  editing: boolean;
  onToggle: (key: string) => void;
  onStart: (routineId: string) => void;
  onStartEditing: () => void;
  /** Moves a routine to place `to` of the group, as `seen` showed it. */
  onMove: (routine: RoutineCard, seen: readonly string[], to: number) => void;
  onGripHeld: (held: boolean) => void;
  /** Where routine `id` of group `key` has been dragged, or null once it is let go. */
  onHover: (key: string, id: string, dy: number | null) => void;
  /** A grip is taken, before the routine moves. */
  onDragStart: () => void;
  /** Moves a routine let go over another group to the place shown there, and says whether it was. */
  onDropElsewhere: (key: string, routine: RoutineCard, seen: readonly string[]) => boolean;
  /** Scrolls the page while a routine is held near its top or bottom. */
  edge: EdgeScroll;
  layout: TrainLayout;
  /** The place a routine dragged from another group would land here, if it is over this one. */
  dropAt: number | null;
  /** Whether the routine dragged from here is over another group. */
  away: boolean;
  /** The running workout's routine: null for an empty workout, undefined when none runs. */
  running: string | null | undefined;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  const { folder } = group;
  const key = groupKey(group);
  // Each row's measured height by routine, for where a dragged one lands, here or in another
  // group. By routine, not place: a browser doesn't measure a row again when only its place moves.
  const heights = useRef(new Map<string, number>());
  const seen = group.routines.map((routine) => routine.id);
  // Rows that went (deleted, or moved to another folder) take no room any more.
  const rowHeights = seen.map((id) => heights.current.get(id) ?? 0);
  // The drag under way, with the folder as it was when the grip was taken: the drop is placed and
  // checked against that order, so one that changes mid-drag (a sync) is refused, not misplaced.
  const [drag, setDrag] = useState<{
    id: string;
    from: number;
    seen: readonly string[];
    dy: number;
  } | null>(null);
  const take = (id: string, from: number, dy: number) => {
    setDrag((current) => (current?.id === id ? { ...current, dy } : { id, from, seen, dy }));
    onHover(key, id, dy);
  };
  // A grip held as editing ends, or as the folder goes, lets go of the page and of any folder it
  // was over.
  useEffect(() => {
    if (!editing) {
      setDrag(null);
      onHover(key, "", null);
    }
    return () => {
      onGripHeld(false);
      onHover(key, "", null);
    };
  }, [editing, onGripHeld, onHover, key]);
  // So does one whose routine leaves the folder mid-drag: its grip is gone and never lets go.
  const gone = drag !== null && !seen.includes(drag.id);
  useEffect(() => {
    if (!gone) return;
    setDrag(null);
    onGripHeld(false);
    onHover(key, "", null);
  }, [gone, onGripHeld, onHover, key]);
  const place = drag ? dropPlace(rowHeights, drag.from, drag.dy) : null;
  // The dragged row follows the finger; the rows it passes step aside by its height, unless it is
  // over another group.
  const offset = (index: number) => {
    if (!drag || place === null) return 0;
    if (index === drag.from) return drag.dy;
    if (away) return 0;
    const moved = rowHeights[drag.from] ?? 0;
    if (drag.from < place && index > drag.from && index <= place) return -moved;
    if (place < drag.from && index >= place && index < drag.from) return moved;
    return 0;
  };
  // The lifted row floats without the line above it, and when the first row is carried down, the
  // row that takes its place at the top drops its line too, as in the routine editor.
  const lineHidden = (index: number) =>
    drag !== null &&
    (index === drag.from || (!away && drag.from === 0 && place !== 0 && index === 1));
  const endDrag = (dy?: number) => {
    const held = drag;
    onGripHeld(false);
    setDrag(null);
    const routine = held && group.routines.find((r) => r.id === held.id);
    // It lands where the screen showed it would, before that is cleared.
    const landed =
      !!held && !!routine && dy !== undefined && onDropElsewhere(key, routine, held.seen);
    onHover(key, "", null);
    if (!held || !routine || dy === undefined || landed) return;
    const to = dropPlace(rowHeights, held.from, dy);
    if (to !== held.from) onMove(routine, held.seen, to);
  };
  return (
    <View>
      <View style={[styles.headerRow, folder && editing && styles.headerWithAction]}>
        <Tap
          accessibilityRole="button"
          accessibilityState={{ expanded: true }}
          onPress={() => onToggle(groupKey(group))}
          style={[styles.groupHeader, styles.flex]}
        >
          <ChevronIcon direction="down" color={c.fg3} size={16} strokeWidth={2} />
          <Text style={[styles.label, styles.flexShrink]} numberOfLines={1}>
            {groupTitle(group)}
          </Text>
          <View style={styles.flex} />
          <Text style={styles.label}>{group.routines.length}</Text>
        </Tap>
        {folder && editing && (
          <IconAction
            label={`Edit ${folder.content.title} folder`}
            onPress={() => onRename(folder)}
          >
            <EditIcon color={c.fg2} size={15} />
          </IconAction>
        )}
      </View>
      {/* While editing, a lifted row's shadow may reach past the card. */}
      <View
        style={[styles.card, editing && styles.cardEditing, dropAt !== null && styles.cardDrop]}
        onLayout={({ nativeEvent }) => {
          layout.cards.set(key, { y: nativeEvent.layout.y, heights: heights.current });
        }}
      >
        {group.routines.map((routine, i) =>
          editing ? (
            <DragBlock
              key={routine.id}
              lifted={drag?.id === routine.id}
              offset={offset(i)}
              // Over another folder it shrinks, so the place it would land shows around it.
              shrunk={away && drag?.id === routine.id}
              onStart={onDragStart}
              onGrab={() => {
                onGripHeld(true);
                take(routine.id, i, 0);
              }}
              onMove={(dy) => take(routine.id, i, dy)}
              onEnd={endDrag}
              edge={edge}
            >
              {(grip) => (
                <EditRoutineRow
                  routine={routine}
                  first={i === 0}
                  lineHidden={lineHidden(i)}
                  dropAbove={dropAt === i}
                  grip={grip(`Drag to reorder ${routine.title}`)}
                  onLayout={(height) => {
                    heights.current.set(routine.id, height);
                  }}
                  onShift={
                    // Screen readers move a routine one place at a time instead of dragging it.
                    (direction) => {
                      const to = i + direction;
                      if (to >= 0 && to < seen.length) onMove(routine, seen, to);
                    }
                  }
                  canMoveUp={i > 0}
                  canMoveDown={i < seen.length - 1}
                />
              )}
            </DragBlock>
          ) : (
            <RoutineRow
              key={routine.id}
              routine={routine}
              index={i}
              first={i === 0}
              onStart={onStart}
              onStartEditing={onStartEditing}
              running={running === undefined ? "idle" : running === routine.id ? "this" : "other"}
            />
          ),
        )}
        <AddRoutineRow
          folder={folder}
          first={group.routines.length === 0}
          dropAbove={dropAt !== null && dropAt >= group.routines.length}
        />
      </View>
    </View>
  );
});

/** Where a routine dragged in from another folder would land: a line above the row it'd take. */
function DropLine() {
  const styles = useStyles(sheet);
  return <View pointerEvents="none" style={styles.dropLine} />;
}

/** A bare icon with a full touch target, for the one secondary action a row or header has. */
function IconAction({
  label,
  onPress,
  children,
}: {
  label: string;
  onPress: () => void;
  children: ReactNode;
}) {
  const styles = useStyles(sheet);
  return (
    <Tap
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={styles.iconAction}
    >
      {children}
    </Tap>
  );
}

/** Ends a folder's card: adds a routine filed in that folder, or in none for the unfiled group. */
function AddRoutineRow({
  folder,
  first,
  dropAbove = false,
}: {
  folder: RoutineGroup["folder"];
  first: boolean;
  dropAbove?: boolean;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  return (
    <Tap
      accessibilityRole="button"
      accessibilityLabel={folder ? `Add routine to ${folder.content.title}` : "Add routine"}
      onPress={() => newRoutine(folder?.id)}
      scaleTo={0.98}
      style={[styles.addRoutine, !first && styles.divider]}
    >
      {dropAbove && <DropLine />}
      <View style={styles.addRoutineIcon}>
        <PlusIcon color={c.fg2} size={16} />
      </View>
      <Text style={styles.addLabel}>Add routine</Text>
    </Tap>
  );
}

/** Ends the closed folders' card, or the section when none is closed. */
function NewFolderRow({ first = false, onPress }: { first?: boolean; onPress: () => void }) {
  const styles = useStyles(sheet);
  const c = useColors();
  return (
    <Tap
      accessibilityRole="button"
      accessibilityLabel="New folder"
      onPress={onPress}
      scaleTo={0.98}
      style={[styles.closedFolder, !first && styles.divider]}
    >
      <View style={[styles.badge, styles.badgeNew]}>
        <PlusIcon color={c.fg2} size={16} />
      </View>
      <Text style={[styles.closedTitle, styles.addLabelColor]} numberOfLines={1}>
        New folder
      </Text>
    </Tap>
  );
}

const ClosedGroup = memo(function ClosedGroup({
  group,
  first,
  onToggle,
  onNode,
  dropping,
}: {
  group: RoutineGroup;
  first: boolean;
  onToggle: (key: string) => void;
  /** Hands over the row's view, to measure where it is as a drag starts. */
  onNode: (key: string, node: ComponentRef<typeof View> | null) => void;
  /** Whether a routine dragged from another folder is over this one, to land at its end. */
  dropping: boolean;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  return (
    <Tap
      accessibilityRole="button"
      accessibilityState={{ expanded: false }}
      onPress={() => onToggle(groupKey(group))}
      ref={(node) => onNode(groupKey(group), node)}
      style={[styles.closedFolder, !first && styles.divider, dropping && styles.closedDrop]}
    >
      <View style={styles.badge}>
        {group.folder ? (
          <FolderIcon color={c.fg2} size={18} />
        ) : (
          <TrayIcon color={c.fg2} size={18} />
        )}
      </View>
      <Text style={styles.closedTitle} numberOfLines={1}>
        {groupTitle(group)}
      </Text>
      <Text style={styles.closedCount}>{group.routines.length}</Text>
      <ChevronIcon color={c.fg3} size={16} strokeWidth={2} />
    </Tap>
  );
});

const openRoutine = (id: string) => router.push({ pathname: "/routine/[id]", params: { id } });

/** What a routine row says: its title, then how big it is and when it was last done. */
function routineText(routine: RoutineCard) {
  const shown = routine.exerciseNames.slice(0, 3);
  const more = routine.exerciseNames.length - shown.length;
  const summary = `${routine.exerciseCount} ${routine.exerciseCount === 1 ? "exercise" : "exercises"} · ${lastDoneLabel(routine.daysSinceLast).toLowerCase()}`;
  return {
    summary,
    names: shown.length > 0 ? `${shown.join(" · ")}${more > 0 ? ` +${more}` : ""}` : null,
    spoken: [routine.title, ...shown, summary].join(", "),
  };
}

function RoutineDetails({ routine }: { routine: RoutineCard }) {
  const styles = useStyles(sheet);
  const { summary, names } = routineText(routine);
  return (
    <View style={styles.flex}>
      <Text style={styles.routineTitle} numberOfLines={2}>
        {routine.title}
      </Text>
      <Text style={styles.routineMeta} numberOfLines={1}>
        {summary}
      </Text>
      {names !== null && (
        <Text style={styles.routineNames} numberOfLines={1}>
          {names}
        </Text>
      )}
    </View>
  );
}

const RoutineRow = memo(function RoutineRow({
  routine,
  index,
  first,
  onStart,
  onStartEditing,
  running,
}: {
  routine: RoutineCard;
  index: number;
  first: boolean;
  onStart: (routineId: string) => void;
  onStartEditing: () => void;
  /** Whether a workout runs, and if so whether it came from this routine. */
  running: "idle" | "this" | "other";
}) {
  const styles = useStyles(sheet);
  const { spoken } = routineText(routine);
  return (
    <View style={[styles.routine, !first && styles.divider]}>
      {/* The whole row starts the routine, its only action outside editing. While a workout runs,
          Train asks first (or opens that workout, for its own routine). Holding it starts editing
          instead; screen readers get Edit routine as an action. */}
      <Tap
        accessibilityRole="button"
        accessibilityLabel={`${running === "this" ? "Resume" : "Start"} ${spoken}`}
        {...(running === "other" && {
          accessibilityHint: "Asks what to do with the running workout first",
        })}
        accessibilityActions={[{ name: "edit", label: "Edit routine" }]}
        onAccessibilityAction={({ nativeEvent }) => {
          if (nativeEvent.actionName === "edit") openRoutine(routine.id);
        }}
        style={styles.routineDetails}
        scaleTo={0.98}
        onPress={() => onStart(routine.id)}
        onLongPress={onStartEditing}
      >
        <Text style={styles.routineIndex}>{String(index + 1).padStart(2, "0")}</Text>
        <RoutineDetails routine={routine} />
      </Tap>
    </View>
  );
});

/**
 * A routine while editing: its grip drags it within the folder or onto another one, and a tap
 * opens its editor, where it can also be moved to another folder or deleted.
 */
function EditRoutineRow({
  routine,
  first,
  lineHidden,
  dropAbove,
  grip,
  onLayout,
  onShift,
  canMoveUp,
  canMoveDown,
}: {
  routine: RoutineCard;
  first: boolean;
  /** Keeps the line's room but draws none, so rows don't shift by its width mid-drag. */
  lineHidden: boolean;
  /** Whether a routine dragged in from another folder would land just above this one. */
  dropAbove: boolean;
  grip: ReactNode;
  onLayout: (height: number) => void;
  onShift: (direction: -1 | 1) => void;
  canMoveUp: boolean;
  canMoveDown: boolean;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  const { spoken } = routineText(routine);
  return (
    <View
      style={[
        styles.routine,
        styles.routineEditing,
        !first && styles.divider,
        lineHidden && styles.dividerHidden,
      ]}
      onLayout={({ nativeEvent }) => onLayout(nativeEvent.layout.height)}
    >
      {dropAbove && <DropLine />}
      {grip}
      <Tap
        accessibilityRole="button"
        accessibilityLabel={`Edit ${spoken}`}
        accessibilityActions={[
          ...(canMoveUp ? [{ name: "moveUp", label: "Move up" }] : []),
          ...(canMoveDown ? [{ name: "moveDown", label: "Move down" }] : []),
        ]}
        onAccessibilityAction={({ nativeEvent }) => {
          if (nativeEvent.actionName === "moveUp") onShift(-1);
          else if (nativeEvent.actionName === "moveDown") onShift(1);
        }}
        style={styles.routineDetails}
        scaleTo={0.98}
        onPress={() => openRoutine(routine.id)}
      >
        <RoutineDetails routine={routine} />
        <View style={styles.routineOpen}>
          <ChevronIcon color={c.fg3} size={16} strokeWidth={2} />
        </View>
      </Tap>
    </View>
  );
}

const sheet = themedStyles((c) => ({
  flex: { flex: 1 },
  flexShrink: { flexShrink: 1 },
  label: { ...type.label, color: c.fg3 },
  card: {
    backgroundColor: c.s1,
    borderRadius: radius.card,
    borderWidth: 1,
    borderColor: c.line,
    overflow: "hidden",
  },
  cardEditing: { overflow: "visible" },
  // The folder a dragged routine would land in, outlined as a selection is.
  cardDrop: { borderColor: c.fg2 },
  // A selected row, as the folder a dragged routine would land at the end of.
  closedDrop: { backgroundColor: c.s2 },
  dropLine: {
    position: "absolute",
    top: -1,
    // Edge to edge, so it shows either side of the routine shrunk over it.
    left: 0,
    right: 0,
    height: 2,
    borderRadius: 1,
    backgroundColor: c.fg,
  },
  // Above the groups after it, which would otherwise be drawn over a routine lifted from it.
  lifting: { zIndex: 1 },
  divider: { borderTopWidth: 1, borderTopColor: c.line },
  dividerHidden: { borderTopColor: "transparent" },
  // As in the routine editor's reorder mode: what dragging does, in a dashed box.
  banner: {
    paddingVertical: 11,
    paddingHorizontal: 14,
    borderRadius: 16,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: c.line2,
  },
  bannerText: { ...font.mono, fontSize: 11, lineHeight: 16.5, color: c.fg3 },
  bannerStrong: { color: c.fg2 },
  routines: { gap: space.md },
  sectionRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  sectionTitle: { flexDirection: "row", alignItems: "baseline", gap: space.md, flexShrink: 1 },
  section: { ...type.heading, color: c.fg },
  sectionAside: { ...type.label, color: c.fg3 },
  iconAction: { width: touch, height: touch, alignItems: "center", justifyContent: "center" },
  headerRow: { flexDirection: "row", alignItems: "center" },
  // The folder pencil's glyph lines up with the chevrons on the routine rows below, while editing.
  headerWithAction: { marginRight: space.xs + 1 },
  groupHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.sm,
    minHeight: touch,
    paddingLeft: 6,
  },
  closedFolder: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    minHeight: 58,
    paddingHorizontal: space.lg,
  },
  badge: {
    width: 38,
    height: 38,
    borderRadius: 11,
    backgroundColor: c.s2,
    borderWidth: 1,
    borderColor: c.line,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeNew: { backgroundColor: "transparent", borderStyle: "dashed", borderColor: c.line2 },
  closedTitle: { flex: 1, ...type.rowTitle, color: c.fg },
  closedCount: { ...type.value, color: c.fg2 },
  routine: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    paddingVertical: space.md,
    paddingLeft: space.lg,
    paddingRight: space.xs,
  },
  routineDetails: {
    flex: 1,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space.md,
    minHeight: touch,
  },
  // The grip's glyph sits in the numbers' column, its touch target reaching to the card's edge.
  routineEditing: { gap: 0, paddingLeft: 2 },
  routineOpen: { width: touch, alignSelf: "center", alignItems: "center" },
  routineIndex: { ...type.value, color: c.fg3, width: 20, paddingTop: 3 },
  routineTitle: { ...type.cardTitle, fontSize: 19, lineHeight: 22, color: c.fg },
  routineMeta: { ...type.meta, color: c.fg3, marginTop: 4 },
  routineNames: { ...type.caption, color: c.fg2, marginTop: 3 },
  addRoutine: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    minHeight: 48,
    paddingHorizontal: space.lg,
  },
  // As wide as the routine numbers, so the + sits in their column.
  addRoutineIcon: { width: 20, alignItems: "center" },
  addLabel: { ...type.rowTitle, color: c.fg2 },
  addLabelColor: { color: c.fg2 },
  emptyActions: { alignItems: "center", gap: space.xs },
}));
