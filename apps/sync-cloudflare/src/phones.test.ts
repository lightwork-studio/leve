// SPDX-FileCopyrightText: Leve contributors
// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from "vitest";
import { fakeKeyValues } from "./object-storage-fake.ts";
import { MAX_PHONES, PHONE_UNUSED_MS, PhoneList, parsePhoneKey, phoneKeysFrom } from "./phones.ts";

const DAY = 24 * 60 * 60_000;
const START = Date.parse("2027-01-03T08:00:00.000Z");

/** An account's list on storage in memory, with a clock the test moves. */
function setup() {
  const entries = new Map<string, unknown>();
  let writes = 0;
  const clock = { now: START };
  const list = new PhoneList(
    fakeKeyValues(entries, () => {
      writes += 1;
    }),
    () => clock.now,
  );
  const add = (n: number | string, session = `sess_${n}`, keyHash = `hash_${n}`) =>
    list.add({ id: `phone_${n}`, session, name: `Phone ${n}`, model: "iPhone 17", keyHash });
  const use = (id: string, keyHash: string, notBefore = 0) => list.use({ id, keyHash, notBefore });
  return { entries, clock, list, add, use, writes: () => writes };
}

describe("an account's phones", () => {
  it("takes a phone's current key only, and only under its own id", async () => {
    const { use, add } = setup();
    await add(1);
    await add(2);
    expect(await use("phone_1", "hash_1")).toEqual({ session: "sess_1" });
    for (const [id, hash] of [
      ["phone_1", "hash_2"],
      ["phone_3", "hash_1"],
      ["constructor", "hash_1"],
      ["__proto__", "undefined"],
    ] as const) {
      expect(await use(id, hash), id).toBeNull();
    }
  });

  it("replaces the key when the same session asks again, keeping one phone", async () => {
    const { list, use, add, clock } = setup();
    expect(await add(1)).toEqual({ phone: "phone_1" });
    clock.now += DAY;
    // The first answer was lost: the phone asks again and is still the same phone.
    expect(await add("other", "sess_1", "hash_new")).toEqual({ phone: "phone_1" });
    expect(await use("phone_1", "hash_1")).toBeNull();
    expect(await use("phone_1", "hash_new")).toEqual({ session: "sess_1" });
    expect(await list.list(0)).toMatchObject([
      { id: "phone_1", addedAt: "2027-01-03T08:00:00.000Z" },
    ]);
  });

  it("keeps a signed-out phone out, with its key and with the session it came from", async () => {
    const { list, use, add } = setup();
    await add(1);
    await add(2);
    await list.signOut("phone_1");
    await list.signOut("phone_1");
    await list.signOut("never-there");
    expect(await use("phone_1", "hash_1")).toBeNull();
    expect(await list.sessionEnded("sess_1")).toBe(true);
    expect(await add("again", "sess_1")).toBeNull();
    // The other phone stays, and a new sign-in brings the first back.
    expect(await use("phone_2", "hash_2")).toEqual({ session: "sess_2" });
    expect(await list.sessionEnded("sess_2")).toBe(false);
    expect(await add("back", "sess_new")).toEqual({ phone: "phone_back" });
    expect((await list.list(0)).map(({ id }) => id).sort()).toEqual(["phone_2", "phone_back"]);
  });

  it("ends a key a year after its last use, not after it was made", async () => {
    const { list, use, add, clock } = setup();
    await add(1);
    clock.now += PHONE_UNUSED_MS - DAY;
    expect(await use("phone_1", "hash_1")).not.toBeNull();
    // Nearly two years after it was made.
    clock.now += PHONE_UNUSED_MS - 1;
    expect(await use("phone_1", "hash_1")).not.toBeNull();
    // Used again just before that is written: a year from this use, not from the one written.
    clock.now += DAY - 1;
    expect(await use("phone_1", "hash_1")).not.toBeNull();
    clock.now += PHONE_UNUSED_MS - 1;
    expect(await list.list(0)).toHaveLength(1);
    clock.now += 2;
    expect(await list.list(0)).toEqual([]);
    expect(await use("phone_1", "hash_1")).toBeNull();
    // For good: going back in time (another machine's clock) doesn't bring it back.
    clock.now -= DAY;
    expect(await use("phone_1", "hash_1")).toBeNull();
    expect(await list.sessionEnded("sess_1")).toBe(true);
  });

  it("writes a phone's last use once a day at most", async () => {
    const { list, use, add, clock, writes } = setup();
    await add(1);
    const before = writes();
    for (let i = 0; i < 5; i++) await use("phone_1", "hash_1");
    expect(writes()).toBe(before);
    clock.now += DAY;
    for (let i = 0; i < 5; i++) await use("phone_1", "hash_1");
    expect(writes()).toBe(before + 1);
    expect(await list.list(0)).toMatchObject([{ lastUsedAt: "2027-01-04T08:00:00.000Z" }]);
  });

  it("makes room by signing out the phone unused longest", async () => {
    const { list, use, add, clock } = setup();
    for (let i = 0; i < MAX_PHONES; i++) {
      await add(i);
      clock.now += DAY;
    }
    // The first phone added has synced since; the second is the one unused longest.
    await use("phone_0", "hash_0");
    await add("new");
    const ids = (await list.list(0)).map(({ id }) => id);
    expect(ids).toHaveLength(MAX_PHONES);
    expect(ids).toContain("phone_0");
    expect(ids).toContain("phone_new");
    expect(ids).not.toContain("phone_1");
    expect(await list.sessionEnded("sess_1")).toBe(true);
  });

  it("refuses keys made before the operator's time, and takes newer ones", async () => {
    const { list, use, add, clock } = setup();
    await add(1);
    clock.now += DAY;
    const leak = clock.now;
    expect(await use("phone_1", "hash_1", leak)).toBeNull();
    expect(await list.list(leak)).toEqual([]);
    // The same phone gets a new key with its session.
    await add("x", "sess_1", "hash_after");
    expect(await use("phone_1", "hash_after", leak)).toEqual({ session: "sess_1" });
  });

  it("signs every phone out for the operator", async () => {
    const { list, add, use } = setup();
    await add(1);
    await add(2);
    expect(await list.signOutAll()).toBe(2);
    expect(await list.signOutAll()).toBe(0);
    expect(await list.list(0)).toEqual([]);
    expect(await use("phone_1", "hash_1")).toBeNull();
    expect(await add("again", "sess_2")).toBeNull();
  });

  it("never lists a hash or a session", async () => {
    const { list, add } = setup();
    await add(1);
    expect(await list.list(0)).toEqual([
      {
        id: "phone_1",
        name: "Phone 1",
        model: "iPhone 17",
        addedAt: "2027-01-03T08:00:00.000Z",
        lastUsedAt: "2027-01-03T08:00:00.000Z",
      },
    ]);
  });
});

