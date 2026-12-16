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
      part === "pnpm test" ? ["pnpm test --shard=1/2", "pnpm test --shard=2/2"] : [part],
    );
  expect(runs).toEqual(parts.sort());
});

const TREE = "c".repeat(40);
type Checked = { event?: string; path?: string; conclusion?: string | null; workflows?: string };

/** Looks for the tree when these runs left an artifact for it. */
function find(runs: Checked[], tree = TREE) {
  const answer = (path: string): unknown => {
    if (path.startsWith("/actions/artifacts?"))
      return path.includes(`name=checked-tree-${TREE}&`)
        ? { artifacts: runs.map((_, id) => ({ workflow_run: { id } })) }
        : { artifacts: [] };
    const [, kind, name] = /^\/(git\/trees|actions\/runs)\/(.+)$/.exec(path) ?? [];
    if (kind === "git/trees") {
      const sha = name === "merged" ? "reviewed" : (runs[Number(name)]?.workflows ?? "reviewed");
      return { tree: [{ path: ".github", sha }] };
    }
    const run = runs[Number(name)];
    if (!run) throw new Error(`Unexpected request: ${path}`);
    return {
      id: Number(name),
      head_sha: name,
      event: "pull_request",
      path: ".github/workflows/ci.yml",
      conclusion: "success",
      ...run,
    };
  };
  return findCheckedTree((async (path) => answer(path)) as Api, tree, "merged");
}

it("takes a pull request's result for the same files", async () => {
  expect(await find([{}])).toBe(true);
  expect(await find([{ conclusion: "failure" }, {}])).toBe(true);
});

it("checks files again that no pull request's CI passed on", async () => {
  expect(await find([])).toBe(false);
  expect(await find([{}], "d".repeat(40))).toBe(false);
  expect(await find([{}], "")).toBe(false);
  expect(await find([{ conclusion: "failure" }, { conclusion: null }])).toBe(false);
});

it("ignores a result that another workflow, event or workflow version left", async () => {
  expect(await find([{ path: ".github/workflows/other.yml" }])).toBe(false);
  expect(await find([{ event: "push" }])).toBe(false);
  expect(await find([{ workflows: "edited" }])).toBe(false);
});
