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
import {
  type AccountPhone,
  type KeyEnded,
  listPhones,
  type PhoneKey,
  signOutOtherPhone,
} from "./phone-key.ts";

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

/**
 * Asks before signing `phone` out, and says how it went. One phone's question only: what became of
 * it never shows on another's.
 */
function SignOutQuestion({
  phoneKey,
  phone,
  ended,
  onSignedOut,
  onEnded,
  onFailed,
  onClose,
}: {
  phoneKey: PhoneKey;
  phone: AccountPhone;
  /** Set when this phone's own key can't sign any other out any more. */
  ended: KeyEnded | null;
  onSignedOut: () => void;
  onEnded: (why: KeyEnded) => void;
  /** Without an answer. Resolves to whether the phone turned out to be signed out all the same. */
  onFailed: () => Promise<boolean>;
  onClose: () => void;
}) {
  const styles = useStyles(sheet);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const title = phoneTitle(phone);
  const endedText = {
    signedOut: `This iPhone was signed out itself, so it can't sign out ${title}. Sign in again first.`,
    accountDeleted: "This Leve account was deleted, so no iPhone is signed in to it any more.",
  };
  const problem = ended ? endedText[ended] : failed ? SIGN_OUT_FAILED : null;
  const signOut = async () => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      const why = await signOutOtherPhone(phoneKey, phone.id);
      if (why) {
        haptic.warning();
        announce(endedText[why]);
        onEnded(why);
      } else {
        haptic.success();
        announce(`${title} is signed out`);
        onSignedOut();
      }
    } catch {
      haptic.warning();
      setFailed(true);
      void onFailed().then((gone) => announce(gone ? `${title} is signed out` : SIGN_OUT_FAILED));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      eyebrow="Sign out"
      label={`Sign out ${title}`}
      onClose={() => {
        if (!busy) onClose();
      }}
      {...(ended
        ? {}
        : {
            confirm: {
              label: busy ? "Signing out…" : "Sign out",
              accessibilityLabel: `${busy ? "Signing out" : "Sign out"} ${title}`,
              onPress: () => void signOut(),
            },
          })}
    >
      <Text accessibilityRole="header" style={styles.heading}>
        {`Sign out ${title}?`}
      </Text>
      <Text style={styles.detail}>
        {`${phoneDetail(phone)} · Added ${shortDay(Date.parse(phone.addedAt))}`}
      </Text>
      <Text style={styles.body}>
        It stops syncing with your account. Workouts already on it stay there.
      </Text>
      {problem ? <Text style={styles.problem}>{problem}</Text> : null}
    </Dialog>
  );
}

/**
 * The phones signed in to the Leve account, for a phone with a key of its own. Any other one can be
 * signed out here, one that is lost or sold, say. Signing this one out goes through choosing where
 * it syncs (see SyncServerSection).
 */
export function PhonesSection({ phoneKey }: { phoneKey: PhoneKey }) {
  const [phones, setPhones] = useState<AccountPhone[] | "loading" | "failed" | KeyEnded>("loading");
  /** Counts what changes the list, so an answer from before the newest change isn't shown. */
  const change = useRef(0);
  const [about, setAbout] = useState(false);
  const [asking, setAsking] = useState<AccountPhone | null>(null);

  /** Closes the question about a phone, unless it is about another one by now. */
  const settle = useCallback(
    (settled: (id: string) => boolean) =>
      setAsking((phone) => (phone && settled(phone.id) ? null : phone)),
    [],
  );
  /** Resolves to the phones, when their list came in and still counts. */
  const load = useCallback(async (): Promise<AccountPhone[] | null> => {
    change.current += 1;
    const asked = change.current;
    try {
      const listed = await listPhones(phoneKey);
      if (asked !== change.current) return null;
      setPhones(listed);
      if (!Array.isArray(listed)) return null;
      // Signed out from another phone meanwhile, or only the answer was lost: nothing left to ask.
      settle((phone) => !listed.some(({ id }) => id === phone));
      return listed;
    } catch {
      if (asked !== change.current) return null;
      // A list that is there already stays: coming back without a connection takes nothing away.
      setPhones((current) => (current === "loading" ? "failed" : current));
      return null;
    }
  }, [phoneKey, settle]);
  useEffect(() => {
    void load();
    const watch = AppState.addEventListener("change", (state) => {
      if (state === "active") void load();
    });
    return () => watch.remove();
  }, [load]);

  return (
    <Group
      label="Phones"
      action={<InfoAside about="About phones" onPress={() => setAbout(true)} />}
    >
      {phones === "loading" ? (
        <SettingRow label="Loading your phones…">{null}</SettingRow>
      ) : phones === "signedOut" ? (
        <SettingRow
          label="This iPhone was signed out"
          hint="Leve asks you to sign in again when it next syncs with your account"
        >
          {null}
        </SettingRow>
      ) : phones === "accountDeleted" ? (
        <SettingRow
          label="This Leve account was deleted"
          hint="The workouts on this iPhone are still here"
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
        <SignOutQuestion
          key={asking.id}
          phoneKey={phoneKey}
          phone={asking}
          ended={phones === "signedOut" || phones === "accountDeleted" ? phones : null}
          onSignedOut={() => {
            change.current += 1;
            setPhones((current) =>
              Array.isArray(current) ? current.filter(({ id }) => id !== asking.id) : current,
            );
            settle((id) => id === asking.id);
          }}
          onEnded={(why) => {
            change.current += 1;
            setPhones(why);
          }}
          onFailed={async () => {
            const listed = await load();
            return !!listed && !listed.some(({ id }) => id === asking.id);
          }}
          onClose={() => setAsking(null)}
        />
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
