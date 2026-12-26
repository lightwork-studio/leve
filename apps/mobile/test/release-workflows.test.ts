import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (name: string) =>
  readFileSync(
    new URL(`../../../.github/workflows/${name}.yml`, import.meta.url),
    "utf8",
  ).replaceAll("\r\n", "\n");

/** The workflow's jobs by name: the text under `jobs:`, split at two-space keys. */
const jobs = (workflow: string): Record<string, string> =>
  Object.fromEntries(
    workflow
      .slice(workflow.indexOf("\njobs:\n"))
      .split(/\n(?= {2}[\w-]+:\n)/)
      .slice(1)
      .map((job) => [job.trim().split(":")[0], job]),
  );
const permissions = (job = "") => job.match(/^ {4}permissions:\n((?: {6}.+\n)+)/m)?.[1];

const RECORD = "      deployments: write\n";

describe.each([
  { name: "testflight", profile: "preview", from: ["publish"] },
  { name: "app-store", profile: "production", from: ["publish"] },
])("the $name workflow", ({ name, profile, from }) => {
  const workflow = read(name);
  const all = jobs(workflow);

  it("builds the app in a job that holds nothing to steal", () => {
    const build = all.build ?? "";
    // The native build runs whatever CocoaPods fetched. An environment, a secret, a write
    // permission or a token left by checkout would hand it something to steal.
    expect(build).toContain(`./scripts/build-app.sh ${profile} "$RUNNER_TEMP/app.tar"`);
    expect(build).not.toMatch(/environment:|secrets\b|github\.token|GITHUB_TOKEN/i);
    expect(permissions(build)).toBe("      contents: read\n");
    expect(build).toContain("persist-credentials: false");
    // Every other job stays away from the native build, and only publish gets the app.
    for (const [job, text] of Object.entries(all)) {
      if (job === "build") continue;
      expect(text, job).not.toMatch(/build-app|pod install|xcodebuild|prebuild/);
      expect(text.includes("download-artifact"), job).toBe(from.includes(job));
    }
  });

  it("restores no cache, which a native build on main could have written", () => {
    expect(workflow).not.toMatch(/^\s*(- )?(cache|package-manager-cache):|actions\/cache/m);
  });

  it("lets only the record job write, and it runs no code from the repository", () => {
    for (const [job, text] of Object.entries(all)) {
      // Each job names its permissions, so none falls back to what the caller has.
      expect(permissions(text), job).toBeDefined();
      if (job !== "record") expect(permissions(text), job).not.toContain("write");
    }
    expect(permissions(all.record)).toBe(RECORD);
    expect(all.record).not.toMatch(/environment:|secrets\.|uses:|\.\/scripts\//i);
    const record = all.record ?? "";
    expect(record.slice(record.indexOf("run: |"))).not.toContain("${{");
  });
});

it("unpacks artifacts only with a release that keeps their files in the folder given", () => {
  // Older ones let a zip with "a/../../b" write anywhere, such as over the scripts that the job
  // with the credentials runs next (GHSA-6jrj-vc65-c983).
  const folder = new URL("../../../.github/workflows/", import.meta.url);
  const used = readdirSync(folder).flatMap(
    (name) => readFileSync(new URL(name, folder), "utf8").match(/download-artifact@\w+/g) ?? [],
  );
  expect(new Set(used)).toEqual(
    new Set(["download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333"]),
  );
});

it("gives TestFlight's jobs the release secrets and holds the queue until a build is recorded", () => {
  const caller = jobs(read("release"))["deploy-ios"] ?? "";
  expect(caller).toContain("uses: ./.github/workflows/testflight.yml");
  expect(caller).toMatch(/^ {4}cache-mode: none$/m);
  expect(caller).toMatch(/^ {6}group: deploy-ios-.+\n {6}queue: max$/m);
  const workflow = read("testflight");
  expect(workflow).not.toContain("concurrency:");
  // A secret the caller doesn't pass is empty in there, even one of the environment.
  const names = [...new Set(workflow.match(/(?<=secrets\.)\w+/g))].sort();
  expect(names).toHaveLength(4);
  const passed = [...caller.matchAll(/^ {6}(\w+): \$\{\{ secrets\.\1 \}\}$/gm)];
  expect(passed.map(([, name]) => name).sort()).toEqual(names);
  expect(caller).not.toContain("inherit");
  // publish may skip the check for a newer commit only in the attempt that decided.
  const { decide, publish } = jobs(workflow);
  expect(decide).toContain("attempt: ${{ github.run_attempt }}");
  expect(publish).toContain(
    "LEVE_DECIDED: ${{ needs.decide.outputs.attempt == github.run_attempt }}",
  );
});

it("uploads a store build only after its server deployed, and records what a fix looks for", () => {
  const all = jobs(read("app-store"));
  expect(all.publish).toContain("needs: [verify, build, deploy-sync]");
  expect(all.publish).toContain("if: needs.deploy-sync.outputs.deployed == 'true'");
  for (const job of ["publish", "update"]) {
    expect(all[job], job).toContain("environment: app-store");
  }
  for (const job of ["build", "publish"]) {
    expect(all[job], job).toContain("if: needs.");
    expect(all[job], job).toContain("ref: ${{ needs.verify.outputs.tag_commit }}");
  }
  expect(all.update).toContain("ref: ${{ needs.verify.outputs.commit }}");
  expect(all.update).not.toContain("ASC_API_KEY");
  expect(all.build).toMatch(/^ {4}cache-mode: none$/m);
  // Also after a publish that failed once the build was up: it mustn't be uploaded again.
  expect(all.record).toContain("if: ${{ !cancelled() && needs.publish.outputs.built != '' }}");
  expect(all.record).toContain("-f environment=app-store -f task=ios-build");
  for (const field of ["runtime", "tag", "build"]) {
    expect(all.record).toContain(`"payload[${field}]=$`);
  }
});
