// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { fetchHevyRoutine } from "@leve/sync/server";

/** What the scheduled check needs from the Worker's environment. */
export interface CanaryEnv {
  HEVY_WEB_KEY?: string;
  HEVY_CANARY_ROUTINE?: string;
}

export type CanaryOutcome = "ok" | "failed" | "skipped";

/**
 * Reads a known shared routine from Hevy the way a phone's import does, so a replaced key or a
 * changed answer shows up in the Worker's logs before people report it. It writes nothing.
 */
export async function runHevyCanary(
  env: CanaryEnv,
  fetchFn?: typeof fetch,
  log: Pick<Console, "log" | "error"> = console,
): Promise<CanaryOutcome> {
  // Pasted secrets often end in a newline.
  const apiKey = env.HEVY_WEB_KEY?.trim();
  const routine = env.HEVY_CANARY_ROUTINE?.trim();
  if (!apiKey || !routine) {
    log.log("hevy canary skipped: set HEVY_WEB_KEY and HEVY_CANARY_ROUTINE to run it");
    return "skipped";
  }
  const reasons: string[] = [];
  const result = await fetchHevyRoutine(routine, {
    apiKey,
    onError: (reason) => reasons.push(reason),
    ...(fetchFn ? { fetch: fetchFn } : {}),
  });
  if (result.ok) {
    log.log(`hevy canary ok (${result.routine.exercises.length} exercises)`);
    return "ok";
  }
  log.error(`hevy canary failed: ${result.code}: ${reasons.join("; ") || result.message}`);
  return "failed";
}
