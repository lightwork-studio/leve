import { type WeightUnit, weightFromKg } from "@leve/core";
import { useVideoPlayer, VideoView } from "expo-video";
import { type ReactNode, useEffect, useState } from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import Svg, { Defs, LinearGradient, Polygon, Rect, Stop } from "react-native-svg";
import { choiceLabel } from "../../data/custom-exercises.ts";
import { exerciseImage } from "../../data/exercise-images.ts";
import { exerciseVideo } from "../../data/exercise-videos.ts";
import { heavyComparison, type TimeOfDay, type YearWrapped } from "../../model/year-wrapped.ts";
import { type Appearance, font, numeral } from "../../theme.ts";
import { MuscleFigure } from "../muscle-figure.tsx";
import { Tap } from "../tap.tsx";
import { Backdrop, type Glow, GrowBar, Pop, Rise, Spin, Sweep, Tween, Words } from "./motion.tsx";
import type { Ground, Slide } from "./story.tsx";

// The year in review keeps Leve's inks but turns them up: graphite, bone, vermilion and brass grounds
// in turn, thin numerals as large as the screen allows, and small mono capitals over them.

const INK = "#101217";
const BONE = "#F3F1EC";
const VERMILION = "#FF5A2C";
const BRASS = "#E3B341";

const NIGHT: Ground = { bg: INK, fg: BONE, fg2: "#A9AEB8", accent: VERMILION, dark: true };
const FIRE: Ground = {
  bg: VERMILION,
  fg: INK,
  fg2: "rgba(16, 18, 23, 0.72)",
  accent: BONE,
  dark: false,
};
const PAPER: Ground = { bg: BONE, fg: INK, fg2: "#484D57", accent: VERMILION, dark: false };
const GOLD: Ground = {
  bg: BRASS,
  fg: INK,
  fg2: "rgba(16, 18, 23, 0.72)",
  accent: INK,
  dark: false,
};
const RECORD: Ground = { bg: "#15130D", fg: BONE, fg2: "#B9B2A0", accent: BRASS, dark: true };

export interface SlideContext {
  unit: WeightUnit;
  appearance: Appearance;
  close: () => void;
  restart: () => void;
}

/** A share as a whole percentage that never rounds a day trained to 0%, or a day missed to 100%. */
export function percent(share: number): string {
  if (share > 0 && share < 0.005) return "<1%";
  if (share < 1 && share >= 0.995) return "99%";
  return `${Math.round(share * 100)}%`;
}

/** What the summary says about the rest of the year. */
export function yearLeft(w: YearWrapped): string {
  const left = w.daysInYear - w.daysSoFar;
  if (!w.ongoing) return `See you in ${w.year + 1}.`;
  if (left === 0) return `The last day of ${w.year}. Make it count.`;
  if (left <= 10) return `A few days of ${w.year} left. Make them count.`;
  return `${left} days of ${w.year} left. Make them count.`;
}
const whole = (value: number) => Math.round(value).toLocaleString();
const plural = (n: number, one: string, many: string) => `${whole(n)} ${n === 1 ? one : many}`;
// Names of days and months sit in English sentences ("Sundays were your day"), so they are
// English whatever the phone's language. Numbers and the clock follow the phone, as elsewhere.
const WORDS = "en-GB";
const monthName = (month: number) =>
  new Date(2026, month, 1).toLocaleDateString(WORDS, { month: "long" });
const monthShort = (month: number) =>
  new Date(2026, month, 1).toLocaleDateString(WORDS, { month: "narrow" });
// 4 January 2026 was a Sunday, so day d of the week falls on 4 + d.
const weekdayName = (day: number) =>
  new Date(2026, 0, 4 + day).toLocaleDateString(WORDS, { weekday: "long" });
const weekdayShort = (day: number) =>
  new Date(2026, 0, 4 + day).toLocaleDateString(WORDS, { weekday: "narrow" });
const clock = (minutes: number) =>
  new Date(2026, 0, 1, Math.floor(minutes / 60), minutes % 60).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
const dateName = (time: number) =>
  new Date(time).toLocaleDateString(WORDS, { day: "numeric", month: "long" });

/** A big total, short enough for a numeral: whole up to a million, then "1.24M". */
export function bigNumber(value: number): string {
  if (value >= 1_000_000) return `${(Math.floor(value / 10_000) / 100).toLocaleString()}M`;
  return whole(value);
}

const TIMES: Record<TimeOfDay, string> = {
  early: "Mostly early mornings, before eight.",
  morning: "Mostly mornings.",
  afternoon: "Mostly afternoons.",
  evening: "Mostly evenings, after work.",
  night: "Mostly late nights.",
};

/** The largest numeral that fits `text` across `width`. */
function fitted(text: string, width: number, largest: number) {
  return numeral(Math.min(largest, Math.floor((width * 1.7) / Math.max(1, text.length))));
}

/** The year's slides, leaving out the ones it has nothing for. */
export function wrappedSlides(w: YearWrapped, ctx: SlideContext): Slide[] {
  const slides: (Slide | null)[] = [
    intro(w),
    workouts(w),
    days(w),
    rhythm(w),
    w.weekStreak >= 2 ? streak(w) : null,
    w.volumeKg > 0 ? volume(w, ctx.unit) : null,
    w.topExercises.length ? number1(w) : null,
    w.climb ? climb(w, ctx.unit) : null,
    w.records > 0 ? records(w) : null,
    months(w),
    w.topMuscle ? muscles(w, ctx.appearance) : null,
    w.favourite ? onRepeat(w) : null,
    lifter(w),
    summary(w, ctx),
  ];
  return slides.filter((slide): slide is Slide => slide !== null);
}

