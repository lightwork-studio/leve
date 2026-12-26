import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import type { Api } from "../../../.github/scripts/github-api.ts";
import { rerunLostRunner } from "../../../.github/scripts/rerun-lost-runner.ts";

const LOST = "The job was not acquired by Runner of type hosted even after multiple attempts";
const CAPACITY =
  "Due to capacity constraints, jobs targeting macOS arm64 runners may experience longer queue times.";

type Job = { id: number; name?: string; conclusion: string; steps: unknown[]; messages?: string[] };
const lostJob: Job = { id: 7, conclusion: "cancelled", steps: [], messages: [CAPACITY, LOST] };

async function rerun({
  jobs,
  event = "pull_request",
  attempt = 1,
  current = "sha",
  newerRun,
}: {
  jobs: Job[];
  event?: string;
  attempt?: number;
  /** The head of the open pull request or branch, or null when the pull request is closed. */
  current?: string | null;
  /** A newer run of the same commit, by the owner and branch it came from. */
  newerRun?: { owner: string; branch: string };
}) {
  const posted: string[] = [];
  const answer = (path: string, method: string): unknown => {
    if (method === "POST") return posted.push(path);
    if (path === "/actions/runs/1")
      return {
        event,
        run_attempt: attempt,
        run_number: 10,
        head_branch: "feature/a",
        head_sha: "sha",
        head_repository: { full_name: "someone/leve", owner: { login: "someone" } },
      };
    if (path.startsWith(`/actions/runs/1/attempts/${attempt}/jobs`))
      return { jobs: jobs.map((job) => ({ name: `job ${job.id}`, ...job })) };
    const job = jobs.find(({ id }) => path === `/check-runs/${id}/annotations`);
    if (job) return (job.messages ?? []).map((message) => ({ message }));
    if (path === "/pulls?state=open&head=someone%3Afeature%2Fa")
      return current === null ? [] : [{ head: { sha: current } }];
    if (path.startsWith("/actions/workflows/ci.yml/runs?event=pull_request&head_sha=sha&"))
      return {
        workflow_runs: [
          { number: 9, owner: "someone", branch: "feature/a" },
          { number: 10, owner: "someone", branch: "feature/a" },
          ...(newerRun ? [{ number: 11, ...newerRun }] : []),
        ].map(({ number, owner, branch }) => ({
          run_number: number,
          head_branch: branch,
          head_repository: { full_name: `${owner}/leve` },
        })),
      };
    if (path === "/branches/feature%2Fa") return { commit: { sha: current } };
    throw new Error(`Unexpected request: ${path}`);
  };
  await rerunLostRunner((async (path, method = "GET") => answer(path, method)) as Api, 1);
  return posted;
}

it("reruns only the job that never got a runner", async () => {
  const failed: Job = { id: 3, conclusion: "failure", steps: [{}], messages: ["exit code 1"] };
  const passed: Job = { id: 4, conclusion: "success", steps: [{}] };
  expect(await rerun({ jobs: [passed, failed, lostJob] })).toEqual(["/actions/jobs/7/rerun"]);
  expect(await rerun({ jobs: [lostJob], event: "push" })).toEqual(["/actions/jobs/7/rerun"]);
});

// The names GitHub gives the jobs release.yml calls.
it("decides again before it reruns a lost TestFlight build, but not for a lost upload", async () => {
  const decide: Job = { id: 5, name: "deploy-ios / decide", conclusion: "success", steps: [{}] };
  const build: Job = { ...lostJob, name: "deploy-ios / build" };
  const publish: Job = { ...lostJob, name: "deploy-ios / publish" };
  expect(await rerun({ jobs: [decide, build], event: "push" })).toEqual(["/actions/jobs/5/rerun"]);
  expect(await rerun({ jobs: [decide, publish], event: "push" })).toEqual([
    "/actions/jobs/7/rerun",
  ]);
  for (const [file, jobs] of [
    ["release", ["deploy-ios"]],
    ["testflight", ["decide", "build"]],
  ] as const) {
    const url = new URL(`../../../.github/workflows/${file}.yml`, import.meta.url);
    for (const job of jobs)
      expect(readFileSync(url, "utf8")).toMatch(new RegExp(`^  ${job}:\r?$`, "m"));
  }
});

it("leaves jobs alone that failed, or that a newer push cancelled", async () => {
  const failed: Job = { id: 3, conclusion: "failure", steps: [{}], messages: [CAPACITY] };
  const superseded: Job = { id: 5, conclusion: "cancelled", steps: [], messages: [CAPACITY] };
  expect(await rerun({ jobs: [failed, superseded] })).toEqual([]);
});

it("stops after the fourth attempt", async () => {
  expect(await rerun({ jobs: [lostJob], attempt: 3 })).toHaveLength(1);
  expect(await rerun({ jobs: [lostJob], attempt: 4 })).toEqual([]);
});

it("does not rerun a commit that is no longer current", async () => {
  expect(await rerun({ jobs: [lostJob], current: "newer" })).toEqual([]);
  expect(await rerun({ jobs: [lostJob], current: null })).toEqual([]);
  const newerRun = { owner: "someone", branch: "feature/a" };
  expect(await rerun({ jobs: [lostJob], newerRun })).toEqual([]);
  expect(await rerun({ jobs: [lostJob], event: "push", current: "newer" })).toEqual([]);
});

it("reruns although someone else opened a pull request with the same commit", async () => {
  for (const newerRun of [
    { owner: "outsider", branch: "feature/a" },
    { owner: "someone", branch: "feature/b" },
  ])
    expect(await rerun({ jobs: [lostJob], newerRun })).toHaveLength(1);
});

it("never reruns a job that started", async () => {
  const started: Job = { ...lostJob, steps: [{}] };
  expect(await rerun({ jobs: [started] })).toEqual([]);
});
