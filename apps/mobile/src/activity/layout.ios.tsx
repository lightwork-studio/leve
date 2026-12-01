import { Button, HStack, Link, ProgressView, Spacer, Text, VStack } from "@expo/ui/swift-ui";
import {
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
  padding,
  privacySensitive,
  progressViewStyle,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { createLiveActivity, type LiveActivityEnvironment } from "expo-widgets";
import type { WorkoutContent } from "./session.ts";

function workoutLayout(p: WorkoutContent, env: LiveActivityEnvironment) {
  "widget";
  const bone = "#F3F1EC";
  const graphite = "#171A20";
  const orange = "#FF5A32";
  // Text on vermilion, as in the app: near-black in either appearance.
  const commitInk = "#1B0A03";
  const resting = p.restEnd > Date.now() && !env.isStale;
  // Leve's Appearance setting decides, as in the app; "system" follows the system's scheme, as
  // does an activity started before the setting was sent. The rest timer is inverted, as the
  // app's is: bone in the dark appearance, graphite on paper.
  const fixed = p.appearance === "light" || p.appearance === "dark";
  const light = (fixed ? p.appearance : env.colorScheme) === "light";
  const paper = resting !== light;
  const ink = paper ? graphite : bone;
  const ground = paper ? bone : graphite;
  const fraction = p.total ? p.done / p.total : 0;
  // The countdown should show a changed deadline immediately, without a content fade.
  const timerTransition = contentTransition("identity");
  const interval = { lower: new Date(p.restStart), upper: new Date(p.restEnd) };
  const small = [font({ size: 12, design: "monospaced" }), lineLimit(1), privacySensitive()];
  const big = [
    font({ size: 32, weight: "light" }),
    monospacedDigit(),
    lineLimit(1),
    minimumScaleFactor(0.6),
    privacySensitive(),
  ];
  const count = `${p.done}/${p.total}`;
  // The island's leading slot: the rest ring while resting, otherwise the sets done. SwiftUI's
  // Gauge draws nothing in a Live Activity, so the count is text. The ring prints its own
  // countdown, which has to shrink to fit inside it.
  const disc = resting ? (
    <ProgressView
      timerInterval={interval}
      modifiers={[
        progressViewStyle("circular"),
        timerTransition,
        tint(bone),
        font({ size: 9, design: "monospaced" }),
        monospacedDigit(),
        lineLimit(1),
        minimumScaleFactor(0.5),
        frame({ width: 26, height: 26 }),
        accessibilityLabel("Rest remaining"),
      ]}
    />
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
  const metric = resting ? (
    <Text timerInterval={interval} modifiers={[...big, timerTransition]} />
  ) : (
    <Text modifiers={big}>{p.measurements || (p.finish ? "Done" : "–")}</Text>
  );
  // Held at their own size, so the details beside them shorten before a label does.
  const control = (label: string, target: string, fill: string, text: string) => (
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
      ]}
    />
  );
  const open = (
    <Link
      destination={
        p.openUrl ??
        (p.finish ? "leve-preview:///workout/finish" : "leve-preview:///workout/active")
      }
      label={p.finish ? "Finish" : "Open"}
      modifiers={[foregroundStyle(orange)]}
    />
  );
  const restTicket = p.restKey ? `leveRest.${p.restKey}` : p.token;
  // Native timer actions can change the deadline without changing the set's ticket.
  const logTicket = p.token.split(".");
  if (logTicket.length === 5 && logTicket[0] === "leve1") logTicket[3] = String(p.restEnd);
  // The rest buttons as in the app: −15 and +15 are the ink at 13% over the ground, labelled in
  // the ink; Skip is solid ink, labelled in the ground's colour. Each button sets its own label
  // colour, since the surrounding ink would otherwise reach it. The banner's ground follows the
  // appearance; the island's is always black, so its buttons take the dark ground's colours.
  const controlsOn = (onBone: boolean) => {
    const fg = onBone ? graphite : bone;
    const bg = onBone ? bone : graphite;
    const nudge = onBone ? "#D6D5D1" : "#34363B";
    return !p.interactive ? (
      open
    ) : resting ? (
      <HStack spacing={5}>
        {control("−15", `${restTicket}:less`, nudge, fg)}
        {control("+15", `${restTicket}:more`, nudge, fg)}
        {control("Skip", `${restTicket}:skip`, fg, bg)}
      </HStack>
    ) : p.canLog ? (
      control("Log", `${logTicket.join(".")}:log`, orange, commitInk)
    ) : (
      open
    );
  };
  // One shape in both states: the exercise, its big figure beside the buttons, then a quiet line.
  // While resting the figure is the countdown and the line says what comes next. The inverted
  // ground already says it's a rest, so no label repeats it.
  const caption = resting
    ? [p.set && `next ${p.set}`, p.measurements].filter(Boolean).join(" · ")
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
  return {
    compactLeading: disc,
    minimal: disc,
    // The set's values, or the next set's while resting: the ring already counts down.
    compactTrailing: <Text modifiers={[...small, minimumScaleFactor(0.65)]}>{p.compact}</Text>,
    expandedLeading: <Text modifiers={small}>{p.title}</Text>,
    expandedTrailing: elapsed,
    expandedBottom: (
      <HStack>
        <VStack alignment="leading" spacing={2}>
          {name}
          {metric}
          <Text modifiers={[...quiet(islandMuted), minimumScaleFactor(0.75)]}>{caption}</Text>
        </VStack>
        <Spacer />
        {controlsOn(false)}
      </HStack>
    ),
    banner: (
      <VStack
        alignment="leading"
        spacing={5}
        modifiers={[
          padding({ all: 14 }),
          // iOS can shift the activity's background tint on the Lock Screen (a bone tint came out
          // khaki), so paint the ground too. The tint stays for the system's own controls.
          background(ground),
          activityBackgroundTint(ground),
          foregroundStyle(ink),
          privacySensitive(),
        ]}
      >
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
        {name}
        <HStack>
          {metric}
          <Spacer />
          {controlsOn(paper)}
        </HStack>
        <Text modifiers={[...quiet(muted), minimumScaleFactor(0.75)]}>{caption}</Text>
        {/* The workout's progress in sets, in both states. The countdown above is the rest's only
            timer: a timer bar would print it a second time. */}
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
