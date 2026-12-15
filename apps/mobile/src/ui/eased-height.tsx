import { type ReactNode, useEffect } from "react";
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { easeOut, layoutDuration } from "./motion.ts";

/**
 * A window `height` tall onto its content, which eases to a new height when that changes, such as
 * between months of five and six weeks. What doesn't fit is cut off at the bottom.
 */
export function EasedHeight({ height, children }: { height: number; children: ReactNode }) {
  const tall = useSharedValue(height);
  useEffect(() => {
    tall.value = withTiming(height, { duration: layoutDuration, easing: easeOut });
  }, [height, tall]);
  const style = useAnimatedStyle(() => ({ height: tall.value }));
  return <Animated.View style={[{ overflow: "hidden" }, style]}>{children}</Animated.View>;
}
