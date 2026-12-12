import type { ReactNode } from "react";
import { Text, View } from "react-native";
import type { ExerciseChange, RoutineUpdate } from "../data/routine-update.ts";
import type { Settings } from "../model/types.ts";
import { space, type } from "../theme.ts";
import { Segmented } from "./chart-controls.tsx";
import { outOfReach } from "./focus.ts";
import { Group } from "./group.tsx";
import { CheckIcon } from "./icons.tsx";
import { changeDetail, keptDetail, nameOf, planLabel, plural } from "./routine-change-text.ts";
import { Tap } from "./tap.tsx";
import { themedStyles, useColors, useStyles } from "./themed.ts";

const MARK = { added: "+", removed: "–", changed: "~" } as const;
const TAG = { added: "New", removed: "Removed" } as const;
/** A detail line as words, for VoiceOver: "60 kg × 8 → 62.5 kg × 8" as "60 kg by 8 to 62.5 kg by 8". */
const spoken = (detail: string) =>
  detail.replaceAll(" → ", " to ").replaceAll(" × ", " by ").replaceAll("–", " to ");

const SPOKEN = { added: "added", removed: "removed", changed: "changed" };

/**
 * The routine's changes, one row per exercise that changes, in its new order. A replaced exercise
 * shows as its removed and added rows bundled under one Replaced tag. With the update off (Keep),
 * the rows fade: they show what saving would leave out.
 *
 * Choose (in the header) shows a tick on each row; tapping a row leaves its change out or takes it
 * back, with its superset partners' (see partnerKeys), and Done hides the ticks again. A change left out fades and says what the routine keeps.
 * What is ticked is what saves, whether or not Done was tapped.
 */
export function RoutineChanges({
  update,
  on,
  settings,
  left,
  choosing,
  onChoosing,
  onToggle,
}: {
  update: RoutineUpdate;
  on: boolean;
  settings: Settings;
  /** The keys of the changes left out. */
  left: ReadonlySet<string>;
  /** The ticks are showing. */
  choosing: boolean;
  onChoosing: (choosing: boolean) => void;
  onToggle: (key: string) => void;
}) {
  const styles = useStyles(sheet);
  const ticks = on && choosing;
  return (
    <Group
      label={`Changes to ${update.title}`}
      action={
        on ? (
          <Tap
            accessibilityRole="button"
            accessibilityLabel={
              choosing ? "Done choosing changes" : `Choose which changes ${update.title} takes`
            }
            hitSlop={12}
            onPress={() => onChoosing(!choosing)}
          >
            <Text style={styles.action}>{choosing ? "Done" : "Choose"}</Text>
          </Tap>
        ) : undefined
      }
      footnote={on ? undefined : `${update.title} stays as it is.`}
    >
      {update.exercises.map((change, i) => {
        const picked = on && !left.has(change.key);
        return (
          <ChangeRow
            key={change.key}
            change={change}
            title={update.title}
            settings={settings}
            on={on}
            picked={picked}
            ticks={ticks}
            divider={i > 0}
            onToggle={() => onToggle(change.key)}
          />
        );
      })}
    </Group>
  );
}

