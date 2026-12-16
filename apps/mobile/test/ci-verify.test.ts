import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { findCheckedTree } from "../../../.github/scripts/find-checked-tree.ts";
import type { Api } from "../../../.github/scripts/github-api.ts";

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

it("runs every part of `pnpm check` and `pnpm check:builds` in CI", () => {
  const { scripts } = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
  const runs = [...read(".github/workflows/ci.yml").matchAll(/- \{ part: .+?, run: "(.+)" \}/g)]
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
type Checked = Partial<{ event: string; path: string; conclusion: string | null; tree: string }> & {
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
          path: run.path ?? ".github/workflows/ci.yml",
          conclusion: run.conclusion === undefined ? "success" : run.conclusion,
          repository: { full_name: "owner/leve" },
          referenced_workflows: [
            {
              path: `${run.workflow ?? "owner/leve/.github/workflows/workout-activity.yml"}@ref`,
              ref: run.ref ?? "refs/pull/5/merge",
              sha: String(id),
            },
          ],
        })),
      };
    const run = runs[Number(/^\/git\/commits\/(\d+)$/.exec(path)?.[1])];
    if (!run) throw new Error(`Unexpected request: ${path}`);
    return { tree: { sha: run.tree ?? TREE } };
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

it("ignores runs of other workflows and events, and merge commits from elsewhere", async () => {
  expect(await find([{ path: ".github/workflows/other.yml" }])).toBe(false);
  expect(await find([{ event: "push" }])).toBe(false);
  expect(await find([{ ref: "refs/heads/main" }])).toBe(false);
  expect(await find([{ workflow: "someone/else/.github/workflows/a.yml" }])).toBe(false);
});
