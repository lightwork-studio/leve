import { StyleSheet, Text, View } from "react-native";
import { space, touch, type } from "../theme.ts";
import { ChevronIcon } from "./icons.tsx";
import { Tap } from "./tap.tsx";
import { themedStyles, useColors, useStyles } from "./themed.ts";

/**
 * The last row of a list that shows its top few until opened: "All 12 muscles +7 ⌄", then
 * "Top 5 only ⌃" once every row is listed.
 */
export function ListFold({
  open,
  total,
  hidden,
  top,
  noun,
  onToggle,
}: {
  open: boolean;
  /** How many rows the open list has. */
  total: number;
  /** How many rows opening it adds. */
  hidden: number;
  /** How many rows show while it is closed. */
  top: number;
  /** What the rows are, in the plural. */
  noun: string;
  onToggle: () => void;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  return (
    <Tap
      accessibilityRole="button"
      accessibilityLabel={open ? `Show the top ${top} ${noun} only` : `Show all ${total} ${noun}`}
      accessibilityState={{ expanded: open }}
      onPress={onToggle}
      scaleTo={0.98}
      style={StyleSheet.flatten([styles.more, styles.divider])}
    >
      <Text style={styles.text}>{open ? `Top ${top} only` : `All ${total} ${noun}`}</Text>
      {open ? null : <Text style={styles.count}>+{hidden}</Text>}
      <View style={open ? styles.flip : null}>
        <ChevronIcon direction="down" color={c.fg3} size={12} strokeWidth={2} />
      </View>
    </Tap>
  );
}

const sheet = themedStyles((c) => ({
  more: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: space.sm,
    minHeight: touch,
  },
  divider: { borderTopWidth: 1, borderTopColor: c.line },
  text: { ...type.action, color: c.fg2 },
  count: { ...type.action, color: c.fg3 },
  flip: { transform: [{ rotate: "180deg" }] },
}));
