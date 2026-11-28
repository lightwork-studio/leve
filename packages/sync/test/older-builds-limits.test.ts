// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { RATE_LIMITED_STATUS, validate } from "@leve/contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Transport } from "../src/index.ts";
import { workout } from "./support/content.ts";
import { expectSynced, World } from "./support/harness.ts";

/*
 * How an app build from before account limits meets them. Such a build reads error answers with
 * the error envelope as it was before quota_exceeded existed: the same client, with that envelope
 * swapped in (everything it does with an error comes after reading it).
 */

const before = vi.hoisted(() => ({
  codes: [
    "invalid_request",
    "unauthorized",
    "unsupported_release",
    "update_required",
    "cursor_reset",
    "unavailable",
  ] as const,
}));

vi.mock("@leve/contract", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@leve/contract")>();
  const { s } = actual;
  const releaseId = s.string({ minLength: 3, maxLength: 16 });
  const errorResponseSchema = s.object(
    {
      error: s.object(
        {
          code: s.enumOf(before.codes),
          message: s.string({ maxLength: 1000 }),
          update: s.enumOf(["client", "server"]),
          serverReleases: s.array(releaseId, 64),
        },
        ["update", "serverReleases"],
      ),
    },
    [],
  );
  return { ...actual, errorResponseSchema };
});

let world: World;
beforeEach(() => {
  world = new World();
});
afterEach(async () => {
  await world.dispose();
});

describe("an app build from before account limits", () => {
  it("reads a rate-limited answer as a server that is briefly down", async () => {
    const { errorResponseSchema } = await import("@leve/contract");
    const body = { error: { code: "unavailable", message: "too many requests" } };
    expect(validate(errorResponseSchema, body)).toEqual([]);
    expect(
      validate(errorResponseSchema, { error: { code: "quota_exceeded", message: "" } }),
    ).not.toEqual([]);
  });

  it("finds a quota answer unreadable: it applies nothing, keeps every change, and can't free room", async () => {
    const server = world.server();
    const pushes: unknown[] = [];
    const transport: Transport = async (path, body) => {
      const response = await server.transport("alice")(path, body);
      if (path === "/sync/push") pushes.push(response.status);
      // An older build ignores Retry-After and never sees a 429 differently.
      expect(response.status).not.toBe(RATE_LIMITED_STATUS);
      return response;
    };
    const phone = await world.phone("old", { account: "alice", server: "s", transport });
    phone.store.put("workout", "w1", workout("Push"));
    expectSynced(await phone.sync());
    await server.restart({ limits: { maxRecords: 1 } });

    phone.store.put("workout", "w2", workout("Pull"));
    phone.store.delete("workout", "w1");
    const outcome = await phone.sync();
    expect(outcome).toEqual({
      state: "error",
      error: "unreadable error from /sync/push (507)",
    });
    // Nothing was applied or dropped: both changes are still waiting, unchanged.
    expect(phone.store.get("workout", "w2")).toMatchObject({
      status: "pending",
      content: { title: "Pull" },
    });
    expect(phone.store.get("workout", "w1")).toMatchObject({ status: "pending", deleted: true });
    // It sends its deletion only behind the refused upload, so the account stays full until a
    // newer build (or a raised limit) makes room.
    expect((await server.row("alice", "workout", "w1"))?.state).toBe("live");
    expect(await phone.sync()).toMatchObject({ state: "error" });
    expect((await server.row("alice", "workout", "w1"))?.state).toBe("live");
    expect(pushes).toEqual([200, 507, 507]);

    await server.restart({ limits: { maxRecords: 10 } });
    expectSynced(await phone.sync());
    expect((await server.row("alice", "workout", "w2"))?.state).toBe("live");
    expect((await server.row("alice", "workout", "w1"))?.state).toBe("deleted");
  });
});
