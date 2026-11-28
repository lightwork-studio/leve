// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { runHevyCanary } from "./canary.ts";

const ROUTINE = "Ab3dE5fG7h9";

function logger() {
  const lines: { level: "log" | "error"; text: string }[] = [];
  return {
    lines,
    log: {
      log: (text: string) => lines.push({ level: "log", text }),
      error: (text: string) => lines.push({ level: "error", text }),
    },
  };
}

const answering = (response: () => Response) => (async () => response()) as typeof fetch;

describe("the scheduled Hevy check", () => {
  it("logs that importing works, with how many exercises it read", async () => {
    const { lines, log } = logger();
    const fetch = answering(
      () =>
        new Response(
          JSON.stringify({
            routine: {
              title: "Canary",
              exercises: [
                { title: "Squat (Barbell)", exercise_type: "weight_reps", sets: [] },
                { title: "Plank", exercise_type: "duration", sets: [] },
              ],
            },
          }),
        ),
    );
    const outcome = await runHevyCanary(
      { HEVY_WEB_KEY: "key", HEVY_CANARY_ROUTINE: ROUTINE },
      fetch,
      log,
    );
    expect(outcome).toBe("ok");
    expect(lines).toEqual([{ level: "log", text: "hevy canary ok (2 exercises)" }]);
  });

  it("logs a failure as an error, with why, never the key", async () => {
    const { lines, log } = logger();
    const outcome = await runHevyCanary(
      { HEVY_WEB_KEY: "secret-key", HEVY_CANARY_ROUTINE: ROUTINE },
      answering(() => new Response("Unauthorized", { status: 401 })),
      log,
    );
    expect(outcome).toBe("failed");
    expect(lines).toHaveLength(1);
    expect(lines[0]?.level).toBe("error");
    expect(lines[0]?.text).toMatch(/^hevy canary failed: unavailable: Hevy refused the key/);
    expect(lines[0]?.text).not.toContain("secret-key");

    const gone = logger();
    await runHevyCanary(
      { HEVY_WEB_KEY: "key", HEVY_CANARY_ROUTINE: ROUTINE },
      answering(() => new Response("{}", { status: 404 })),
      gone.log,
    );
    expect(gone.lines[0]).toMatchObject({
      level: "error",
      text: expect.stringContaining("not_found"),
    });
  });

  it("trims the secrets, which often end in a newline when pasted", async () => {
    const asked: { url: string; key: string | undefined }[] = [];
    const fetch = (async (url: string | URL, init: RequestInit = {}) => {
      asked.push({
        url: String(url),
        key: (init.headers as Record<string, string> | undefined)?.["x-api-key"],
      });
      return new Response(
        JSON.stringify({
          routine: {
            title: "C",
            exercises: [{ title: "Plank", exercise_type: "duration", sets: [] }],
          },
        }),
      );
    }) as typeof globalThis.fetch;
    const { log } = logger();
    const outcome = await runHevyCanary(
      { HEVY_WEB_KEY: "key\n", HEVY_CANARY_ROUTINE: ` ${ROUTINE}\n` },
      fetch,
      log,
    );
    expect(outcome).toBe("ok");
    expect(asked).toEqual([
      { url: `https://api.hevyapp.com/routine_with_short_id/${ROUTINE}`, key: "key" },
    ]);
  });

  it("skips, saying so, without both secrets", async () => {
    let asked = false;
    const fetch = (async () => {
      asked = true;
      return new Response("{}");
    }) as typeof globalThis.fetch;
    for (const env of [
      { HEVY_WEB_KEY: "key" },
      { HEVY_CANARY_ROUTINE: ROUTINE },
      { HEVY_WEB_KEY: " \n", HEVY_CANARY_ROUTINE: ROUTINE },
      {},
    ]) {
      const { lines, log } = logger();
      expect(await runHevyCanary(env, fetch, log)).toBe("skipped");
      expect(lines[0]?.text).toContain("hevy canary skipped");
    }
    expect(asked).toBe(false);
  });
});