function Label({ text, ground, delay = 0 }: { text: string; ground: Ground; delay?: number }) {
  return (
    <Rise delay={delay} distance={10}>
      <Text style={[s.label, { color: ground.fg2 }]}>{text}</Text>
    </Rise>
  );
}

function Page({
  ground,
  width,
  height,
  seed,
  orbs,
  children,
  center = false,
}: {
  ground: Ground;
  width: number;
  height: number;
  seed: number;
  orbs?: readonly Glow[];
  children: ReactNode;
  center?: boolean;
}) {
  return (
    <View style={[s.page, { backgroundColor: ground.bg }]}>
      <Backdrop
        colors={orbs ?? [glow(ground.accent, 0.36), glow(ground.fg, 0.12)]}
        width={width}
        height={height}
        seed={seed}
      />
      <View style={[s.content, center && s.centered]}>{children}</View>
    </View>
  );
}

/** A backdrop glow: an opaque colour and its strength (see `Glow`). */
const glow = (color: string, alpha: number): Glow => ({ color, alpha });

function withAlpha(hex: string, alpha: number) {
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// ——— The slides ———

function intro(w: YearWrapped): Slide {
  const ground = NIGHT;
  const digits = String(w.year).split("");
  return {
    key: "intro",
    ground,
    duration: 5200,
    spoken: `Your ${w.year} in Leve. Tap to begin.`,
    render: ({ width, height }) => (
      <Page
        ground={ground}
        width={width}
        height={height}
        seed={1}
        orbs={[glow(VERMILION, 0.6), glow(BRASS, 0.36), glow(BONE, 0.1)]}
      >
        <Label text="Leve · Year in review" ground={ground} />
        <View style={s.yearRow}>
          {digits.map((digit, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a year's digits keep their order.
            <Rise key={i} delay={250 + i * 160} distance={80} duration={700}>
              <Text style={[fitted("0000", width - 48, 150), { color: ground.fg }]}>{digit}</Text>
            </Rise>
          ))}
        </View>
        <Words
          text={
            w.ongoing
              ? "You kept showing up. Let's look back."
              : "That was a year. Let's look back."
          }
          delay={1150}
          style={[s.headline, { color: ground.fg }]}
        />
        <Rise delay={2600}>
          <Text style={[s.hint, { color: ground.fg2 }]}>Tap to continue</Text>
        </Rise>
      </Page>
    ),
  };
}

function workouts(w: YearWrapped): Slide {
  const ground = FIRE;
  const hours = w.minutes / 60;
  const longest = w.longestWorkout;
  return {
    key: "workouts",
    ground,
    duration: 7000,
    spoken: `${plural(w.workouts, "workout", "workouts")} in ${w.year}, ${whole(hours)} hours of training.`,
    render: ({ width, height }) => (
      <Page ground={ground} width={width} height={height} seed={2}>
        <Label text="Showing up" ground={ground} />
        <Tween
          to={w.workouts}
          duration={1400}
          delay={200}
          format={whole}
          style={[fitted(whole(w.workouts), width - 48, 190), { color: ground.fg }]}
        />
        <Words
          text={`${w.workouts === 1 ? "workout" : "workouts"} logged in ${w.year}.`}
          delay={500}
          style={[s.headline, { color: ground.fg }]}
        />
        <Rise delay={1700} style={s.gapTop}>
          <Text style={[s.body, { color: ground.fg }]}>
            <Text style={s.strong}>{whole(hours)} hours</Text> of training.
            {hours >= 24
              ? ` That's ${(Math.round((hours / 24) * 10) / 10).toLocaleString()} full days.`
              : ""}
          </Text>
        </Rise>
        {longest && longest.minutes >= 30 ? (
          <Rise delay={2600}>
            <Text style={[s.body, { color: ground.fg2 }]}>
              Your longest: {longest.title || "a workout"} on {dateName(longest.time)},{" "}
              {Math.round(longest.minutes)} minutes.
            </Text>
          </Rise>
        ) : null}
      </Page>
    ),
  };
}

/** Every day of the year as a dot, a row per month, the days trained lit. */
function YearDots({ w, width, ground }: { w: YearWrapped; width: number; ground: Ground }) {
  const gap = 2;
  const label = 14;
  const dot = Math.max(3, Math.floor((width - label - gap * 31) / 31));
  const rowWidth = label + 31 * (dot + gap);
  const rows = Array.from({ length: 12 }, (_, month) => {
    const first = Math.round(
      (new Date(w.year, month, 1).getTime() - new Date(w.year, 0, 1).getTime()) / 86_400_000,
    );
    const length = new Date(w.year, month + 1, 0).getDate();
    return { month, first, length };
  });
  return (
    <View style={{ gap }} importantForAccessibility="no-hide-descendants">
      {rows.map(({ month, first, length }) => (
        <Sweep key={month} width={rowWidth} delay={900 + month * 110} duration={520}>
          <View style={[s.dotRow, { gap }]}>
            <Text style={[s.dotLabel, { width: label, color: ground.fg2 }]}>
              {monthShort(month)}
            </Text>
            {Array.from({ length }, (_, day) => {
              const index = first + day;
              const trained = w.trainedDays.has(index);
              const future = index >= w.daysSoFar;
              return (
                <View
                  // biome-ignore lint/suspicious/noArrayIndexKey: a month's days keep their order.
                  key={day}
                  style={{
                    width: dot,
                    height: dot,
                    borderRadius: dot / 2,
                    backgroundColor: trained
                      ? ground.accent
                      : withAlpha(ground.fg, future ? 0.05 : 0.14),
                  }}
                />
              );
            })}
          </View>
        </Sweep>
      ))}
    </View>
  );
}

function days(w: YearWrapped): Slide {
  const ground = NIGHT;
  const trained = w.trainedDays.size;
  const since = w.sinceFirst;
  return {
    key: "days",
    ground,
    duration: 9500,
    spoken: `${percent(w.dayShare)} of the days in ${w.year}${w.ongoing ? " so far" : ""} had a workout: ${trained} of ${w.daysSoFar}.`,
    render: ({ width, height }) => (
      <Page ground={ground} width={width} height={height} seed={3}>
        <Label text="Days in the gym" ground={ground} />
        <Tween
          to={w.dayShare * 100}
          duration={1600}
          delay={200}
          format={(v) => `${Math.round(v)}%`}
          style={[numeral(140), { color: ground.fg }]}
        />
        <Words
          text={`of the days in ${w.year}${w.ongoing ? " so far" : ""} had a workout. ${trained} of ${w.daysSoFar}.`}
          delay={500}
          step={45}
          style={[s.headline, s.headlineSmall, { color: ground.fg }]}
        />
        <View style={s.gapTop}>
          <YearDots w={w} width={width - 48} ground={ground} />
        </View>
        {since ? (
          <Rise delay={2600} style={s.gapTop}>
            <Text style={[s.body, { color: ground.fg2 }]}>
              Counting from your first workout on {dateName(since.first)}:{" "}
              <Text style={[s.strong, { color: ground.fg }]}>{percent(since.share)}</Text>.
            </Text>
          </Rise>
        ) : null}
      </Page>
    ),
  };
}

function rhythm(w: YearWrapped): Slide {
  const ground = PAPER;
  const most = Math.max(1, ...w.weekdays);
  // Monday first, Sunday last: a training week reads that way.
  const order = [1, 2, 3, 4, 5, 6, 0];
  return {
    key: "rhythm",
    ground,
    duration: 8000,
    spoken: `${weekdayName(w.topWeekday)}s were your day. ${TIMES[w.topTime]}${w.earliestStart !== null ? ` Earliest start: ${clock(w.earliestStart)}.` : ""}`,
    render: ({ width, height }) => (
      <Page ground={ground} width={width} height={height} seed={4}>
        <Label text="Your rhythm" ground={ground} />
        <Words
          text={`${weekdayName(w.topWeekday)}s were your day.`}
          delay={200}
          style={[s.title, { color: ground.fg }]}
        />
        <View style={[s.bars, s.gapTop]} importantForAccessibility="no-hide-descendants">
          {order.map((day, i) => (
            <View key={day} style={s.barColumn}>
              <GrowBar
                share={(w.weekdays[day] ?? 0) / most}
                height={150}
                delay={700 + i * 90}
                color={day === w.topWeekday ? ground.accent : withAlpha(ground.fg, 0.22)}
              />
              <Text style={[s.barLabel, { color: ground.fg2 }]}>{weekdayShort(day)}</Text>
            </View>
          ))}
        </View>
        <Rise delay={1800} style={s.gapTop}>
          <Text style={[s.body, { color: ground.fg }]}>{TIMES[w.topTime]}</Text>
        </Rise>
        {w.earliestStart !== null ? (
          <Rise delay={2500}>
            <Text style={[s.body, { color: ground.fg2 }]}>
              Earliest start of the year: {clock(w.earliestStart)}.
            </Text>
          </Rise>
        ) : null}
      </Page>
    ),
  };
}

function streak(w: YearWrapped): Slide {
  const ground = NIGHT;
  const shown = Math.min(w.weekStreak, 52);
  return {
    key: "streak",
    ground,
    duration: 7500,
    spoken: `Your longest streak: ${w.weekStreak} weeks in a row with a workout.${w.dayStreak >= 2 ? ` And ${w.dayStreak} days in a row.` : ""}`,
    render: ({ width, height }) => {
      const cell = Math.floor((width - 48 - 12 * 5) / 13);
      return (
        <Page
          ground={ground}
          width={width}
          height={height}
          seed={5}
          orbs={[glow(VERMILION, 0.42), glow(BONE, 0.1)]}
        >
          <Label text="Longest streak" ground={ground} />
          <Tween
            to={w.weekStreak}
            duration={1200}
            delay={200}
            format={whole}
            style={[numeral(170), { color: ground.fg }]}
          />
          <Words
            text="weeks in a row without missing one."
            delay={500}
            style={[s.headline, { color: ground.fg }]}
          />
          <View style={[s.chain, s.gapTop]} importantForAccessibility="no-hide-descendants">
            {Array.from({ length: shown }, (_, i) => (
              <Pop
                // biome-ignore lint/suspicious/noArrayIndexKey: the weeks keep their order.
                key={i}
                delay={900 + i * Math.min(60, 1800 / shown)}
              >
                <View
                  style={{
                    width: cell,
                    height: cell,
                    borderRadius: 4,
                    backgroundColor: ground.accent,
                  }}
                />
              </Pop>
            ))}
          </View>
          {w.dayStreak >= 2 ? (
            <Rise delay={2900} style={s.gapTop}>
              <Text style={[s.body, { color: ground.fg2 }]}>
                Your longest run of days:{" "}
                <Text style={[s.strong, { color: ground.fg }]}>{w.dayStreak}</Text> in a row.
              </Text>
            </Rise>
          ) : null}
        </Page>
      );
    },
  };
}

function volume(w: YearWrapped, unit: WeightUnit): Slide {
  const ground = GOLD;
  const lifted = weightFromKg(w.volumeKg, unit);
  const { thing, count } = heavyComparison(w.volumeKg);
  const rounded = count >= 10 ? Math.round(count) : Math.round(count * 10) / 10;
  const shown = Math.max(1, Math.min(15, Math.floor(count)));
  return {
    key: "volume",
    ground,
    duration: 8500,
    spoken: `You lifted ${bigNumber(lifted)} ${unit} in total. That's about ${rounded} ${rounded === 1 ? thing.one : thing.many}.`,
    render: ({ width, height }) => (
      <Page ground={ground} width={width} height={height} seed={6}>
        <Label text="Total lifted" ground={ground} />
        <View style={[s.numberRow, s.gapBottom]}>
          <Tween
            to={lifted}
            duration={1800}
            delay={200}
            format={bigNumber}
            style={[fitted(`${bigNumber(lifted)}`, width - 96, 130), { color: ground.fg }]}
          />
          <Text style={[s.unit, { color: ground.fg }]}>{unit}</Text>
        </View>
        <Words
          text={`That's about ${rounded.toLocaleString()} ${rounded === 1 ? thing.one : thing.many}.`}
          delay={1500}
          style={[s.headline, { color: ground.fg }]}
        />
        <View style={[s.emojis, s.gapTop]} importantForAccessibility="no-hide-descendants">
          {Array.from({ length: shown }, (_, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: copies of one thing.
            <Pop key={i} delay={2100 + i * 110}>
              <Text style={s.emoji}>{thing.emoji}</Text>
            </Pop>
          ))}
        </View>
        <Rise delay={3600} style={s.gapTop}>
          <Text style={[s.body, { color: ground.fg2 }]}>
            {whole(w.sets)} sets · {whole(w.reps)} reps
          </Text>
        </Rise>
      </Page>
    ),
  };
}

/** The top exercise's demonstration, looping behind its slide; its picture where there's no film. */
function ExerciseBackdrop({ exerciseId }: { exerciseId: string }) {
  const video = exerciseVideo(exerciseId);
  const image = exerciseImage(exerciseId);
  const [failed, setFailed] = useState(false);
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <View style={s.filmBox}>
        {image ? <Image source={image} resizeMode="contain" style={s.filmFill} /> : null}
        {video !== null && !failed ? <Film source={video} onFail={() => setFailed(true)} /> : null}
      </View>
      {/* The demonstrations are filmed on a light ground: they fade into bone, under the list. */}
      <Svg
        style={StyleSheet.absoluteFill}
        width="100%"
        height="100%"
        viewBox="0 0 1 1"
        preserveAspectRatio="none"
      >
        <Defs>
          <LinearGradient id="wrapped-film-fade" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0.42" stopColor={BONE} stopOpacity={0} />
            <Stop offset="0.56" stopColor={BONE} stopOpacity={0.8} />
            <Stop offset="0.64" stopColor={BONE} stopOpacity={1} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="1" height="1" fill="url(#wrapped-film-fade)" />
      </Svg>
    </View>
  );
}

