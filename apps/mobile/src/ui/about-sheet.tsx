import { Text, View } from "react-native";
import { gutter, space, type } from "../theme.ts";
import { BottomSheet } from "./bottom-sheet.tsx";
import { themedStyles, useStyles } from "./themed.ts";

/** A mark the key draws: Weekly sets' bar, shading or tick, or a figure as it reads beside a row. */
export type AboutMark = "sets" | "pace" | "average" | { figure: string };

export interface AboutKeyItem {
  mark: AboutMark;
  text: string;
}

/**
 * What a Progress group shows and how it counts, opened from the ⓘ on its label line: an optional
 * key that draws each mark beside what it means, then a few short paragraphs. It drags down to
 * close from anywhere on it, as it holds nothing to press.
 */
export function AboutSheet({
  title,
  marks = [],
  paragraphs,
  onClose,
}: {
  title: string;
  marks?: readonly AboutKeyItem[];
  paragraphs: readonly string[];
  onClose: () => void;
}) {
  const styles = useStyles(sheet);
  return (
    <BottomSheet title={title} close="x" onClose={onClose} dragAnywhere>
      <View style={styles.body}>
        {marks.length > 0 && (
          <View style={styles.key} accessibilityRole="list">
            {marks.map((item) => (
              <View key={item.text} style={styles.keyRow} accessible>
                <View style={styles.markCell}>
                  <KeyMark mark={item.mark} />
                </View>
                <Text selectable={false} style={styles.keyText}>
                  {item.text}
                </Text>
              </View>
            ))}
          </View>
        )}
        {/* Not selectable: on the web a mouse drag on selectable text selects it, which ends the
            drag that closes the sheet. */}
        {paragraphs.map((text) => (
          <Text key={text} selectable={false} style={styles.paragraph}>
            {text}
          </Text>
        ))}
      </View>
    </BottomSheet>
  );
}

/** One mark as Weekly sets draws it, on a short track of its own. */
function KeyMark({ mark }: { mark: AboutMark }) {
  const styles = useStyles(sheet);
  if (typeof mark === "object") {
    return (
      <Text selectable={false} style={styles.figure} aria-hidden>
        {mark.figure}
      </Text>
    );
  }
  return (
    <View style={styles.track} aria-hidden importantForAccessibility="no-hide-descendants">
      {mark === "sets" && <View style={[styles.fill, styles.sets]} />}
      {mark === "pace" && <View style={[styles.fill, styles.pace]} />}
      {mark === "average" && (
        <View style={styles.tick}>
          <View style={styles.tickMark} />
        </View>
      )}
    </View>
  );
}

// The marks use Weekly sets' own sizes and colours (weekly-sets.tsx), so they read as the same.
const sheet = themedStyles((c) => ({
  body: { paddingHorizontal: gutter.screen, paddingBottom: space.md, gap: space.md },
  key: { gap: space.md, paddingBottom: space.sm },
  keyRow: { flexDirection: "row", alignItems: "center", gap: space.md },
  markCell: { width: 64, alignItems: "center" },
  keyText: { ...type.body, fontSize: 15, color: c.fg, flex: 1, minWidth: 0 },
  paragraph: { ...type.body, fontSize: 15, color: c.fg2 },
  figure: { ...type.value, color: c.fg },
  track: { width: 64, height: 6, borderRadius: 3, backgroundColor: c.s3 },
  fill: { position: "absolute", left: 0, top: 0, bottom: 0, borderRadius: 3 },
  sets: { width: "55%", backgroundColor: c.fg },
  pace: { width: "70%", backgroundColor: c.bar },
  tick: {
    position: "absolute",
    left: "80%",
    top: -4,
    width: 6,
    height: 14,
    marginLeft: -3,
    alignItems: "center",
    borderRadius: 2,
    // The sliver is the sheet's colour, as it is the card's on Progress.
    backgroundColor: c.bg,
  },
  tickMark: { width: 2, height: 14, borderRadius: 1, backgroundColor: c.fg2 },
}));
