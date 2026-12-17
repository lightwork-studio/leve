import { useEffect, useRef, useState } from "react";
import { AppState, Text } from "react-native";
import { useAppData } from "../data/app-data.tsx";
import { space, type } from "../theme.ts";
import { ToggleRow } from "../ui/choice-row.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { shortDay } from "../ui/format.ts";
import { haptic } from "../ui/haptics.ts";
import { themedStyles, useStyles } from "../ui/themed.ts";
import {
  readHealthState,
  turnOffHealth,
  turnOnHealth,
  useHealthOn,
  wasOnElsewhere,
} from "./health-state.ts";
import { previewHealth, syncHealth } from "./health-sync.ts";
import type { HealthWeights } from "./health-weights.ts";

const weights = (count: number) => `${count.toLocaleString()} weight${count === 1 ? "" : "s"}`;

/** Whether the person lets Leve save to the health store, checked again whenever Leve returns. */
function useCanSave(health: HealthWeights) {
  const [canSave, setCanSave] = useState(() => health.canSave());
  useEffect(() => {
    const app = AppState.addEventListener("change", (state) => {
      if (state === "active") setCanSave(health.canSave());
    });
    return () => app.remove();
  }, [health]);
  return [canSave, () => setCanSave(health.canSave())] as const;
}

/**
 * Settings' switch for Apple Health. Turning it on asks iOS for access, then shows what would be
 * added and what happens to it before anything is written.
 */
export function HealthRow({
  health,
  tell,
}: {
  health: HealthWeights;
  /** Shows an outcome at the foot of Settings. */
  tell: (label: string, message: string) => void;
}) {
  const styles = useStyles(sheet);
  const { store, change } = useAppData();
  const data = useRef({ store, change });
  useEffect(() => {
    data.current = { store, change };
  });
  const on = useHealthOn();
  const [canSave, checkCanSave] = useCanSave(health);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [found, setFound] = useState<{ count: number; first: number | null } | null>(null);

  const attempt = async (work: () => Promise<void>) => {
    if (running.current) {
      haptic.tap();
      return;
    }
    running.current = true;
    haptic.select();
    setBusy(true);
    try {
      await work();
    } catch {
      haptic.warning();
      tell(
        "Apple Health",
        readHealthState()?.on
          ? "It is on, but Leve couldn't bring everything up to date yet. It tries again when you open Leve."
          : "Leve couldn't turn this on. Try again.",
      );
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const ask = () =>
    attempt(async () => {
      // A dialog iOS failed to show over its own sheet is mounted afresh, not just updated.
      setFound(null);
      await health.requestAccess();
      checkCanSave();
      setFound(await previewHealth(health, data.current.store));
    });

  const turnOn = () => {
    setFound(null);
    return attempt(async () => {
      turnOnHealth();
      const added = await syncHealth(health, () => data.current);
      if (!readHealthState()?.on) return;
      haptic.success();
      tell(
        "Apple Health is on",
        added
          ? `Added ${weights(added)} to your bodyweight history.`
          : "New weights are added when you open Leve.",
      );
    });
  };

  return (
    <>
      <ToggleRow
        label="Apple Health"
        hint={
          busy
            ? "Reading Apple Health…"
            : on && !canSave
              ? "Leve can't save weights there. Turn this off and on, or allow it in the Health app under Sharing › Apps"
              : !on && wasOnElsewhere()
                ? "Turn it on again after setting up this iPhone"
                : "Reads and saves your bodyweight"
        }
        on={on}
        onChange={(next) => {
          if (next) return void ask();
          haptic.select();
          if (!turnOffHealth())
            tell(
              "Apple Health",
              "It is off, but this iPhone couldn't save that. Free up some space, or it is on again when Leve restarts.",
            );
        }}
        divider
      />
      {found && (
        <Dialog
          eyebrow="Apple Health"
          onClose={() => setFound(null)}
          confirm={{ label: "Turn on", onPress: () => void turnOn() }}
          scroll
        >
          <Text style={styles.body}>
            {found.count && found.first !== null
              ? `Leve found ${weights(found.count)} to add to your bodyweight history, the first from ${shortDay(found.first)}. Past workouts with bodyweight exercises then count what you weighed at the time. If you have older ones, allow Leve to read all your Weight data in the Health app, under Sharing › Apps, and they are added too.`
              : "Leve found no weights to add. If there should be some, allow Leve to read Weight in the Health app, under Sharing › Apps."}
          </Text>
          <Text style={styles.body}>
            From now on, Leve adds new weights when you open it, and saves the ones you record here
            to Apple Health.
          </Text>
          <Text style={styles.body}>
            Weights from Apple Health are kept like the ones you type: with sync on they go to your
            sync server, and an assistant you connect can read them. They stay in Leve when you turn
            this off.
          </Text>
        </Dialog>
      )}
    </>
  );
}

const sheet = themedStyles((c) => ({
  body: { ...type.body, fontSize: 15, lineHeight: 22, color: c.fg2, marginTop: space.sm },
}));
