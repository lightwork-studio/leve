/*
 * Says whether a pull request's CI already passed on exactly the files of this commit. That is the
 * usual case after a merge, because CI tests the merge result. The same files include the same
 * workflows, so that CI ran the checks this commit asks for.
 *
 * Only pull requests from this repository's own branches count. After a fork's is merged, main is
 * always checked.
 *
 * Prints `checked=true` or `checked=false` for GITHUB_OUTPUT. Anything unexpected means a new check.
 */
import { pathToFileURL } from "node:url";
import { type Api, githubApi, type Run } from "./github-api.ts";

type Commit = { tree: { sha: string }; parents: { sha: string }[] };

export async function findCheckedTree(api: Api, tree: string): Promise<boolean> {
  if (!/^[0-9a-f]{40}$/.test(tree)) return false;
  const { workflow_runs } = await api<{ workflow_runs: Run[] }>(
    "/actions/workflows/ci.yml/runs?event=pull_request&status=success&per_page=30",
  );
  for (const run of workflow_runs) {
    const merge = testedMerge(run);
    if (!merge) continue;
    const commit = await api<Commit>(`/git/commits/${merge}`);
    if (commit.tree.sha !== tree || commit.parents[1]?.sha !== run.head_sha) continue;
    console.error(`Run ${run.id} of ${run.head_branch} already checked these files.`);
    return true;
  }
  return false;
}

/**
 * The merge commit that a pull request's CI run tested. The run only names the pull request's head,
 * but GitHub also records the commit that ci.yml's local workflow calls came from.
 */
function testedMerge(run: Run): string | undefined {
  if (run.event !== "pull_request" || run.conclusion !== "success") return undefined;
  if (run.head_repository?.full_name !== run.repository.full_name) return undefined;
  return run.referenced_workflows?.find(
    ({ path, ref, sha }) =>
      /^refs\/pull\/\d+\/merge$/.test(ref ?? "") &&
      path.startsWith(`${run.repository.full_name}/.github/workflows/`) &&
      path.endsWith(`@${sha}`),
  )?.sha;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(`checked=${await findCheckedTree(githubApi(), process.env.TREE ?? "")}`);
}
