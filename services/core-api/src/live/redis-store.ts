import { createClient } from "redis";
import type { LiveMessage, LiveStore, Person } from "./store.js";

type Options = {
  onError: (err: unknown) => void;
  prefix?: string;
  /** People whose server has not repeated `arrive` for this long are gone. */
  staleAfterMs?: number;
};

const FORGET = "if redis.call('HGET', KEYS[1], ARGV[1]) == ARGV[2] then return redis.call('HDEL', KEYS[1], ARGV[1]) end return 0";

/** For several servers. While Redis is away its methods fail, and it reconnects by itself. */
export function createRedisStore(url: string, { onError, prefix = "apiforge:live", staleAfterMs = 60_000 }: Options): LiveStore & { ready: Promise<unknown> } {
  const client = createClient({ url, disableOfflineQueue: true });
  // A connection that listens cannot do anything else.
  const listener = client.duplicate({ disableOfflineQueue: false });
  client.on("error", onError);
  listener.on("error", onError);

  const handlers: ((message: LiveMessage) => void)[] = [];
  const ready = Promise.all([
    client.connect(),
    listener.connect().then(() => listener.subscribe(prefix, (text) => handlers.forEach((handle) => handle(JSON.parse(text))))),
  ]);
  ready.catch(onError);

  // The braces keep both keys of a request on the same node of a cluster.
  const draftKey = (id: number) => `${prefix}:{${id}}:draft`;
  const peopleKey = (id: number) => `${prefix}:{${id}}:people`;

  async function present(id: number): Promise<Person[]> {
    const entries = Object.values(await client.hGetAll(peopleKey(id))).map((text) => JSON.parse(text) as Person & { at: number });
    return entries.filter((p) => p.at > Date.now() - staleAfterMs).map(({ userId, name }) => ({ userId, name }));
  }

  return {
    ready,
    onMessage: (handler) => void handlers.push(handler),
    async publish(message) {
      await client.publish(prefix, JSON.stringify(message));
    },
    async edit(message) {
      const values = Object.fromEntries(Object.entries(message.fields).map(([field, value]) => [field, JSON.stringify(value)]));
      await client
        .multi()
        .hSet(draftKey(message.requestId), values)
        .pExpire(draftKey(message.requestId), staleAfterMs)
        .publish(prefix, JSON.stringify(message))
        .exec();
    },
    draft: async (id) => ({ ...(await client.hGetAll(draftKey(id))) }),
    async forget(id, field, value) {
      await client.eval(FORGET, { keys: [draftKey(id)], arguments: [field, value] });
    },
    async arrive(id, connectionId, person) {
      await client
        .multi()
        .hSet(peopleKey(id), connectionId, JSON.stringify({ ...person, at: Date.now() }))
        .pExpire(peopleKey(id), staleAfterMs)
        .pExpire(draftKey(id), staleAfterMs)
        .exec();
    },
    async leave(id, connectionId) {
      await client.hDel(peopleKey(id), connectionId);
      if ((await present(id)).length === 0) await client.del([draftKey(id), peopleKey(id)]);
    },
    people: present,
    async close() {
      client.destroy();
      listener.destroy();
    },
  };
}
