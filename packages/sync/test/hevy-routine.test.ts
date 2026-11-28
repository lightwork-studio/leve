import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  type AuthOutcome,
  createSyncHttpHandler,
  fetchHevyRoutine,
  HEVY_ROUTINE_PATH,
  hevyRoutineReply,
  normalizeHevyRoutine,
  SyncService,
} from "../src/server/index.ts";
import { hevyAnswer, SHORT_ID } from "./support/hevy.ts";

/* Reading a routine shared from Hevy for a phone to import. Hevy is replaced by a fake fetch. */

const KEY = "test-web-key";

/** A fetch that answers like Hevy and records what it was asked. */
function fakeHevy(answer: () => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = (async (url: string | URL, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    return answer();
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const device: AuthOutcome = {
  principal: { account: "acct_1", client: { kind: "device", id: "phone" } },
};

describe("Leve's copy of a shared Hevy routine", () => {
  it("keeps the routine and drops Hevy's account details, ids, translations and media", () => {
    const routine = normalizeHevyRoutine(SHORT_ID, hevyAnswer());
    expect(routine).toEqual({
      version: 1,
      shortId: SHORT_ID,
      title: "Upper A – Synthetic",
      exercises: [
        {
          name: "Bench Press (Barbell)",
          hevyTemplateId: "79D0BB3A",
          exerciseType: "weight_reps",
          supersetId: 0,
          restSeconds: 120,
          sets: [
            {
              type: "warmup",
              weightKg: 40,
              reps: 10,
              repRangeMin: null,
              repRangeMax: null,
              distanceMeters: null,
              durationSeconds: null,
              rpe: null,
            },
            {
              type: "normal",
              weightKg: 80,
              reps: 5,
              repRangeMin: null,
              repRangeMax: null,
              distanceMeters: null,
              durationSeconds: null,
              rpe: 8.5,
            },
            {
              type: "failure",
              weightKg: 80,
              reps: null,
              repRangeMin: 6,
              repRangeMax: 8,
              distanceMeters: null,
              durationSeconds: null,
              rpe: null,
            },
          ],
        },
        {
          name: "Pull Up (Assisted)",
          hevyTemplateId: "A1B2C3D4",
          exerciseType: "assisted_bodyweight",
          supersetId: 0,
          restSeconds: 90,
          // Assistance is kept positive, as Leve stores it.
          sets: [expect.objectContaining({ type: "normal", weightKg: 20, reps: 8 })],
        },
        {
          name: "Lateral Raise (Cable)",
          hevyTemplateId: "E5F6A7B8",
          exerciseType: "weight_reps",
          supersetId: null,
          // Capped at Leve's longest rest.
          restSeconds: 3600,
          sets: [
            expect.objectContaining({ type: "normal", weightKg: 10, reps: 12, rpe: null }),
            // An RPE Leve doesn't offer is left out rather than refused.
            expect.objectContaining({ type: "drop", weightKg: 7.5, reps: 10, rpe: null }),
          ],
        },
        {
          name: "Treadmill Run",
          hevyTemplateId: null,
          exerciseType: "distance_duration",
          supersetId: null,
          restSeconds: 0,
          sets: [
            expect.objectContaining({ distanceMeters: 5000, durationSeconds: 1800, reps: null }),
          ],
        },
      ],
    });
    const text = JSON.stringify(routine);
    for (const leaked of [
      "sharer_name",
      "pictures.example",
      "media.example",
      "Bankdrücken",
      "Pause on the chest",
      "sharer's notes",
    ]) {
      expect(text).not.toContain(leaked);
    }
  });

  it("maps each of Hevy's exercise types to Leve's", () => {
    const types = {
      weight_reps: "weight_reps",
      reps_only: "bodyweight_reps",
      bodyweight_reps: "weighted_bodyweight",
      bodyweight_assisted_reps: "assisted_bodyweight",
      duration: "duration",
      weight_duration: "weight_duration",
      distance_duration: "distance_duration",
      short_distance_weight: "weight_distance",
    };
    for (const [hevy, leve] of Object.entries(types)) {
      const answer = hevyAnswer();
      const first = answer.routine.exercises[0] as { exercise_type: string };
      first.exercise_type = hevy;
      expect(normalizeHevyRoutine(SHORT_ID, answer).exercises[0]?.exerciseType).toBe(leve);
    }
  });
});

describe("reading a shared routine from Hevy", () => {
  it("asks Hevy for the short id with the key, refusing redirects", async () => {
    const hevy = fakeHevy(() => json(hevyAnswer()));
    const result = await fetchHevyRoutine(SHORT_ID, { apiKey: KEY, fetch: hevy.fetch });
    expect(result.ok && result.routine.exercises).toHaveLength(4);
    expect(hevy.calls).toHaveLength(1);
    expect(hevy.calls[0]?.url).toBe(`https://api.hevyapp.com/routine_with_short_id/${SHORT_ID}`);
    expect(hevy.calls[0]?.init.redirect).toBe("error");
    expect(hevy.calls[0]?.init.headers).toMatchObject({ "x-api-key": KEY });
  });

  it("refuses an id that isn't a short id without asking Hevy", async () => {
    const hevy = fakeHevy(() => json(hevyAnswer()));
    for (const id of ["../user/me", "abc", "a".repeat(33), "Ab3dE5fG7h9?x=1", ""]) {
      const result = await fetchHevyRoutine(id, { apiKey: KEY, fetch: hevy.fetch });
      expect(result).toMatchObject({ ok: false, code: "invalid_request" });
    }
    expect(hevy.calls).toEqual([]);
  });

  it("tells a link Hevy doesn't know apart from Hevy not working", async () => {
    const missing = await fetchHevyRoutine(SHORT_ID, {
      apiKey: KEY,
      fetch: fakeHevy(() => json({ error: "UserNotFound" }, 404)).fetch,
    });
    expect(missing).toMatchObject({ ok: false, code: "not_found" });

    const reasons: string[] = [];
    const refused = await fetchHevyRoutine(SHORT_ID, {
      apiKey: KEY,
      fetch: fakeHevy(() => new Response("Unauthorized", { status: 401 })).fetch,
      onError: (reason) => reasons.push(reason),
    });
    expect(refused).toMatchObject({ ok: false, code: "unavailable" });
    expect(reasons.join()).toContain("HEVY_WEB_KEY may need replacing");
    expect(reasons.join()).not.toContain(KEY);

    const down = await fetchHevyRoutine(SHORT_ID, {
      apiKey: KEY,
      fetch: fakeHevy(() => new Response("oops", { status: 502 })).fetch,
    });
    expect(down).toMatchObject({ ok: false, code: "unavailable" });
  });

  it("gives up on Hevy when it doesn't answer in time", async () => {
    const reasons: string[] = [];
    const hanging = (async (_url: string | URL, init: RequestInit = {}) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      })) as typeof fetch;
    const result = await fetchHevyRoutine(SHORT_ID, {
      apiKey: KEY,
      fetch: hanging,
      timeoutMs: 20,
      onError: (reason) => reasons.push(reason),
    });
    expect(result).toMatchObject({ ok: false, code: "unavailable" });
    expect(reasons).toEqual(["Hevy didn't answer in time"]);
  });

  it("refuses an answer that is too large, garbled or not a routine", async () => {
    // A routine Leve could read, but past the size cap.
    const huge = () => json({ ...hevyAnswer(), padding: "x".repeat(600 * 1024) });
    const answers = [
      huge,
      () => new Response("<html>maintenance</html>", { status: 200 }),
      () => json({ routine: { title: "No exercises list" } }),
      () => json({ routine: { ...hevyAnswer().routine, exercises: [{ title: 5 }] } }),
    ];
    for (const answer of answers) {
      const reasons: string[] = [];
      const result = await fetchHevyRoutine(SHORT_ID, {
        apiKey: KEY,
        fetch: fakeHevy(answer).fetch,
        onError: (reason) => reasons.push(reason),
      });
      expect(result).toMatchObject({ ok: false, code: "unavailable" });
      expect(reasons).toHaveLength(1);
      expect(reasons[0]).not.toContain("Synthetic");
    }
  });

  it("names an exercise Leve can't hold without passing on Hevy's text unbounded", async () => {
    const answer = hevyAnswer();
    const first = answer.routine.exercises[0] as { exercise_type: string; title: string };
    first.exercise_type = "custom_metric";
    first.title = `Long ${"x".repeat(300)}`;
    const result = await fetchHevyRoutine(SHORT_ID, {
      apiKey: KEY,
      fetch: fakeHevy(() => json(answer)).fetch,
    });
    expect(result).toMatchObject({ ok: false, code: "unsupported" });
    const message = result.ok ? "" : result.message;
    expect(message).toContain('"Long xxx');
    expect(message.length).toBeLessThan(100);

    const odd = hevyAnswer();
    const set = odd.routine.exercises[0]?.sets[0] as unknown as { indicator: string };
    set.indicator = `superset-${"y".repeat(300)}`;
    const oddResult = await fetchHevyRoutine(SHORT_ID, {
      apiKey: KEY,
      fetch: fakeHevy(() => json(odd)).fetch,
    });
    expect(oddResult).toMatchObject({ ok: false, code: "unsupported" });
    expect(oddResult.ok ? "" : oddResult.message).not.toContain("yyy");
  });

  it("says plainly when Leve can't hold a routine", async () => {
    const answer = hevyAnswer();
    (answer.routine.exercises[0] as { exercise_type: string }).exercise_type = "custom_metric";
    const result = await fetchHevyRoutine(SHORT_ID, {
      apiKey: KEY,
      fetch: fakeHevy(() => json(answer)).fetch,
    });
    expect(result).toMatchObject({ ok: false, code: "unsupported" });

    const many = hevyAnswer();
    const [first] = many.routine.exercises;
    many.routine.exercises = Array.from({ length: 51 }, () => first as never);
    expect(
      await fetchHevyRoutine(SHORT_ID, { apiKey: KEY, fetch: fakeHevy(() => json(many)).fetch }),
    ).toMatchObject({ ok: false, code: "unsupported" });
  });
});

describe("the import endpoint's answer", () => {
  const hevy = () => fakeHevy(() => json(hevyAnswer()));

  it("answers a signed-in phone with the routine", async () => {
    const fake = hevy();
    const reply = await hevyRoutineReply(
      device,
      { shortId: SHORT_ID },
      {
        apiKey: KEY,
        fetch: fake.fetch,
      },
    );
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ routine: { shortId: SHORT_ID, version: 1 } });
  });

  it("refuses anyone but the lifter's own devices, before asking Hevy", async () => {
    const fake = hevy();
    const agent: AuthOutcome = {
      principal: {
        account: "acct_1",
        client: { kind: "agent", id: "client" },
        scopes: ["leve:write"],
      },
    };
    for (const outcome of [agent, { refused: true } as const]) {
      const reply = await hevyRoutineReply(
        outcome,
        { shortId: SHORT_ID },
        {
          apiKey: KEY,
          fetch: fake.fetch,
        },
      );
      expect(reply.status).toBe(401);
    }
    const unavailable = await hevyRoutineReply(
      { unavailable: true },
      { shortId: SHORT_ID },
      {
        apiKey: KEY,
        fetch: fake.fetch,
      },
    );
    expect(unavailable.status).toBe(503);
    expect(fake.calls).toEqual([]);
  });

  it("is off without a key, and refuses a body without a short id", async () => {
    const fake = hevy();
    const off = await hevyRoutineReply(
      device,
      { shortId: SHORT_ID },
      {
        apiKey: undefined,
        fetch: fake.fetch,
      },
    );
    expect(off).toMatchObject({ status: 503, body: { error: { code: "unavailable" } } });
    for (const body of [null, {}, { shortId: 7 }, { shortId: "no/slashes" }]) {
      const reply = await hevyRoutineReply(device, body, { apiKey: KEY, fetch: fake.fetch });
      expect(reply.status).toBe(400);
    }
    expect(fake.calls).toEqual([]);
  });
});

