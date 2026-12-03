import { useMemo, useState } from "react";
import { Text, View } from "react-native";
import { choiceLabel } from "../data/custom-exercises.ts";
import {
  type MuscleAmounts,
  type MuscleContribution,
  muscleStep,
  rankedMuscles,
  STRIP_CAP,
  stripNames,
} from "../model/muscle-map.ts";
import { type } from "../theme.ts";
import { ChevronIcon } from "./icons.tsx";
import { MuscleFigure } from "./muscle-figure.tsx";
import { Tap } from "./tap.tsx";
import { themedStyles, useColors, useStyles } from "./themed.ts";

/** A muscle amount as a short number: whole sets plainly, a half credit with its decimal. */
export function amountLabel(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

/** A number of sets in words, for a screen reader. */
const spokenSets = (value: number) => `${amountLabel(value)} ${value === 1 ? "set" : "sets"}`;

/** A screen reader's list of every muscle with its sets. */
export function spokenMuscles(rows: readonly [string, number][]): string {
  return rows.map(([group, value]) => `${choiceLabel(group)} ${spokenSets(value)}`).join(", ");
}

/**
 * A small figure beside the muscles a workout worked, most first. Past four muscles it names the
 * top three and how many more; with `expandable`, that count opens the whole list. With
 * `exercises` (the exercises behind each muscle), the whole strip opens a breakdown instead: every
 * muscle with its sets and the exercises that make them up. It draws a hairline above itself, to
 * sit under readouts in the same card. Nothing shows without sets.
 */
export function MuscleStrip({
  amounts,
  label = "Muscles · sets",
  height = 60,
  expandable = false,
  exercises,
}: {
  amounts: MuscleAmounts;
  label?: string;
  height?: number;
  expandable?: boolean;
  exercises?: ReadonlyMap<string, readonly MuscleContribution[]>;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  const [open, setOpen] = useState(false);
  const rows = useMemo(() => rankedMuscles(amounts), [amounts]);
  if (!rows.length) return null;
  const max = rows[0]?.[1] ?? 0;
  const breakdown = !!exercises;
  const { shown, more } = stripNames(rows, expandable && !breakdown && open);
  const heading = `${label}${rows.length > STRIP_CAP ? ` · ${rows.length}` : ""}`;
  const names = (
    <View style={styles.names}>
      {shown.map(([group, value]) => (
        <View
          key={group}
          style={styles.name}
          accessible={!breakdown}
          accessibilityLabel={`${choiceLabel(group)} ${spokenSets(value)}`}
        >
          <View
            style={[styles.swatch, { backgroundColor: c.muscle.ramp[muscleStep(value, max)] }]}
          />
          <Text style={styles.nameText}>
            {choiceLabel(group)} <Text style={styles.value}>{amountLabel(value)}</Text>
          </Text>
        </View>
      ))}
      {more > 0 && (breakdown || !expandable) ? (
        <Text style={styles.nameText}>+{more} more</Text>
      ) : null}
      {expandable && !breakdown && rows.length > STRIP_CAP ? (
        <Tap
          accessibilityRole="button"
          accessibilityLabel={open ? "Show fewer muscles" : `Show ${more} more muscles`}
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen(!open)}
          hitSlop={{ top: 11, bottom: 11, left: 4, right: 4 }}
          style={styles.more}
        >
          <Text style={styles.moreText}>{open ? "Fewer" : `+${more} more`}</Text>
        </Tap>
      ) : null}
    </View>
  );
  const figure = (
    <MuscleFigure
      amounts={amounts}
      height={height}
      gap={3}
      accessibilityLabel={breakdown ? "" : `Muscles worked: ${spokenMuscles(rows)}`}
    />
  );
  if (!exercises) {
    return (
      <View style={[styles.strip, styles.hairline]}>
        {figure}
        <View style={styles.text}>
          <Text style={styles.label}>{heading}</Text>
          {names}
        </View>
      </View>
    );
  }
  return (
    <View style={styles.hairline}>
      <Tap
        accessibilityRole="button"
        accessibilityLabel={`Muscles worked: ${spokenMuscles(rows)}`}
        accessibilityHint={open ? "Hides sets per muscle" : "Shows sets per muscle"}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        scaleTo={0.99}
        style={styles.strip}
      >
        {figure}
        <View style={styles.text}>
          <Text style={styles.label}>{heading}</Text>
          {open ? <Text style={styles.nameText}>Sets per muscle</Text> : names}
        </View>
        <View style={open && styles.flip}>
          <ChevronIcon direction="down" color={c.fg3} size={14} />
        </View>
      </Tap>
      {open && <MuscleBreakdown rows={rows} exercises={exercises} />}
    </View>
  );
}

/**
 * Every muscle a workout worked, most first: its shade, a bar against the most-worked muscle, its
 * sets, and the exercises behind them with what each added.
 */
function MuscleBreakdown({
  rows,
  exercises,
}: {
  rows: readonly [string, number][];
  exercises: ReadonlyMap<string, readonly MuscleContribution[]>;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  const max = rows[0]?.[1] ?? 0;
  const halves = rows.some(([group]) => exercises.get(group)?.some((row) => row.credit < row.sets));
  return (
    <View accessibilityRole="list" style={styles.breakdown}>
      {rows.map(([group, value]) => {
        const from = exercises.get(group) ?? [];
        const sources = from.map((row) => `${row.name} ${amountLabel(row.credit)}`).join(" · ");
        return (
          <View
            key={group}
            accessible
            accessibilityLabel={`${choiceLabel(group)}, ${spokenSets(value)}${
              from.length
                ? `, from ${from.map((row) => `${row.name} ${spokenSets(row.credit)}`).join(", ")}`
                : ""
            }`}
            style={styles.row}
          >
            <View style={styles.rowHead}>
              <View
                style={[
                  styles.rowSwatch,
                  { backgroundColor: c.muscle.ramp[muscleStep(value, max)] },
                ]}
              />
              <Text style={styles.rowName} numberOfLines={1}>
                {choiceLabel(group)}
              </Text>
              <View style={styles.track}>
                <View style={[styles.fill, { width: `${(value / max) * 100}%` }]} />
              </View>
              <Text style={styles.rowValue}>{amountLabel(value)}</Text>
            </View>
            {sources ? (
              <Text style={styles.sources} numberOfLines={2}>
                {sources}
              </Text>
            ) : null}
          </View>
        );
      })}
      {halves && (
        <Text style={styles.footnote}>
          Each counted set adds 1 to the muscles an exercise targets and 0.5 to the ones it also
          works.
        </Text>
      )}
    </View>
  );
}

const sheet = themedStyles((c) => ({
  hairline: { borderTopWidth: 1, borderTopColor: c.line },
  strip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingVertical: 12,
    paddingHorizontal: 16,
  },
  text: { flex: 1, minWidth: 0, gap: 7 },
  label: { ...type.label, color: c.fg3 },
  names: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 5 },
  name: { flexDirection: "row", alignItems: "center", gap: 6 },
  swatch: { width: 8, height: 8, borderRadius: 2 },
  nameText: { ...type.value, color: c.fg2 },
  value: { color: c.fg },
  more: {
    height: 22,
    paddingHorizontal: 8,
    marginVertical: -2,
    borderRadius: 7,
    borderWidth: 1,
    borderColor: c.line2,
    justifyContent: "center",
  },
  moreText: { ...type.value, fontSize: 11, color: c.fg },
  flip: { transform: [{ rotate: "180deg" }] },
  breakdown: { paddingBottom: 6 },
  row: {
    gap: 4,
    paddingVertical: 9,
    paddingHorizontal: 16,
    borderTopWidth: 1,
    borderTopColor: c.line,
  },
  rowHead: { flexDirection: "row", alignItems: "center", gap: 10 },
  rowSwatch: { width: 14, height: 10, borderRadius: 3 },
  rowName: { ...type.body, fontSize: 13.5, color: c.fg, width: 96 },
  track: { flex: 1, height: 6, borderRadius: 3, backgroundColor: c.s3, overflow: "hidden" },
  fill: { height: 6, borderRadius: 3, backgroundColor: c.fg },
  rowValue: { ...type.value, color: c.fg, minWidth: 36, textAlign: "right" },
  sources: { ...type.caption, fontSize: 12, color: c.fg3, paddingLeft: 24 },
  footnote: {
    ...type.caption,
    fontSize: 12,
    color: c.fg3,
    paddingTop: 10,
    paddingHorizontal: 16,
    borderTopWidth: 1,
    borderTopColor: c.line,
  },
}));
