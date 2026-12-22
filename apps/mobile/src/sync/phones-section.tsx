import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, Text } from "react-native";
import { space, type } from "../theme.ts";
import { AboutSheet } from "../ui/about-sheet.tsx";
import { ActionRow, SettingRow } from "../ui/choice-row.tsx";
import { Dialog } from "../ui/dialog.tsx";
import { announce } from "../ui/focus.ts";
import { relativeDayLabel, shortDay } from "../ui/format.ts";
import { Group, InfoAside, Row } from "../ui/group.tsx";
import { haptic } from "../ui/haptics.ts";
import { themedStyles, useStyles } from "../ui/themed.ts";
import { type AccountPhone, listPhones, type PhoneKey, signOutOtherPhone } from "./phone-key.ts";

const SIGN_OUT_FAILED = "Signing out didn't work. Check the connection and try again.";
const ABOUT = [
  "These iPhones are signed in to your Leve account. An iPhone that still runs an older version of Leve isn't listed until it is updated.",
  "Signing one out ends its access to your account. The workouts already on it stay there, and it syncs again once someone signs in on it with your Apple ID.",
  "An iPhone is active when it syncs or shows this list. The day shown can be one day behind. An iPhone that isn't active for a year is signed out by itself.",
  "AI assistants you connected aren't listed. Signing out an iPhone doesn't disconnect them.",
];

/** What tells the phone apart: iOS calls most of them just "iPhone", so the model comes first then. */
function phoneTitle({ name, model }: AccountPhone): string {
  return model && /^(iPhone|iPad)$/i.test(name.trim()) ? model : name;
}

function phoneDetail(phone: AccountPhone): string {
  const model = phone.model && phone.model !== phoneTitle(phone) ? [phone.model] : [];
  const day = relativeDayLabel(phone.lastUsedAt, Date.now());
  const active = day === "Today" || day === "Yesterday" ? day.toLowerCase() : day;
  return [...model, phone.current ? "This iPhone" : `Last active ${active}`].join(" · ");
}

const refusedToSignOut = (phone: AccountPhone) =>
  `This iPhone was signed out itself, so it can't sign out ${phoneTitle(phone)}. Sign in again first.`;

/**
 * The phones signed in to the Leve account, for a phone with a key of its own. Any other one can be
 * signed out here, one that is lost or sold, say. Signing this one out goes through choosing where
 * it syncs (see SyncServerSection).
 */
export function PhonesSection({ phoneKey }: { phoneKey: PhoneKey }) {
  const styles = useStyles(sheet);
  const [phones, setPhones] = useState<AccountPhone[] | "loading" | "failed" | "refused">(
    "loading",
  );
  /** Counts what changes the list, so an answer from before the newest change isn't shown. */
  const change = useRef(0);
  const [about, setAbout] = useState(false);
  const [asking, setAsking] = useState<AccountPhone | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const load = useCallback(async () => {
    change.current += 1;
    const asked = change.current;
    try {
      const listed = await listPhones(phoneKey);
      if (asked !== change.current) return;
      setPhones(listed ?? "refused");
      // Signed out after all, or from another phone: nothing is left to ask.
      if (listed) {
        setAsking((phone) => (listed.some(({ id }) => id === phone?.id) ? phone : null));
      }
    } catch {
      if (asked !== change.current) return;
      // A list that is there already stays: coming back without a connection takes nothing away.
      setPhones((current) => (current === "loading" ? "failed" : current));
    }
  }, [phoneKey]);
  useEffect(() => {
    void load();
    const watch = AppState.addEventListener("change", (state) => {
      if (state === "active") void load();
    });
    return () => watch.remove();
  }, [load]);

  const close = () => {
    if (busy) return;
    setAsking(null);
    setProblem(null);
  };
  const signOut = async (phone: AccountPhone) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const signedOut = await signOutOtherPhone(phoneKey, phone.id);
      change.current += 1;
      if (!signedOut) {
        haptic.warning();
        announce(refusedToSignOut(phone));
        setPhones("refused");
        return;
      }
      haptic.success();
      announce(`${phoneTitle(phone)} is signed out`);
      setPhones((current) =>
        Array.isArray(current) ? current.filter(({ id }) => id !== phone.id) : current,
      );
      setAsking(null);
    } catch {
      haptic.warning();
      announce(SIGN_OUT_FAILED);
      setProblem(SIGN_OUT_FAILED);
      // Only the answer may have been lost.
      void load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Group
      label="Phones"
      action={<InfoAside about="About phones" onPress={() => setAbout(true)} />}
    >
      {phones === "loading" ? (
        <SettingRow label="Loading your phones…">{null}</SettingRow>
      ) : phones === "refused" ? (
        <SettingRow
          label="This iPhone was signed out"
          hint="Leve asks you to sign in again when it next syncs with your account"
        >
          {null}
        </SettingRow>
      ) : phones === "failed" ? (
        <>
          <SettingRow label="Your phones couldn't be loaded">{null}</SettingRow>
          <ActionRow
            label="Try again"
            divider
            onPress={() => {
              setPhones("loading");
              void load();
            }}
          />
        </>
      ) : (
        phones.map((phone, index) => (
          <Row
            key={phone.id}
            title={phoneTitle(phone)}
            detail={phoneDetail(phone)}
            divider={index > 0}
            {...(phone.current
              ? {}
              : {
                  chevron: true,
                  accessibilityHint: `${phoneDetail(phone)}. Opens signing it out`,
                  onPress: () => setAsking(phone),
                })}
          />
        ))
      )}
      {asking ? (
        <Dialog
          eyebrow="Sign out"
          label={`Sign out ${phoneTitle(asking)}`}
          onClose={close}
          {...(phones === "refused"
            ? {}
            : {
                confirm: {
                  label: busy ? "Signing out…" : "Sign out",
                  accessibilityLabel: `${busy ? "Signing out" : "Sign out"} ${phoneTitle(asking)}`,
                  onPress: () => void signOut(asking),
                },
              })}
        >
          <Text accessibilityRole="header" style={styles.heading}>
            {`Sign out ${phoneTitle(asking)}?`}
          </Text>
          <Text style={styles.detail}>
            {`${phoneDetail(asking)} · Added ${shortDay(Date.parse(asking.addedAt))}`}
          </Text>
          <Text style={styles.body}>
            It stops syncing with your account. Workouts already on it stay there.
          </Text>
          {phones === "refused" || problem ? (
            <Text style={styles.problem}>
              {phones === "refused" ? refusedToSignOut(asking) : problem}
            </Text>
          ) : null}
        </Dialog>
      ) : null}
      {about ? (
        <AboutSheet title="Phones" paragraphs={ABOUT} onClose={() => setAbout(false)} />
      ) : null}
    </Group>
  );
}

const sheet = themedStyles((c) => ({
  heading: { ...type.heading, color: c.fg, marginTop: space.sm },
  detail: { ...type.meta, color: c.fg3, marginTop: space.sm },
  body: { ...type.body, color: c.fg2, marginTop: space.sm },
  problem: { ...type.caption, color: c.alert, marginTop: space.sm },
}));
