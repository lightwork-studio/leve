import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { workout } from "./support/content.ts";
import { expectSynced, World } from "./support/harness.ts";

/*
 * A managed server keeps nothing for an account until its owner consented to it, and answers
 * consent_required instead. The phone stops with that outcome (its app asks the question) and loses
 * nothing: once consent is on record, the same work syncs.
 */

let world: World;
beforeEach(() => {
  world = new World();
});
afterEach(async () => {
  await world.dispose();
});

const refusal = {
  status: 403,
  body: { error: { code: "consent_required", message: "agree to sync first" } },
};

describe("a server without the owner's consent", () => {
  it("stops sync with consent_required, keeps everything queued, and syncs once consent is given", async () => {
    const server = world.server();
    let consented = false;
    const sent: string[] = [];
    const phone = await world.phone("phone", {
      account: "alice",
      server: "s",
      transport: async (path, body) => {
        sent.push(path);
        if (!consented) return refusal;
        return server.transport("alice")(path, body);
      },
    });
    phone.store.put("workout", "w1", workout("Legs"));

    expect(await phone.sync()).toEqual({ state: "consent_required" });
    // Refused at connecting: nothing was offered for upload.
    expect(sent).toEqual(["/sync/hello"]);
    expect(phone.store.get("workout", "w1")?.status).toBe("pending");
    expect(await server.rows("alice")).toEqual([]);

    consented = true;
    expectSynced(await phone.sync());
    expect((await server.rows("alice")).map((row) => row.id)).toEqual(["w1"]);
  });

  it("stops the same way when consent goes missing partway through", async () => {
    const server = world.server();
    let refuse = false;
    const phone = await world.phone("phone", {
      account: "alice",
      server: "s",
      transport: async (path, body) => {
        if (refuse && path === "/sync/push") return refusal;
        return server.transport("alice")(path, body);
      },
    });
    expectSynced(await phone.sync());
    phone.store.put("workout", "w1", workout("Legs"));
    refuse = true;
    expect(await phone.sync()).toEqual({ state: "consent_required" });
    expect(phone.store.get("workout", "w1")?.status).not.toBe("synced");
    refuse = false;
    expectSynced(await phone.sync());
    expect(phone.store.get("workout", "w1")?.status).toBe("synced");
  });
});
