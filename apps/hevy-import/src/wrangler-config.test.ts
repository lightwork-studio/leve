// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

type Config = Record<string, unknown> & { env?: Record<string, Record<string, unknown>> };

/** Reads wrangler.jsonc, which uses whole-line `//` comments only. */
function readConfig(): Config {
  const text = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
  const json = text
    .split("\n")
    .filter((line) => !line.trim().startsWith("//"))
    .join("\n");
  return JSON.parse(json) as Config;
}

describe("the import Worker's configuration", () => {
  const config = readConfig();
  const production = config.env?.production ?? {};

  it("limits each address to ten imports a minute, in both Workers", () => {
    const limit = { name: "IMPORT_LIMIT", simple: { limit: 10, period: 60 } };
    expect(config.ratelimits).toEqual([{ ...limit, namespace_id: "1001" }]);
    // Wrangler doesn't pass bindings down to an environment: production needs its own copy, with
    // its own counter so development traffic never uses up an address's production imports.
    expect(production.ratelimits).toEqual([{ ...limit, namespace_id: "1002" }]);
  });

  it("runs the Hevy check every 6 hours in both Workers", () => {
    // Triggers are passed down, so production inherits them unless it sets its own.
    expect(config.triggers).toEqual({ crons: ["17 */6 * * *"] });
    expect(production.triggers).toBeUndefined();
  });

  it("names the development and production Workers apart from sync", () => {
    expect(config.name).toBe("leve-hevy-import");
    expect(production.name).toBe("leve-hevy-import-prod");
    expect(Object.keys(production).sort()).toEqual(["name", "ratelimits", "routes", "workers_dev"]);
  });

  it("serves production, and only production, at its custom domain", () => {
    expect(production.routes).toEqual([{ pattern: "hevy.leve.timweb.app", custom_domain: true }]);
    expect(production.workers_dev).toBe(false);
    // A route at the top level would belong to the development Worker (and be inherited).
    expect(config.routes).toBeUndefined();
    expect(config.route).toBeUndefined();
    expect(config.workers_dev).toBe(true);
  });
});
