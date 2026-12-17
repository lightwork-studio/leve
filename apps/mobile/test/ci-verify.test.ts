import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { findCheckedTree } from "../../../.github/scripts/find-checked-tree.ts";
import type { Api } from "../../../.github/scripts/github-api.ts";

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

it("runs every part of `pnpm check` and `pnpm check:builds` in CI", () => {
  const { scripts } = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
  const ci = read(".github/workflows/ci.yml");
  expect(ci).toMatch(/^ {6}- run: \$\{\{ matrix\.run \}\}$/m);
  const runs = [...ci.matchAll(/^ +- \{ part: .+?, run: "(.+)" \}$/gm)]
    .flatMap((match) => match[1]?.split(" && ") ?? [])
    .sort();
  const parts = `${scripts.check} && ${scripts["check:builds"]}`
    .split(" && ")
    .flatMap((part) =>
      part === "pnpm test" ? [1, 2, 3].map((shard) => `pnpm test --shard=${shard}/3`) : [part],
    );
  expect(runs).toEqual(parts.sort());
});

const TREE = "c".repeat(40);
const OTHER_TREE = "d".repeat(40);
type Checked = {
  event?: string;
  conclusion?: string | null;
  from?: string | null;
  tree?: string;
  /** The pull request's commit in the merge that the run recorded. */
  merged?: string;
  workflow?: string;
  ref?: string;
};

/** Looks for the tree among pull request runs, each of which tested `TREE` unless it says otherwise. */
function find(runs: Checked[], tree = TREE) {
  const answer = (path: string): unknown => {
    if (path.startsWith("/actions/workflows/ci.yml/runs?"))
      return {
        workflow_runs: runs.map((run, id) => ({
          id,
          event: run.event ?? "pull_request",
          conclusion: run.conclusion === undefined ? "success" : run.conclusion,
          head_branch: "feature",
          head_sha: `head-${id}`,
          head_repository: run.from === null ? null : { full_name: run.from ?? "owner/leve" },
          repository: { full_name: "owner/leve" },
          referenced_workflows: [
            {
              path: run.workflow ?? `owner/leve/.github/workflows/workout-activity.yml@merge-${id}`,
              ref: run.ref ?? "refs/pull/5/merge",
              sha: `merge-${id}`,
            },
          ],
        })),
      };
    const id = /^\/git\/commits\/merge-(\d+)$/.exec(path)?.[1];
    const run = runs[Number(id)];
    if (!run) throw new Error(`Unexpected request: ${path}`);
    return {
      tree: { sha: run.tree ?? TREE },
      parents: [{ sha: "base" }, { sha: run.merged ?? `head-${id}` }],
    };
  };
  return findCheckedTree((async (path) => answer(path)) as Api, tree);
}

it("takes a pull request's result for the same files", async () => {
  expect(await find([{}])).toBe(true);
  expect(await find([{ tree: OTHER_TREE }, {}])).toBe(true);
});

it("checks files again that no pull request's CI passed on", async () => {
  expect(await find([])).toBe(false);
  expect(await find([{ tree: OTHER_TREE }])).toBe(false);
  expect(await find([{ conclusion: "failure" }, { conclusion: null }])).toBe(false);
  expect(await find([{}], "")).toBe(false);
});

it("ignores runs from forks and other events, and merge commits that aren't the run's own", async () => {
  expect(await find([{ from: "someone/leve" }, { from: null }])).toBe(false);
  expect(await find([{ event: "push" }])).toBe(false);
  expect(await find([{ ref: "refs/heads/main" }])).toBe(false);
  expect(await find([{ merged: "another pull request" }])).toBe(false);
  expect(await find([{ workflow: "someone/else/.github/workflows/a.yml@merge-0" }])).toBe(false);
  expect(await find([{ workflow: "owner/leve/.github/workflows/a.yml@refs/pull/5/merge" }])).toBe(
    false,
  );
});