function Film({ source, onFail }: { source: number | string; onFail: () => void }) {
  const player = useVideoPlayer(source, (video) => {
    video.loop = true;
    video.muted = true;
    video.audioMixingMode = "mixWithOthers";
    video.play();
  });
  useEffect(() => {
    const listener = player.addListener("statusChange", ({ status }) => {
      if (status === "error") onFail();
    });
    return () => listener.remove();
  }, [player, onFail]);
  return (
    <VideoView
      player={player}
      contentFit="contain"
      nativeControls={false}
      allowsPictureInPicture={false}
      style={s.filmFill}
    />
  );
}

function number1(w: YearWrapped): Slide {
  const ground = PAPER;
  const [top, ...rest] = w.topExercises;
  if (!top) throw new Error("No exercise");
  return {
    key: "number1",
    ground,
    duration: 9000,
    spoken: `Your number one exercise: ${top.name}, ${plural(top.sets, "set", "sets")}.${rest.length ? ` Then ${rest.map((e) => e.name).join(", ")}.` : ""}`,
    render: () => (
      <View style={[s.page, { backgroundColor: ground.bg }]}>
        <ExerciseBackdrop exerciseId={top.exerciseId} />
        <View style={[s.content, s.bottom]}>
          <Label text="Your number one" ground={ground} />
          <Words
            text={top.name}
            delay={300}
            step={120}
            style={[s.title, s.huge, { color: ground.fg }]}
          />
          <Rise delay={1100}>
            <Text style={[s.body, { color: ground.fg }]}>
              <Text style={s.strong}>{plural(top.sets, "set", "sets")}</Text> across{" "}
              {plural(top.sessions, "session", "sessions")}.
            </Text>
          </Rise>
          <View style={s.gapTop}>
            {rest.map((exercise, i) => (
              <Rise key={exercise.exerciseId} delay={2000 + i * 260} distance={16}>
                <View style={[s.rankRow, { borderColor: withAlpha(INK, 0.16) }]}>
                  <Text style={[s.rank, { color: ground.accent }]}>{i + 2}</Text>
                  <Text style={[s.rankName, { color: ground.fg }]} numberOfLines={1}>
                    {exercise.name}
                  </Text>
                  <Text style={[s.rankValue, { color: ground.fg2 }]}>
                    {whole(exercise.sets)} sets
                  </Text>
                </View>
              </Rise>
            ))}
          </View>
        </View>
      </View>
    ),
  };
}

