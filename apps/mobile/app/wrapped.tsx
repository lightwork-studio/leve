import { router, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useAppData } from "../src/data/app-data.tsx";
import { useProgress } from "../src/data/queries.ts";
import { wrappedData } from "../src/data/read.ts";
import { markWrappedSeen } from "../src/data/wrapped-seen.ts";
import { wrappedYear } from "../src/model/year-wrapped.ts";
import { font } from "../src/theme.ts";
import { Tap } from "../src/ui/tap.tsx";
import { useAppearance } from "../src/ui/themed.ts";
import { wrappedSlides } from "../src/ui/wrapped/slides.tsx";
import { Story } from "../src/ui/wrapped/story.tsx";

/** The year asked for (`?year=2026`), or the one open now. */
function askedYear(param: string | string[] | undefined, now: number): number | null {
  const asked = Number(Array.isArray(param) ? param[0] : param);
  return Number.isInteger(asked) && asked > 2000 ? asked : wrappedYear(now);
}

/** The year in review: the year's training as a story you tap through. */
export default function WrappedScreen() {
  const params = useLocalSearchParams<{ year?: string | string[] }>();
  const [now] = useState(() => Date.now());
  const year = askedYear(params.year, now);
  const { store } = useAppData();
  const progress = useProgress();
  const appearance = useAppearance();
  const data = useMemo(
    () => (year === null ? null : wrappedData(store, progress, year, now)),
    [store, progress, year, now],
  );
  const [index, setIndex] = useState(0);
  const close = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  }, []);
  const slides = useMemo(
    () =>
      data
        ? wrappedSlides(data, {
            unit: progress.settings.weightUnit,
            appearance,
            close,
            restart: () => setIndex(0),
          })
        : [],
    [data, progress.settings.weightUnit, appearance, close],
  );

  // Opening it counts as seeing it, so the reminder stops.
  useEffect(() => {
    if (data) markWrappedSeen(data.year);
  }, [data]);

  if (!slides.length) {
    return (
      <View style={styles.empty}>
        <Text style={styles.emptyText}>
          {year === null
            ? "The year in review opens in December."
            : `No finished workouts in ${year} yet. Log one and come back.`}
        </Text>
        <Tap accessibilityRole="button" onPress={close} style={styles.emptyButton}>
          <Text style={styles.emptyButtonText}>Close</Text>
        </Tap>
      </View>
    );
  }
  return (
    <Story
      slides={slides}
      index={Math.min(index, slides.length - 1)}
      onIndex={setIndex}
      onClose={close}
    />
  );
}

const styles = StyleSheet.create({
  empty: {
    flex: 1,
    backgroundColor: "#101217",
    alignItems: "center",
    justifyContent: "center",
    padding: 32,
    gap: 20,
  },
  emptyText: { ...font.body, color: "#F3F1EC", fontSize: 17, lineHeight: 25, textAlign: "center" },
  emptyButton: {
    height: 48,
    paddingHorizontal: 28,
    borderRadius: 16,
    backgroundColor: "#F3F1EC",
    justifyContent: "center",
  },
  emptyButtonText: {
    ...font.monoBold,
    color: "#101217",
    fontSize: 12,
    letterSpacing: 1.6,
    textTransform: "uppercase",
  },
});
