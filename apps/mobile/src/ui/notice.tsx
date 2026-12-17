import { useEffect, useState } from "react";
import { type StyleProp, Text, View, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { gutter, type } from "../theme.ts";
import { Enter } from "./enter.tsx";
import { announce } from "./focus.ts";
import { PopupAction, popupCard, popupMessage, ToastCard } from "./popup.tsx";
import { themedStyles, useStyles } from "./themed.ts";

/**
 * A problem that stays until it is fixed or dismissed (changes can't be saved, a setting was
 * refused): a card with a red rule down its side, a small caps label and plain text, and OK when it
 * can be dismissed.
 */
export function Banner({
  label,
  message,
  onDismiss,
  action,
  style,
}: {
  label: string;
  message: string;
  onDismiss?: () => void;
  /** A way out of what the banner says, in place of OK: "Resume", "Sign in". */
  action?: { label: string; hint: string; onPress: () => void };
  style?: StyleProp<ViewStyle>;
}) {
  const styles = useStyles(sheet);
  return (
    <View accessibilityRole="alert" style={[styles.banner, style]}>
      <View style={styles.rule} />
      <View style={styles.bannerText}>
        <Text style={styles.bannerLabel}>{label}</Text>
        <Text style={styles.bannerMessage}>{message}</Text>
      </View>
      {action ? (
        <PopupAction
          label={action.label}
          accessibilityHint={action.hint}
          onPress={action.onPress}
        />
      ) : onDismiss ? (
        <PopupAction label="OK" accessibilityHint="Dismisses this message" onPress={onDismiss} />
      ) : null}
    </View>
  );
}

/** How long a toast stays, in milliseconds. */
export const TOAST_MS = 2400;

type ToastMessage = { id: number; text: string };
let next = 0;
let current: ToastMessage | null = null;
const listeners = new Set<(toast: ToastMessage | null) => void>();
let timer: ReturnType<typeof setTimeout> | undefined;

/**
 * Says something happened, or couldn't, with a short message on a pop-up card at the top of the
 * screen, which goes by itself. The newest message replaces one still showing.
 */
export function showToast(text: string) {
  current = { id: ++next, text };
  for (const listener of listeners) listener(current);
  announce(text);
  clearTimeout(timer);
  timer = setTimeout(() => {
    current = null;
    for (const listener of listeners) listener(null);
  }, TOAST_MS);
}

/** Where toasts appear: on the screen being shown (see `ScreenLayout`). */
export function ToastHost() {
  const styles = useStyles(sheet);
  const insets = useSafeAreaInsets();
  const [toast, setToast] = useState<ToastMessage | null>(current);
  useEffect(() => {
    listeners.add(setToast);
    return () => {
      listeners.delete(setToast);
    };
  }, []);
  if (!toast) return null;
  return (
    <View pointerEvents="none" style={[styles.toastDock, { top: insets.top + 8 }]}>
      <Enter key={toast.id} distance={-20} leaves>
        <ToastCard message={toast.text} />
      </Enter>
    </View>
  );
}

const sheet = themedStyles((c) => ({
  banner: {
    ...popupCard(c),
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    paddingVertical: 12,
    paddingLeft: 16,
    paddingRight: 8,
    overflow: "hidden",
  },
  rule: { position: "absolute", left: 0, top: 0, bottom: 0, width: 3, backgroundColor: c.alert },
  bannerText: { flex: 1, minWidth: 0, gap: 4 },
  bannerLabel: { ...type.label, color: c.alert },
  bannerMessage: popupMessage(c),
  // Over the card about unsaved notes, which waits for OK while a toast goes by itself.
  toastDock: { position: "absolute", left: gutter.group, right: gutter.group, zIndex: 35 },
}));