function climb(w: YearWrapped, unit: WeightUnit): Slide {
  const ground = FIRE;
  const c = w.climb;
  if (!c) throw new Error("No climb");
  const from = weightFromKg(c.fromKg, unit);
  const to = weightFromKg(c.toKg, unit);
  const rise = (c.toKg - c.fromKg) / c.fromKg;
  const heaviest = w.heaviest;
  const one = (v: number) => (Math.round(v * 10) / 10).toLocaleString();
  return {
    key: "climb",
    ground,
    duration: 8000,
    spoken: `Biggest climb: ${c.name}, estimated one-rep max from ${one(from)} to ${one(to)} ${unit}, up ${percent(rise)}.`,
    render: ({ width, height }) => (
      <Page ground={ground} width={width} height={height} seed={7}>
        <Label text="Biggest climb" ground={ground} />
        <Words text={c.name} delay={200} style={[s.title, { color: ground.fg }]} />
        <View style={[s.climb, s.gapTop]}>
          <View style={s.climbColumn}>
            <GrowBar share={from / to} height={180} delay={700} color={withAlpha(INK, 0.28)} />
            <Text style={[s.barLabel, { color: ground.fg2 }]}>First</Text>
          </View>
          <View style={s.climbColumn}>
            <GrowBar share={1} height={180} delay={1100} color={INK} />
            <Text style={[s.barLabel, { color: ground.fg2 }]}>Best</Text>
          </View>
          <View style={s.climbFigure}>
            <View style={s.numberRow}>
              <Tween
                from={from}
                to={to}
                delay={1100}
                duration={1600}
                format={one}
                style={[numeral(64), { color: ground.fg }]}
              />
              <Text style={[s.unitSmall, { color: ground.fg }]}>{unit}</Text>
            </View>
            <Rise delay={2300}>
              <Text style={[s.badge, { color: VERMILION, backgroundColor: INK }]}>
                +{percent(rise)}
              </Text>
            </Rise>
          </View>
        </View>
        <Rise delay={2600} style={s.gapTop}>
          <Text style={[s.body, { color: ground.fg }]}>
            Estimated one-rep max, from {one(from)} to {one(to)} {unit}.
          </Text>
        </Rise>
        {heaviest ? (
          <Rise delay={3400}>
            <Text style={[s.body, { color: ground.fg2 }]}>
              Heaviest lift of the year: {one(weightFromKg(heaviest.kg, unit))} {unit} on{" "}
              {heaviest.name}.
            </Text>
          </Rise>
        ) : null}
      </Page>
    ),
  };
}

