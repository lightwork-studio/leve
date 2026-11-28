// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { handleImport, type ImportEnv, limitKey } from "./worker.ts";

const KEY = "test-web-key";
const SHORT_ID = "Ab3dE5fG7h9";

/** A made-up shared routine in Hevy's shape, with the sharer's details the Worker must drop. */
const hevyAnswer = {
  routine: {
    id: "00000000-0000-4000-8000-000000000000",
    title: "Legs",
    username: "someone",
    profile_pic: "https://example.com/someone.jpg",
    short_id: SHORT_ID,
    exercises: [
      {
        title: "Squat (Barbell)",
        exercise_template_id: "D04AC939",
        exercise_type: "weight_reps",
        superset_id: null,
        rest_seconds: 150,
        notes: "Brace hard",
        sets: [{ index: 0, indicator: "normal", weight_kg: 100, reps: 5, rpe: null }],
      },
    ],
  },
};

/** A rate limit that lets `allowed` requests through for each address. */
function limit(allowed: number) {
  const seen = new Map<string, number>();
  const keys: string[] = [];
  return {
    keys,
    binding: {
      limit: async ({ key }: { key: string }) => {
        keys.push(key);
        const count = (seen.get(key) ?? 0) + 1;
        seen.set(key, count);
        return { success: count <= allowed };
      },
    } as RateLimit,
  };
}

