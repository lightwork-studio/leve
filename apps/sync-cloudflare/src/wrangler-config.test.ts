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

// Keys an environment takes from the top level, or that exist only there (`migrations`).
const INHERITED = new Set([
  "$schema",
  "main",
  "compatibility_date",
  "compatibility_flags",
  "workers_dev",
  "preview_urls",
  "observability",
  "migrations",
]);
// Keys Wrangler doesn't inherit: each environment must repeat them, or its Worker lacks them.
const NOT_INHERITED = new Set([
  "define",
  "vars",
  "durable_objects",
  "ratelimits",
  "kv_namespaces",
  "r2_buckets",
  "d1_databases",
  "services",
  "queues",
  "workflows",
  "ai",
  "analytics_engine_datasets",
  "hyperdrive",
  "vectorize",
  "secrets_store_secrets",
  "tail_consumers",
]);

/**
 * What must match across environments. Rate limiters match by name and settings; each
 * environment counts in its own namespace, so development traffic never uses up production's.
 */
function comparable(key: string, value: unknown): unknown {
  if (key !== "ratelimits" || !Array.isArray(value)) return value;
  return value.map(({ namespace_id: _, ...rest }: Record<string, unknown>) => rest);
}

/** Returns the keys of `top` that an environment has to repeat but `env` doesn't match. */
function unmatchedKeys(top: Config, env: Record<string, unknown>): string[] {
  return Object.keys(top).filter(
    (key) =>
      NOT_INHERITED.has(key) &&
      JSON.stringify(comparable(key, env[key])) !== JSON.stringify(comparable(key, top[key])),
  );
}

type Limiter = { name: string; namespace_id: string; simple: { limit: number; period: number } };

describe("wrangler.jsonc", () => {
  const config = readConfig();
  const production = config.env?.production ?? {};

  it("names a development and a production Worker", () => {
    expect(config.name).toBe("leve-sync");
    expect(production.name).toBe("leve-sync-prod");
    expect(Object.keys(config.env ?? {})).toEqual(["production"]);
  });

  it("serves production, and only production, at its custom domain", () => {
    expect(production.routes).toEqual([{ pattern: "sync.leve.timweb.app", custom_domain: true }]);
    expect(production.workers_dev).toBe(false);
    // A route at the top level would belong to the development Worker (and be inherited).
    expect(config.routes).toBeUndefined();
    expect(config.route).toBeUndefined();
  });

  it("gives production every binding the development Worker has", () => {
    expect(config.durable_objects).toBeDefined();
    expect(unmatchedKeys(config, production)).toEqual([]);
  });

  it("limits requests the same way on both Workers, each counting on its own", () => {
    const settings = [
      { name: "ACCOUNT_RATE_LIMIT", simple: { limit: 120, period: 60 } },
      { name: "IP_RATE_LIMIT", simple: { limit: 30, period: 60 } },
      { name: "DELETE_RATE_LIMIT", simple: { limit: 5, period: 60 } },
      { name: "PUBLIC_RATE_LIMIT", simple: { limit: 600, period: 60 } },
    ];
    const development = config.ratelimits as Limiter[];
    const live = production.ratelimits as Limiter[];
    expect(comparable("ratelimits", development)).toEqual(settings);
    expect(comparable("ratelimits", live)).toEqual(settings);
    const ids = [...development, ...live].map((limiter) => limiter.namespace_id);
    for (const id of ids) expect(id).toMatch(/^[1-9]\d*$/);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("knows whether each top-level key is inherited", () => {
    const unknown = Object.keys(config).filter(
      (key) => key !== "name" && key !== "env" && !INHERITED.has(key) && !NOT_INHERITED.has(key),
    );
    // A new key must be sorted into INHERITED or NOT_INHERITED, so production can't miss it.
    expect(unknown).toEqual([]);
  });

  it("catches a binding added to the development Worker only", () => {
    const withQueue = {
      ...config,
      queues: { producers: [{ binding: "JOBS", queue: "jobs" }] },
    };
    expect(unmatchedKeys(withQueue, production)).toEqual(["queues"]);
    const changed = {
      ...config,
      durable_objects: { bindings: [{ name: "ACCOUNTS", class_name: "AccountObject" }] },
    };
    expect(unmatchedKeys(changed, production)).toEqual(["durable_objects"]);
    const looser = {
      ...config,
      ratelimits: [
        { name: "ACCOUNT_RATE_LIMIT", namespace_id: "1101", simple: { limit: 1200, period: 60 } },
        { name: "IP_RATE_LIMIT", namespace_id: "1102", simple: { limit: 30, period: 60 } },
      ],
    };
    expect(unmatchedKeys(looser, production)).toEqual(["ratelimits"]);
    const missing = { ...config, ratelimits: (config.ratelimits as Limiter[]).slice(0, 1) };
    expect(unmatchedKeys(missing, production)).toEqual(["ratelimits"]);
  });
});