it("reads only well-formed keys", () => {
  const phone = "p".repeat(22);
  const secret = "s".repeat(43);
  expect(parsePhoneKey(`leve1.user_alice.${phone}.${secret}`)).toEqual({
    account: "user_alice",
    phone,
    secret,
  });
  for (const token of [
    "",
    `leve1.user_alice.${phone}`,
    `leve2.user_alice.${phone}.${secret}`,
    `leve1..${phone}.${secret}`,
    `leve1.../user_bob.${phone}.${secret}`,
    `leve1.${"a".repeat(65)}.${phone}.${secret}`,
    `leve1.user_alice.${phone}.${secret}x`,
    `leve1.user_alice.${phone}.${secret}\n`,
    ` leve1.user_alice.${phone}.${secret}`,
  ]) {
    expect(parsePhoneKey(token), token).toBeNull();
  }
});

it("treats an operator switch it can't read as keys paused", () => {
  expect(phoneKeysFrom({})).toBe(0);
  expect(phoneKeysFrom({ PHONE_KEYS: "", PHONE_KEYS_NOT_BEFORE: " " })).toBe(0);
  expect(phoneKeysFrom({ PHONE_KEYS_NOT_BEFORE: "2027-01-31T12:00:00Z" })).toBe(
    Date.UTC(2027, 0, 31, 12),
  );
  for (const env of [
    { PHONE_KEYS: "off" },
    { PHONE_KEYS: "OFF " },
    { PHONE_KEYS_NOT_BEFORE: "yesterday" },
    { PHONE_KEYS_NOT_BEFORE: "2027-01-31" },
    { PHONE_KEYS_NOT_BEFORE: "2027-13-31T12:00:00Z" },
  ]) {
    expect(phoneKeysFrom(env), JSON.stringify(env)).toBeNull();
  }
});
