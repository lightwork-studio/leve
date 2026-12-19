import { expect, it } from "vitest";
import { findIosCheck } from "../../../.github/scripts/find-ios-check.ts";
import type { Api } from "../../../.github/scripts/github-api.ts";

const INPUTS = "a".repeat(40);
const OTHER_INPUTS = "b".repeat(40);
const THIS_RUN = 100;

type Build = { inputs?: string; status?: string; conclusion?: string | null };
type Earlier = { id: number; from?: string | null; builds: (Build | Error)[] };

/** Runs the lookup against earlier runs. A run's builds are what each look at it finds. */
async function find(earlier: Earlier[], inputs = INPUTS) {
  const asked: string[] = [];
  let clock = Date.parse("2026-12-16T12:00:00Z");
  const looks = new Map<number, number>();
  const answer = (path: string): unknown => {
    asked.push(path);
    if (path.startsWith("/actions/workflows/ci.yml/runs?"))
      return {
        workflow_runs: earlier.map(({ id, from = "owner/leve" }) => ({
          id,
          head_repository: from && { full_name: from },
          repository: { full_name: "owner/leve" },
        })),
      };
    const id = Number(/^\/actions\/runs\/(\d+)\/jobs/.exec(path)?.[1]);
    const run = earlier.find((candidate) => candidate.id === id);
    if (!run) throw new Error(`Unexpected request: ${path}`);
    const look = looks.get(id) ?? 0;
    looks.set(id, look + 1);
    const build = run.builds[Math.min(look, run.builds.length - 1)];
    if (build instanceof Error) throw build;
    const jobs = [{ name: "verify", status: "completed", conclusion: "success" }];
    if (build)
      jobs.push({
        name: `ios-native / simulator (native inputs ${build.inputs ?? INPUTS})`,
        status: build.status ?? "completed",
        conclusion: build.conclusion === undefined ? "success" : (build.conclusion as string),
      });
    return { jobs };
  };
  const reused = await findIosCheck((async (path) => answer(path)) as Api, {
    inputs,
    branch: "feature",
    runId: THIS_RUN,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
    log: () => {},
  });
  return { reused, asked, waited: clock - Date.parse("2026-12-16T12:00:00Z") };
}

const queued: Build = { status: "queued", conclusion: null };
const running: Build = { status: "in_progress", conclusion: null };

it("reuses an iOS check that passed for the same native inputs", async () => {
  expect((await find([{ id: 1, builds: [{}] }])).reused).toBe(true);
});

it("asks for the branch's pull request runs of the last seven days", async () => {
  const { asked } = await find([]);
  const query = new URLSearchParams(asked[0]?.split("?")[1]);
  expect(Object.fromEntries(query)).toMatchObject({
    event: "pull_request",
    branch: "feature",
    created: ">=2026-12-09T12:00:00Z",
  });
});

it("builds when no earlier run checked these inputs, or it did not pass", async () => {
  expect((await find([])).reused).toBe(false);
  expect((await find([{ id: 1, builds: [] }])).reused).toBe(false);
  expect((await find([{ id: 1, builds: [{ inputs: OTHER_INPUTS }] }])).reused).toBe(false);
  for (const conclusion of ["failure", "cancelled", "skipped", "timed_out"])
    expect((await find([{ id: 1, builds: [{ conclusion }] }])).reused).toBe(false);
});

it("does not count its own run, or a lookup without named inputs", async () => {
  expect((await find([{ id: THIS_RUN, builds: [{}] }])).reused).toBe(false);
  const unnamed = await find([{ id: 1, builds: [{ inputs: "" }] }], "");
  expect(unnamed).toMatchObject({ reused: false, asked: [] });
});

it("ignores runs from forks, even from a branch of the same name", async () => {
  for (const from of ["someone/leve", null]) {
    expect((await find([{ id: 1, from, builds: [{}] }])).reused).toBe(false);
    // A run still going is not waited for either.
    const pending = await find([{ id: 1, from, builds: [running] }]);
    expect(pending).toMatchObject({ reused: false, waited: 0 });
  }
});

it("waits for a running check of the same inputs and takes its result", async () => {
  const passed = await find([{ id: 1, builds: [queued, running, running, {}] }]);
  expect(passed.reused).toBe(true);
  expect(passed.waited).toBeGreaterThan(0);

  const lost = await find([{ id: 1, builds: [queued, queued, { conclusion: "cancelled" }] }]);
  expect(lost.reused).toBe(false);

  // One failed request in between doesn't end the wait, which would cancel the running check.
  const hiccup = await find([{ id: 1, builds: [queued, new Error("HTTP 502"), running, {}] }]);
  expect(hiccup.reused).toBe(true);
});

it("prefers a finished check over waiting for a running one", async () => {
  const result = await find([
    { id: 2, builds: [running] },
    { id: 1, builds: [{}] },
  ]);
  expect(result).toMatchObject({ reused: true, waited: 0 });
});

it("stops waiting in time for the job to start a build itself", async () => {
  const stuck = await find([{ id: 1, builds: [queued] }]);
  expect(stuck.reused).toBe(false);
  expect(stuck.waited).toBeLessThan(55 * 60_000);
});

it("fails on an API error, which the workflow answers with a new build", async () => {
  const api = (async () => {
    throw new Error("HTTP 502");
  }) as Api;
  await expect(
    findIosCheck(api, {
      inputs: INPUTS,
      branch: "feature",
      runId: THIS_RUN,
    }),
  ).rejects.toThrow("HTTP 502");
});
