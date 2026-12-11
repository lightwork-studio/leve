import { Text, View } from "react-native";
import type { RoutineUpdate } from "../data/routine-update.ts";
import type { Settings } from "../model/types.ts";
import { space, type } from "../theme.ts";
import { Segmented } from "./chart-controls.tsx";
import { outOfReach } from "./focus.ts";
import { Group } from "./group.tsx";
import { changeDetail, nameOf, plural } from "./routine-change-text.ts";
import { themedStyles, useStyles } from "./themed.ts";

const MARK = { added: "+", removed: "–", skipped: "=", changed: "~" } as const;
const TAG = { added: "New", removed: "Removed" } as const;
/** A detail line as words, for VoiceOver: "60 kg × 8 → 62.5 kg × 8" as "60 kg by 8 to 62.5 kg by 8". */
const spoken = (detail: string) =>
  detail.replaceAll(" → ", " to ").replaceAll(" × ", " by ").replaceAll("–", " to ");

const SPOKEN = { added: "added", removed: "removed", skipped: "skipped", changed: "changed" };

/**
 * The routine's changes, one row per exercise that changes or was skipped, in its new order. With
 * the update off (Keep), the rows fade: they show what saving would leave out.
 */
export function RoutineChanges({
  update,
  on,
  settings,
}: {
  update: RoutineUpdate;
  on: boolean;
  settings: Settings;
}) {
  const styles = useStyles(sheet);
  return (
    <Group
      label={`Changes to ${update.title}`}
      footnote={on ? undefined : `${update.title} stays as it is.`}
    >
      {update.exercises.map((change, i) => {
        const name = nameOf(change);
        const detail = changeDetail(change, settings);
        const tag = change.kind === "added" || change.kind === "removed" ? TAG[change.kind] : null;
        return (
          <View
            key={`${change.kind}-${(change.kind === "added" || change.kind === "changed" ? change.after : change.before).id}`}
            accessible
            accessibilityLabel={`${name}, ${SPOKEN[change.kind]}, ${spoken(detail)}${on ? "" : ", not saved"}`}
            style={[styles.row, i > 0 && styles.divider, !on && styles.off]}
          >
            <Text
              style={[styles.mark, change.kind === "added" && styles.strong]}
              importantForAccessibility="no"
            >
              {MARK[change.kind]}
            </Text>
            <View style={styles.main}>
              <View style={styles.nameLine}>
                <Text
                  style={[
                    styles.name,
                    change.kind === "skipped" && styles.quiet,
                    change.kind === "removed" && styles.struck,
                  ]}
                  numberOfLines={1}
                >
                  {name}
                </Text>
                {tag && (
                  <Text style={[styles.tag, change.kind === "added" && styles.strong]}>{tag}</Text>
                )}
              </View>
              <Text style={[styles.detail, change.kind === "skipped" && styles.quiet]}>
                {detail}
              </Text>
            </View>
          </View>
        );
      })}
    </Group>
  );
}

/**
 * Update or keep the routine, right above Save: the routine's name, what updating it changes, and
 * the choice.
 */
export function RoutineChoice({
  update,
  on,
  onChange,
  disabled = false,
}: {
  update: RoutineUpdate;
  on: boolean;
  onChange: (on: boolean) => void;
  /** While saving: the choice it saves with can't change anymore. */
  disabled?: boolean;
}) {
  const styles = useStyles(sheet);
  const changed = update.exercises.filter(({ kind }) => kind !== "skipped").length;
  const skipped = update.exercises.length - changed;
  const what = on
    ? [
        plural(changed, "change", "changes"),
        skipped > 0 && `${plural(skipped, "skipped stays", "skipped stay")}`,
      ]
        .filter(Boolean)
        .join(" · ")
    : "stays as it is";
  return (
    <View
      style={styles.choice}
      pointerEvents={disabled ? "none" : "auto"}
      {...outOfReach(disabled)}
    >
      <View style={styles.choiceHead}>
        <Text style={[styles.label, styles.shrink]} numberOfLines={1}>
          {update.title}
        </Text>
        <Text style={styles.what}>{what}</Text>
      </View>
      <Segmented
        kind="choice"
        label={`Update ${update.title} or keep it as it is`}
        options={[
          { value: "update", label: "Update" },
          { value: "keep", label: "Keep" },
        ]}
        value={on ? "update" : "keep"}
        onChange={(value) => onChange(value === "update")}
      />
    </View>
  );
}

const sheet = themedStyles((c) => ({
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: space.sm,
    paddingVertical: 10,
    paddingLeft: 12,
    paddingRight: space.lg,
  },
  divider: { borderTopWidth: 1, borderTopColor: c.line },
  off: { opacity: 0.38 },
  mark: { ...type.meta, width: 16, textAlign: "center", lineHeight: 19, color: c.fg3 },
  strong: { color: c.fg },
  main: { flex: 1, minWidth: 0 },
  nameLine: { flexDirection: "row", alignItems: "baseline", gap: space.sm },
  name: { ...type.body, fontSize: 14.5, lineHeight: 19, color: c.fg, flexShrink: 1 },
  quiet: { color: c.fg3 },
  struck: { color: c.fg2, textDecorationLine: "line-through" },
  tag: { ...type.labelSmall, marginLeft: "auto", color: c.fg3 },
  detail: { ...type.meta, color: c.fg2, marginTop: 2 },
  choice: { gap: space.sm },
  choiceHead: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    gap: space.md,
    paddingHorizontal: 6,
  },
  label: { ...type.label, color: c.fg3 },
  shrink: { flexShrink: 1 },
  what: { ...type.meta, color: c.fg2 },
}));
