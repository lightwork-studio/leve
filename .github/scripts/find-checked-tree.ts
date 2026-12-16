/*
 * Says whether a pull request's CI already passed on exactly the files of this commit. That is the
 * usual case after a merge, because CI tests the merge result. `check` in ci.yml leaves an artifact
 * named after the tree it tested.
 *
 * Prints `checked=true` or `checked=false` for GITHUB_OUTPUT. Anything unexpected means a new check.
 */
import { pathToFileURL } from "node:url";
import { type Api, githubApi, type Run, sameWorkflows } from "./github-api.ts";

type Artifact = { workflow_run: { id: number } | null };

export async function findCheckedTree(api: Api, tree: string, commit: string): Promise<boolean> {
  if (!/^[0-9a-f]{40}$/.test(tree)) return false;
  const { artifacts } = await api<{ artifacts: Artifact[] }>(
    `/actions/artifacts?name=checked-tree-${tree}&per_page=20`,
  );
  for (const { workflow_run } of artifacts) {
    if (!workflow_run) continue;
    const run = await api<Run>(`/actions/runs/${workflow_run.id}`);
    if (run.path !== ".github/workflows/ci.yml" || run.event !== "pull_request") continue;
    if (run.conclusion !== "success") continue;
    if (!(await sameWorkflows(api, run.head_sha, commit))) continue;
    console.error(`Run ${run.id} already checked these files.`);
    return true;
  }
  return false;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { TREE = "", GITHUB_SHA = "" } = process.env;
  console.log(`checked=${await findCheckedTree(githubApi(), TREE, GITHUB_SHA)}`);
}
