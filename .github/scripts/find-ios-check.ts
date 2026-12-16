/*
 * Says whether the iOS simulator check already passed for these exact native inputs, so a push
 * that leaves them alone doesn't build the same app again. A build that is still running for them
 * is waited for: it keeps its macOS runner, or its place in the queue for one.
 *
 * The build job's name carries the inputs. A name is only as honest as the workflow that made it,
 * so an earlier run counts only if it ran the workflow that is under review now.
 *
 * Prints `reused=true` or `reused=false` for GITHUB_OUTPUT. Anything unexpected means a new build.
 */
import { pathToFileURL } from "node:url";
import { type Api, githubApi, type Job, type Run, testedMerge } from "./github-api.ts";

type Options = {
  /** The name of the native inputs, from `requires-ios-check.sh --inputs`. */
  inputs: string;
  branch: string;
  pull: number;
  /** The merge commit that this run tests. */
  commit: string;
  runId: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (message: string) => void;
};

const MINUTE = 60_000;
/** Runner images, and with them Xcode, change about weekly. */
const MAX_AGE = 7 * 24 * 60 * MINUTE;
/** Longer than GitHub usually takes to find a runner or give up, plus a build. */
const MAX_WAIT = 50 * MINUTE;

export async function findIosCheck(api: Api, options: Options): Promise<boolean> {
  const {
    inputs,
    branch,
    pull,
    commit,
    runId,
    now = Date.now,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log = console.error,
  } = options;
  if (!/^[0-9a-f]{40}$/.test(inputs)) return false;

  const query = new URLSearchParams({
    event: "pull_request",
    branch,
    created: `>=${new Date(now() - MAX_AGE).toISOString().slice(0, 19)}Z`,
    per_page: "20",
  });
  const { workflow_runs } = await api<{ workflow_runs: Run[] }>(
    `/actions/workflows/ci.yml/runs?${query}`,
  );
  const build = async (run: Run) => {
    const { jobs } = await api<{ jobs: Job[] }>(`/actions/runs/${run.id}/jobs?per_page=100`);
    return jobs.find((job) => job.name.endsWith(`(native inputs ${inputs})`));
  };

  const workflows = async (sha: string) => {
    const { tree } = await api<{ tree: { path: string; sha: string }[] }>(`/git/trees/${sha}`);
    return tree.find((entry) => entry.path === ".github")?.sha;
  };
  const reviewed = await workflows(commit);
  if (!reviewed) return false;

  const running: Run[] = [];
  for (const run of workflow_runs) {
    const merge = testedMerge(run);
    if (run.id === runId || merge?.pull !== pull) continue;
    const job = await build(run);
    if (!job || (job.status === "completed" && job.conclusion !== "success")) continue;
    if ((await workflows(merge.commit)) !== reviewed) continue;
    if (job.status === "completed") {
      log(`Run ${run.id} already passed the iOS check for these native inputs.`);
      return true;
    }
    running.push(run);
  }

  const deadline = now() + MAX_WAIT;
  for (const run of running) {
    log(`Waiting for run ${run.id}, which is checking these native inputs.`);
    while (now() < deadline) {
      // Giving up after one failed request would cancel the build.
      const job = await build(run).catch((error) => log(String(error)));
      if (job?.status === "completed") {
        log(`Its iOS check ended with ${job.conclusion}.`);
        if (job.conclusion === "success") return true;
        break;
      }
      await sleep(MINUTE / 3);
    }
  }
  return false;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { IOS_INPUTS = "", HEAD_REF = "", PULL, GITHUB_SHA = "", GITHUB_RUN_ID } = process.env;
  const reused = await findIosCheck(githubApi(), {
    inputs: IOS_INPUTS,
    branch: HEAD_REF,
    pull: Number(PULL),
    commit: GITHUB_SHA,
    runId: Number(GITHUB_RUN_ID),
  });
  console.log(`reused=${reused}`);
}
