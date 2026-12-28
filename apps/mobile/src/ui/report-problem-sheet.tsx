import { useRef, useState } from "react";
import { Text, View } from "react-native";
import { SCREENSHOT_FAILED, ScreenshotProblem } from "../data/screenshot-problem.ts";
import { space, type } from "../theme.ts";
import { BottomSheet } from "./bottom-sheet.tsx";
import { Button } from "./buttons.tsx";
import { ActionRow } from "./choice-row.tsx";
import { FieldError, TextArea, TextField } from "./field.tsx";
import { Group } from "./group.tsx";
import { CheckIcon } from "./icons.tsx";
import { themedStyles, useColors, useStyles } from "./themed.ts";

/** Longer than any report needs; Sentry keeps a feedback message to a few thousand characters. */
export const REPORT_MAX_LENGTH = 4000;

export interface ReportDraft {
  message: string;
  email?: string;
  screenshot?: Uint8Array;
}

/** A plain check that an email address could be one. A report can go without one. */
export function looksLikeEmail(text: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text);
}

/**
 * Settings' "Report a problem": what went wrong in the person's words, an email address if they
 * want an answer and a picture if they choose one, sent to Leve's crash reports (Sentry). Nothing
 * of the app's data goes with it; Sentry adds the app version and the phone model. Sending can't
 * fail for want of a connection: the report waits on the phone and goes later.
 */
export function ReportProblemSheet({
  send,
  pickScreenshot,
  onSent,
  onClose,
}: {
  /** Hands the report over; false when it couldn't be. */
  send: (report: ReportDraft) => boolean;
  /** Asks for a picture from the photo library; null when the person cancels. */
  pickScreenshot: () => Promise<Uint8Array | null>;
  onSent: () => void;
  onClose: () => void;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  const [message, setMessage] = useState("");
  const [email, setEmail] = useState("");
  const [screenshot, setScreenshot] = useState<Uint8Array | null>(null);
  const [problem, setProblem] = useState("");
  const [emailProblem, setEmailProblem] = useState("");
  const [screenshotProblem, setScreenshotProblem] = useState("");
  const [attempt, setAttempt] = useState(0);
  const picking = useRef(false);
  // A second tap before the sheet closes would send the report twice.
  const sending = useRef(false);

  const submit = () => {
    if (sending.current) return;
    const text = message.trim();
    const address = email.trim();
    if (!text) {
      setAttempt((n) => n + 1);
      setProblem("Say what went wrong.");
      return;
    }
    if (address && !looksLikeEmail(address)) {
      setAttempt((n) => n + 1);
      setEmailProblem("Enter an email address, or leave it empty.");
      return;
    }
    sending.current = true;
    const sent = send({
      message: text,
      ...(address ? { email: address } : {}),
      ...(screenshot ? { screenshot } : {}),
    });
    if (!sent) {
      sending.current = false;
      setProblem("The report couldn't be sent. Try again in a moment.");
      return;
    }
    onSent();
  };

  const addScreenshot = async () => {
    if (picking.current) return;
    picking.current = true;
    setScreenshotProblem("");
    try {
      const picked = await pickScreenshot();
      if (picked) setScreenshot(picked);
    } catch (error) {
      // The picker's own errors can quote a path or a system message: only Leve's words show.
      setScreenshotProblem(error instanceof ScreenshotProblem ? error.message : SCREENSHOT_FAILED);
    } finally {
      picking.current = false;
    }
  };

  return (
    <BottomSheet
      title="Report a problem"
      close="cancel"
      onClose={onClose}
      footer={
        <Button
          rank="primary"
          label="Send report"
          icon={<CheckIcon color={c.bg} size={16} strokeWidth={2.4} />}
          onPress={submit}
        />
      }
    >
      <View style={styles.form}>
        <TextArea
          label="What happened"
          placeholder="What you did, and what Leve did instead"
          maxLength={REPORT_MAX_LENGTH}
          value={message}
          onChangeText={(text) => {
            setMessage(text);
            setProblem("");
          }}
          {...(problem && !message.trim() ? { error: problem } : {})}
          attempt={attempt}
        />
        <TextField
          label="Email"
          hint="Optional, if you'd like an answer"
          value={email}
          onChangeText={(text) => {
            setEmail(text);
            setEmailProblem("");
          }}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="email-address"
          textContentType="emailAddress"
          {...(emailProblem ? { error: emailProblem } : {})}
          attempt={attempt}
        />
      </View>
      <Group style={styles.group}>
        {screenshot ? (
          <ActionRow
            label="Screenshot added"
            hint="Tap to remove it"
            onPress={() => setScreenshot(null)}
          />
        ) : (
          <ActionRow
            label="Add a screenshot"
            hint="From your photos, if it helps show the problem"
            onPress={() => void addScreenshot()}
          />
        )}
      </Group>
      {screenshotProblem ? (
        <View style={styles.form}>
          <FieldError message={screenshotProblem} />
        </View>
      ) : null}
      <View style={styles.form}>
        <Text style={styles.note}>
          Sends what you write here, the app version and your phone's model and iOS version. Not
          your workouts.
        </Text>
        <FieldError message={problem && message.trim() ? problem : ""} />
      </View>
    </BottomSheet>
  );
}

const sheet = themedStyles((c) => ({
  form: { paddingHorizontal: space.lg, paddingBottom: space.lg, gap: space.sm },
  group: { marginBottom: space.lg },
  note: { ...type.meta, fontSize: 11.5, lineHeight: 17, color: c.fg2 },
}));