function hevy(response: () => Response = () => Response.json(hevyAnswer)) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = (async (url: string | URL, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    return response();
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

function logger() {
  const lines: string[] = [];
  return { lines, log: { error: (text: string) => lines.push(text) } };
}

const request = (path: string, init: RequestInit & { ip?: string } = {}) =>
  new Request(`https://import.example${path}`, {
    ...init,
    headers: { "cf-connecting-ip": init.ip ?? "203.0.113.7" },
  });

const env = (overrides: Partial<ImportEnv> = {}): ImportEnv => ({
  HEVY_WEB_KEY: KEY,
  IMPORT_LIMIT: limit(10).binding,
  ...overrides,
});

describe("the Hevy import Worker", () => {
  it("answers anyone with Leve's copy of the routine, without the sharer's details", async () => {
    const upstream = hevy();
    const response = await handleImport(request(`/routine/${SHORT_ID}`), env(), {
      hevyFetch: upstream.fetch,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    // No CORS: a web page can't read the answer, so it can't use the Worker as a Hevy proxy.
    expect(
      [...response.headers.keys()].filter((name) => name.startsWith("access-control-")),
    ).toEqual([]);
    const text = await response.text();
    expect(JSON.parse(text)).toMatchObject({
      routine: {
        version: 1,
        shortId: SHORT_ID,
        title: "Legs",
        exercises: [{ name: "Squat (Barbell)", exerciseType: "weight_reps", restSeconds: 150 }],
      },
    });
    for (const leaked of ["someone", "profile", "Brace hard", "00000000-0000"]) {
      expect(text).not.toContain(leaked);
    }
    expect(upstream.calls).toHaveLength(1);
    expect(upstream.calls[0]?.url).toBe(
      `https://api.hevyapp.com/routine_with_short_id/${SHORT_ID}`,
    );
    expect(new Headers(upstream.calls[0]?.init.headers).get("x-api-key")).toBe(KEY);
  });

  it("lets each address import ten routines a minute, then asks it to wait", async () => {
    const limiter = limit(10);
    const upstream = hevy();
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      const response = await handleImport(
        request(`/routine/${SHORT_ID}`),
        env({ IMPORT_LIMIT: limiter.binding }),
        { hevyFetch: upstream.fetch },
      );
      statuses.push(response.status);
      if (response.status === 429) {
        expect(response.headers.get("retry-after")).toBe("60");
        expect(await response.json()).toMatchObject({ error: { code: "too_many_requests" } });
      }
    }
    expect(statuses).toEqual([...Array(10).fill(200), 429]);
    expect(upstream.calls).toHaveLength(10);
    // Another address isn't held back by the first.
    const other = await handleImport(
      request(`/routine/${SHORT_ID}`, { ip: "198.51.100.2" }),
      env({ IMPORT_LIMIT: limiter.binding }),
      { hevyFetch: upstream.fetch },
    );
    expect(other.status).toBe(200);
    expect(limiter.keys.at(-1)).toBe("198.51.100.2");
  });

  it("counts an IPv6 host's whole /64 network as one address", async () => {
    const limiter = limit(10);
    const upstream = hevy();
    const statuses: number[] = [];
    for (let i = 1; i <= 11; i++) {
      const response = await handleImport(
        request(`/routine/${SHORT_ID}`, { ip: `2001:db8:a:b::${i.toString(16)}` }),
        env({ IMPORT_LIMIT: limiter.binding }),
        { hevyFetch: upstream.fetch },
      );
      statuses.push(response.status);
    }
    expect(statuses).toEqual([...Array(10).fill(200), 429]);
    expect(new Set(limiter.keys)).toEqual(new Set(["2001:db8:a:b::/64"]));
    // Spellings of one network agree; another network and IPv4 stand apart.
    expect(limitKey("2001:0db8:000a:000b:0000:0000:0000:0001")).toBe("2001:db8:a:b::/64");
    expect(limitKey("2001:DB8:A:B:1:2:3:4")).toBe("2001:db8:a:b::/64");
    expect(limitKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(limitKey("::1")).toBe("0:0:0:0::/64");
    expect(limitKey("2001:db8:a:c::1")).toBe("2001:db8:a:c::/64");
    expect(limitKey("203.0.113.7")).toBe("203.0.113.7");
    expect(limitKey(null)).toBe("unknown");
  });

  it("counts bad ids against the limit and never sends them to Hevy", async () => {
    const limiter = limit(10);
    const upstream = hevy();
    for (const path of ["/routine/x", "/routine/..%2Fadmin", "/routine/%E0%A4%A", "/routine/"]) {
      const response = await handleImport(request(path), env({ IMPORT_LIMIT: limiter.binding }), {
        hevyFetch: upstream.fetch,
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { code: "invalid_request" } });
    }
    expect(limiter.keys).toHaveLength(4);
    expect(upstream.calls).toHaveLength(0);
  });

  it("answers only GET on its one path", async () => {
    const upstream = hevy();
    const post = await handleImport(request(`/routine/${SHORT_ID}`, { method: "POST" }), env(), {
      hevyFetch: upstream.fetch,
    });
    expect(post.status).toBe(405);
    expect(post.headers.get("allow")).toBe("GET");
    const elsewhere = await handleImport(request("/admin"), env(), { hevyFetch: upstream.fetch });
    expect(elsewhere.status).toBe(404);
    expect(upstream.calls).toHaveLength(0);
  });

  it("is off without a key or a rate limit, and logs why without the key", async () => {
    const upstream = hevy();
    const noKey = logger();
    const off = await handleImport(request(`/routine/${SHORT_ID}`), env({ HEVY_WEB_KEY: "" }), {
      hevyFetch: upstream.fetch,
      log: noKey.log,
    });
    expect(off.status).toBe(503);
    expect(noKey.lines.join("\n")).toContain("set HEVY_WEB_KEY");
    const noLimit = logger();
    const unlimited = await handleImport(
      request(`/routine/${SHORT_ID}`),
      env({ IMPORT_LIMIT: undefined }),
      { hevyFetch: upstream.fetch, log: noLimit.log },
    );
    expect(unlimited.status).toBe(503);
    expect(noLimit.lines.join("\n")).toContain("IMPORT_LIMIT");
    expect(upstream.calls).toHaveLength(0);

    const refused = logger();
    const rejected = await handleImport(request(`/routine/${SHORT_ID}`), env(), {
      hevyFetch: hevy(() => new Response("nope", { status: 401 })).fetch,
      log: refused.log,
    });
    expect(rejected.status).toBe(503);
    expect(refused.lines.join("\n")).toContain("Hevy refused the key");
    expect(refused.lines.join("\n")).not.toContain(KEY);
  });

  it("trims a key pasted with a newline", async () => {
    const upstream = hevy();
    const response = await handleImport(
      request(`/routine/${SHORT_ID}`),
      env({ HEVY_WEB_KEY: `${KEY}\n` }),
      { hevyFetch: upstream.fetch },
    );
    expect(response.status).toBe(200);
    expect(new Headers(upstream.calls[0]?.init.headers).get("x-api-key")).toBe(KEY);
  });

  it("tells a link Hevy doesn't know apart from Hevy not working", async () => {
    const missing = await handleImport(request(`/routine/${SHORT_ID}`), env(), {
      hevyFetch: hevy(() => new Response("{}", { status: 404 })).fetch,
    });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ error: { code: "not_found" } });
    const down = await handleImport(request(`/routine/${SHORT_ID}`), env(), {
      hevyFetch: hevy(() => new Response("oops", { status: 502 })).fetch,
      log: logger().log,
    });
    expect(down.status).toBe(503);
    expect(await down.json()).toMatchObject({ error: { code: "unavailable" } });
  });
});
