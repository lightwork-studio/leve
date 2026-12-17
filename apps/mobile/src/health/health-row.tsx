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
          ? "Couldn't finish syncing. Leve tries again when you open it."
          : "Couldn't turn this on. Try again.",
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
        added ? `Added ${weights(added)}.` : "New weights appear when you open Leve.",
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
              ? "Can't save weights. Allow it in Health › Sharing › Apps"
              : !on && wasOnElsewhere()
                ? "Turn on again for this iPhone"
                : "Syncs your bodyweight"
        }
        on={on}
        onChange={(next) => {
          if (next) return void ask();
          haptic.select();
          if (!turnOffHealth())
            tell(
              "Apple Health",
              "Free up space on this iPhone, or this turns on again when Leve restarts.",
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
              ? `Adds ${weights(found.count)}, the first from ${shortDay(found.first)}.`
              : "No new weights found. If some are missing, allow access in Health › Sharing › Apps."}
          </Text>
          <Text style={styles.body}>
            With sync on, your sync server and connected assistants get them too.
          </Text>
        </Dialog>
      )}
    </>
  );
}

const sheet = themedStyles((c) => ({
  body: { ...type.body, fontSize: 15, lineHeight: 22, color: c.fg2, marginTop: space.sm },
}));
