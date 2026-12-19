import { type Href, Link } from "expo-router";
import { StyleSheet, Text } from "react-native";
import { space, touch, type } from "../theme.ts";
import { ChevronIcon } from "./icons.tsx";
import { Tap } from "./tap.tsx";
import { themedStyles, useColors, useStyles } from "./themed.ts";

/**
 * The last row of a group that shows only the first few of something: "All exercises 48 ›",
 * opening the page with all of them. It reads like Weekly sets' fold, but points on instead of
 * down.
 */
export function MoreLink({
  href,
  label,
  count,
  accessibilityLabel,
}: {
  href: Href;
  label: string;
  count?: number;
  accessibilityLabel: string;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  return (
    <Link href={href} asChild>
      <Tap
        accessibilityRole="link"
        accessibilityLabel={accessibilityLabel}
        scaleTo={0.98}
        style={StyleSheet.flatten([styles.more, styles.divider])}
      >
        <Text style={styles.text}>{label}</Text>
        {count !== undefined && <Text style={styles.count}>{count}</Text>}
        <ChevronIcon color={c.fg3} size={12} strokeWidth={2} />
      </Tap>
    </Link>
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
}));
