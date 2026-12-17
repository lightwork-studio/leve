import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const ci = readFileSync(new URL("../../../.github/workflows/ci.yml", import.meta.url), "utf8");

/** Runs the script of the step that decides `check`, the one result a merge requires. */
function check(results: Record<string, string>) {
  const script = /- name: Require all applicable checks\n[\s\S]*? run: \|\n([\s\S]+)$/.exec(
    ci,
  )?.[1];
  if (!script) throw new Error("ci.yml has no such step.");
  const passed = {
    PREFLIGHT_RESULT: "success",
    CHECKED: "false",
    VERIFY_RESULT: "success",
    IOS_REQUIRED: "true",
    IOS_REUSED: "false",
    IOS_RESULT: "success",
  };
  const env = { ...process.env, ...passed, ...results };
  return spawnSync("bash", ["-e"], { input: script, env }).status === 0;
}

it("passes when every applicable check passed", () => {
  expect(check({})).toBe(true);
  // On main, after a pull request's CI passed on the same files.
  const merged = { IOS_REQUIRED: "false", IOS_RESULT: "skipped" };
  expect(check({ ...merged, CHECKED: "true", VERIFY_RESULT: "skipped" })).toBe(true);
  expect(check({ IOS_REUSED: "true", IOS_RESULT: "skipped" })).toBe(true);
  expect(check({ IOS_REQUIRED: "false", IOS_RESULT: "skipped" })).toBe(true);
});

it("fails when one failed, was cancelled, or was skipped without a reason", () => {
  for (const result of ["failure", "cancelled", "skipped", ""]) {
    expect(check({ PREFLIGHT_RESULT: result })).toBe(false);
    expect(check({ VERIFY_RESULT: result })).toBe(false);
    expect(check({ IOS_RESULT: result })).toBe(false);
  }
  expect(check({ CHECKED: "true", VERIFY_RESULT: "failure" })).toBe(false);
  expect(check({ IOS_REUSED: "true", IOS_RESULT: "failure" })).toBe(false);
  expect(check({ IOS_REQUIRED: "", IOS_RESULT: "skipped" })).toBe(false);
});