function ChangeRow({
  change,
  title,
  settings,
  on,
  picked,
  ticks,
  divider,
  onToggle,
}: {
  change: ExerciseChange;
  title: string;
  settings: Settings;
  on: boolean;
  picked: boolean;
  ticks: boolean;
  divider: boolean;
  onToggle: () => void;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  // Under Keep the rows show what saving leaves out; a change left out says what stays.
  const kept = on && !picked;
  let body: ReactNode;
  let spokenText: string;
  if (change.kind === "replaced") {
    const was = kept ? keptDetail(change, title, settings) : planLabel(change.before, settings);
    const now = kept ? `Not added to ${title}` : changeDetail(change, settings);
    spokenText = `${change.before.exerciseName} replaced by ${change.after.exerciseName}, ${spoken(now)}`;
    body = (
      <View style={styles.main}>
        <View style={styles.line}>
          <View style={styles.markColumn}>
            <Text style={styles.mark} importantForAccessibility="no">
              –
            </Text>
            <View style={styles.hairline} />
          </View>
          <View style={[styles.text, styles.pairTop]}>
            <View style={styles.nameLine}>
              <Text style={[styles.name, !kept && styles.struck]} numberOfLines={1}>
                {change.before.exerciseName}
              </Text>
              <Text style={[styles.tag, styles.strong]}>Replaced</Text>
            </View>
            <Text style={styles.detail}>{was}</Text>
          </View>
        </View>
        <View style={styles.line}>
          <View style={styles.markColumn}>
            <View style={styles.hairlineEnd} />
            <Text style={[styles.mark, styles.strong]} importantForAccessibility="no">
              +
            </Text>
          </View>
          <View style={[styles.text, styles.pairBottom]}>
            <Text style={styles.name} numberOfLines={1}>
              {change.after.exerciseName}
            </Text>
            <Text style={styles.detail}>{now}</Text>
          </View>
        </View>
      </View>
    );
  } else {
    const name = nameOf(change);
    const detail = kept ? keptDetail(change, title, settings) : changeDetail(change, settings);
    const tag = change.kind === "added" || change.kind === "removed" ? TAG[change.kind] : null;
    spokenText = `${name}, ${SPOKEN[change.kind]}, ${spoken(detail)}`;
    body = (
      <View style={[styles.main, styles.line, styles.single]}>
        <View style={styles.markColumn}>
          <Text
            style={[styles.mark, change.kind === "added" && styles.strong]}
            importantForAccessibility="no"
          >
            {MARK[change.kind]}
          </Text>
        </View>
        <View style={styles.text}>
          <View style={styles.nameLine}>
            <Text
              style={[styles.name, change.kind === "removed" && !kept && styles.struck]}
              numberOfLines={1}
            >
              {name}
            </Text>
            {tag && (
              <Text style={[styles.tag, change.kind === "added" && styles.strong]}>{tag}</Text>
            )}
          </View>
          <Text style={styles.detail}>{detail}</Text>
        </View>
      </View>
    );
  }
  const rowStyle = [styles.row, divider && styles.divider];
  const content = <View style={[styles.fill, !picked && styles.off]}>{body}</View>;
  if (!ticks)
    return (
      <View
        accessible
        accessibilityLabel={`${spokenText}${picked ? "" : ", not saved"}`}
        style={rowStyle}
      >
        {content}
      </View>
    );
  return (
    <Tap
      accessibilityRole="checkbox"
      accessibilityState={{ checked: picked }}
      accessibilityLabel={spokenText}
      onPress={onToggle}
      scaleTo={0.98}
      style={rowStyle}
    >
      {content}
      <View style={[styles.tick, picked && styles.ticked]}>
        {picked && <CheckIcon color={c.bg} size={13} strokeWidth={2.8} />}
      </View>
    </Tap>
  );
}

/**
 * Update or keep the routine, right above Save: the routine's name, what updating it changes, and
 * the choice, Keep first.
 */
export function RoutineChoice({
  update,
  on,
  picked,
  onChange,
  disabled = false,
}: {
  update: RoutineUpdate;
  on: boolean;
  /** How many of the changes are ticked. */
  picked: number;
  onChange: (on: boolean) => void;
  /** While saving: the choice it saves with can't change anymore. */
  disabled?: boolean;
}) {
  const styles = useStyles(sheet);
  const total = update.exercises.length;
  const what = !on
    ? "stays as it is"
    : picked < total
      ? `${picked} of ${plural(total, "change", "changes")}`
      : plural(total, "change", "changes");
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
        label={`Keep ${update.title} as it is or update it`}
        options={[
          { value: "keep", label: "Keep" },
          { value: "update", label: "Update" },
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
    alignItems: "center",
    gap: space.md,
    paddingLeft: 12,
    paddingRight: space.lg,
  },
  divider: { borderTopWidth: 1, borderTopColor: c.line },
  fill: { flex: 1, minWidth: 0 },
  off: { opacity: 0.38 },
  main: { flex: 1, minWidth: 0 },
  line: { flexDirection: "row", alignItems: "stretch", gap: space.sm },
  single: { paddingVertical: 10 },
  markColumn: { width: 16, alignItems: "center" },
  mark: { ...type.meta, width: 16, textAlign: "center", lineHeight: 19, color: c.fg3 },
  hairline: { flex: 1, width: 1, marginTop: 3, backgroundColor: c.line2 },
  hairlineEnd: { height: 4, width: 1, backgroundColor: c.line2 },
  text: { flex: 1, minWidth: 0 },
  pairTop: { paddingTop: 10, paddingBottom: 4 },
  pairBottom: { paddingTop: 4, paddingBottom: 10 },
  strong: { color: c.fg },
  nameLine: { flexDirection: "row", alignItems: "baseline", gap: space.sm },
  name: { ...type.body, fontSize: 14.5, lineHeight: 19, color: c.fg, flexShrink: 1 },
  struck: { color: c.fg2, textDecorationLine: "line-through" },
  tag: { ...type.labelSmall, marginLeft: "auto", color: c.fg3 },
  detail: { ...type.meta, color: c.fg2, marginTop: 2 },
  tick: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    borderColor: c.line2,
    alignItems: "center",
    justifyContent: "center",
  },
  ticked: { backgroundColor: c.fg, borderColor: c.fg },
  action: { ...type.label, color: c.fg },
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
