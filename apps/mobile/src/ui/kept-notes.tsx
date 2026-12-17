import { useIsFocused, usePathname } from "expo-router";
import { type ComponentProps, useEffect, useSyncExternalStore } from "react";
import { ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { type NoteDraft, REPLACE_OR_KEEP } from "../data/note-drafts.ts";
import { SyncLineLayout } from "../sync/sync-note.tsx";
import { gutter, type } from "../theme.ts";
import { announce } from "./focus.ts";
import { ToastHost } from "./notice.tsx";
import { PopupAction, popupCard, popupMessage } from "./popup.tsx";
import { themedStyles, useStyles } from "./themed.ts";
import { useNoteDrafts } from "./use-note-drafts.ts";

/**
 * Leaves every note being typed whenever the app shows another screen, whichever way it got there:
 * a button, a swipe, Android's back button, or a link such as the Live Activity's. Once, near the
 * root of the app.
 */
export function NoteDraftsHost() {
  const drafts = useNoteDrafts();
  const pathname = usePathname();
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on every change of screen.
  useEffect(() => drafts.leaveAll(), [drafts, pathname]);
  return null;
}

/**
 * Every screen, with toasts and the card about notes that were left unsaved over it while it is the
 * one shown. Part of each screen, since iOS draws anything at the root of the app behind the live
 * workout and the summary. For the stack's `screenLayout`.
 */
export function ScreenLayout(props: ComponentProps<typeof SyncLineLayout>) {
  return (
    <View style={fill}>
      <SyncLineLayout {...props} />
      <KeptNotes />
      <ScreenToasts />
    </View>
  );
}

/** Toasts, on the screen being shown. The layout itself can't tell: the router runs it outside. */
function ScreenToasts() {
  return useIsFocused() ? <ToastHost /> : null;
}

/** What to say about a draft: what happened to it, and where it is now. */
function explain({ subject, problem, gone }: NoteDraft) {
  if (subject.type === "reply")
    return gone
      ? "The note was deleted, so your reply can’t be sent. Copy it if you still need it."
      : "Your reply waits under its note until you send it or Leve closes.";
  if (gone) return `${problem ?? ""} Copy your text if you still need it.`;
  if (problem === REPLACE_OR_KEEP)
    return "This note was changed on another device. Open it and press Done to use your text. It waits there until Leve closes.";
  return `${problem ?? ""} Your text waits in its field until Leve closes.`;
}

/**
 * Says which note or reply was left without being saved, with its text, until OK. Several are
 * shown one after another.
 */
export function KeptNotes() {
  const styles = useStyles(sheet);
  const insets = useSafeAreaInsets();
  const drafts = useNoteDrafts();
  const focused = useIsFocused();
  const unread = useSyncExternalStore(drafts.subscribe, drafts.unread, drafts.unread);
  const key = unread[0];
  const draft = key === undefined ? undefined : drafts.get(key);
  const label = draft?.subject.type === "reply" ? "Reply not sent" : "Note not saved";
  const shown = focused && !!draft;
  // biome-ignore lint/correctness/useExhaustiveDependencies: read out once for each draft.
  useEffect(() => {
    if (shown) announce(label);
  }, [shown, key]);
  if (!shown || key === undefined) return null;
  return (
    <View pointerEvents="box-none" style={[styles.dock, { top: insets.top + 8 }]}>
      <View key={key} accessibilityRole="alert" style={styles.card}>
        <View style={styles.rule} />
        <View style={styles.head}>
          <Text style={styles.label} numberOfLines={1}>
            {`${label} · ${draft.subject.about}`}
          </Text>
          <PopupAction
            label="OK"
            accessibilityHint="Dismisses this message"
            onPress={() => drafts.dismiss(key)}
          />
        </View>
        <Text style={styles.message}>{explain(draft)}</Text>
        <ScrollView style={styles.scroller}>
          <Text selectable style={styles.text}>
            {draft.text.trim()}
          </Text>
        </ScrollView>
      </View>
    </View>
  );
}

const fill = { flex: 1 } as const;

const sheet = themedStyles((c) => ({
  dock: { position: "absolute", left: gutter.group, right: gutter.group, zIndex: 30 },
  card: {
    ...popupCard(c),
    gap: 8,
    paddingTop: 12,
    paddingBottom: 14,
    paddingLeft: 16,
    paddingRight: 12,
    overflow: "hidden",
  },
  rule: { position: "absolute", left: 0, top: 0, bottom: 0, width: 3, backgroundColor: c.alert },
  head: { flexDirection: "row", alignItems: "center", gap: 12 },
  label: { ...type.label, color: c.alert, flex: 1, minWidth: 0 },
  message: popupMessage(c),
  scroller: { maxHeight: 120, flexGrow: 0 },
  text: { ...type.body, fontSize: 14, lineHeight: 20, color: c.fg2 },
}));
