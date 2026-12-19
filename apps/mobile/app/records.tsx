import { useLocalSearchParams } from "expo-router";
import { useMemo } from "react";
import { FlatList, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useProgress } from "../src/data/queries.ts";
import { type DatedRecord, recentRecords } from "../src/model/progress.ts";
import { gutter, radius, space } from "../src/theme.ts";
import { BackLink } from "../src/ui/back-link.tsx";
import { EmptyState } from "../src/ui/empty-state.tsx";
import { weekLabel } from "../src/ui/format.ts";
import { RecordRow } from "../src/ui/record-row.tsx";
import { TabTitle } from "../src/ui/screen.tsx";
import { themedStyles, useStyles } from "../src/ui/themed.ts";

const recordKey = (record: DatedRecord) =>
  `${record.workoutId}-${record.exerciseId}-${record.metric}`;

/** The `week` a link asked for, as the week's local start, or null for every record. */
function weekStart(param: string | string[] | undefined): number | null {
  const start = Number(Array.isArray(param) ? param[0] : param);
  return param && Number.isFinite(start) ? start : null;
}

/** The local start of the week after the one starting at `start` (DST-safe). */
function weekAfter(start: number): number {
  const date = new Date(start);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + 7).getTime();
}

/**
 * Records, newest workout first: one week's, as Progress's records chart opens them, or every one.
 * Each opens its exercise.
 */
export default function RecordsScreen() {
  const styles = useStyles(sheet);
  const insets = useSafeAreaInsets();
  const { settings, index } = useProgress();
  const week = weekStart(useLocalSearchParams<{ week?: string }>().week);
  const records = useMemo(() => {
    const all = recentRecords(index).filter((record) => index.byExercise.has(record.exerciseId));
    if (week === null) return all;
    const end = weekAfter(week);
    return all.filter((record) => record.time >= week && record.time < end);
  }, [index, week]);
  const count = records.length;
  const counted = count ? `${count} ${count === 1 ? "record" : "records"}` : "";
  const eyebrow = [week === null ? "" : weekLabel(week, undefined, Date.now()), counted]
    .filter(Boolean)
    .join(" · ");
  return (
    <FlatList
      data={records}
      style={styles.page}
      contentContainerStyle={{
        paddingTop: insets.top + space.sm,
        paddingBottom: insets.bottom + space.lg,
      }}
      keyExtractor={recordKey}
      initialNumToRender={14}
      ListHeaderComponent={
        <>
          <View style={styles.nav}>
            <BackLink label="Progress" fallback="/progress" />
          </View>
          <View style={styles.titles}>
            <TabTitle title="Records" eyebrow={eyebrow || undefined} />
          </View>
        </>
      }
      ListEmptyComponent={
        <EmptyState
          label="Records"
          title={week === null ? "No records yet." : "No records that week."}
          text={
            week === null
              ? "Finish a workout and your best sets show up here."
              : "Pick another week on Progress."
          }
        />
      }
      renderItem={({ item, index: at }) => {
        const history = index.byExercise.get(item.exerciseId);
        if (!history) return null;
        return (
          <RecordRow
            record={item}
            history={history}
            unit={settings.weightUnit}
            settings={settings}
            divider={at > 0}
            style={{
              ...styles.edge,
              ...(at === 0 ? styles.first : null),
              ...(at === records.length - 1 ? styles.last : null),
            }}
          />
        );
      }}
    />
  );
}

const sheet = themedStyles((c) => ({
  page: { flex: 1, backgroundColor: c.bg },
  nav: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: gutter.group,
    paddingBottom: space.sm,
  },
  titles: { paddingHorizontal: gutter.screen, paddingTop: 2, paddingBottom: 18 },
  // Each row is a slice of one card, so the list can stay a virtualised list.
  edge: {
    marginHorizontal: gutter.group,
    backgroundColor: c.s1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: c.line,
  },
  first: {
    borderTopWidth: 1,
    borderTopLeftRadius: radius.card,
    borderTopRightRadius: radius.card,
  },
  last: {
    borderBottomWidth: 1,
    borderBottomLeftRadius: radius.card,
    borderBottomRightRadius: radius.card,
  },
}));
