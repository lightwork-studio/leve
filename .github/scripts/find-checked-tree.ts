/*
 * Says whether a pull request's CI already passed on exactly the files of this commit. That is the
 * usual case after a merge, because CI tests the merge result. The same files include the same
 * workflows, so that CI ran the checks this commit asks for.
 *
 * Prints `checked=true` or `checked=false` for GITHUB_OUTPUT. Anything unexpected means a new check.
 */
import { pathToFileURL } from "node:url";
import { type Api, githubApi, type Run, testedMerge } from "./github-api.ts";

export async function findCheckedTree(api: Api, tree: string): Promise<boolean> {
  if (!/^[0-9a-f]{40}$/.test(tree)) return false;
  const { workflow_runs } = await api<{ workflow_runs: Run[] }>(
    "/actions/workflows/ci.yml/runs?event=pull_request&status=success&per_page=30",
  );
  for (const run of workflow_runs) {
    const merge = testedMerge(run);
    if (!merge || run.conclusion !== "success") continue;
    const commit = await api<{ tree: { sha: string } }>(`/git/commits/${merge.commit}`);
    if (commit.tree.sha !== tree) continue;
    console.error(`Run ${run.id} of pull request ${merge.pull} already checked these files.`);
    return true;
  }
  return false;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(`checked=${await findCheckedTree(githubApi(), process.env.TREE ?? "")}`);
}
