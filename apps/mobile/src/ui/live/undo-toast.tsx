import { type ComponentRef, type RefObject, useEffect } from "react";
import type { View } from "react-native";
import { gutter } from "../../theme.ts";
import { Enter } from "../enter.tsx";
import { focusMovedByApp, moveFocus } from "../focus.ts";
import { PopupAction, ToastCard } from "../popup.tsx";
import { themedStyles, useStyles } from "../themed.ts";

/**
 * Says something was just removed, with Undo, floating just above the dock on the same card as
 * every other toast. Screen readers move to Undo as it shows. The screen decides how long it stays,
 * and hears when the person has moved keyboard focus to Undo (so it can wait while it has); the
 * focus Undo is given as it shows doesn't count.
 */
export function UndoToast({
  message,
  onUndo,
  undoRef,
  onFocusChange,
}: {
  message: string;
  onUndo: () => void;
  undoRef: RefObject<ComponentRef<typeof View> | null>;
  onFocusChange?: (focused: boolean) => void;
}) {
  const styles = useStyles(sheet);
  // biome-ignore lint/correctness/useExhaustiveDependencies: focus moves once, as it shows.
  useEffect(() => moveFocus(undoRef.current), [message]);
  return (
    <Enter leaves style={styles.toast} pointerEvents="box-none">
      <ToastCard
        message={message}
        action={
          <PopupAction
            ref={undoRef}
            label="Undo"
            accessibilityLabel={`Undo: ${message}`}
            onPress={onUndo}
            onFocus={() => {
              if (!focusMovedByApp()) onFocusChange?.(true);
            }}
            onBlur={() => onFocusChange?.(false)}
          />
        }
      />
    </Enter>
  );
}

const sheet = themedStyles(() => ({
  toast: {
    position: "absolute",
    left: gutter.group,
    right: gutter.group,
    bottom: "100%",
    paddingBottom: 10,
  },
}));
