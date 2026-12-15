import {
  Background,
  Button,
  HStack,
  Link,
  Mask,
  ProgressView,
  Rectangle,
  Spacer,
  Text,
  VStack,
  ZStack,
} from "@expo/ui/swift-ui";
import {
  accessibilityElement,
  accessibilityHidden,
  accessibilityLabel,
  activityBackgroundTint,
  background,
  brightness,
  buttonStyle,
  contentTransition,
  contrast,
  fixedSize,
  font,
  foregroundStyle,
  frame,
  invalidatableContent,
  lineLimit,
  luminanceToAlpha,
  minimumScaleFactor,
  monospacedDigit,
  multilineTextAlignment,
  padding,
  privacySensitive,
  progressViewStyle,
  scaleEffect,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { createLiveActivity, type LiveActivityEnvironment } from "expo-widgets";
import type { ReactNode } from "react";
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
  const orange = "#FF5A32";
  // Vermilion text on the paper ground is about 2.6:1, too faint to read, so text there takes a
  // deeper vermilion of the same hue (4.9:1). On the dark ground and in the island it stays.
  const orangeOnPaper = "#BD320F";
  const vermilionOn = (onPaper: boolean) => (onPaper ? orangeOnPaper : orange);
  // Text on vermilion, as in the app: near-black in either appearance.
  const commitInk = "#1B0A03";
  const resting = p.restEnd > Date.now() && !env.isStale;
  // Leve's Appearance setting decides, as in the app; "system" follows the system's scheme, as
  // does an activity started before the setting was sent. The rest timer is inverted, as the
  // app's is: the paper ground in the dark appearance, the dark ground in the light one.
  const fixed = p.appearance === "light" || p.appearance === "dark";
  const light = (fixed ? p.appearance : env.colorScheme) === "light";
  const fraction = p.total ? p.done / p.total : 0;
  // The countdown should show a changed deadline immediately, without a content fade.
  const timerTransition = contentTransition("identity");
  const interval = { lower: new Date(p.restStart), upper: new Date(p.restEnd) };
  const small = [font({ size: 12, design: "monospaced" }), lineLimit(1), privacySensitive()];
  // Each figure takes exactly one font: SwiftUI uses the one nearest the text, so a second font
  // added after the first would be ignored. While a tap's intent runs (−15, +15, −1, +1, Log),
  // iOS pulses the figures, so the tap shows before the activity's update does.
  const figure = [
    monospacedDigit(),
    lineLimit(1),
    minimumScaleFactor(0.6),
    privacySensitive(),
    invalidatableContent(),
  ];
  const big = [font({ size: 32, weight: "light" }), ...figure];
  const count = `${p.done}/${p.total}`;
  // Read by Leve's expo-widgets patch, which then draws the ring without its countdown.
  const ringWithoutCountdown = { leveHidesValueLabel: true };
  // The ring's diameter in the island, and the width its countdown has inside the stroke.
  const ring = 26;
  const ringInside = 20;

  // Leve is suspended while the phone is locked, so it can't send the next set when a rest ends,
  // and iOS redraws a stale activity only minutes later, if at all. Both states are drawn while
  // resting instead, each through a mask that iOS's own timer switches at the rest's end: a bar
  // that fills (or empties) over the rest's last 50 ms, drawn white on black, stretched over the
  // view and turned into its alpha. Before the end the rest shows; after it, the next set. Only
  // the near-white fill survives the threshold: the bar's track, however light the system draws
  // it, goes black. A hidden button still takes taps, so nothing in either state can log a set:
  // after the end the set's view offers only Ready, which is Skip, and Log shows once a tap on
  // it (or Leve) has ended the rest. A Log tap right after Ready or Skip is dropped (Leve's
  // expo-widgets patch): Log is drawn partly where they were. VoiceOver keeps the rest's view,
  // whose Skip then does what Ready does.
  const switchStart = new Date(p.restEnd - 50);
  const switchEnd = new Date(p.restEnd);
  const step = (after: boolean) => (
    <ZStack modifiers={[brightness(-0.45), contrast(100), luminanceToAlpha()]}>
      <Rectangle modifiers={[foregroundStyle("#000000")]} />
      <ProgressView
        timerInterval={{ lower: switchStart, upper: switchEnd }}
        countsDown={!after}
        {...ringWithoutCountdown}
        modifiers={[
          progressViewStyle("linear"),
          tint("#FFFFFF"),
          scaleEffect({ x: 1, y: 1000 }),
          timerTransition,
        ]}
      />
    </ZStack>
  );
  const shownUntilEnd = (view: ReactNode) => (
    <Mask>
      {view}
      <Mask.Content>{step(false)}</Mask.Content>
    </Mask>
  );
  // VoiceOver reads the rest's view: the set's, under it, stays out of the way.
  const shownFromEnd = (view: ReactNode) => (
    <Mask modifiers={[accessibilityHidden(true)]}>
      {view}
      <Mask.Content>{step(true)}</Mask.Content>
    </Mask>
  );
  /**
   * The rest's view until it ends, then the set's. The rest's lies on top, so its buttons take
   * the taps while it shows; once it has ended they do nothing but Skip, as Ready under it does.
   */
  const atRestEnd = (
    during: ReactNode,
    after: ReactNode,
    alignment: "top" | "center" = "center",
  ) => (
    <ZStack alignment={alignment}>
      {shownFromEnd(after)}
      {shownUntilEnd(during)}
    </ZStack>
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
  // Held at their own size, so the details beside them shorten before a label does. Skip and
  // Ready sit centred in one width, so the rest's Skip lies over Ready.
  const skipSlot = 76;
  const control = (
    label: string,
    target: string,
    fill: string,
    text: string,
    slot?: number,
    spoken?: string,
  ) => <Button label={label} target={target} modifiers={controlStyle(fill, text, slot, spoken)} />;
  const controlStyle = (fill: string, text: string, slot?: number, spoken?: string) => [
    buttonStyle("borderedProminent"),
    tint(fill),
    foregroundStyle(text),
    font({ size: 15, weight: "semibold", design: "monospaced" }),
    lineLimit(1),
    fixedSize(),
    ...(slot ? [frame({ width: slot })] : []),
    ...(spoken ? [accessibilityLabel(spoken)] : []),
  ];
  // In the vermilion for the ground the link sits on.
  const open = (onPaper: boolean) => (
    <Link
      destination={
        p.openUrl ??
        (p.finish ? "leve-preview:///workout/finish" : "leve-preview:///workout/active")
      }
      label={p.logReviewTarget ? "Review" : p.finish ? "Finish" : "Open"}
      modifiers={[foregroundStyle(vermilionOn(onPaper))]}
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
  const skipTarget = `${restTicket}:skip`;
  // On the Lock Screen each button is a toggle (Leve's expo-widgets patch draws a node marked
  // leveTapToggle as one). iOS draws a toggle's other state the moment it is tapped, while a
  // button shows nothing new until the activity's update has been drawn. Pressed, −15, +15, −1
  // and +1 fill with `pressedFill`; Skip, Ready and Log, which finish something, turn into a
  // check. Each toggle holds its pill alone, so no other tap on the card can reach it. The mark
  // changes with every update, so the next one is drawn unpressed. The island keeps buttons.
  const mark = `${logTarget}.${repsDelta}.${p.leveRedrawn ?? 0}`;
  const tapToggle = (
    label: string,
    target: string,
    fill: string,
    text: string,
    more: {
      slot?: number;
      spoken?: string;
      spokenPressed?: string;
      pressedFill?: string;
      pressedText?: string;
      nextLabel?: string;
      nextFill?: string;
      nextText?: string;
      switchAt?: number;
    },
  ) => {
    const { slot, ...props } = more;
    return (
      <ZStack
        {...{ leveTapToggle: true, label, target, mark, fill, text, ...props }}
        modifiers={controlStyle(fill, text, slot)}
      >
        {/* The patch draws the toggle's label itself. */}
        {null}
      </ZStack>
    );
  };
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
  const islandMuted = "#A9AEB8";
  // The island clips each region at its edges and centres a line that comes out wider than its
  // region, so an overflowing line lost its first letter there. A frame of exactly the offered
  // width (a maximum alone would grow to fit the line) holds the line at its leading edge, so any
  // overflow goes to the trailing side, where the line truncates. It comes last, so it frames the
  // line as styled.
  const leadingEdge = frame({ minWidth: 0, maxWidth: Infinity, alignment: "leading" });
  // While resting, the banner's row with the buttons, at one height in both states: the rest's
  // countdown, or the exercise over its values beside Ready.
  const row = frame({ height: 58 });
  const cardPadding = padding({ all: 14 });
  const cardSpacing = 5;
  // One height for the card's header, so what lies over the cards can be placed under it.
  const headerHeight = frame({ height: 17 });

  /**
   * Everything that differs between the states: a rest, the set after a rest that has run out
   * (`ready`, whose only button is Ready), and the set once no rest runs.
   */
  const look = (kind: "rest" | "ready" | "set") => {
    const rest = kind === "rest";
    const paper = rest !== light;
    const ink = paper ? graphite : bone;
    const ground = paper ? paperGround : darkGround;
    const muted = paper ? "#484D57" : "#A9AEB8";
    // The island's leading slot: the rest ring while resting, otherwise the sets done. SwiftUI's
    // Gauge draws nothing in a Live Activity, so the count is text. iOS prints the ring's own
    // countdown at a size of its choosing, which overflows a ring this small, so the ring hides
    // it (Leve's expo-widgets patch) and a countdown sized to fit inside is printed over it.
    const disc = rest ? (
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
    // An adjusted count is printed in vermilion, so it reads as not yet the set's own: the
    // ground's vermilion on the card, the dark ground's in the island.
    const metricOn = (onPaper: boolean) =>
      rest ? (
        <Text timerInterval={interval} modifiers={[...big, timerTransition]} />
      ) : repsDelta ? (
        <Text modifiers={big}>
          {p.repsLead || null}
          <Text modifiers={[foregroundStyle(vermilionOn(onPaper))]}>{String(adjustedReps)}</Text>
          {" reps"}
        </Text>
      ) : (
        <Text modifiers={big}>{p.measurements || (p.finish ? "Done" : "–")}</Text>
      );
    const metric = metricOn(paper);
    const islandMetric = metricOn(false);
    // The rest buttons as in the app: −15 and +15 are the ink at 13% over the ground, labelled in
    // the ink; Skip is solid ink, labelled in the ground's colour. Each button sets its own label
    // colour, since the surrounding ink would otherwise reach it. The banner's ground follows the
    // appearance; the island's is always black, so its buttons take the dark ground's colours.
    const controlsOn = (onPaper: boolean, lockScreen = false) => {
      const fg = onPaper ? graphite : bone;
      const bg = onPaper ? paperGround : darkGround;
      const nudge = onPaper ? "#D2D0CB" : "#2E2F33";
      const log = (target: string) =>
        lockScreen
          ? tapToggle("Log", target, orange, commitInk, { spokenPressed: "Logged" })
          : control("Log", target, orange, commitInk);
      const adjust = (label: string, target: string, spoken?: string) =>
        lockScreen
          ? tapToggle(label, target, nudge, fg, {
              spoken,
              pressedFill: fg,
              pressedText: bg,
            })
          : control(label, target, nudge, fg, undefined, spoken);
      // Skip and Ready are one toggle over both cards (`skipOverCards`), so each card leaves its
      // place free.
      const skip = (label: string) =>
        lockScreen ? (
          <Spacer modifiers={[frame({ width: skipSlot })]} />
        ) : (
          control(label, skipTarget, fg, bg, skipSlot)
        );
      return !p.interactive ? (
        open(onPaper)
      ) : rest ? (
        <HStack spacing={5}>
          {adjust("−15", `${restTicket}:less`)}
          {adjust("+15", `${restTicket}:more`)}
          {skip("Skip")}
        </HStack>
      ) : kind === "ready" ? (
        // The rest is over but Leve, suspended, hasn't ended it. Ready is Skip, styled as the
        // rest's: it ends the rest, and the set's own buttons follow, Log in a place of its own.
        skip("Ready")
      ) : !p.canLog || p.logReviewTarget ? (
        open(onPaper)
      ) : hasReps ? (
        // A set with reps takes −1 and +1 beside Log, styled as the rest's −15 and +15. The
        // widget extension applies them to the activity without opening Leve.
        <HStack spacing={5}>
          {adjust("−1", `${logTarget}:fewer`, "One rep fewer")}
          {adjust("+1", `${logTarget}:extra`, "One rep more")}
          {log(`${logTarget}:${logAction}`)}
        </HStack>
      ) : (
        log(`${logTarget}:log`)
      );
    };
    // Between sets the exercise leads, with its values beside Log. While resting the countdown
    // leads, large, with what comes next under it, and the sets bar steps aside. The two shapes
    // and the inverted ground tell the states apart at a glance, so no label says it's a rest.
    // While adjusted, the caption keeps the count Log would otherwise record.
    const caption = rest
      ? [p.set, values, `${count} sets`].filter(Boolean).join(" · ")
      : repsDelta
        ? `Target ${p.reps}`
        : [p.set, p.previous && `last ${p.previous}`].filter(Boolean).join(" · ");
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
      <HStack spacing={6} modifiers={[headerHeight]}>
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
    const captionLine = (color: string) => (
      <Text modifiers={[...quiet(color), minimumScaleFactor(0.75)]}>{caption}</Text>
    );
    // iOS can shift the activity's background tint on the Lock Screen (a bone tint came out
    // khaki), so paint the ground too. The tint stays for the system's own controls. While
    // resting, the banner paints both grounds under the cards, each until or from the rest's end.
    const card = [
      cardPadding,
      ...(resting ? [] : [background(ground), activityBackgroundTint(ground)]),
      foregroundStyle(ink),
      privacySensitive(),
    ];
    return {
      ground,
      ink,
      disc,
      metric: islandMetric,
      expandedBottom: (
        <HStack>
          {rest ? (
            <VStack alignment="leading" spacing={2} modifiers={[leadingEdge]}>
              {islandMetric}
              {next(islandMuted)}
              {captionLine(islandMuted)}
            </VStack>
          ) : (
            <VStack alignment="leading" spacing={2} modifiers={[leadingEdge]}>
              {name}
              {islandMetric}
              {captionLine(islandMuted)}
            </VStack>
          )}
          {/* The column already takes the width the buttons leave: a Spacer would split it. */}
          {controlsOn(false)}
        </HStack>
      ),
      // While resting, the row with the buttons comes second in both states, at one height, so
      // Ready lies under Skip.
      card: rest ? (
        <VStack alignment="leading" spacing={cardSpacing} modifiers={card}>
          {header}
          <HStack modifiers={[row]}>
            {countdown}
            <Spacer />
            {controlsOn(paper, true)}
          </HStack>
          {next(muted)}
          {captionLine(muted)}
        </VStack>
      ) : (
        <VStack alignment="leading" spacing={cardSpacing} modifiers={card}>
          {header}
          {kind === "ready" ? null : name}
          <HStack modifiers={kind === "ready" ? [row] : []}>
            {kind === "ready" ? (
              <VStack alignment="leading" spacing={2}>
                {name}
                {metric}
              </VStack>
            ) : (
              metric
            )}
            <Spacer />
            {controlsOn(paper, true)}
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
    };
  };

  // The set's values, or the next set's while resting: the ring already counts down.
  const compactTrailing = (
    <Text modifiers={[...small, minimumScaleFactor(0.65)]}>
      {repsDelta ? `${p.repsLead}${adjustedReps}` : p.compact}
    </Text>
  );
  const expandedLeading = <Text modifiers={[...small, leadingEdge]}>{p.title}</Text>;
  const bannerSmall = (metric: ReactNode) => (
    <VStack modifiers={[privacySensitive()]}>
      <Text modifiers={small}>{p.exercise}</Text>
      {metric}
    </VStack>
  );
  if (!resting) {
    const set = look("set");
    return {
      compactLeading: set.disc,
      minimal: set.disc,
      compactTrailing,
      expandedLeading,
      expandedTrailing: elapsed,
      expandedBottom: set.expandedBottom,
      banner: set.card,
      bannerSmall: bannerSmall(set.metric),
    };
  }
  const rest = look("rest");
  const ready = look("ready");
  const cards = atRestEnd(rest.card, ready.card, "top");
  // Skip until the rest's end, Ready after it. The rest's card lies on top and takes the taps even
  // once hidden, so a Skip drawn in it would be pressed unseen under Ready. One toggle over both
  // cards, in the place each leaves free, shows its check on whichever of the two is drawn. The
  // empty space around it takes no taps.
  const skipOverCards = (
    <VStack alignment="leading" spacing={cardSpacing} modifiers={[cardPadding]}>
      <Spacer modifiers={[headerHeight]} />
      <HStack modifiers={[row]}>
        <Spacer />
        {tapToggle("Skip", skipTarget, rest.ink, rest.ground, {
          slot: skipSlot,
          spokenPressed: "Skipped",
          nextLabel: "Ready",
          nextFill: ready.ink,
          nextText: ready.ground,
          switchAt: p.restEnd,
        })}
      </HStack>
    </VStack>
  );
  return {
    compactLeading: atRestEnd(rest.disc, ready.disc),
    minimal: atRestEnd(rest.disc, ready.disc),
    compactTrailing,
    expandedLeading,
    expandedTrailing: elapsed,
    expandedBottom: atRestEnd(rest.expandedBottom, ready.expandedBottom),
    // The tint under a rest is the set's: it is what remains once the rest has ended.
    banner: (
      <Background modifiers={[activityBackgroundTint(ready.ground), privacySensitive()]}>
        {p.interactive ? (
          <ZStack alignment="top">
            {cards}
            {skipOverCards}
          </ZStack>
        ) : (
          cards
        )}
        <Background.Content>
          {atRestEnd(
            <Rectangle modifiers={[foregroundStyle(rest.ground)]} />,
            <Rectangle modifiers={[foregroundStyle(ready.ground)]} />,
          )}
        </Background.Content>
      </Background>
    ),
    bannerSmall: bannerSmall(atRestEnd(rest.metric, ready.metric)),
  };
}
export const workoutActivity = createLiveActivity("LeveWorkout", workoutLayout);
