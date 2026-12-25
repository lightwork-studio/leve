import { Fragment, type ReactNode, useRef, useState } from "react";
import {
  type HostInstance,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import { type EdgeInsets, useSafeAreaInsets } from "react-native-safe-area-context";
import { radius, touch, type } from "../theme.ts";
import { Enter } from "./enter.tsx";
import { haptic } from "./haptics.ts";
import { CheckIcon, MoreIcon } from "./icons.tsx";
import { Modal } from "./modal.tsx";
import { popupCard } from "./popup.tsx";
import { Tap } from "./tap.tsx";
import { themedStyles, useColors, useStyles } from "./themed.ts";

/** Where on the screen the menu's tile or row is. */
export interface Anchor {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One row of a menu: an action, or (with `checked`) one choice of several. */
export interface MenuItem {
  label: string;
  onPress: () => void;
  /** A short value or hint on the right, in mono: "2:00". */
  value?: string;
  /** An icon on the right, drawn in the row's ink. */
  icon?: (color: string) => ReactNode;
  /** For a choice: whether it is the one chosen (a check on the right). */
  checked?: boolean;
  /** Red text, and listed last: it should lead to an action sheet, never act on its own. */
  destructive?: boolean;
  disabled?: boolean;
  /** Said by screen readers after the label, such as why it is disabled. */
  hint?: string;
  /** Set off from the rows above by a band, as a group of its own. */
  apart?: boolean;
  /** Acts without closing the menu, such as showing more of it. */
  keepOpen?: boolean;
}

const MENU_WIDTH = 290;
const ROW_HEIGHT = 50;
const HEAD_HEIGHT = 62;
const BAND_HEIGHT = 6;
/** The menu's outline, top and bottom. */
const BORDERS = 2;
const EDGE = 12;
/** The space between a menu and its anchor. */
const GAP = 6;

/** What the status bar (or Dynamic Island) and the home indicator take of the screen. */
type Insets = Pick<EdgeInsets, "top" | "bottom">;
const NO_INSETS: Insets = { top: 0, bottom: 0 };

/**
 * Where a menu sits: under its anchor, right edges aligned, or above it when it would run off the
 * bottom of the screen. When it fits neither way it covers its anchor, or with `keepBelow` stays
 * under it, no taller than the room there. Always inside the safe area, and moved right when an
 * anchor near the left edge would push it off.
 */
export function menuPlacement(
  anchor: Anchor,
  screen: { width: number; height: number },
  menuHeight: number,
  { insets = NO_INSETS, keepBelow = false }: { insets?: Insets; keepBelow?: boolean } = {},
): {
  top?: number;
  bottom?: number;
  right: number;
  width: number;
  up: boolean;
  /** How tall it can be, its heading included, before its rows scroll. */
  maxHeight: number;
} {
  const width = Math.min(MENU_WIDTH, screen.width - EDGE * 2);
  const right = Math.min(
    Math.max(EDGE, screen.width - (anchor.x + anchor.width)),
    screen.width - EDGE - width,
  );
  const ceiling = Math.max(EDGE, insets.top);
  const floor = screen.height - Math.max(EDGE, insets.bottom);
  const below = Math.max(ceiling, anchor.y + anchor.height + GAP);
  if (keepBelow || below + menuHeight <= floor)
    return { top: below, right, width, up: false, maxHeight: Math.max(0, floor - below) };
  const above = Math.min(floor, anchor.y - GAP);
  if (above - menuHeight >= ceiling)
    return { bottom: screen.height - above, right, width, up: true, maxHeight: above - ceiling };
  const top = Math.max(ceiling, floor - menuHeight);
  return { top, right, width, up: false, maxHeight: floor - top };
}

/** A ref for a menu's tile or row, and a way to find where it is when it is tapped. */
export function useAnchor() {
  const ref = useRef<HostInstance>(null);
  const measure = (then: (anchor: Anchor) => void) => {
    const node = ref.current as (HostInstance & { measureInWindow?: unknown }) | null;
    if (!node || typeof node.measureInWindow !== "function") {
      return then({ x: 0, y: 0, width: 0, height: 0 });
    }
    node.measureInWindow((x, y, width, height) => then({ x, y, width, height }));
  };
  return { ref, measure };
}

/**
 * A menu of actions growing from the tile or row that opened it: a header naming the thing, one
 * row per action with its value or icon on the right, and a destructive action last in red. It
 * dims the screen lightly; tapping outside, Escape or Android's back button closes it.
 */
export function PopoverMenu({
  anchor,
  title,
  meta,
  items,
  onClose,
  label,
  maxRows,
  keepBelow = false,
}: {
  anchor: Anchor;
  title?: string;
  meta?: string;
  items: readonly MenuItem[];
  onClose: () => void;
  /** What a screen reader calls the menu, when it has no title. */
  label?: string;
  /** How many rows show before the list scrolls, such as 7.5 to show a row cut off. */
  maxRows?: number;
  /** Never covers its anchor or opens above it: its rows scroll in the room under it. */
  keepBelow?: boolean;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  const screen = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const ordered = [...items.filter((i) => !i.destructive), ...items.filter((i) => i.destructive)];
  const bands = ordered.filter((item, i) => item.apart && i > 0).length;
  const rows = ordered.length * ROW_HEIGHT + bands * BAND_HEIGHT;
  const cap = maxRows === undefined ? Infinity : maxRows * ROW_HEIGHT;
  const height = (title ? HEAD_HEIGHT : 0) + Math.min(rows, cap) + BORDERS;
  const place = menuPlacement(anchor, screen, height, { insets, keepBelow });
  const choosing = ordered.some((item) => item.checked !== undefined);
  return (
    <Modal transparent animationType="fade" onRequestClose={onClose} aria-label={title ?? label}>
      <View style={styles.overlay}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close menu"
          onPress={onClose}
          style={StyleSheet.absoluteFill}
        />
        <Enter
          distance={place.up ? -6 : 6}
          role="menu"
          aria-label={title ?? label}
          accessibilityViewIsModal
          style={[
            styles.menu,
            {
              width: place.width,
              right: place.right,
              maxHeight: place.maxHeight,
              ...(place.top !== undefined ? { top: place.top } : { bottom: place.bottom }),
            },
          ]}
        >
          {title ? (
            <View style={styles.head}>
              <Text accessibilityRole="header" style={styles.title} numberOfLines={1}>
                {title}
              </Text>
              {meta ? (
                <Text style={styles.meta} numberOfLines={1}>
                  {meta}
                </Text>
              ) : null}
            </View>
          ) : null}
          {/* A ScrollView shrinks to the menu's room, whatever height the text size gives it. */}
          <ScrollView style={cap < Infinity && { maxHeight: cap }} bounces={false}>
            {ordered.map((item, i) => {
              const ink = item.destructive ? c.danger : c.fg;
              const band = !!item.apart && i > 0;
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: two rows can share a label.
                <Fragment key={`${i}:${item.label}`}>
                  {band && <View style={styles.band} />}
                  <Tap
                    accessibilityRole={choosing ? "radio" : "menuitem"}
                    accessibilityState={{
                      disabled: !!item.disabled,
                      ...(choosing ? { checked: !!item.checked } : {}),
                    }}
                    {...(choosing ? { "aria-checked": !!item.checked } : {})}
                    accessibilityLabel={[item.label, item.value].filter(Boolean).join(", ")}
                    {...(item.hint ? { accessibilityHint: item.hint } : {})}
                    disabled={item.disabled}
                    onPress={() => {
                      haptic.select();
                      if (item.keepOpen) return item.onPress();
                      onClose();
                      // iOS can't show another sheet while this one is still closing.
                      if (Platform.OS === "ios") setTimeout(item.onPress, 320);
                      else item.onPress();
                    }}
                    scaleTo={0.99}
                    style={[
                      styles.item,
                      (i > 0 || title) && !band && styles.divider,
                      item.disabled && styles.off,
                    ]}
                  >
                    <Text style={[styles.itemLabel, { color: ink }]} numberOfLines={1}>
                      {item.label}
                    </Text>
                    <View style={styles.end}>
                      {item.value ? <Text style={styles.value}>{item.value}</Text> : null}
                      {item.icon?.(item.destructive ? c.danger : c.fg2)}
                      {item.checked ? <CheckIcon color={c.fg} size={18} strokeWidth={2.4} /> : null}
                    </View>
                  </Tap>
                </Fragment>
              );
            })}
          </ScrollView>
        </Enter>
      </View>
    </Modal>
  );
}

/**
 * The ⋯ tile that opens a menu, sized like the other header tiles. `items` is read when it is
 * tapped, so it can depend on the latest data. `icon` draws something other than ⋯ on the tile,
 * such as + for a menu of things to add.
 */
export function MoreButton({
  label,
  title,
  meta,
  items,
  icon,
  small = false,
}: {
  /** What it is for, for screen readers: "Workout options". */
  label: string;
  title?: string;
  meta?: string;
  items: readonly MenuItem[];
  /** Draws the tile's icon in the given ink and size, in place of ⋯. */
  icon?: (color: string, size: number) => ReactNode;
  /** A 36 pt tile, for a row or a folder heading (it still takes a 44 pt tap). */
  small?: boolean;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  const anchor = useAnchor();
  const [open, setOpen] = useState<Anchor | null>(null);
  return (
    <>
      <Tap
        ref={anchor.ref}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open !== null }}
        hitSlop={small ? 4 : 0}
        onPress={() => anchor.measure(setOpen)}
        scaleTo={0.92}
        style={[styles.tile, small && styles.small]}
      >
        {icon ? icon(c.fg2, small ? 18 : 20) : <MoreIcon color={c.fg2} size={small ? 18 : 20} />}
      </Tap>
      {open && (
        <PopoverMenu
          anchor={open}
          {...(title ? { title } : {})}
          {...(meta ? { meta } : {})}
          label={label}
          items={items}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}

const sheet = themedStyles((c) => ({
  overlay: { flex: 1, backgroundColor: `${c.bg}59` },
  menu: {
    position: "absolute",
    ...popupCard(c),
    overflow: "hidden",
  },
  head: { paddingTop: 13, paddingBottom: 11, paddingHorizontal: 16, gap: 5 },
  title: { ...type.rowTitle, fontSize: 15.5, color: c.fg },
  meta: { ...type.label, color: c.fg3 },
  item: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: ROW_HEIGHT,
    paddingLeft: 16,
    paddingRight: 14,
  },
  divider: { borderTopWidth: 1, borderTopColor: c.line },
  band: {
    height: BAND_HEIGHT,
    backgroundColor: c.bg,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: c.line,
  },
  off: { opacity: 0.35 },
  itemLabel: { ...type.body, flex: 1, minWidth: 0 },
  end: { flexDirection: "row", alignItems: "center", gap: 8 },
  value: { ...type.value, color: c.fg2 },
  tile: {
    width: touch,
    height: touch,
    borderRadius: radius.input,
    backgroundColor: c.s1,
    borderWidth: 1,
    borderColor: c.line,
    alignItems: "center",
    justifyContent: "center",
  },
  small: { width: 36, height: 36, borderRadius: 12 },
}));
