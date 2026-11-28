import { jsonEqual } from "@leve/contract";
import {
  EQUIPMENT,
  type Equipment,
  EXERCISE_TYPES,
  type ExerciseType,
  isRepBased,
  MUSCLE_GROUPS,
  type MuscleGroup,
} from "@leve/core";
import { type ReactNode, useRef, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { type CustomExerciseDraft, choiceLabel } from "../data/custom-exercises.ts";
import { space, type as typeStyles } from "../theme.ts";
import { Button } from "./buttons.tsx";
import { ChoiceRow, SettingRow, ToggleRow } from "./choice-row.tsx";
import { TYPE_NAMES } from "./exercise-metrics.ts";
import { FieldError, TextField } from "./field.tsx";
import { Group } from "./group.tsx";
import { CheckIcon } from "./icons.tsx";
import { Chip, ChipRow } from "./search-field.tsx";
import { themedStyles, useColors, useStyles } from "./themed.ts";

/**
 * An exercise of the user's own: its name, then its type, equipment and primary muscle as rows that
 * open their lists, whether its volume counts the full bodyweight, and its secondary muscles as
 * chips. It creates a new exercise from a name alone, or edits one from its saved values; the type
 * is fixed once the exercise exists, so editing shows it without a list. `footer` goes under the
 * save button, for an action on the exercise itself; it is told whether the form has unsaved
 * changes.
 */
export function CustomExerciseForm({
  initial,
  saveLabel = "Create exercise",
  typeFixed = false,
  footer,
  onSave,
}: {
  initial: Partial<CustomExerciseDraft> & { name: string };
  saveLabel?: string;
  /** Shows the type as it is, with no way to change it. */
  typeFixed?: boolean;
  footer?: (changed: boolean) => ReactNode;
  onSave: (draft: CustomExerciseDraft) => void;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  const submitted = useRef(false);
  const [name, setName] = useState(initial.name);
  const [type, setType] = useState<ExerciseType>(initial.type ?? "weight_reps");
  const [equipment, setEquipment] = useState<Equipment>(initial.equipment ?? "none");
  const [primary, setPrimary] = useState<MuscleGroup>(initial.primaryMuscle ?? "other");
  const [secondary, setSecondary] = useState<MuscleGroup[]>(initial.secondaryMuscles ?? []);
  const [usesBodyweight, setUsesBodyweight] = useState(initial.usesBodyweight ?? false);
  const [error, setError] = useState("");
  const draft = (): CustomExerciseDraft => ({
    name,
    type,
    equipment,
    primaryMuscle: primary,
    secondaryMuscles: secondary,
    usesBodyweight: isRepBased(type) && usesBodyweight,
  });
  // What saving would change: the trimmed name, and the secondary muscles in any order.
  const comparable = ({ name, secondaryMuscles, ...rest }: CustomExerciseDraft) => ({
    ...rest,
    name: name.trim(),
    secondaryMuscles: [...secondaryMuscles].sort(),
  });
  const [opened] = useState(() => comparable(draft()));
  const changed = !jsonEqual(comparable(draft()), opened);
  const options = <T extends string>(values: readonly T[], nameOf: (value: T) => string) =>
    values.map((value) => ({ value, label: nameOf(value) }));
  return (
    // Scrolls inside the sheet, so the button stays reachable with the keyboard up; dragging the
    // form or tapping outside a field puts the keyboard away.
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.form}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
    >
      <View style={styles.name}>
        <TextField label="Exercise name" value={name} onChangeText={setName} />
      </View>
      <Group>
        {typeFixed ? (
          <SettingRow label="Exercise type" hint="Fixed after creation">
            <Text style={styles.value}>{TYPE_NAMES[type] ?? type}</Text>
          </SettingRow>
        ) : (
          <ChoiceRow
            label="Exercise type"
            hint="Fixed after creation"
            value={type}
            choices={options(EXERCISE_TYPES, (v) => TYPE_NAMES[v])}
            onChoose={setType}
          />
        )}
        <ChoiceRow
          label="Equipment"
          value={equipment}
          choices={options(EQUIPMENT, choiceLabel)}
          onChoose={setEquipment}
          divider
        />
        <ChoiceRow
          label="Primary muscle"
          value={primary}
          choices={options(MUSCLE_GROUPS, choiceLabel)}
          onChoose={(v) => {
            setPrimary(v);
            setSecondary(secondary.filter((m) => m !== v));
          }}
          divider
        />
        {isRepBased(type) && (
          <ToggleRow
            label="Count full bodyweight in volume"
            on={usesBodyweight}
            onChange={setUsesBodyweight}
            divider
          />
        )}
      </Group>
      <Group label="Secondary muscles" aside={String(secondary.length)}>
        <View style={styles.chips}>
          <ChipRow wrap label="Secondary muscles" style={styles.chipRow}>
            {MUSCLE_GROUPS.filter((m) => m !== primary).map((muscle) => (
              <Chip
                key={muscle}
                label={choiceLabel(muscle)}
                on={secondary.includes(muscle)}
                onPress={() =>
                  setSecondary(
                    secondary.includes(muscle)
                      ? secondary.filter((m) => m !== muscle)
                      : [...secondary, muscle],
                  )
                }
              />
            ))}
          </ChipRow>
        </View>
      </Group>
      <View style={styles.foot}>
        <FieldError message={error} />
        <Button
          rank="primary"
          label={saveLabel}
          icon={<CheckIcon color={c.bg} size={16} strokeWidth={2.4} />}
          onPress={() => {
            if (submitted.current) return;
            submitted.current = true;
            try {
              onSave(draft());
            } catch (e) {
              submitted.current = false;
              setError(e instanceof Error ? e.message : "Could not save the exercise.");
            }
          }}
        />
        {footer?.(changed)}
      </View>
    </ScrollView>
  );
}

const sheet = themedStyles((c) => ({
  scroll: { flex: 1 },
  form: { paddingTop: space.xs, paddingBottom: space.xl },
  name: { paddingHorizontal: space.xl, paddingBottom: space.lg },
  chips: { paddingVertical: 12 },
  chipRow: { paddingHorizontal: 12 },
  foot: { paddingHorizontal: 14, gap: space.sm },
  value: { ...typeStyles.value, fontSize: 12.5, color: c.fg2 },
}));