describe("the import endpoint on a self-hosted server", () => {
  const servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(
      servers
        .splice(0)
        .map((server) => new Promise<void>((resolve) => server.close(() => resolve()))),
    );
  });

  async function start(hevyWebKey: string | undefined, outcome: AuthOutcome = device) {
    const fake = fakeHevy(() => json(hevyAnswer()));
    const http = createServer(
      createSyncHttpHandler({
        // The import never reaches an account.
        service: new SyncService({
          storage: {
            account: () => {
              throw new Error("no account is opened");
            },
          },
        }),
        authenticate: () => outcome,
        hevyWebKey,
        hevyFetch: fake.fetch,
      }),
    );
    servers.push(http);
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const { port } = http.address() as AddressInfo;
    const post = (body: string, type = "application/json") =>
      fetch(`http://127.0.0.1:${port}${HEVY_ROUTINE_PATH}`, {
        method: "POST",
        headers: { "content-type": type, authorization: "Bearer x" },
        body,
      });
    return { post, fake };
  }

  it("reads the routine for a signed-in phone", async () => {
    const { post } = await start(KEY);
    const response = await post(JSON.stringify({ shortId: SHORT_ID }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ routine: { title: "Upper A – Synthetic" } });
  });

  it("is off without a key, refuses agents and wants JSON", async () => {
    const off = await start(undefined);
    expect((await off.post(JSON.stringify({ shortId: SHORT_ID }))).status).toBe(503);

    const agent = await start(KEY, {
      principal: { account: "acct_1", client: { kind: "agent", id: "c" }, scopes: ["leve:read"] },
    });
    expect((await agent.post(JSON.stringify({ shortId: SHORT_ID }))).status).toBe(401);
    expect(agent.fake.calls).toEqual([]);

    const form = await start(KEY);
    expect((await form.post(`shortId=${SHORT_ID}`, "text/plain")).status).toBe(400);
    expect(form.fake.calls).toEqual([]);
  });

  it("refuses a request body over 4 KB, as the Worker does", async () => {
    const { post, fake } = await start(KEY);
    const padded = JSON.stringify({ shortId: SHORT_ID, padding: "x".repeat(5000) });
    const response = await post(padded);
    expect(response.status).toBe(400);
    expect(fake.calls).toEqual([]);
  });
});
