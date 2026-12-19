import type { SetMetric } from "@leve/core";
import { type ComponentRef, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import {
  PanResponder,
  Platform,
  type StyleProp,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from "react-native";
import Animated, {
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import Svg, { Line } from "react-native-svg";
import { type Rest, restProgress } from "../../data/rest-timer.ts";
import { padTrace } from "../../diagnostics/pad-trace.ts";
import { type PadKey, takesDecimal } from "../../model/inline-edit.ts";
import { font, numeral, radius, touch, type } from "../../theme.ts";
import {
  CheckIcon,
  CloseIcon,
  DeleteIcon,
  EditIcon,
  ForwardIcon,
  MinusIcon,
  PlusIcon,
} from "../icons.tsx";
import { easeOut, layout, layoutDuration } from "../motion.ts";
import { Tap } from "../tap.tsx";
import { themedStyles, useColors, useStyles } from "../themed.ts";
import { clock, useTicker } from "../use-ticker.ts";
import {
  beginValueDrag,
  isValueDrag,
  moveValueDrag,
  refusedValueDrag,
  type ValueDrag,
} from "./value-drag.ts";

// The live workout's dock: the one place a set is typed and logged. It is a strip of steppers with
// the log button at its end, a number pad while a field is being typed, or, during rest, only the
// countdown.

/** The pad's last key: on to the next field (named), or done. */
export interface NextKey {
  /** Where Next goes ("reps", "set 3", "Squat · set 1"); nothing means this is the last field. */
  to: string | null;
}

/**
 * A gym-sized number pad: digits, the field's ± step, delete, and Next. Keys press as the finger
 * lands, so a burst typed with two thumbs keeps every key (see `Tap`'s `pressOnTouch`).
 */
export function Keypad({
  metric,
  step,
  next,
  tall = false,
  decimal = takesDecimal(metric),
  trace = "set",
  onKey,
  onStep,
  onNext,
}: {
  metric: SetMetric;
  /** The ± step as shown ("2.5", "5 s"). */
  step: string;
  next: NextKey;
  tall?: boolean;
  /** Offers the decimal point; the metric decides unless this is given. */
  decimal?: boolean;
  /** What the diagnostics trace calls this pad. */
  trace?: string;
  onKey: (key: PadKey) => void;
  onStep: (direction: -1 | 1) => void;
  onNext: () => void;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  const pad = useRef<ComponentRef<typeof View>>(null);
  // Builds that send diagnostics follow every touch on the pad while it is open
  // (src/diagnostics/pad-trace.ts); elsewhere these calls do nothing.
  const measure = () => {
    const view = pad.current;
    // Test renderers stand in for views without it.
    if (padTrace.on && typeof view?.measureInWindow === "function")
      view.measureInWindow((x, y, width, height) => padTrace.frame(x, y, width, height));
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: one trace for as long as the pad shows; the field it types into is followed below.
  useEffect(() => {
    // The recorder keeps the touches on this view (React Native's elements carry their tag).
    padTrace.open(trace, metric, (pad.current as { __nativeTag?: number } | null)?.__nativeTag);
    measure();
    return () => padTrace.close();
  }, [trace]);
  useEffect(() => padTrace.field(metric), [metric]);
  /** Tells the trace which key the touch pressed, before the key does anything. */
  const traced =
    (name: string, press: () => void) =>
    (event?: unknown): void => {
      padTrace.key(name, event);
      press();
    };
  const digit = (key: PadKey) => (
    <Tap
      pressOnTouch
      key={key}
      accessibilityRole="button"
      accessibilityLabel={key}
      onPress={traced(key, () => onKey(key))}
      scaleTo={0.95}
      style={[styles.key, tall && styles.keyTall]}
    >
      <Text style={styles.digit}>{key}</Text>
    </Tap>
  );
  const fn = (label: string, name: string, content: ReactNode, onPress: () => void) => (
    <Tap
      pressOnTouch
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={traced(name, onPress)}
      scaleTo={0.95}
      style={[styles.key, styles.fnKey, tall && styles.keyTall]}
    >
      {content}
    </Tap>
  );
  const stepText = (sign: string) => <Text style={styles.fnText}>{`${sign}${step}`}</Text>;
  return (
    <View
      ref={pad}
      role="group"
      aria-label="Number pad"
      style={styles.pad}
      // Its own native view, so a touch between keys reaches it too.
      collapsable={false}
      onTouchStart={padTrace.touch}
      onLayout={measure}
    >
      <View style={styles.padRow}>
        {digit("1")}
        {digit("2")}
        {digit("3")}
        {fn(`Step down ${step}`, "−", stepText("−"), () => onStep(-1))}
      </View>
      <View style={styles.padRow}>
        {digit("4")}
        {digit("5")}
        {digit("6")}
        {fn(`Step up ${step}`, "+", stepText("+"), () => onStep(1))}
      </View>
      <View style={styles.padRow}>
        {digit("7")}
        {digit("8")}
        {digit("9")}
        {fn("Delete", "delete", <DeleteIcon color={c.fg2} size={20} />, () => onKey("delete"))}
      </View>
      <View style={styles.padRow}>
        {decimal ? (
          <Tap
            pressOnTouch
            accessibilityRole="button"
            accessibilityLabel="Decimal point"
            onPress={traced(".", () => onKey("."))}
            scaleTo={0.95}
            style={[styles.key, tall && styles.keyTall]}
          >
            <Text style={styles.digit}>.</Text>
          </Tap>
        ) : (
          <View style={[styles.key, styles.keyBlank, tall && styles.keyTall]} />
        )}
        {digit("0")}
        <Tap
          pressOnTouch
          accessibilityRole="button"
          accessibilityLabel={next.to ? `Next: ${next.to}` : "Done"}
          onPress={traced("next", onNext)}
          scaleTo={0.97}
          style={[styles.key, styles.goKey, tall && styles.keyTall]}
        >
          <View style={styles.goLine}>
            <Text style={styles.goText}>{next.to ? "Next" : "Done"}</Text>
            {next.to ? (
              <ForwardIcon color={c.bg} size={16} />
            ) : (
              <CheckIcon color={c.bg} size={16} strokeWidth={2.4} />
            )}
          </View>
          {next.to ? (
            <Text style={styles.goTo} numberOfLines={1}>
              {next.to}
            </Text>
          ) : null}
        </Tap>
      </View>
    </View>
  );
}

/** The dock's heading while a set in the list is being typed: which set, which field, and Done. */
export function EditHeader({
  chip,
  logged,
  exercise,
  detail,
  announcement,
  onDone,
  onCancel,
}: {
  chip: string;
  logged: boolean;
  exercise: string;
  /** "Set 2 · weight · logged · last 80 × 8" */
  detail: string;
  /** What a screen reader says as the value changes. */
  announcement: string;
  /** Without it there is no Done here: the pad's own last key is the only one. */
  onDone?: () => void;
  /** A ✕ that closes the pad and keeps what was there before. */
  onCancel?: () => void;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  return (
    <View style={styles.editHead}>
      <View
        accessible
        accessibilityLabel={announcement}
        accessibilityLiveRegion="polite"
        aria-live="polite"
        style={styles.editTarget}
      >
        <SetMarker label={chip} logged={logged} />
        <View style={styles.editText}>
          <Text style={styles.editExercise} numberOfLines={1}>
            {exercise}
          </Text>
          <Text style={styles.editDetail} numberOfLines={1}>
            {detail}
          </Text>
        </View>
      </View>
      {onCancel && (
        <Tap
          accessibilityRole="button"
          accessibilityLabel="Close without saving"
          hitSlop={4}
          onPress={onCancel}
          scaleTo={0.92}
          style={styles.cancel}
        >
          <CloseIcon color={c.fg2} size={15} />
        </Tap>
      )}
      {onDone && <DoneButton label="Done typing" onPress={onDone} />}
    </View>
  );
}

/** The small filled Done at the end of the dock's heading. */
export function DoneButton({ label, onPress }: { label: string; onPress: () => void }) {
  const styles = useStyles(sheet);
  const c = useColors();
  return (
    <Tap
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={6}
      onPress={onPress}
      style={styles.done}
    >
      <CheckIcon color={c.bg} size={14} strokeWidth={2.6} />
      <Text style={styles.doneText}>Done</Text>
    </Tap>
  );
}

/** The dashed chip that marks the set the dock is about (solid once that set is logged). */
export function SetMarker({ label, logged = false }: { label: string; logged?: boolean }) {
  const styles = useStyles(sheet);
  return (
    <View style={[styles.marker, logged && styles.markerLogged]}>
      <Text style={styles.markerText}>{label}</Text>
    </View>
  );
}

/** One field of the dock's strip. */
export interface StripField {
  metric: SetMetric;
  /** weight, reps, time… */
  name: string;
  text: string;
  /** Typed or accepted, rather than a suggestion. */
  firm: boolean;
  /** kg, reps, m:ss… */
  unit: string;
  target?: string | undefined;
  /** The ± step as shown, next to the unit for weights. */
  step?: string;
  /** How many steps the value is from zero, to slide the ruler under it. */
  steps: number;
  editing: boolean;
  /** Steps the value as − or + does; false when the screen refused the step. */
  onStep: (direction: -1 | 1) => boolean;
  onEdit: () => void;
}

/** Three 44 pt targets and the field's 1 pt hairline. */
const FULL_FIELD = 3 * touch + 1;
/** The check that logs the set. */
const CHECK = 56;
const EFFORT = touch + 4;

/**
 * The strip's columns for its width (outer, with its 1 pt border) and the fields it shows. The
 * set's marker sits in the line above, so the fields share everything but the check. Beside a
 * weight, the other field gets room for three 44 pt targets and the weight takes the rest; where
 * there isn't room for that, every field gets the same share. A narrow phone (under 340 pt of
 * strip) draws slimmer steppers. `boxes` is each field's width with its hairline, empty until the
 * strip has been measured. A width with less than a touch target per field is a measurement taken
 * before the strip had its place (a phone can report one and nothing after), so it counts as none:
 * sized from it, every field would be drawn 0 pt wide.
 */
export function stripLayout(
  width: number,
  metrics: readonly SetMetric[] = ["weight", "reps"],
  hasEffort = false,
) {
  const compact = width > 0 && width < 340;
  const stepper = compact ? (hasEffort ? 25 : 30) : 34;
  const room = width - 2 - CHECK - (hasEffort ? EFFORT : 0);
  if (width <= 0 || room < touch * Math.max(1, metrics.length))
    return { compact: false, stepper: 34, check: CHECK, boxes: [] as number[] };
  const even = room / Math.max(1, metrics.length);
  const weight = metrics.indexOf("weight");
  const other = Math.min(FULL_FIELD, even);
  const boxes = metrics.map((_, i) =>
    weight === -1 || metrics.length === 1
      ? even
      : i === weight
        ? room - other * (metrics.length - 1)
        : other,
  );
  return { compact, stepper, check: CHECK, boxes };
}

/**
 * How far a stepper's touch reaches into the value beside it (`value` pt wide as drawn): far
 * enough for a 44 pt target while the value keeps 44 pt of its own. A field too narrow for three
 * 44 pt targets is shared evenly between −, value and +, so the value can always be tapped.
 */
export function stepperReach(stepper: number, value: number): number {
  const field = value + 2 * stepper;
  return Math.max(0, Math.min(touch, field / 3) - stepper);
}

/**
 * The size a value is drawn at to fit `width`: `largest` when it fits, smaller for a long value in
 * a narrow column ("8–12" reps on a small phone), never under 11 pt. Thin tabular numerals are
 * about 0.6 em wide each.
 */
export function valueSize(text: string, width: number, largest: number): number {
  if (width <= 0) return largest;
  const fit = Math.floor(width / (Math.max(1, text.length) * 0.6));
  return Math.max(11, Math.min(largest, fit));
}

/**
 * The logging strip: a − value + stepper per field with a ruler under each value, and the
 * vermilion check at its end, which logs the set. The set's marker is in the line above it.
 */
export function SetStrip({
  fields,
  effort,
  logLabel,
  canLog,
  onLog,
}: {
  fields: StripField[];
  effort?:
    | {
        label: string;
        value: number | null;
        target: string | null;
        onEdit?: (() => void) | undefined;
      }
    | undefined;
  logLabel: string;
  canLog: boolean;
  onLog: () => void;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  const [width, setWidth] = useState(0);
  const layout = stripLayout(
    width,
    fields.map((field) => field.metric),
    !!effort,
  );
  return (
    <View style={styles.strip} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
      {fields.map((field, i) => (
        <StripSegment
          key={field.metric}
          field={field}
          layout={layout}
          box={layout.boxes[i]}
          first={i === 0}
          capped={field.metric !== "weight" && fields.some((other) => other.metric === "weight")}
        />
      ))}
      {effort && (
        <Tap
          accessibilityRole="button"
          accessibilityLabel={`${effort.label} in dock`}
          accessibilityHint={`${effort.value ?? "Empty"}${effort.target === null ? "" : `, target ${effort.target}`}`}
          disabled={!effort.onEdit}
          onPress={effort.onEdit}
          style={[styles.segment, styles.stripEffort]}
        >
          <Text style={styles.valueUnit}>{effort.label}</Text>
          <Text style={[styles.effortValue, effort.value === null && styles.valueHint]}>
            {effort.value ?? "–"}
          </Text>
          {effort.target !== null && <Text style={styles.valueUnit}>{effort.target}</Text>}
        </Tap>
      )}
      <Tap
        accessibilityRole="button"
        accessibilityLabel={logLabel}
        accessibilityState={{ disabled: !canLog }}
        disabled={!canLog}
        onPress={onLog}
        scaleTo={0.94}
        style={[styles.check, { width: layout.check }, !canLog && styles.checkOff]}
      >
        <CheckIcon color={c.commitInk} size={26} strokeWidth={2.4} />
      </Tap>
    </View>
  );
}

/**
 * One field of the strip: − value +. Each stepper's touch reaches into the value beside it (and
 * sits above it), up to a 44 pt target where the value keeps room to be tapped too. Dragging the
 * field sideways scrolls its ruler and steps the value as − and + do, one step per `DRAG_STEP`
 * (`value-drag.ts` says which way); a tap still types the value or steps it.
 */
function StripSegment({
  field,
  layout,
  box,
  first,
  capped,
}: {
  field: StripField;
  layout: ReturnType<typeof stripLayout>;
  /** The field's width with its hairline; unknown until the strip has been measured. */
  box: number | undefined;
  /** Whether it is the strip's first field, on the strip's rounded corner. */
  first: boolean;
  /** Whether it stops at three 44 pt targets and leaves the rest to the weight beside it. */
  capped: boolean;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  // The value is drawn between the two steppers.
  const width = box === undefined ? 0 : Math.max(0, box - 1 - 2 * layout.stepper);
  const reach = stepperReach(layout.stepper, width);
  const size = valueSize(field.text, width, field.text.length > 4 ? 25 : 31);
  const stepper = [styles.stepper, { width: layout.stepper }];
  const step = field.step ? `, ${field.step} ${field.unit}` : "";
  // Where the ruler is drawn while the field is dragged. It follows the finger between steps on
  // its own, rather than adding to `field.steps`, which a step's render may update a frame apart.
  const [dragged, setDragged] = useState<number | null>(null);
  const latest = useRef(field);
  latest.current = field;
  const drag = useRef<ValueDrag | null>(null);
  const responder = useMemo(() => {
    const end = () => {
      drag.current = null;
      setDragged(null);
    };
    return PanResponder.create({
      // Taken from the value's or a stepper's tap once the finger clearly goes sideways, so the
      // tap is cancelled; a vertical move is left to the sheet and the list.
      onMoveShouldSetPanResponderCapture: (_, g) => isValueDrag(g.dx, g.dy),
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (_, g) => {
        drag.current = beginValueDrag(latest.current.steps, g.dx);
        setDragged(drag.current.start);
      },
      onPanResponderMove: (_, g) => {
        const before = drag.current;
        if (!before) return;
        const next = moveValueDrag(before, g.dx);
        // Each step on its own and in order, through the same path as − and + (and with their
        // haptic tick). Drafts are this device's memory, so a step per crossing is cheap.
        const direction = next.steps < 0 ? -1 : 1;
        for (let i = 0; i < Math.abs(next.steps); i++) {
          if (!latest.current.onStep(direction)) {
            // Refused: the value stays where it got to, and so does the ruler, until the finger
            // moves on from here.
            drag.current = refusedValueDrag(before, i * direction, g.dx);
            setDragged(drag.current.start);
            return;
          }
        }
        drag.current = next.drag;
        setDragged(next.shown);
      },
      onPanResponderRelease: end,
      onPanResponderTerminate: end,
    });
  }, []);
  return (
    <View
      {...responder.panHandlers}
      style={[
        styles.segment,
        // Laid out by flex alone, as `stripLayout` describes it, so the fields fill the strip
        // even when its measured width is wrong; the measurement only sizes what is drawn inside.
        capped && { maxWidth: FULL_FIELD },
        field.editing && styles.segmentOn,
        field.editing && first && styles.segmentOnFirst,
      ]}
    >
      <Tap
        accessibilityRole="button"
        accessibilityLabel={`Less ${field.name}${step}`}
        hitSlop={{ right: reach }}
        onPress={() => field.onStep(-1)}
        scaleTo={0.9}
        style={stepper}
      >
        <MinusIcon color={c.fg2} size={17} strokeWidth={2} />
      </Tap>
      <Tap
        accessibilityRole="button"
        accessibilityLabel={`Type ${field.name}`}
        accessibilityHint={`${field.text} ${field.unit}${field.target ? `, target ${field.target}` : ""}`}
        accessibilityState={{ selected: field.editing }}
        onPress={field.onEdit}
        scaleTo={1}
        style={styles.value}
      >
        <Text
          numberOfLines={1}
          style={[
            styles.valueText,
            {
              fontSize: size,
              lineHeight: Math.min(31, Math.round(size * 1.04)),
              letterSpacing: -0.04 * size,
            },
            !field.firm && styles.valueHint,
          ]}
        >
          {field.text}
        </Text>
        <Text
          style={[styles.valueUnit, Platform.OS === "android" && styles.valueUnitAndroid]}
          numberOfLines={1}
          adjustsFontSizeToFit={Platform.OS === "android"}
          minimumFontScale={0.8}
        >
          {field.target
            ? layout.compact
              ? field.target
              : `${field.unit} · ${field.target}`
            : field.unit}
          {field.step && !layout.compact && !field.target ? (
            <Text style={styles.valueStep}>{`  ±${field.step}`}</Text>
          ) : null}
        </Text>
        <Ruler steps={dragged ?? field.steps} />
      </Tap>
      <Tap
        accessibilityRole="button"
        accessibilityLabel={`More ${field.name}${step}`}
        hitSlop={{ left: reach }}
        onPress={() => field.onStep(1)}
        scaleTo={0.9}
        style={stepper}
      >
        <PlusIcon color={c.fg2} size={17} strokeWidth={2} />
      </Tap>
    </View>
  );
}

const TICK = 7;
const MAJOR = 5;

/**
 * Ruler ticks under a value, slid by the value so a step reads as movement: left as it goes up.
 * While the value is dragged, `steps` falls between whole steps as the ruler follows the finger.
 */
function Ruler({ steps }: { steps: number }) {
  const styles = useStyles(sheet);
  const c = useColors();
  const [width, setWidth] = useState(0);
  const mid = width / 2;
  const reach = Math.ceil(mid / TICK);
  const first = Math.floor(steps) - reach;
  return (
    <View
      aria-hidden
      importantForAccessibility="no-hide-descendants"
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={styles.ruler}
    >
      {width > 0 && (
        <Svg width={width} height={8}>
          {Array.from({ length: reach * 2 + 2 }, (_, i) => {
            // Tick n stands for n steps; the value sits under the centre mark.
            const n = first + i;
            const x = mid + (n - steps) * TICK;
            if (x < 0 || x > width) return null;
            const major = ((n % MAJOR) + MAJOR) % MAJOR === 0;
            // Fades towards both ends.
            const fade = Math.max(0, 1 - Math.abs(x - mid) / mid);
            return (
              <Line
                key={n}
                x1={x}
                x2={x}
                y1={major ? 0 : 3}
                y2={8}
                stroke={major ? c.fg2 : c.fg3}
                strokeWidth={major ? 1.5 : 1}
                opacity={0.7 * fade}
              />
            );
          })}
          <Line x1={mid} x2={mid} y1={0} y2={8} stroke={c.fg} strokeWidth={2} />
        </Svg>
      )}
    </View>
  );
}

/**
 * The rest countdown as the whole dock: the time left over a bone fill that drains, the rest's
 * length (tap to change it), −15 / +15 and Skip. A `band` (reps in reserve to pick) sits on top,
 * in the same panel and over the same fill, with a hairline under it.
 */
export function RestSlab({
  rest,
  style,
  band,
  onTime,
  onAdjust,
  onSkip,
}: {
  rest: Rest;
  style?: StyleProp<ViewStyle>;
  band?: ReactNode;
  /** Omit in the compact bar above an editor. */
  onTime?: () => void;
  onAdjust: (seconds: number) => void;
  onSkip: () => void;
}) {
  const styles = useStyles(sheet);
  const c = useColors();
  const now = useTicker();
  const remaining = Math.ceil(restProgress(rest, now).left / 1000);
  const compact = !onTime;
  // Web layout transitions scale the whole panel, which would stretch the animated digits.
  const restLayout = Platform.OS === "web" ? undefined : layout;
  const size = useSharedValue(compact ? 30 : 50);
  useEffect(() => {
    size.value = withTiming(compact ? 30 : 50, { duration: layoutDuration, easing: easeOut });
  }, [compact, size]);
  const clockStyle = useAnimatedStyle(() => ({
    fontSize: size.value,
    lineHeight: size.value + 1,
    letterSpacing: -0.04 * size.value,
  }));
  const fill = useSharedValue(1);
  // Started again from the wall clock on every tick, not once per rest: animations run on a clock
  // that stops while the phone sleeps, so a single drain over the whole rest falls behind the
  // countdown after the phone has been locked.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `now` changes on every tick, to resync.
  useEffect(() => {
    const { left } = restProgress(rest, Date.now());
    fill.value = left / (rest.totalSeconds * 1000);
    // It shows time passing, so it keeps moving even when the system asks for less motion.
    fill.value = withTiming(0, {
      duration: left,
      easing: Easing.linear,
      reduceMotion: ReduceMotion.Never,
    });
  }, [rest, fill, now]);
  // Scaled rather than resized, so moving every frame for minutes never relayouts.
  const fillStyle = useAnimatedStyle(() => ({ transform: [{ scaleX: fill.value }] }));
  const label = `Rest · ${clock(rest.totalSeconds)}`;
  const announcement = `Rest, ${clock(remaining)} left of ${clock(rest.totalSeconds)}`;
  return (
    <Animated.View
      layout={restLayout}
      style={[styles.restPanel, compact && styles.compactPanel, style]}
    >
      <Animated.View pointerEvents="none" style={[styles.restFill, fillStyle]} />
      {band ? (
        <View style={styles.restBand}>
          {band}
          <View style={styles.restBandRule} />
        </View>
      ) : null}
      <Animated.View layout={restLayout} style={[styles.rest, compact && styles.compactRest]}>
        <View
          accessible={compact}
          accessibilityRole={compact ? "timer" : undefined}
          accessibilityLabel={compact ? announcement : undefined}
          style={[styles.restTime, compact && styles.compactTime]}
        >
          <Animated.Text
            aria-hidden
            numberOfLines={1}
            adjustsFontSizeToFit={compact}
            style={[styles.restClock, compact && styles.compactClock, clockStyle]}
          >
            {clock(remaining)}
          </Animated.Text>
          <View aria-hidden style={[styles.restLabelRow, compact && styles.compactLabelRow]}>
            <Text numberOfLines={1} style={[styles.restLabel, styles.compactLabel]}>
              {label}
            </Text>
            {onTime && <EditIcon color={c.rest.ink2} size={12} />}
          </View>
          {onTime && (
            <Tap
              accessibilityRole="button"
              accessibilityLabel={`${announcement}. Change the rest time`}
              onPress={onTime}
              scaleTo={1}
              style={StyleSheet.absoluteFill}
            />
          )}
        </View>
        <View style={styles.restButtons}>
          <Tap
            accessibilityRole="button"
            accessibilityLabel="15 seconds less"
            onPress={() => onAdjust(-15)}
            style={[styles.restButton, compact && styles.compactButton]}
          >
            <Text style={styles.restButtonText}>−15</Text>
          </Tap>
          <Tap
            accessibilityRole="button"
            accessibilityLabel="15 seconds more"
            onPress={() => onAdjust(15)}
            style={[styles.restButton, compact && styles.compactButton]}
          >
            <Text style={styles.restButtonText}>+15</Text>
          </Tap>
          <Tap
            accessibilityRole="button"
            accessibilityLabel="Skip rest"
            onPress={onSkip}
            style={[
              styles.restButton,
              styles.skip,
              compact && styles.compactButton,
              compact && styles.compactSkip,
            ]}
          >
            <Text style={styles.skipText}>Skip</Text>
          </Tap>
        </View>
      </Animated.View>
    </Animated.View>
  );
}

/** The set a DockLine is about: its marker, which opens that set's editor. */
export interface LineMarker {
  label: string;
  onPress: () => void;
}

/**
 * The line marker's touch around its 20 pt chip: 44 pt across and 44 pt high, reaching up into the
 * dock's top padding and down only as far as the line's own padding, so it never covers the strip.
 */
export const MARKER_SLOP = { top: 15, bottom: 9, left: 12, right: 12 } as const;

/**
 * A line over the dock: something on the left (bold parts in bone), something on the right, and
 * optionally the set's marker before it all.
 */
export function DockLine({
  left,
  right,
  marker,
}: {
  left: ReactNode;
  right?: ReactNode;
  marker?: LineMarker;
}) {
  const styles = useStyles(sheet);
  const text = (
    <Text style={styles.lineLeft} numberOfLines={1}>
      {left}
    </Text>
  );
  return (
    <View style={[styles.line, marker && styles.lineMarked]}>
      {marker ? (
        <View style={styles.lineLead}>
          <Tap
            accessibilityRole="button"
            accessibilityLabel={`Set ${marker.label}`}
            accessibilityHint="Its type, or remove it"
            hitSlop={MARKER_SLOP}
            onPress={marker.onPress}
            scaleTo={0.92}
            style={styles.lineMarker}
          >
            <Text style={styles.lineMarkerText}>{marker.label}</Text>
          </Tap>
          {text}
        </View>
      ) : (
        text
      )}
      {right ? (
        <Text style={styles.lineRight} numberOfLines={1}>
          {right}
        </Text>
      ) : null}
    </View>
  );
}

/** Bold text inside a DockLine. */
export function Strong({ children }: { children: string }) {
  const styles = useStyles(sheet);
  return <Text style={styles.strong}>{children}</Text>;
}

/** The reps-in-reserve band over the countdown, and the full countdown under it. */
const BAND_HEIGHT = 46;
const REST_HEIGHT = 92;

const sheet = themedStyles((c) => ({
  pad: { gap: 6, marginTop: 10 },
  padRow: { flexDirection: "row", gap: 6 },
  key: {
    flexGrow: 1,
    flexBasis: 0,
    height: 48,
    borderRadius: radius.input,
    backgroundColor: c.s1,
    borderWidth: 1,
    borderColor: c.line,
    alignItems: "center",
    justifyContent: "center",
  },
  keyTall: { height: 52 },
  keyBlank: { backgroundColor: "transparent", borderColor: "transparent" },
  fnKey: { backgroundColor: c.s2, borderColor: c.line2 },
  digit: { ...numeral(25, "300"), color: c.fg },
  fnText: { ...font.monoSemi, fontSize: 12, letterSpacing: 0.6, color: c.fg2 },
  // Twice a key's width and the gap between: see the row's gap.
  goKey: { flexGrow: 2, flexBasis: 6, backgroundColor: c.fg, borderColor: c.fg, gap: 3 },
  goLine: { flexDirection: "row", alignItems: "center", gap: 6 },
  goText: { ...type.action, fontSize: 10.5, letterSpacing: 1.5, color: c.bg },
  goTo: { ...font.mono, fontSize: 9.5, color: c.bg, opacity: 0.72, maxWidth: "92%" },
  editHead: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    paddingHorizontal: 4,
  },
  editTarget: { flexDirection: "row", alignItems: "center", gap: 9, flex: 1, minWidth: 0 },
  editText: { flex: 1, minWidth: 0, gap: 4 },
  editExercise: { ...font.bodySemi, fontSize: 14.5, lineHeight: 17, color: c.fg },
  editDetail: { ...type.label, color: c.fg3 },
  done: {
    minHeight: 36,
    paddingHorizontal: 12,
    borderRadius: 11,
    backgroundColor: c.fg,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  doneText: { ...type.action, fontSize: 10, letterSpacing: 1.4, color: c.bg },
  // 36 pt drawn, 44 pt to touch (see its hitSlop), the same height as Done.
  cancel: {
    width: 36,
    height: 36,
    borderRadius: 11,
    backgroundColor: c.s1,
    borderWidth: 1,
    borderColor: c.line,
    alignItems: "center",
    justifyContent: "center",
  },
  marker: {
    height: 30,
    minWidth: 30,
    paddingHorizontal: 7,
    borderRadius: 9,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: c.fg3,
    alignItems: "center",
    justifyContent: "center",
  },
  markerLogged: { borderStyle: "solid", borderColor: c.s3, backgroundColor: c.s3 },
  markerText: { ...font.monoSemi, fontSize: 12, color: c.fg },
  strip: {
    flexDirection: "row",
    height: 72,
    borderRadius: radius.card,
    backgroundColor: c.s1,
    borderWidth: 1,
    borderColor: c.line,
    overflow: "hidden",
  },
  // Longhands rather than `flex`: on the web `flex: 0` is CSS's `0 1 0%`, whose zero basis wins
  // over a width and collapses the column, so a fixed column sets its basis to its width. The
  // fields share the strip equally, up to a capped field's maximum.
  segment: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
    flexDirection: "row",
    borderLeftWidth: 1,
    borderLeftColor: c.line,
  },
  // The left edge is a longhand like the hairline's, which would otherwise win over the
  // shorthand and leave the field's left side unmarked.
  segmentOn: {
    backgroundColor: c.s2,
    borderWidth: 1.5,
    borderLeftWidth: 1.5,
    borderColor: c.fg,
    borderLeftColor: c.fg,
  },
  // The strip clips its first field to its corner; the outline follows that curve.
  segmentOnFirst: {
    borderTopLeftRadius: radius.card - 1,
    borderBottomLeftRadius: radius.card - 1,
  },
  stripEffort: {
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: EFFORT,
    width: EFFORT,
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
  },
  effortValue: { ...numeral(24, "200"), color: c.fg },
  // Above the value, so the touch each reaches into it with is theirs.
  stepper: { alignItems: "center", justifyContent: "center", zIndex: 1 },
  value: {
    flex: 1,
    minWidth: 0,
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    overflow: "hidden",
  },
  valueText: { ...numeral(31, "200"), lineHeight: 31, color: c.fg },
  valueHint: { color: c.fg2 },
  valueUnit: { ...type.label, fontSize: 9.5, color: c.fg2 },
  // Android's monospace is wider than the iPhone's, which cut "REPS · 6–8" short.
  valueUnitAndroid: { letterSpacing: 0.4 },
  valueStep: { color: c.fg2, letterSpacing: 0.4 },
  ruler: { width: "80%", height: 8 },
  check: { alignItems: "center", justifyContent: "center", backgroundColor: c.commit },
  checkOff: { opacity: 0.35 },
  restPanel: {
    borderRadius: radius.card,
    backgroundColor: c.rest.bg,
    borderWidth: 1,
    borderColor: c.rest.line,
    overflow: "hidden",
  },
  compactPanel: { borderRadius: radius.button },
  compactRest: { height: 54, gap: 6 },
  compactTime: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingLeft: 4,
    justifyContent: "flex-start",
  },
  compactClock: { ...numeral(30), marginTop: 0, maxWidth: "100%" },
  compactLabelRow: { flexShrink: 1, minWidth: 0 },
  compactLabel: { flexShrink: 1 },
  compactButton: { height: touch, minWidth: 46, borderRadius: 12 },
  compactSkip: { minWidth: 58 },
  restBand: { height: BAND_HEIGHT },
  restBandRule: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    height: 1,
    backgroundColor: c.rest.ink,
    opacity: 0.2,
  },
  rest: {
    height: REST_HEIGHT,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingLeft: 8,
    paddingRight: 10,
  },
  // Never shorter than the tallest panel: a resize animates the panel's frame but lays the fill
  // out at the final size at once, so a fill only as tall as the smaller panel would leave its
  // lower part bare while it shrinks. The panel clips what's left over.
  restFill: {
    position: "absolute",
    left: 0,
    top: 0,
    bottom: 0,
    minHeight: BAND_HEIGHT + REST_HEIGHT,
    width: "100%",
    backgroundColor: c.rest.fill,
    transformOrigin: "left",
  },
  restTime: {
    flex: 1,
    minWidth: 0,
    alignSelf: "stretch",
    flexDirection: "column-reverse",
    justifyContent: "center",
    paddingLeft: 10,
    borderRadius: radius.button,
  },
  restLabelRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  restLabel: { ...type.label, color: c.rest.ink2 },
  restClock: { ...numeral(50, "200"), lineHeight: 50, color: c.rest.ink, marginTop: 6 },
  restButtons: { flexDirection: "row", gap: 6 },
  restButton: {
    height: 56,
    minWidth: 50,
    paddingHorizontal: 9,
    borderRadius: radius.button,
    backgroundColor: c.rest.button,
    alignItems: "center",
    justifyContent: "center",
  },
  restButtonText: { ...font.monoSemi, fontSize: 11, letterSpacing: 0.6, color: c.rest.ink },
  skip: { backgroundColor: c.rest.skip, minWidth: 64 },
  skipText: { ...type.action, fontSize: 11, color: c.rest.skipInk },
  line: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    gap: 10,
    paddingHorizontal: 4,
    paddingBottom: 9,
  },
  lineMarked: { alignItems: "center" },
  lineLead: { flexDirection: "row", alignItems: "center", gap: 7, flexShrink: 1, minWidth: 0 },
  lineMarker: {
    height: 20,
    minWidth: 20,
    paddingHorizontal: 5,
    borderRadius: 6,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: c.fg3,
    alignItems: "center",
    justifyContent: "center",
  },
  lineMarkerText: { ...font.monoSemi, fontSize: 10.5, color: c.fg },
  lineLeft: { ...type.label, color: c.fg2, flexShrink: 1 },
  lineRight: { ...type.label, color: c.fg3, flexShrink: 0 },
  strong: { color: c.fg, fontWeight: "600" },
}));
