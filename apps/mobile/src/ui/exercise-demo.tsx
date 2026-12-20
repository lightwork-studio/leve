import { useIsFocused } from "expo-router";
import { useVideoPlayer, VideoView } from "expo-video";
import { useEffect, useState } from "react";
import { type ImageSourcePropType, StyleSheet, View } from "react-native";
import { ExercisePlate, PLATE } from "./exercise-image.tsx";
import { PauseIcon, PlayIcon } from "./icons.tsx";
import { Tap } from "./tap.tsx";

interface DemoProps {
  source: number | string;
  poster: ImageSourcePropType;
  label: string;
}

export function ExerciseDemo(props: DemoProps) {
  const focused = useIsFocused();
  // Leaving the detail screen releases the player, even if the route stays mounted.
  return <Demo key={String(props.source)} {...props} focused={focused} />;
}

function Demo({ source, poster, label, focused }: DemoProps & { focused: boolean }) {
  const [started, setStarted] = useState(false);
  const [failed, setFailed] = useState(false);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (!focused) {
      setStarted(false);
      setPaused(false);
    }
  }, [focused]);

  const image = <ExercisePlate source={poster} height={290} radius={0} label={label} />;
  if (failed) return image;
  const playing = started && !paused;
  const Icon = playing ? PauseIcon : PlayIcon;
  return (
    <Tap
      accessibilityRole="button"
      accessibilityLabel={`${playing ? "Pause" : "Play"} ${label}`}
      onPress={() => (started ? setPaused((value) => !value) : setStarted(true))}
      scaleTo={1}
      style={styles.plate}
    >
      {image}
      {focused && started && <Loop source={source} paused={paused} fail={setFailed} />}
      <View style={styles.control}>
        <Icon size={22} color="white" />
      </View>
    </Tap>
  );
}

function Loop({
  source,
  paused,
  fail,
}: {
  source: number | string;
  paused: boolean;
  fail: (failed: boolean) => void;
}) {
  const [ready, setReady] = useState(false);
  const player = useVideoPlayer(source, (video) => {
    video.loop = true;
    video.muted = true;
    video.audioMixingMode = "mixWithOthers";
  });
  useEffect(() => {
    const listener = player.addListener("statusChange", ({ status }) => {
      if (status === "error") fail(true);
    });
    if (player.status === "error") fail(true);
    return () => listener.remove();
  }, [player, fail]);
  useEffect(() => {
    if (paused) player.pause();
    else player.play();
  }, [paused, player]);

  return (
    <View pointerEvents="none" style={[styles.layer, !ready && styles.loading]}>
      <VideoView
        player={player}
        style={styles.video}
        playsInline
        nativeControls={false}
        surfaceType="textureView"
        contentFit="contain"
        onFirstFrameRender={() => setReady(true)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  plate: { backgroundColor: PLATE, overflow: "hidden" },
  layer: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    right: 0,
    alignItems: "center",
    backgroundColor: PLATE,
  },
  loading: { opacity: 0 },
  video: { width: 290, height: 290, maxWidth: "100%" },
  control: {
    position: "absolute",
    bottom: 10,
    right: 10,
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(16, 18, 23, 0.74)",
  },
});
