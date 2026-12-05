import type { SetMetric } from "@leve/core";
import type { TextInputProps } from "react-native";
import { TextInput } from "./text-input.tsx";

export function SetMetricInput({ metric, ...props }: TextInputProps & { metric: SetMetric }) {
  return (
    <TextInput
      selectTextOnFocus
      returnKeyType="done"
      inputMode={
        metric === "duration"
          ? "text"
          : metric === "reps" || metric === "count"
            ? "numeric"
            : "decimal"
      }
      {...props}
    />
  );
}
