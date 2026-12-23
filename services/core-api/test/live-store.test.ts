import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, test } from "vitest";
import { createRedisStore } from "../src/live/redis-store.js";
import { createMemoryStore, type LiveEdit, type LiveMessage, type LiveStore } from "../src/live/store.js";

const REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://127.0.0.1:6379";
const closers: (() => Promise<void>)[] = [];
afterAll(() => Promise.all(closers.map((close) => close())));

const asha = { userId: 1, name: "Asha" };
const ben = { userId: 2, name: "Ben" };

/** Two servers that share a store. In memory there is only one. */
const stores = {
  memory: async (): Promise<[LiveStore, LiveStore]> => {
    const store = createMemoryStore();
    return [store, store];
  },
  redis: async (): Promise<[LiveStore, LiveStore]> => {
    const prefix = `test:${randomUUID()}`;
    const make = async () => {
      const store = createRedisStore(REDIS_URL, { onError: (err) => console.error(err), prefix, staleAfterMs: 300 });
      closers.push(store.close);
      await store.ready;
      return store;
    };
    return [await make(), await make()];
  },
};

describe.each(Object.entries(stores))("%s store", (name, create) => {
  test("an edit is remembered and reaches every server in the same order", async () => {
    const [one, two] = await create();
    const seen: LiveMessage[][] = [[], []];
    one.onMessage((m) => seen[0]!.push(m));
    two.onMessage((m) => seen[1]!.push(m));
    const edit = (value: string) => ({ type: "edit" as const, requestId: 7, fields: { method: value }, by: asha, from: "c1" });
    await Promise.all([one.edit(edit("PUT")), two.edit(edit("POST")), one.edit(edit("PATCH"))]);
    await expect.poll(() => seen.map((s) => s.length)).toEqual([3, 3]);
    expect(seen[0]).toEqual(seen[1]);
    const last = seen[0]!.at(-1) as LiveEdit;
    expect(await two.draft(7)).toEqual({ method: JSON.stringify(last.fields.method) });
    expect(await two.draft(8)).toEqual({});
  });

  test("a field is only forgotten while it still has the given value", async () => {
    const [one, two] = await create();
    await one.edit({ type: "edit", requestId: 1, fields: { method: "PUT", headers: [] }, by: asha, from: "c" });
    await two.forget(1, "method", '"GET"');
    await two.forget(1, "headers", "[]");
    expect(await one.draft(1)).toEqual({ method: '"PUT"' });
  });

  test("the draft goes when the last person leaves", async () => {
    const [one, two] = await create();
    await one.arrive(1, "c1", asha);
    await two.arrive(1, "c2", ben);
    await one.edit({ type: "edit", requestId: 1, fields: { method: "PUT" }, by: asha, from: "c1" });
    expect((await two.people(1)).map((p) => p.name).sort()).toEqual(["Asha", "Ben"]);
    await one.leave(1, "c1");
    expect(await two.people(1)).toEqual([ben]);
    expect(await two.draft(1)).toEqual({ method: '"PUT"' });
    await two.leave(1, "c2");
    expect(await one.draft(1)).toEqual({});
  });

  test.runIf(name === "redis")("people whose server stopped are gone after a while", async () => {
    const [one] = await create();
    await one.arrive(1, "c1", asha);
    await expect.poll(() => one.people(1), { timeout: 2000 }).toEqual([]);
  });
});