/** Where the diamonds land around the record count, as shares of the slide. */
const SPARKS = [
  [0.12, 0.2],
  [0.82, 0.16],
  [0.68, 0.32],
  [0.2, 0.7],
  [0.86, 0.62],
  [0.5, 0.86],
  [0.08, 0.46],
  [0.92, 0.84],
  [0.36, 0.12],
  [0.62, 0.74],
] as const;

function records(w: YearWrapped): Slide {
  const ground = RECORD;
  const month = w.recordMonth;
  const top = w.recordExercise;
  return {
    key: "records",
    ground,
    duration: 8000,
    spoken: `${plural(w.records, "personal record", "personal records")} in ${w.year}.${month !== null ? ` ${monthName(month)} brought the most.` : ""}${top ? ` ${top.count} of them on ${top.name}.` : ""}`,
    render: ({ width, height }) => (
      <Page
        ground={ground}
        width={width}
        height={height}
        seed={8}
        orbs={[glow(BRASS, 0.4), glow(BRASS, 0.16)]}
      >
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          {SPARKS.map(([x, y], i) => (
            <Pop
              // biome-ignore lint/suspicious/noArrayIndexKey: fixed places.
              key={i}
              delay={700 + i * 140}
              style={{ position: "absolute", left: x * width - 10, top: y * height - 10 }}
            >
              <Text style={[s.spark, { color: BRASS, opacity: 0.4 + (i % 3) * 0.2 }]}>◆</Text>
            </Pop>
          ))}
        </View>
        <Label text="Personal records" ground={ground} />
        <View style={s.numberRow}>
          <Pop delay={200}>
            <Text style={[s.diamond, { color: BRASS }]}>◆</Text>
          </Pop>
          <Tween
            to={w.records}
            duration={1500}
            delay={300}
            format={whole}
            style={[fitted(whole(w.records), width - 120, 170), { color: BRASS }]}
          />
        </View>
        <Words
          text={`new bests in ${w.year}.`}
          delay={600}
          style={[s.headline, { color: ground.fg }]}
        />
        {month !== null ? (
          <Rise delay={1900} style={s.gapTop}>
            <Text style={[s.body, { color: ground.fg }]}>
              <Text style={s.strong}>{monthName(month)}</Text> brought the most.
            </Text>
          </Rise>
        ) : null}
        {top ? (
          <Rise delay={2700}>
            <Text style={[s.body, { color: ground.fg2 }]}>
              {plural(top.count, "record", "records")} on {top.name} alone.
            </Text>
          </Rise>
        ) : null}
      </Page>
    ),
  };
}

