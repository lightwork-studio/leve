import type { ComponentRef, ReactNode, Ref } from "react";
import { type GestureResponderEvent, Text, View } from "react-native";
import { type Palette, radius, type } from "../theme.ts";
import { Tap } from "./tap.tsx";
import { themedStyles, useStyles } from "./themed.ts";

/**
 * The card every pop-up sits on, so they all read as one kind of thing: toasts, banners, menus,
 * popovers, dialogs and action sheets. A card's surface with the raised outline, one corner and
 * the floating shadow. Sheets that rise from the bottom edge use `SheetOutline` instead.
 */
export function popupCard(c: Palette) {
  return {
    backgroundColor: c.s1,
    borderWidth: 1,
    borderColor: c.line2,
    borderRadius: radius.popup,
    boxShadow: c.shadow,
  } as const;
}

/** A pop-up's running text: the toast's message, the banner's explanation. */
export function popupMessage(c: Palette) {
  return { ...type.body, fontSize: 13.5, lineHeight: 19.5, color: c.fg } as const;
}

/**
 * The one small outlined button a toast or banner carries (Undo, OK, Resume). It is 36 pt tall and
 * still takes a 44 pt tap.
 */
export function PopupAction({
  label,
  onPress,
  accessibilityLabel,
  accessibilityHint,
  onFocus,
  onBlur,
  ref,
}: {
  label: string;
  onPress: (event: GestureResponderEvent) => void;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  onFocus?: () => void;
  onBlur?: () => void;
  ref?: Ref<ComponentRef<typeof View>>;
}) {
  const styles = useStyles(sheet);
  return (
    <Tap
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      {...(accessibilityHint ? { accessibilityHint } : {})}
      {...(onFocus ? { onFocus } : {})}
      {...(onBlur ? { onBlur } : {})}
      onPress={onPress}
      scaleTo={0.94}
      hitSlop={4}
      style={styles.action}
    >
      <Text style={styles.label}>{label}</Text>
    </Tap>
  );
}

/** A toast's card: one line of message and, at most, one action on the right. */
export function ToastCard({ message, action }: { message: string; action?: ReactNode }) {
  const styles = useStyles(sheet);
  return (
    <View
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
      aria-live="polite"
      style={[styles.toast, !action && styles.toastBare]}
    >
      <Text style={styles.message} numberOfLines={2}>
        {message}
      </Text>
      {action}
    </View>
  );
}

const sheet = themedStyles((c) => ({
  toast: {
    ...popupCard(c),
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingVertical: 8,
    paddingLeft: 16,
    paddingRight: 8,
  },
  toastBare: { paddingRight: 16 },
  message: { ...popupMessage(c), flexShrink: 1 },
  action: {
    minWidth: 52,
    height: 36,
    paddingHorizontal: 12,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: c.line2,
    alignItems: "center",
    justifyContent: "center",
  },
  label: { ...type.action, color: c.fg },
}));
