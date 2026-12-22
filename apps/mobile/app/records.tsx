import { useLocalSearchParams } from "expo-router";
import { useMemo } from "react";
import { FlatList, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useProgress } from "../src/data/queries.ts";
import { type DatedRecord, recentRecords } from "../src/model/progress.ts";
import { weekAfter } from "../src/model/progress-span.ts";
import { gutter, radius, space } from "../src/theme.ts";
import { BackLink } from "../src/ui/back-link.tsx";
import { EmptyState } from "../src/ui/empty-state.tsx";
import { spanDates } from "../src/ui/format.ts";
import { RecordRow } from "../src/ui/record-row.tsx";
import { TabTitle } from "../src/ui/screen.tsx";
import { themedStyles, useStyles } from "../src/ui/themed.ts";

const recordKey = (record: DatedRecord) =>
  `${record.workoutId}-${record.exerciseId}-${record.metric}`;

type Param = string | string[] | undefined;
const numberOf = (param: Param) => Number((Array.isArray(param) ? param[0] : param) || Number.NaN);

/** The `week` a link asked for, as the week's local start, or null for every record. */
function weekStart(param: Param): number | null {
  const start = numberOf(param);
  return Number.isFinite(start) ? start : null;
}

/** How many `weeks` from that one on: one unless the link says more. */
function weekCount(param: Param): number {
  const count = Math.floor(numberOf(param));
  return Number.isFinite(count) ? Math.max(1, count) : 1;
}

/**
 * Records, newest workout first: those of the weeks Progress shows, as its Records open them, or
 * every one. Each opens its exercise.
 */
export default function RecordsScreen() {
  const styles = useStyles(sheet);
  const insets = useSafeAreaInsets();
  const { settings, index } = useProgress();
  const params = useLocalSearchParams<{ week?: string; weeks?: string }>();
  const week = weekStart(params.week);
  const weeks = weekCount(params.weeks);
  const records = useMemo(() => {
    const all = recentRecords(index).filter((record) => index.byExercise.has(record.exerciseId));
    if (week === null) return all;
    const end = weekAfter(week, weeks);
    return all.filter((record) => record.time >= week && record.time < end);
  }, [index, week, weeks]);
  const count = records.length;
  const counted = count ? `${count} ${count === 1 ? "record" : "records"}` : "";
  const dates =
    week === null
      ? ""
      : spanDates({ weeks, start: week, last: weekAfter(week, weeks - 1) }, Date.now());
  const eyebrow = [dates, counted].filter(Boolean).join(" · ");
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
          title={
            week === null
              ? "No records yet."
              : weeks > 1
                ? "No records in those weeks."
                : "No records that week."
          }
          text={
            week === null
              ? "Finish a workout and your best sets show up here."
              : "Pick another time on Progress."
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