function months(w: YearWrapped): Slide {
  const ground = PAPER;
  const most = Math.max(1, ...w.months);
  const top = w.topMonth;
  return {
    key: "months",
    ground,
    duration: 8000,
    spoken: `${monthName(top)} was your biggest month, with ${plural(w.months[top] ?? 0, "workout", "workouts")}.`,
    render: ({ width, height }) => (
      <Page ground={ground} width={width} height={height} seed={9}>
        <Label text="Month by month" ground={ground} />
        <Words
          text={`${monthName(top)} was your biggest month.`}
          delay={200}
          style={[s.title, { color: ground.fg }]}
        />
        <View style={[s.bars, s.gapTop]} importantForAccessibility="no-hide-descendants">
          {w.months.map((count, month) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: months keep their order.
            <View key={month} style={s.barColumn}>
              <GrowBar
                share={count / most}
                height={200}
                delay={700 + month * 70}
                color={month === top ? ground.accent : withAlpha(ground.fg, 0.22)}
              />
              <Text style={[s.barLabel, { color: ground.fg2 }]}>{monthShort(month)}</Text>
            </View>
          ))}
        </View>
        <Rise delay={1900} style={s.gapTop}>
          <Text style={[s.body, { color: ground.fg }]}>
            <Text style={s.strong}>{plural(w.months[top] ?? 0, "workout", "workouts")}</Text> in{" "}
            {monthName(top)}.
          </Text>
        </Rise>
      </Page>
    ),
  };
}

function muscles(w: YearWrapped, appearance: Appearance): Slide {
  // The figure draws in the app's own palette, so the slide takes that palette's ground.
  const ground = appearance === "paper" ? PAPER : NIGHT;
  const top = choiceLabel(w.topMuscle ?? "");
  return {
    key: "muscles",
    ground,
    duration: 7000,
    spoken: `Your most trained muscle: ${top}.`,
    render: ({ width, height }) => (
      <Page ground={ground} width={width} height={height} seed={10}>
        <Label text="Most trained" ground={ground} />
        <Words text={top} delay={200} style={[s.title, s.huge, { color: ground.fg }]} />
        <Rise delay={700} distance={40} style={[s.gapTop, s.figure]}>
          <MuscleFigure
            amounts={w.muscles}
            height={Math.min(300, height * 0.4)}
            gap={18}
            accessibilityLabel=""
          />
        </Rise>
        <Rise delay={1600} style={s.gapTop}>
          <Text style={[s.body, { color: ground.fg2 }]}>
            Your whole year of sets on one body.{" "}
            {appearance === "paper" ? "The darker, the more." : "The brighter, the more."}
          </Text>
        </Rise>
      </Page>
    ),
  };
}

function onRepeat(w: YearWrapped): Slide {
  const ground = FIRE;
  const fav = w.favourite;
  if (!fav) throw new Error("No favourite");
  return {
    key: "repeat",
    ground,
    duration: 6000,
    spoken: `On repeat: ${fav.title}, ${fav.count} times.`,
    render: ({ width, height }) => (
      <Page ground={ground} width={width} height={height} seed={11} center>
        <Label text="On repeat" ground={ground} />
        <Words
          text={fav.title}
          delay={200}
          step={110}
          style={[s.title, s.huge, s.middle, { color: ground.fg }]}
          lineStyle={s.middleLine}
        />
        <View style={s.numberRow}>
          <Tween
            to={fav.count}
            duration={1300}
            delay={900}
            format={whole}
            style={[numeral(120), { color: ground.fg }]}
          />
          <Text style={[s.unit, { color: ground.fg }]}>times</Text>
        </View>
        <Rise delay={2000}>
          <Text style={[s.body, s.middle, { color: ground.fg2 }]}>
            Your go-to, again and again.
          </Text>
        </Rise>
      </Page>
    ),
  };
}

/** Rays that count as a figure in their own right. */
const RAYS = 16;

/**
 * A starburst behind the lifter type, reaching past every corner of the screen at any turn, so
 * the rays run off its edges instead of stopping short. Drawn, not a glyph: a glyph this large
 * was cut to its line box on iOS.
 */
