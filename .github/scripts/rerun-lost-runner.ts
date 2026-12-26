/*
 * Reruns a job that GitHub gave up on because no hosted runner picked it up. That happens to macOS
 * jobs when GitHub is short of them, and says nothing about the change. A job that started is
 * never rerun, whatever its result, except TestFlight's decision before a build that was lost.
 */
import { pathToFileURL } from "node:url";
import { type Api, githubApi, type Job, type Run } from "./github-api.ts";

const MAX_ATTEMPTS = 4;

/** Returns what it did, for the log. */
export async function rerunLostRunner(api: Api, runId: number): Promise<string> {
  const run = await api<Run>(`/actions/runs/${runId}`);
  if (run.run_attempt >= MAX_ATTEMPTS) return `Attempt ${run.run_attempt} was the last one.`;

  const { jobs } = await api<{ jobs: Job[] }>(
    `/actions/runs/${runId}/attempts/${run.run_attempt}/jobs?per_page=100`,
  );
  let lost: Job | undefined;
  for (const job of jobs) {
    if (job.conclusion !== "cancelled" && job.conclusion !== "failure") continue;
    if (job.steps?.length) continue;
    const annotations = await api<{ message: string }[]>(`/check-runs/${job.id}/annotations`);
    if (annotations.some(({ message }) => message.includes("was not acquired by Runner"))) {
      lost = job;
      break;
    }
  }
  if (!lost) return "No job lost its runner.";
  if (!(await isCurrent(api, run))) return `${run.head_sha} is no longer current.`;

  // TestFlight's build relies on the decision before it, which counts only within one attempt: the
  // finished app would be dropped if main moved while it was built. So that job runs again first.
  const decision =
    lost.name === "deploy-ios / build" && jobs.find(({ name }) => name === "deploy-ios / decide");
  const from = decision || lost;
  // Also reruns the jobs that depend on it, and no other failed job.
  await api(`/actions/jobs/${from.id}/rerun`, "POST");
  return `Reran ${from.name}, since ${lost.name} never got a runner.`;
}

/** Whether this is the newest run for the head of an open pull request, or for a branch's tip. */
async function isCurrent(api: Api, run: Run): Promise<boolean> {
  if (run.event !== "pull_request") {
    const branch = await api<{ commit: { sha: string } }>(
      `/branches/${encodeURIComponent(run.head_branch)}`,
    );
    return branch.commit.sha === run.head_sha;
  }
  if (!run.head_repository) return false;
  const query = new URLSearchParams({
    state: "open",
    head: `${run.head_repository.owner.login}:${run.head_branch}`,
  });
  const pulls = await api<{ head: { sha: string } }[]>(`/pulls?${query}`);
  if (!pulls.some((pull) => pull.head.sha === run.head_sha)) return false;
  // Reopening a pull request starts another run for the same commit. So does a pull request that
  // someone else opens with it, which doesn't count.
  const { workflow_runs } = await api<{ workflow_runs: Run[] }>(
    `/actions/workflows/ci.yml/runs?event=pull_request&head_sha=${run.head_sha}&per_page=100`,
  );
  return !workflow_runs.some(
    (other) =>
      other.run_number > run.run_number &&
      other.head_branch === run.head_branch &&
      other.head_repository?.full_name === run.head_repository?.full_name,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(await rerunLostRunner(githubApi(), Number(process.env.RUN_ID)));
}
