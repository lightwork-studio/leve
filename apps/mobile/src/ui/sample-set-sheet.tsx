import type { WeightUnit } from "@leve/core";
import { Text, View } from "react-native";
import { PREVIOUS_CHOICES } from "../data/settings-actions.ts";
import type { Settings } from "../model/types.ts";
import { font, gutter, numeral, radius, space, type } from "../theme.ts";
import { BottomSheet } from "./bottom-sheet.tsx";
import { ChoiceRow, ToggleRow } from "./choice-row.tsx";
import { Group } from "./group.tsx";
import { type SampleRow, sampleRoutineLine, sampleSetRows } from "./live/sample-set.ts";
import { Banner } from "./notice.tsx";
import { SetChip } from "./set-chip.tsx";
import { themedStyles, useStyles } from "./themed.ts";

export const PREVIOUS_HINT = "Last time's values for each set";
export const TARGETS_HINT = "Routine goals under set values, weight until first logged";

/**
 * A sheet showing a made-up exercise as the live workout draws it, the first time and once logged,
 * with the two settings that change it. The rows follow the settings as they change. They are
 * hidden from screen readers, like the rest timer's preview; the settings' hints say the same.
 */
export function SampleSetSheet({
  previousValues,
  showTargets,
  unit,
  onPreviousValues,
  onShowTargets,
  problem,
  onDismissProblem,
  onClose,
}: {
  previousValues: Settings["previousValues"];
  showTargets: boolean;
  unit: WeightUnit;
  onPreviousValues: (value: Settings["previousValues"]) => void;
  onShowTargets: (on: boolean) => void;
  /** Why a change wasn't saved: the screen's banner is behind the sheet, so it shows here too. */
  problem: string | null;
  onDismissProblem: () => void;
  onClose: () => void;
}) {
  const styles = useStyles(sheet);
  const rows = sampleSetRows({ previousValues, showTargets, unit });
  return (
    <BottomSheet title="Sample set" close="x" onClose={onClose}>
      <View
        style={styles.card}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        aria-hidden
      >
        <Text style={styles.name}>Bench Press</Text>
        <Text style={styles.routine}>Push day · {sampleRoutineLine(unit)}</Text>
        <View style={styles.headRow}>
          <Text style={[styles.headCell, styles.setCol, styles.center]}>SET</Text>
          <Text style={[styles.headCell, styles.prevCol]}>PREVIOUS</Text>
          <Text style={[styles.headCell, styles.center, styles.weightCol]}>
            {unit.toUpperCase()}
          </Text>
          <Text style={[styles.headCell, styles.center, styles.repsCol]}>REPS</Text>
          <Text style={[styles.headCell, styles.center, styles.doneCol]}>DONE</Text>
        </View>
        {rows.map((row) => (
          <SampleSetRow key={row.label} row={row} />
        ))}
      </View>
      <Group>
        <ChoiceRow
          label="Previous values"
          hint={PREVIOUS_HINT}
          value={previousValues}
          choices={PREVIOUS_CHOICES}
          onChoose={onPreviousValues}
        />
        <ToggleRow
          label="Show targets"
          hint={TARGETS_HINT}
          on={showTargets}
          onChange={onShowTargets}
          divider
        />
      </Group>
      {problem && (
        <Banner
          label="Not saved"
          message={problem}
          onDismiss={onDismissProblem}
          style={styles.problem}
        />
      )}
    </BottomSheet>
  );
}

function SampleSetRow({ row }: { row: SampleRow }) {
  const styles = useStyles(sheet);
  return (
    <View>
      <View style={styles.tag}>
        <Text style={styles.headCell}>{row.label.toUpperCase()}</Text>
        {row.from && <Text style={styles.from}>from {row.from}</Text>}
      </View>
      <View style={styles.row}>
        <View style={[styles.setCol, styles.center]}>
          <SetChip type="normal" number={1} />
        </View>
        <Text style={[styles.prev, styles.prevCol]} numberOfLines={1}>
          {row.previous}
        </Text>
        {row.cells.map((cell) => (
          <View
            key={cell.metric}
            style={[styles.cell, cell.metric === "weight" ? styles.weightCol : styles.repsCol]}
          >
            <Text numberOfLines={1} style={styles.value}>
              {cell.text}
            </Text>
            {cell.target && (
              <Text numberOfLines={1} style={styles.target}>
                {cell.target}
              </Text>
            )}
            <View style={[styles.rule, cell.target && styles.ruleWithTarget]} />
          </View>
        ))}
        <View style={[styles.doneCol, styles.center]}>
          <View style={styles.check} />
        </View>
      </View>
    </View>
  );
}

// Sizes follow the live workout's set rows (app/workout/active.tsx), so the sample looks the same.
const sheet = themedStyles((c) => ({
  card: {
    marginHorizontal: gutter.group,
    marginBottom: 22,
    paddingTop: space.md,
    paddingHorizontal: space.sm,
    paddingBottom: space.sm,
    backgroundColor: c.s1,
    borderWidth: 1,
    borderColor: c.line,
    borderRadius: radius.card,
  },
  name: { ...type.rowTitle, color: c.fg, paddingHorizontal: space.sm },
  routine: { ...type.meta, color: c.fg3, paddingHorizontal: space.sm, marginTop: 3 },
  headRow: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 28, marginTop: 6 },
  headCell: { ...type.labelSmall, color: c.fg3 },
  center: { textAlign: "center", alignItems: "center" },
  setCol: { width: 44, paddingLeft: 6 },
  prevCol: { flex: 1, minWidth: 0 },
  weightCol: { width: 72 },
  repsCol: { width: 50 },
  doneCol: { width: 46 },
  tag: {
    flexDirection: "row",
    alignItems: "baseline",
    gap: 6,
    paddingTop: space.sm,
    paddingHorizontal: 6,
  },
  from: { ...font.mono, fontSize: 10, lineHeight: 13, color: c.fg3 },
  row: { flexDirection: "row", alignItems: "center", gap: 4, minHeight: 52 },
  prev: { ...font.mono, fontSize: 12, color: c.fg3 },
  cell: { height: 44, alignItems: "center", justifyContent: "center" },
  value: { ...numeral(24, "300"), color: c.fg3 },
  target: { ...font.mono, fontSize: 10, lineHeight: 12, color: c.fg2 },
  rule: {
    position: "absolute",
    left: 13,
    right: 13,
    bottom: 5,
    borderBottomWidth: 1,
    borderStyle: "dashed",
    borderColor: c.line2,
  },
  ruleWithTarget: { bottom: 16 },
  problem: { marginHorizontal: gutter.group, marginTop: -10 },
  check: { width: 36, height: 36, borderRadius: 11, borderWidth: 1.5, borderColor: c.line2 },
}));
