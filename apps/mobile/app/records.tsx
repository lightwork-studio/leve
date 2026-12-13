import { useMemo } from "react";
import { FlatList, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useProgress } from "../src/data/queries.ts";
import { type DatedRecord, recentRecords } from "../src/model/progress.ts";
import { gutter, radius, space } from "../src/theme.ts";
import { BackLink } from "../src/ui/back-link.tsx";
import { EmptyState } from "../src/ui/empty-state.tsx";
import { RecordRow } from "../src/ui/record-row.tsx";
import { TabTitle } from "../src/ui/screen.tsx";
import { themedStyles, useStyles } from "../src/ui/themed.ts";

const recordKey = (record: DatedRecord) =>
  `${record.workoutId}-${record.exerciseId}-${record.metric}`;

/**
 * Every record, newest workout first, as Progress lists its latest five. Each opens its exercise.
 */
export default function RecordsScreen() {
  const styles = useStyles(sheet);
  const insets = useSafeAreaInsets();
  const { settings, index } = useProgress();
  const records = useMemo(
    () => recentRecords(index).filter((record) => index.byExercise.has(record.exerciseId)),
    [index],
  );
  const count = records.length;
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
            <TabTitle
              title="Records"
              eyebrow={count ? `${count} ${count === 1 ? "record" : "records"}` : undefined}
            />
          </View>
        </>
      }
      ListEmptyComponent={
        <EmptyState
          label="Records"
          title="No records yet."
          text="Finish a workout and your best sets show up here."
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
