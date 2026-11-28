// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * The license line: reading Hevy (src/read.ts) is AGPL and runs only in the import Worker. The app
 * (MPL) may use the shared routine types (src/index.ts, src/routine.ts) and nothing else here.
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const hevySrc = join(root, "packages", "hevy", "src");

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : sources(path);
    return /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry.name) ? [path] : [];
  });
}

/** Module specifiers a source mentions, including type-only imports, re-exports and import(). */
function importsOf(text: string): string[] {
  const pattern =
    /(?:^|[;\s])(?:import|export)\s+(?:type\s+)?(?:[\w*{}\s,$]+\s+from\s+)?["']([^"']+)["']|(?:import|require)\(\s*["']([^"']+)["']\s*\)/g;
  return [...text.matchAll(pattern)].map((match) => (match[1] ?? match[2]) as string);
}

/** Whether a specifier in `file` reaches the AGPL reader. */
function reachesReader(file: string, specifier: string): boolean {
  if (specifier === "@leve/hevy/read" || specifier.startsWith("@leve/hevy/src")) return true;
  if (!specifier.startsWith(".")) return false;
  const target = resolve(dirname(file), specifier);
  return relative(hevySrc, target).replace(/\.ts$/, "") === "read";
}

describe("what the app may take from @leve/hevy", () => {
  it("never imports the Hevy reader, from any app source", () => {
    const offenders = ["app", "src", "modules", "plugins"]
      .flatMap((dir) => {
        try {
          return sources(join(root, "apps", "mobile", dir));
        } catch {
          return [];
        }
      })
      .flatMap((file) =>
        importsOf(readFileSync(file, "utf8"))
          .filter((specifier) => reachesReader(file, specifier))
          .map((specifier) => `${relative(root, file)}: ${specifier}`),
      );
    expect(offenders).toEqual([]);
  });

  it("keeps the shared entry point free of the reader", () => {
    for (const file of ["index.ts", "routine.ts"]) {
      const path = join(hevySrc, file);
      const imports = importsOf(readFileSync(path, "utf8"));
      expect(imports.filter((specifier) => reachesReader(path, specifier))).toEqual([]);
    }
  });

  it("would catch an app file that imports the reader", () => {
    const app = join(root, "apps", "mobile", "src", "data", "example.ts");
    expect(importsOf(`import { fetchHevyRoutine } from "@leve/hevy/read";`)).toEqual([
      "@leve/hevy/read",
    ]);
    expect(reachesReader(app, "@leve/hevy/read")).toBe(true);
    expect(reachesReader(app, "../../../../packages/hevy/src/read.ts")).toBe(true);
    expect(reachesReader(app, "@leve/hevy")).toBe(false);
  });
});