export function Rays({ reach, color }: { reach: number; color: string }) {
  const point = (angle: number, r: number) =>
    `${reach + r * Math.cos(angle)},${reach + r * Math.sin(angle)}`;
  return (
    <Svg width={reach * 2} height={reach * 2}>
      {Array.from({ length: RAYS }, (_, i) => {
        const angle = (i / RAYS) * Math.PI * 2;
        // Every ray runs past the corners; wide and narrow in turn, each widening outwards.
        const r = reach;
        const half = (Math.PI / RAYS) * (i % 2 === 0 ? 0.42 : 0.24);
        return (
          <Polygon
            // biome-ignore lint/suspicious/noArrayIndexKey: the rays are fixed.
            key={i}
            points={`${point(angle - half / 6, reach * 0.12)} ${point(angle - half, r)} ${point(angle + half, r)} ${point(angle + half / 6, reach * 0.12)}`}
            fill={color}
            fillOpacity={0.06}
          />
        );
      })}
    </Svg>
  );
}

function lifter(w: YearWrapped): Slide {
  const ground = NIGHT;
  return {
    key: "lifter",
    ground,
    duration: 9000,
    spoken: `Your lifter type: ${w.lifter.title}. ${w.lifter.line}`,
    render: ({ width, height }) => (
      <Page
        ground={ground}
        width={width}
        height={height}
        seed={12}
        center
        orbs={[glow(VERMILION, 0.55), glow(BRASS, 0.35)]}
      >
        <View pointerEvents="none" style={[StyleSheet.absoluteFill, s.raysBox]}>
          <Spin>
            <Rays reach={Math.hypot(width, height) / 2 + 40} color={BONE} />
          </Spin>
        </View>
        <Label text="Your lifter type" ground={ground} />
        <Rise delay={300}>
          <Text style={[s.body, s.middle, { color: ground.fg2 }]}>After all that, you are…</Text>
        </Rise>
        <Pop delay={1700} style={s.gapTop}>
          <View style={[s.card, { backgroundColor: VERMILION }]}>
            <Text style={[s.cardKicker, { color: INK }]}>{w.year}</Text>
            <Text style={[s.cardTitle, { color: INK }]}>{w.lifter.title}</Text>
          </View>
        </Pop>
        <Rise delay={2600} style={s.gapTop}>
          <Text style={[s.body, s.middle, { color: ground.fg }]}>{w.lifter.line}</Text>
        </Rise>
      </Page>
    ),
  };
}

function StageButton({
  label,
  onPress,
  primary = false,
}: {
  label: string;
  onPress: () => void;
  primary?: boolean;
}) {
  return (
    <Tap
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={[s.button, primary ? s.buttonPrimary : s.buttonQuiet]}
    >
      <Text style={[s.buttonLabel, { color: primary ? INK : BONE }]}>{label}</Text>
    </Tap>
  );
}

function summary(w: YearWrapped, ctx: SlideContext): Slide {
  const ground = NIGHT;
  const lifted = weightFromKg(w.volumeKg, ctx.unit);
  const cells: [string, string][] = [
    ["Workouts", whole(w.workouts)],
    ["Days trained", percent(w.dayShare)],
    ["Hours", whole(w.minutes / 60)],
    ["Lifted", `${bigNumber(lifted)} ${ctx.unit}`],
    ["Records", whole(w.records)],
    ["Best streak", `${w.weekStreak} wk`],
  ];
  const top = w.topExercises[0];
  return {
    key: "summary",
    ground,
    duration: 6000,
    spoken: `${w.year} in Leve. ${cells.map(([k, v]) => `${k}: ${v}`).join(". ")}.${top ? ` Top exercise: ${top.name}.` : ""} ${w.lifter.title}.`,
    footer: (
      <>
        <StageButton label="Done" primary onPress={ctx.close} />
        <StageButton label="Watch again" onPress={ctx.restart} />
      </>
    ),
    render: ({ width, height }) => (
      <Page
        ground={ground}
        width={width}
        height={height}
        seed={13}
        orbs={[glow(VERMILION, 0.4), glow(BRASS, 0.24)]}
      >
        <Rise>
          <View style={[s.summary, { borderColor: withAlpha(BONE, 0.14) }]}>
            <View style={s.summaryHead}>
              <Text style={[s.summaryYear, { color: BONE }]}>{w.year}</Text>
              <Text style={[s.label, { color: NIGHT.fg2 }]}>Leve · Year in review</Text>
            </View>
            <View style={s.grid}>
              {cells.map(([label, value], i) => (
                <Rise key={label} delay={250 + i * 120} distance={12} style={s.cell}>
                  <Text style={[s.cellLabel, { color: NIGHT.fg2 }]}>{label}</Text>
                  <Text style={[s.cellValue, { color: BONE }]} numberOfLines={1}>
                    {value}
                  </Text>
                </Rise>
              ))}
            </View>
            {top ? (
              <Rise delay={1100} style={[s.summaryFoot, { borderColor: withAlpha(BONE, 0.14) }]}>
                <Text style={[s.cellLabel, { color: NIGHT.fg2 }]}>Number one</Text>
                <Text style={[s.summaryLine, { color: BONE }]} numberOfLines={1}>
                  {top.name}
                </Text>
              </Rise>
            ) : null}
            <Rise delay={1300} style={[s.summaryFoot, { borderColor: withAlpha(BONE, 0.14) }]}>
              <Text style={[s.cellLabel, { color: NIGHT.fg2 }]}>Lifter type</Text>
              <Text style={[s.summaryLine, { color: VERMILION }]}>{w.lifter.title}</Text>
            </Rise>
          </View>
        </Rise>
        <Rise delay={1700} style={s.gapTop}>
          <Text style={[s.body, s.middle, { color: NIGHT.fg2 }]}>{yearLeft(w)}</Text>
        </Rise>
      </Page>
    ),
  };
}

