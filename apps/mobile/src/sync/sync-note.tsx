import { router, usePathname } from "expo-router";
import { type ReactElement, useState, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { font, gutter, touch, type } from "../theme.ts";
import { isAboveModal } from "../ui/above-modal.ts";
import { Button } from "../ui/buttons.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { shortDay } from "../ui/format.ts";
import { Tap } from "../ui/tap.tsx";
import { themedStyles, useStyles } from "../ui/themed.ts";
import { readLastSynced } from "./sync-preferences.ts";

/** What sync says on every screen: that it isn't running, or that a question waits. */
export interface SyncNote {
  label: string;
  message: string;
  /**
   * `problem` when Leve can't sync (drawn in the alert colour), `quiet` when the person chose it
   * (paused, signed out) or sync only waits for a workout to end.
   */
  tone: "problem" | "quiet";
  /** The note in a word or two, for the tag in the week bar: "Paused", "Not synced". */
  tag: string;
  /** Why, in a few words, after the label on one line: "since 26 Nov". */
  short?: string;
  /** What is blocking sync, even when its action must wait. */
  reason?: "consent" | "local-sign-out-failed";
  /** The way back: "Resume", "Sign in", "Pause". `opensSettings` when that is all it does. */
  action?: NoteAction;
}

type NoteAction = {
  label: string;
  hint: string;
  opensSettings?: boolean;
  /** Open the question directly, without presenting the details dialog first. */
  opensPrompt?: boolean;
} & (
  | { onPress: () => void; dialog?: undefined }
  /**
   * A dialog the action opens, in place of the details. The tag or line that was tapped draws it,
   * so it also opens above a native modal such as the live workout, where iOS can't present one
   * from SyncHost. It closes with the note.
   */
  | { dialog: (onClose: () => void) => ReactElement; onPress?: undefined }
);

// SyncHost decides the note. The week bar shows it as a tag on the tabs, SyncLineLayout as a line on
// every other screen, and screens the system draws above the app (the live workout and finishing
// it, which are native modals) read it from here and show the line themselves.
let current: SyncNote | null = null;
/** The latest handler for the note's action: the published note calls through it. */
let press: () => void = () => {};
const listeners = new Set<() => void>();

const same = (a: SyncNote | null, b: SyncNote | null) =>
  a?.label === b?.label &&
  a?.message === b?.message &&
  a?.tone === b?.tone &&
  a?.tag === b?.tag &&
  a?.short === b?.short &&
  a?.reason === b?.reason &&
  a?.action?.label === b?.action?.label &&
  a?.action?.hint === b?.action?.hint &&
  a?.action?.opensSettings === b?.action?.opensSettings &&
  a?.action?.opensPrompt === b?.action?.opensPrompt &&
  !a?.action?.dialog === !b?.action?.dialog;

export function publishSyncNote(note: SyncNote | null): void {
  // The same note keeps its snapshot (nothing draws again) but always acts with the latest handler.
  press = note?.action?.onPress ?? (() => {});
  if (same(current, note)) return;
  current = note?.action?.onPress
    ? { ...note, action: { ...note.action, onPress: () => press() } }
    : note;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSyncNote(): SyncNote | null {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => current,
  );
}

/**
 * Where nothing on the note leads to Settings: already there, or logging a workout. Settings
 * opened above the live workout's modal would come up as an iOS page sheet around it.
 */
const NO_SETTINGS = new Set(["/settings", "/workout/active", "/workout/finish"]);

/**
 * Whether Settings is out of reach here: on the paths above, or on a screen opened from the live
 * workout (`overModal`).
 */
const settingsOutOfReach = (pathname: string, overModal: boolean) =>
  overModal || NO_SETTINGS.has(pathname);

/** The note's action, unless all it does is open Settings where Settings is out of reach. */
function reachableAction(note: SyncNote, outOfReach: boolean): SyncNote["action"] {
  return note.action?.opensSettings && outOfReach ? undefined : note.action;
}

/**
 * The whole note: what it says, when this phone last synced, its action, and the way to Settings.
 * Opened from the tag or the line.
 */
function SyncDetails({
  note,
  onClose,
  overModal = false,
}: {
  note: SyncNote;
  onClose: () => void;
  overModal?: boolean;
}) {
  const styles = useStyles(sheet);
  const outOfReach = settingsOutOfReach(usePathname(), overModal);
  const last = readLastSynced();
  const action = reachableAction(note, outOfReach);
  const onAction = action?.onPress;
  const settings = !outOfReach && !note.action?.opensSettings;
  return (
    <Dialog
      eyebrow={note.label}
      onClose={onClose}
      closeLabel="Close"
      bottom
      {...(action && onAction
        ? {
            confirm: {
              label: action.label,
              accessibilityLabel: action.label,
              onPress: () => {
                onClose();
                onAction();
              },
            },
          }
        : {})}
      {...(settings
        ? {
            footer: (
              <Button
                rank="text"
                label="Sync settings"
                onPress={() => {
                  onClose();
                  router.push("/settings");
                }}
              />
            ),
          }
        : {})}
    >
      <Text style={styles.message}>{note.message}</Text>
      {last !== null ? (
        <Text style={styles.when}>
          {`Last synced ${shortDay(last)}, ${new Date(last).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`}
        </Text>
      ) : null}
    </Dialog>
  );
}

/**
 * Red and filled when Leve can't sync; a grey ring when it was chosen or only waits. `veil` on the
 * scrim's colour, above the live workout.
 */
function Dot({ tone, veil = false }: { tone: SyncNote["tone"]; veil?: boolean }) {
  const styles = useStyles(sheet);
  if (veil)
    return <View style={[styles.dot, styles.dotVeil, tone === "quiet" && styles.dotVeilQuiet]} />;
  return <View style={[styles.dot, tone === "quiet" && styles.dotQuiet]} />;
}

const spoken = (note: SyncNote) => `${note.label}. ${note.message}`;
const DETAILS_HINT = "Shows what this means and what you can do";

/**
 * What tapping the note (`press`) and its action (`act`) do, and the sheet either has opened: the
 * details, or the action's own dialog.
 */
function useNoteSheet(note: SyncNote | null, action: SyncNote["action"], overModal = false) {
  const [open, setOpen] = useState<"details" | "dialog" | null>(null);
  // Once the note has gone, its sheet is closed: it doesn't come back by itself with the next. Nor
  // does one stay open that the note now shown doesn't have.
  if (open !== null && (!note || (open === "dialog") !== !!action?.dialog)) setOpen(null);
  const close = () => setOpen(null);
  const act = action?.dialog ? () => setOpen("dialog") : action?.onPress;
  const direct = action?.dialog || action?.opensPrompt ? action : undefined;
  return {
    act,
    press: direct ? act : () => setOpen("details"),
    hint: direct ? direct.hint : DETAILS_HINT,
    sheet:
      open === "dialog" ? (
        (action?.dialog?.(close) ?? null)
      ) : open === "details" && note ? (
        <SyncDetails note={note} onClose={close} overModal={overModal} />
      ) : null,
  };
}

/**
 * The note as a small tag, for the week bar over the tabs: a dot and a word or two. Tapping it
 * opens the details, or its action's own dialog. Nothing while sync has nothing to say.
 */
export function SyncTag() {
  const styles = useStyles(sheet);
  const note = useSyncNote();
  const { press, hint, sheet: opened } = useNoteSheet(note, note?.action);
  if (!note) return null;
  return (
    <>
      <Tap
        accessibilityRole="button"
        accessibilityLabel={spoken(note)}
        accessibilityHint={hint}
        onPress={press}
        scaleTo={0.94}
        hitSlop={TAG_SLOP}
        style={[styles.tag, note.tone === "problem" && styles.tagProblem]}
      >
        <Dot tone={note.tone} />
        <Text
          style={[styles.tagText, note.tone === "problem" && styles.problemText]}
          numberOfLines={1}
        >
          {note.tag}
        </Text>
      </Tap>
      {opened}
    </>
  );
}

/** Reaches the tag's 26 pt height out to a 44 pt target. */
const TAG_SLOP = { top: 9, bottom: 9, left: 4, right: 4 };

/**
 * The note as one line, for every screen without the week bar: a dot, the label and why, with the
 * action beside it. Tapping the line opens the details, or its action's own dialog. `note`
 * defaults to the published one.
 * `overModal` when the screen is presented above a modal, where Settings is out of reach.
 * `caption` draws it as a quiet centred caption instead, for the line above the live workout.
 */
export function SyncLine({
  note: given,
  overModal = false,
  caption = false,
}: {
  note?: SyncNote | null;
  overModal?: boolean;
  caption?: boolean;
}) {
  const styles = useStyles(sheet);
  const published = useSyncNote();
  const pathname = usePathname();
  const note = given === undefined ? published : given;
  const action = note ? reachableAction(note, settingsOutOfReach(pathname, overModal)) : undefined;
  const { act, press, hint, sheet: opened } = useNoteSheet(note, action, overModal);
  if (!note) return null;
  return (
    <View style={caption ? styles.caption : styles.line}>
      <Tap
        accessibilityRole="button"
        accessibilityLabel={spoken(note)}
        accessibilityHint={hint}
        onPress={press}
        scaleTo={0.98}
        {...(caption ? { hitSlop: CAPTION_SLOP } : {})}
        style={caption ? styles.captionText : styles.lineText}
      >
        <Dot tone={note.tone} veil={caption} />
        <Text style={caption ? styles.captionLabel : styles.lineLabel} numberOfLines={1}>
          <Text
            style={
              caption
                ? note.tone === "problem"
                  ? styles.captionProblem
                  : styles.captionQuiet
                : note.tone === "problem"
                  ? styles.problemText
                  : styles.quietText
            }
          >
            {note.label}
          </Text>
          {note.short ? (
            <Text style={caption ? styles.captionShort : styles.lineShort}>
              {` · ${note.short}`}
            </Text>
          ) : null}
        </Text>
      </Tap>
      {action ? (
        <Tap
          accessibilityRole="button"
          accessibilityLabel={action.label}
          accessibilityHint={action.hint}
          onPress={act}
          scaleTo={0.94}
          hitSlop={caption ? PILL_CAPTION_SLOP : 8}
          style={styles.pill}
        >
          <Text style={styles.pillText}>{action.label}</Text>
        </Tap>
      ) : null}
      {opened}
    </View>
  );
}

/** How tall the caption looks, under the status bar. */
const CAPTION_HEIGHT = 30;
/**
 * How far the caption's row reaches up into the status bar's padding, so its targets are a full
 * touch tall. A touch only reaches a child inside its parent's bounds, and below the row is the sheet.
 */
const CAPTION_REACH = touch - CAPTION_HEIGHT;
/** The caption's 30 pt text, reaching up over the row's padding to a 44 pt target. */
const CAPTION_SLOP = { top: CAPTION_REACH, bottom: 0, left: 8, right: 8 };
/** The pill's 28 pt, centred in the caption, reaching the same way to 44 pt. */
const PILL_CAPTION_SLOP = { top: CAPTION_REACH + 1, bottom: 1, left: 8, right: 8 };

/**
 * The line above a sheet drawn over a scrim, such as the live workout's: a quiet caption, with the
 * status bar above it as one solid band, so nothing behind the scrim shows around the line. `top`
 * is what the screen pads for the status bar; the band reaches up over it.
 */
export function SyncLineOverSheet({ top }: { top: number }) {
  const styles = useStyles(sheet);
  const note = useSyncNote();
  if (!note) return null;
  return (
    // The caption's row takes the bottom of the status bar's padding for its touch targets.
    <View
      testID="sync-line-band"
      style={[styles.band, { marginTop: -top, paddingTop: Math.max(top - CAPTION_REACH, 0) }]}
    >
      <SyncLine note={note} caption />
    </View>
  );
}

/** Routes that show the note themselves: the tabs, and the live workout and its summary. */
// The year in review is a full-screen story, with no room for the line: it waits until it closes.
const OWN_NOTE = new Set(["(tabs)", "workout/active", "workout/finish", "wrapped"]);

/**
 * Every other screen, with the note as a line at its top while there is one, so it moves with the
 * screen. For the stack's `screenLayout`. On a screen opened from the live workout (see
 * `ABOVE_MODAL`), the line doesn't lead to Settings.
 */
export function SyncLineLayout({
  route,
  children,
}: {
  route: { name: string; params?: object };
  children: ReactElement;
}) {
  if (OWN_NOTE.has(route.name)) return children;
  return <WithSyncLine overModal={isAboveModal(route)}>{children}</WithSyncLine>;
}

/** The line's height until it has been measured: a touch target and its hairline. */
const LINE_ESTIMATE = touch + 1;

/**
 * The line covers the top of the screen, status bar included, and the screen moves down by the
 * line's own height. The screen still pads for the status bar itself, so its header lands just
 * under the line. The insets stay the window's, so sheets and dialogs it opens still clear the
 * status bar.
 */
function WithSyncLine({ children, overModal }: { children: ReactElement; overModal: boolean }) {
  const styles = useStyles(sheet);
  const note = useSyncNote();
  const insets = useSafeAreaInsets();
  const [line, setLine] = useState(LINE_ESTIMATE);
  // The same tree with or without the line, so the screen keeps its state when one comes or goes.
  // The line comes first, as screen readers read it; zIndex draws it over the screen.
  return (
    <View style={styles.screen}>
      {note ? (
        <View style={[styles.dock, { paddingTop: insets.top }]}>
          <View onLayout={(event) => setLine(event.nativeEvent.layout.height)}>
            <SyncLine note={note} overModal={overModal} />
          </View>
        </View>
      ) : null}
      <View testID="sync-line-screen" style={[styles.screen, note ? { paddingTop: line } : null]}>
        {children}
      </View>
    </View>
  );
}

const sheet = themedStyles((c) => ({
  screen: { flex: 1 },
  // The scrim's own colour, so the band and the scrim around the sheet's corners read as one.
  band: { backgroundColor: c.veil.ground },
  dock: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    zIndex: 1,
    backgroundColor: c.bg,
  },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: c.alert },
  dotQuiet: { backgroundColor: "transparent", borderWidth: 1.5, borderColor: c.fg3 },
  dotVeil: { backgroundColor: c.veil.alert },
  dotVeilQuiet: { backgroundColor: "transparent", borderWidth: 1.5, borderColor: c.veil.ink2 },
  problemText: { color: c.alert },
  quietText: { color: c.fg },
  tag: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 26,
    flexShrink: 0,
    paddingLeft: 8,
    paddingRight: 9,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: c.line2,
  },
  tagProblem: { borderColor: c.alert },
  tagText: { ...type.labelSmall, color: c.fg },
  line: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 36,
    paddingHorizontal: gutter.group,
    backgroundColor: c.bg,
    borderBottomWidth: 1,
    borderBottomColor: c.line,
  },
  lineText: {
    flex: 1,
    minWidth: 0,
    minHeight: touch,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
    paddingLeft: 8,
  },
  lineLabel: { ...type.action, flexShrink: 1 },
  lineShort: { ...font.mono, color: c.fg3 },
  caption: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    minHeight: touch,
    paddingTop: CAPTION_REACH,
    paddingHorizontal: gutter.group,
  },
  captionText: {
    flexShrink: 1,
    minWidth: 0,
    minHeight: CAPTION_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  captionLabel: { ...type.caption, flexShrink: 1 },
  captionQuiet: { color: c.veil.ink },
  captionProblem: { color: c.veil.alert },
  captionShort: { color: c.veil.ink2 },
  pill: {
    minHeight: 28,
    paddingHorizontal: 11,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: c.line2,
    backgroundColor: c.s2,
    alignItems: "center",
    justifyContent: "center",
  },
  pillText: { ...type.labelSmall, color: c.fg },
  message: { ...type.body, color: c.fg2, marginTop: 8 },
  when: { ...type.meta, color: c.fg3, marginTop: 10 },
}));
