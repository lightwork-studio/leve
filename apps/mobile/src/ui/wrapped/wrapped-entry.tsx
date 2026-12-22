import { router, useIsFocused } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { Platform, Text, View } from "react-native";
import { useAppData } from "../../data/app-data.tsx";
import { trainedIn } from "../../data/read.ts";
import { snoozeWrapped, useWrappedSeen, useWrappedSnoozed } from "../../data/wrapped-seen.ts";
import { wrappedHintDue, wrappedYear } from "../../model/year-wrapped.ts";
import { numeral, radius, space, type } from "../../theme.ts";
import { Button } from "../buttons.tsx";
import { Dialog } from "../dialog.tsx";
import { haptic } from "../haptics.ts";
import { ChevronIcon, PlayIcon } from "../icons.tsx";
import { useOpenModals } from "../modal.tsx";
import { Tap } from "../tap.tsx";
import { themedStyles, useColors, useStyles } from "../themed.ts";
import { useNow } from "../use-now.ts";

/** Opens the year in review. */
export function openWrapped(year: number) {
  haptic.tap();
  router.push({ pathname: "/wrapped", params: { year: String(year) } });
}

/**
 * `year` when it has a finished workout to show, else null. Read again when finished workouts
 * change or the year does, not every time the clock moves.
 */
function useTrainedYear(year: number | null, now: number): number | null {
  const { store, historyVersion } = useAppData();
  // biome-ignore lint/correctness/useExhaustiveDependencies: historyVersion marks finished workouts changing; now only bounds the year.
  return useMemo(
    () => (year !== null && trainedIn(store, year, now) ? year : null),
    [store, historyVersion, year],
  );
}

/**
 * The way in to the year in review, on Progress from December through January: a card with the
 * year, marked new until it has been opened.
 */
export function WrappedCard({ today }: { today: number }) {
  const styles = useStyles(sheet);
  const c = useColors();
  // Today's own workouts count too, so the clock, not the day's start, bounds the year.
  const year = useTrainedYear(wrappedYear(today), Date.now());
  const seen = useWrappedSeen(year);
  if (year === null) return null;
  return (
    <Tap
      accessibilityRole="button"
      accessibilityLabel={`Your ${year} in Leve. Year in review${seen ? "" : ", new"}.`}
      onPress={() => openWrapped(year)}
      scaleTo={0.98}
      style={styles.card}
    >
      <View style={styles.stripes} pointerEvents="none">
        <View style={[styles.stripe, { backgroundColor: c.commit }]} />
        <View style={[styles.stripe, { backgroundColor: c.record }]} />
        <View style={[styles.stripe, { backgroundColor: c.fg }]} />
      </View>
      <Text style={styles.year}>{year}</Text>
      <View style={styles.text}>
        <View style={styles.labelRow}>
          <Text style={styles.label}>Year in review</Text>
          {seen ? null : <Text style={styles.new}>New</Text>}
        </View>
        <Text style={styles.title}>Your {year} in Leve</Text>
      </View>
      <ChevronIcon color={c.fg2} size={18} />
    </Tap>
  );
}

/** How long after the tabs show before the reminder rises, so it doesn't meet you at the door. */
const HINT_DELAY_MS = 1200;

/**
 * In the last days of the year, a pop-up that says the year in review is ready, until it has been
 * opened. Later puts it off until the next day.
 */
export function WrappedHint() {
  const styles = useStyles(sheet);
  const c = useColors();
  const now = useNow();
  // Only over the tabs themselves: not over a screen or the workout opened from them.
  const focused = useIsFocused();
  const seen = useWrappedSeen(wrappedYear(now));
  const snoozed = useWrappedSnoozed();
  // The history is looked at only once the date, seen and snoozed all call for the reminder.
  const year = useTrainedYear(focused ? wrappedHintDue(now, seen, snoozed) : null, now);
  const due = year !== null;
  // It waits for any sheet, menu or dialog to close, and never comes up over one.
  const quiet = useOpenModals() === 0;
  const [ready, setReady] = useState(false);
  // Play takes the dialog away first: iOS can't present the year in review over a leaving modal.
  const [leaving, setLeaving] = useState(false);
  // Only a dismissal Play asked for opens it, never the one after Later.
  const playing = useRef(false);
  useEffect(() => {
    if (!due) {
      setLeaving(false);
      playing.current = false;
      return setReady(false);
    }
    // Once up, its own dialog counts as open, so only the wait before it asks for quiet.
    if (ready || !quiet) return;
    const timer = setTimeout(() => setReady(true), HINT_DELAY_MS);
    return () => clearTimeout(timer);
  }, [due, quiet, ready]);
  if (!due || !ready || year === null) return null;
  const later = () => snoozeWrapped(Date.now());
  const play = () => {
    // Opening it marks it seen, which ends the reminder.
    if (Platform.OS === "ios") {
      playing.current = true;
      setLeaving(true);
    } else openWrapped(year);
  };
  return (
    <Dialog
      eyebrow="Year in review"
      label={`Your ${year} in Leve`}
      onClose={later}
      closeLabel="Later"
      bottom
      visible={!leaving}
      onDismiss={() => {
        if (playing.current) openWrapped(year);
      }}
    >
      <View style={styles.hint}>
        <Text style={styles.hintYear}>{year}</Text>
        <Text style={styles.hintTitle}>Your year in Leve is ready.</Text>
        <Text style={styles.hintText}>
          Every workout, every record, told in a few taps. Some of it might surprise you.
        </Text>
      </View>
      <Button
        rank="primary"
        label="Play"
        icon={<PlayIcon color={c.bg} size={16} />}
        onPress={play}
      />
      <Button rank="text" label="Later" onPress={later} style={styles.later} />
    </Dialog>
  );
}

const sheet = themedStyles((c) => ({
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: space.md,
    marginBottom: space.lg,
    paddingVertical: 14,
    paddingLeft: 20,
    paddingRight: 14,
    borderRadius: radius.card,
    backgroundColor: c.s1,
    borderWidth: 1,
    borderColor: c.line,
    overflow: "hidden",
  },
  stripes: { position: "absolute", left: 0, top: 0, bottom: 0, width: 5, flexDirection: "column" },
  stripe: { flex: 1 },
  year: { ...numeral(34), color: c.fg },
  text: { flex: 1, minWidth: 0, gap: 2 },
  labelRow: { flexDirection: "row", alignItems: "center", gap: space.sm },
  label: { ...type.label, color: c.fg3 },
  new: {
    ...type.labelSmall,
    color: c.commitInk,
    backgroundColor: c.commit,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: radius.pill,
    overflow: "hidden",
  },
  title: { ...type.rowTitle, color: c.fg },
  hint: { gap: space.sm, paddingTop: space.sm, paddingBottom: space.lg },
  hintYear: { ...numeral(64), color: c.fg },
  hintTitle: { ...type.heading, color: c.fg },
  hintText: { ...type.body, color: c.fg2 },
  later: { marginTop: space.xs },
}));