const s = StyleSheet.create({
  page: { flex: 1, overflow: "hidden" },
  content: {
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: 24,
    paddingTop: 72,
    paddingBottom: 140,
  },
  centered: { alignItems: "center" },
  bottom: { justifyContent: "flex-end", paddingBottom: 72 },
  label: {
    ...font.monoSemi,
    fontSize: 11,
    lineHeight: 15,
    letterSpacing: 1.6,
    textTransform: "uppercase",
    marginBottom: 10,
  },
  yearRow: { flexDirection: "row", marginVertical: 8 },
  headline: { ...font.bodyBold, fontSize: 28, lineHeight: 33, letterSpacing: -0.6 },
  headlineSmall: { fontSize: 22, lineHeight: 27, letterSpacing: -0.3 },
  title: { ...font.bodyBold, fontSize: 36, lineHeight: 40, letterSpacing: -1 },
  huge: { fontSize: 44, lineHeight: 48, letterSpacing: -1.4 },
  body: { ...font.body, fontSize: 17, lineHeight: 25 },
  strong: { ...font.bodyBold },
  hint: { ...font.mono, fontSize: 12, letterSpacing: 1, marginTop: 40, textTransform: "uppercase" },
  gapTop: { marginTop: 22 },
  gapBottom: { marginBottom: 14 },
  middle: { textAlign: "center" },
  middleLine: { justifyContent: "center" },
  numberRow: { flexDirection: "row", alignItems: "flex-end", gap: 10 },
  unit: { ...font.monoSemi, fontSize: 22, marginBottom: 22 },
  unitSmall: { ...font.monoSemi, fontSize: 16, marginBottom: 10 },
  dotRow: { flexDirection: "row", alignItems: "center" },
  dotLabel: { ...font.mono, fontSize: 8, lineHeight: 10 },
  bars: { flexDirection: "row", alignItems: "flex-end", gap: 6 },
  barColumn: { flex: 1, alignItems: "stretch", gap: 6 },
  barLabel: { ...font.mono, fontSize: 11, textAlign: "center" },
  chain: { flexDirection: "row", flexWrap: "wrap", gap: 5 },
  emojis: { flexDirection: "row", flexWrap: "wrap", gap: 4 },
  emoji: { fontSize: 34, lineHeight: 42 },
  filmBox: { position: "absolute", top: 56, left: 0, right: 0, height: "52%" },
  // A size of its own: browsers otherwise draw the picture and film at their natural size.
  filmFill: { position: "absolute", top: 0, left: 0, width: "100%", height: "100%" },
  rankRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  rank: { ...font.monoBold, fontSize: 15, width: 18 },
  rankName: { ...font.bodySemi, fontSize: 17, flex: 1 },
  rankValue: { ...font.mono, fontSize: 13 },
  climb: { flexDirection: "row", alignItems: "flex-end", gap: 12 },
  climbColumn: { width: 56, gap: 6 },
  climbFigure: { flex: 1, paddingLeft: 8, gap: 8 },
  badge: {
    ...font.monoBold,
    alignSelf: "flex-start",
    fontSize: 15,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    overflow: "hidden",
  },
  spark: { fontSize: 20 },
  diamond: { fontSize: 44, marginBottom: 34 },
  figure: { alignItems: "center" },
  raysBox: { alignItems: "center", justifyContent: "center" },
  card: {
    paddingHorizontal: 28,
    paddingVertical: 26,
    borderRadius: 26,
    alignItems: "center",
    transform: [{ rotate: "-3deg" }],
  },
  cardKicker: { ...font.monoBold, fontSize: 12, letterSpacing: 2, marginBottom: 6 },
  cardTitle: {
    ...font.bodyBold,
    fontSize: 34,
    lineHeight: 38,
    letterSpacing: -0.8,
    textAlign: "center",
  },
  summary: {
    borderWidth: 1,
    borderRadius: 26,
    padding: 20,
    backgroundColor: "rgba(23, 26, 32, 0.86)",
  },
  summaryHead: { marginBottom: 14 },
  summaryYear: { ...numeral(72) },
  grid: { flexDirection: "row", flexWrap: "wrap", rowGap: 14 },
  cell: { width: "50%" },
  cellLabel: { ...font.mono, fontSize: 10.5, letterSpacing: 1.2, textTransform: "uppercase" },
  cellValue: { ...numeral(30, "300"), marginTop: 2 },
  summaryFoot: { borderTopWidth: StyleSheet.hairlineWidth, marginTop: 14, paddingTop: 12 },
  summaryLine: { ...font.bodyBold, fontSize: 20, lineHeight: 25, marginTop: 2 },
  button: { height: 52, borderRadius: 16, alignItems: "center", justifyContent: "center" },
  buttonPrimary: { backgroundColor: BONE },
  buttonQuiet: { borderWidth: 1, borderColor: "rgba(243, 241, 236, 0.3)" },
  buttonLabel: { ...font.monoBold, fontSize: 12, letterSpacing: 1.6, textTransform: "uppercase" },
});
