import {
  Button,
  HStack,
  Link,
  ProgressView,
  Spacer,
  Text,
  VStack,
  ZStack,
} from "@expo/ui/swift-ui";
import {
  accessibilityElement,
  accessibilityLabel,
  activityBackgroundTint,
  background,
  buttonStyle,
  contentTransition,
  fixedSize,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  minimumScaleFactor,
  monospacedDigit,
  multilineTextAlignment,
  padding,
  privacySensitive,
  progressViewStyle,
  tint,
  underline,
} from "@expo/ui/swift-ui/modifiers";
import { createLiveActivity, type LiveActivityEnvironment } from "expo-widgets";
import type { WorkoutContent } from "./session.ts";

function workoutLayout(p: WorkoutContent, env: LiveActivityEnvironment) {
  "widget";
  // The ink: bone in the dark appearance, graphite on paper.
  const bone = "#F3F1EC";
  const graphite = "#171A20";
  // The grounds are the app's screen backgrounds (`sheet.bg` and `graphite.bg` in
  // design/surface-colors.ts), so the banner matches the app. A widget function is sent to the
  // extension as source and can't import them; a test holds these to the shared values.
  const paperGround = "#EEEBE4";
  const darkGround = "#101217";
  // Vermilion fills and marks, as in the app, where it is never the colour of text: on the paper
  // ground it is about 2.6:1, too faint to read. Text it marks is the ink, underlined in vermilion.
  const orange = "#FF5A32";
  const marked = underline({ isActive: true, pattern: "solid", color: orange });
  // Text on vermilion, as in the app: near-black in either appearance.
  const commitInk = "#1B0A03";
  const resting = p.restEnd > Date.now() && !env.isStale;
  // Leve's Appearance setting decides, as in the app; "system" follows the system's scheme, as
  // does an activity started before the setting was sent. The rest timer is inverted, as the
  // app's is: the paper ground in the dark appearance, the dark ground in the light one.
  const fixed = p.appearance === "light" || p.appearance === "dark";
  const light = (fixed ? p.appearance : env.colorScheme) === "light";
  const paper = resting !== light;
  const ink = paper ? graphite : bone;
  const ground = paper ? paperGround : darkGround;
  const fraction = p.total ? p.done / p.total : 0;
  // The countdown should show a changed deadline immediately, without a content fade.
  const timerTransition = contentTransition("identity");
  const interval = { lower: new Date(p.restStart), upper: new Date(p.restEnd) };
  const small = [font({ size: 12, design: "monospaced" }), lineLimit(1), privacySensitive()];
  // Each figure takes exactly one font: SwiftUI uses the one nearest the text, so a second font
  // added after the first would be ignored.
  const figure = [monospacedDigit(), lineLimit(1), minimumScaleFactor(0.6), privacySensitive()];
  const big = [font({ size: 32, weight: "light" }), ...figure];
  const count = `${p.done}/${p.total}`;
  // Read by Leve's expo-widgets patch, which then draws the ring without its countdown.
  const ringWithoutCountdown = { leveHidesValueLabel: true };
  // The ring's diameter in the island, and the width its countdown has inside the stroke.
  const ring = 26;
  const ringInside = 20;
  // The island's leading slot: the rest ring while resting, otherwise the sets done. SwiftUI's
  // Gauge draws nothing in a Live Activity, so the count is text. iOS prints the ring's own
  // countdown at a size of its choosing, which overflows a ring this small, so the ring hides it
  // (Leve's expo-widgets patch) and a countdown sized to fit inside is printed over it.
  const disc = resting ? (
    <ZStack modifiers={[accessibilityElement("combine"), accessibilityLabel("Rest remaining")]}>
      <ProgressView
        timerInterval={interval}
        {...ringWithoutCountdown}
        modifiers={[
          progressViewStyle("circular"),
          timerTransition,
          tint(bone),
          frame({ width: ring, height: ring }),
        ]}
      />
      <Text
        timerInterval={interval}
        modifiers={[
          timerTransition,
          font({ size: 9, weight: "medium" }),
          monospacedDigit(),
          lineLimit(1),
          minimumScaleFactor(0.6),
          multilineTextAlignment("center"),
          frame({ width: ringInside }),
        ]}
      />
    </ZStack>
  ) : (
    <Text
      modifiers={[
        ...small,
        monospacedDigit(),
        minimumScaleFactor(0.7),
        accessibilityLabel(`${count} sets`),
      ]}
    >
      {count}
    </Text>
  );
  const elapsed = (
    <Text
      date={new Date(p.started)}
      dateStyle="timer"
      modifiers={[...small, monospacedDigit(), frame({ width: 62, alignment: "trailing" })]}
    />
  );
  // How far −1 and +1 have moved the set's reps; the widget extension keeps it until Log. An
  // activity started by an earlier build has neither field.
  const hasReps = typeof p.reps === "number";
  const repsDelta = hasReps && typeof p.repsDelta === "number" ? p.repsDelta : 0;
  const adjustedReps = (p.reps ?? 0) + repsDelta;
  const values = repsDelta ? `${p.repsLead}${adjustedReps} reps` : p.measurements;
  // An adjusted count is underlined in vermilion, so it reads as not yet the set's own.
  const metric = resting ? (
    <Text timerInterval={interval} modifiers={[...big, timerTransition]} />
  ) : repsDelta ? (
    <Text modifiers={big}>
      {p.repsLead || null}
      <Text modifiers={[marked]}>{String(adjustedReps)}</Text>
      {" reps"}
    </Text>
  ) : (
    <Text modifiers={big}>{p.measurements || (p.finish ? "Done" : "–")}</Text>
  );
  // Held at their own size, so the details beside them shorten before a label does.
  const control = (label: string, target: string, fill: string, text: string, spoken?: string) => (
    <Button
      label={label}
      target={target}
      modifiers={[
        buttonStyle("borderedProminent"),
        tint(fill),
        foregroundStyle(text),
        font({ size: 15, weight: "semibold", design: "monospaced" }),
        lineLimit(1),
        fixedSize(),
        ...(spoken ? [accessibilityLabel(spoken)] : []),
      ]}
    />
  );
  // The ink of the ground the link sits on, underlined in vermilion.
  const open = (onPaper: boolean) => (
    <Link
      destination={
        p.openUrl ??
        (p.finish ? "leve-preview:///workout/finish" : "leve-preview:///workout/active")
      }
      label={p.logReviewTarget ? "Review" : p.finish ? "Finish" : "Open"}
      modifiers={[foregroundStyle(onPaper ? graphite : bone), marked]}
    />
  );
  const restTicket = p.restKey ? `leveRest.${p.restKey}` : p.token;
  // Native timer actions can change the deadline without changing the set's ticket.
  const logTicket = p.token.split(".");
  if (logTicket.length === 5 && logTicket[0] === "leve1") logTicket[3] = String(p.restEnd);
  const logTarget = logTicket.join(".");
  // Log carries the adjustment it shows (log, log+2, log-1), so a tap drawn before a later −1 or
  // +1 can't record a count the activity no longer shows.
  const logAction = repsDelta ? `log${repsDelta > 0 ? "+" : ""}${repsDelta}` : "log";
  // The rest buttons as in the app: −15 and +15 are the ink at 13% over the ground, labelled in
  // the ink; Skip is solid ink, labelled in the ground's colour. Each button sets its own label
  // colour, since the surrounding ink would otherwise reach it. The banner's ground follows the
  // appearance; the island's is always black, so its buttons take the dark ground's colours.
  const controlsOn = (onPaper: boolean) => {
    const fg = onPaper ? graphite : bone;
    const bg = onPaper ? paperGround : darkGround;
    const nudge = onPaper ? "#D2D0CB" : "#2E2F33";
    return !p.interactive ? (
      open(onPaper)
    ) : resting ? (
      <HStack spacing={5}>
        {control("−15", `${restTicket}:less`, nudge, fg)}
        {control("+15", `${restTicket}:more`, nudge, fg)}
        {control("Skip", `${restTicket}:skip`, fg, bg)}
      </HStack>
    ) : !p.canLog || p.logReviewTarget ? (
      open(onPaper)
    ) : hasReps ? (
      // A set with reps takes −1 and +1 beside Log, styled as the rest's −15 and +15. The widget
      // extension applies them to the activity without opening Leve.
      <HStack spacing={5}>
        {control("−1", `${logTarget}:fewer`, nudge, fg, "One rep fewer")}
        {control("+1", `${logTarget}:extra`, nudge, fg, "One rep more")}
        {control("Log", `${logTarget}:${logAction}`, orange, commitInk)}
      </HStack>
    ) : (
      control("Log", `${logTarget}:log`, orange, commitInk)
    );
  };
  // Between sets the exercise leads, with its values beside Log. While resting the countdown
  // leads, large, with what comes next under it, and the sets bar steps aside. The two shapes and
  // the inverted ground tell the states apart at a glance, so no label says it's a rest.
  // While adjusted, the caption keeps the count Log would otherwise record.
  const caption = resting
    ? [p.set, values, `${count} sets`].filter(Boolean).join(" · ")
    : repsDelta
      ? `Target ${p.reps}`
      : [p.set, p.previous && `last ${p.previous}`].filter(Boolean).join(" · ");
  const name = (
    <Text
      modifiers={[
        font({ size: 15, weight: "semibold" }),
        lineLimit(1),
        minimumScaleFactor(0.8),
        privacySensitive(),
      ]}
    >
      {p.exercise}
    </Text>
  );
  // Secondary text takes the app's fg2 for the ground it sits on. The island is always black.
  const quiet = (color: string) => [...small, foregroundStyle(color)];
  const muted = paper ? "#484D57" : "#A9AEB8";
  const islandMuted = "#A9AEB8";
  const countdown = (
    <Text
      timerInterval={interval}
      modifiers={[font({ size: 44, weight: "light" }), ...figure, timerTransition]}
    />
  );
  // After the last set there's nothing next, only "All sets logged".
  const next = (color: string) =>
    p.set ? (
      <HStack spacing={6} alignment="firstTextBaseline">
        <Text modifiers={quiet(color)}>next</Text>
        {name}
      </HStack>
    ) : (
      name
    );
  const header = (
    <HStack spacing={6}>
      {/* The wordmark's full stop is vermilion, as in the logo. */}
      <Text modifiers={[font({ weight: "bold", size: 14 })]}>
        Leve
        <Text modifiers={[foregroundStyle(orange)]}>.</Text>
      </Text>
      <Text modifiers={quiet(muted)}>{p.title}</Text>
      <Spacer />
      {elapsed}
    </HStack>
  );
  const card = [
    padding({ all: 14 }),
    // iOS can shift the activity's background tint on the Lock Screen (a bone tint came out
    // khaki), so paint the ground too. The tint stays for the system's own controls.
    background(ground),
    activityBackgroundTint(ground),
    foregroundStyle(ink),
    privacySensitive(),
  ];
  const captionLine = (color: string) => (
    <Text modifiers={[...quiet(color), minimumScaleFactor(0.75)]}>{caption}</Text>
  );
  // The island clips each region at its edges and centres a line that comes out wider than its
  // region, so an overflowing line lost its first letter there. A frame of exactly the offered
  // width (a maximum alone would grow to fit the line) holds the line at its leading edge, so any
  // overflow goes to the trailing side, where the line truncates. It comes last, so it frames the
  // line as styled.
  const leadingEdge = frame({ minWidth: 0, maxWidth: Infinity, alignment: "leading" });
  return {
    compactLeading: disc,
    minimal: disc,
    // The set's values, or the next set's while resting: the ring already counts down.
    compactTrailing: (
      <Text modifiers={[...small, minimumScaleFactor(0.65)]}>
        {repsDelta ? `${p.repsLead}${adjustedReps}` : p.compact}
      </Text>
    ),
    expandedLeading: <Text modifiers={[...small, leadingEdge]}>{p.title}</Text>,
    expandedTrailing: elapsed,
    expandedBottom: (
      <HStack>
        {resting ? (
          <VStack alignment="leading" spacing={2} modifiers={[leadingEdge]}>
            {metric}
            {next(islandMuted)}
            {captionLine(islandMuted)}
          </VStack>
        ) : (
          <VStack alignment="leading" spacing={2} modifiers={[leadingEdge]}>
            {name}
            {metric}
            {captionLine(islandMuted)}
          </VStack>
        )}
        {/* The column already takes the width the buttons leave: a Spacer would split it. */}
        {controlsOn(false)}
      </HStack>
    ),
    banner: resting ? (
      <VStack alignment="leading" spacing={5} modifiers={card}>
        {header}
        <HStack>
          {countdown}
          <Spacer />
          {controlsOn(paper)}
        </HStack>
        {next(muted)}
        {captionLine(muted)}
      </VStack>
    ) : (
      <VStack alignment="leading" spacing={5} modifiers={card}>
        {header}
        {name}
        <HStack>
          {metric}
          <Spacer />
          {controlsOn(paper)}
        </HStack>
        {captionLine(muted)}
        {/* The workout's progress in sets. A rest has no bar: its countdown is its only timer. */}
        <HStack spacing={8}>
          <Text modifiers={[...quiet(muted), accessibilityLabel(`${p.done} of ${p.total} sets`)]}>
            {count}
          </Text>
          <ProgressView value={fraction} modifiers={[tint(ink)]} />
          <Text modifiers={quiet(muted)}>{p.volume}</Text>
        </HStack>
      </VStack>
    ),
    bannerSmall: (
      <VStack modifiers={[privacySensitive()]}>
        <Text modifiers={small}>{p.exercise}</Text>
        {metric}
      </VStack>
    ),
  };
}
export const workoutActivity = createLiveActivity("LeveWorkout", workoutLayout);
