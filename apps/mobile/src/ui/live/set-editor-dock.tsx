import type { SetType } from "@leve/core";
import { Text, View } from "react-native";
import { font, radius, type } from "../../theme.ts";
import { ChevronIcon, TrashIcon } from "../icons.tsx";
import { setTypeNames } from "../set-type-choices.tsx";
import { Tap } from "../tap.tsx";
import { themedStyles, useColors, useStyles } from "../themed.ts";
import { DoneButton, SetMarker } from "./dock.tsx";

/** The type track's height, and the tiles' least: a 44 pt target inside each. */
const CONTROL = 50;

/**
 * The dock as one set's editor, opened from the set's number: its type, its effort, and Remove
 * set. Picking a type applies it and returns the dock to logging; Done returns without changing
 * anything. Values are changed in the set's row.
 */
export function SetEditorDock({
  chip,
  logged,
  exercise,
  detail,
  value,
  onType,
  effort,
  onRemove,
  onDone,
}: {
  chip: string;
  logged: boolean;
  exercise: string;
  /** "Set 2 · logged · 92.5 × 8" */
  detail: string;
  value: SetType;
  onType: (type: SetType) => void;
  /** The set's effort as a tile: its scale ("RIR"), the value it has, and what opens its picker. */
  effort?: { name: string; value: string | null; label: string; onPress: () => void } | undefined;
  onRemove: () => void;
  onDone: () => void;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  return (
    <View
      role="group"
      aria-label={`${detail.split(" · ")[0]} of ${exercise}`}
      style={styles.editor}
    >
      <View style={styles.head}>
        <View style={styles.target}>
          <SetMarker label={chip} logged={logged} />
          <View style={styles.text}>
            <Text style={styles.exercise} numberOfLines={1}>
              {exercise}
            </Text>
            <Text style={styles.detail} numberOfLines={1}>
              {detail}
            </Text>
          </View>
        </View>
        <DoneButton label="Done with this set" onPress={onDone} />
      </View>
      <Text style={styles.label}>Set type</Text>
      <View accessibilityRole="radiogroup" accessibilityLabel="Set type" style={styles.types}>
        {(Object.keys(setTypeNames) as SetType[]).map((kind) => {
          const on = kind === value;
          return (
            <Tap
              key={kind}
              accessibilityRole="radio"
              accessibilityState={{ checked: on }}
              onPress={() => onType(kind)}
              scaleTo={0.97}
              style={[styles.type, on && styles.typeOn]}
            >
              <Text style={[styles.typeText, on && styles.typeTextOn]} numberOfLines={1}>
                {setTypeNames[kind]}
              </Text>
            </Tap>
          );
        })}
      </View>
      <View style={styles.actions}>
        {effort && (
          <Tap
            accessibilityRole="button"
            accessibilityLabel={effort.label}
            accessibilityValue={{ text: effort.value ?? "Empty" }}
            onPress={effort.onPress}
            scaleTo={0.98}
            style={[styles.tile, styles.effort]}
          >
            <Text style={styles.effortName}>{effort.name}</Text>
            <View style={styles.effortEnd}>
              <Text style={[styles.effortValue, effort.value === null && styles.effortEmpty]}>
                {effort.value ?? "–"}
              </Text>
              <ChevronIcon color={c.fg3} size={16} />
            </View>
          </Tap>
        )}
        <Tap
          accessibilityRole="button"
          onPress={onRemove}
          scaleTo={0.98}
          style={[styles.tile, styles.remove]}
        >
          <TrashIcon color={c.danger} size={16} />
          <Text style={styles.removeText}>Remove set</Text>
        </Tap>
      </View>
    </View>
  );
}

const sheet = themedStyles((c) => ({
  editor: { paddingTop: 2, paddingBottom: 4 },
  head: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingHorizontal: 4,
    paddingBottom: 14,
  },
  target: { flexDirection: "row", alignItems: "center", gap: 9, flex: 1, minWidth: 0 },
  text: { flex: 1, minWidth: 0, gap: 4 },
  exercise: { ...type.rowTitle, fontSize: 14.5, lineHeight: 17, color: c.fg },
  detail: { ...type.label, color: c.fg3 },
  label: { ...type.label, color: c.fg3, paddingHorizontal: 4, paddingBottom: 8 },
  types: {
    flexDirection: "row",
    height: CONTROL,
    padding: 3,
    borderRadius: radius.input,
    borderWidth: 1,
    borderColor: c.line,
    backgroundColor: c.s2,
  },
  type: {
    flex: 1,
    minWidth: 0,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4,
  },
  typeOn: { backgroundColor: c.fg },
  typeText: {
    ...type.action,
    fontSize: 11.5,
    letterSpacing: 0.1,
    textTransform: "none",
    color: c.fg3,
  },
  typeTextOn: { color: c.bg },
  actions: { flexDirection: "row", gap: 8, marginTop: 8 },
  tile: {
    flex: 1,
    minWidth: 0,
    minHeight: CONTROL,
    flexDirection: "row",
    alignItems: "center",
    borderRadius: radius.input,
    borderWidth: 1,
    borderColor: c.line,
    backgroundColor: c.s2,
  },
  effort: { justifyContent: "space-between", paddingLeft: 14, paddingRight: 10 },
  effortName: { ...type.action, color: c.fg2 },
  effortEnd: { flexDirection: "row", alignItems: "center", gap: 4 },
  effortValue: { ...font.monoSemi, fontSize: 15, color: c.fg },
  effortEmpty: { color: c.fg3 },
  remove: { justifyContent: "center", gap: 8, paddingHorizontal: 12 },
  removeText: { ...type.action, color: c.danger },
}));
