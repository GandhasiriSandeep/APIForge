import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { isDeepStrictEqual } from "node:util";
import type { Logger } from "pino";
import { WebSocketServer, type WebSocket } from "ws";
import { z } from "zod";
import { requestContent, type RequestContent } from "../collections/content.js";
import { withoutCredentials } from "../history/credentials.js";
import type { User } from "../users/users.js";
import type { LiveMessage, LiveStore, Person } from "./store.js";

const { method, url, params, headers, auth, body, grpc } = requestContent.shape;
/**
 * The parts of a request that are edited together. The last write to a part
 * wins, so two people only collide when they are in the same one.
 */
const fieldsSchema = z.strictObject({
  method,
  // The parameters are part of the URL.
  url: z.strictObject({ url, params }),
  headers,
  auth,
  body,
  grpc: grpc.unwrap(),
}).partial();
type Fields = z.infer<typeof fieldsSchema>;

const requestId = z.number().int();
const fromClient = z.discriminatedUnion("type", [
  z.object({ type: z.literal("hello"), token: z.string() }),
  z.object({ type: z.literal("open"), requestId }),
  z.object({ type: z.literal("close"), requestId }),
  z.object({ type: z.literal("edit"), requestId, fields: fieldsSchema }),
]);

const PATH = "/api/v1/live";
const MAX_MESSAGE_BYTES = 2_000_000;
const UNAUTHENTICATED = 4401;
const NONSENSE = 1008;
const RESTARTING = 1012;

export type LiveAccess = { canEdit: boolean; version: number };
type Deps = {
  store: LiveStore;
  logger: Logger;
  /** Fails when the token is no longer valid. */
  signIn: (token: string) => Promise<User>;
  /** Fails when this person may not see the request. */
  access: (user: User, requestId: number) => Promise<LiveAccess>;
  heartbeatMs?: number;
};

type Room = {
  canEdit: boolean;
  /** Messages that arrived before the state of the request was sent. They come after it. */
  waiting: LiveMessage[] | null;
  shownPeople: string;
};
type Connection = { id: string; socket: WebSocket; isAlive: boolean; rooms: Map<number, Room>; session?: { token: string; user: User; person: Person } };

/** Lets people who have the same saved request open edit it together, over WebSocket. */
export function createLive({ store, logger, signIn, access, heartbeatMs = 20_000 }: Deps) {
  const server = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  const connections = new Set<Connection>();
  const send = ({ socket }: Connection, message: object) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message));
  };

  store.onMessage((message) => {
    if (message.type === "changed") {
      // It says only that something changed: people without access see a number that means nothing to them.
      for (const c of connections) if (c.session) send(c, message);
      return;
    }
    const inRoom = [...connections].filter((c) => c.rooms.has(message.requestId));
    if (message.type === "people") {
      if (inRoom.length) void showPeople(message.requestId).catch((err: unknown) => logger.warn({ err }, "Could not list who is here"));
      return;
    }
    for (const c of inRoom) {
      const room = c.rooms.get(message.requestId)!;
      if (room.waiting) room.waiting.push(message);
      else forward(c, message);
    }
  });

  function forward(c: Connection, message: LiveMessage) {
    if (message.type !== "edit") return send(c, message);
    const { from, ...rest } = message;
    send(c, { ...rest, mine: from === c.id });
  }

  /** Someone with several windows is listed once. */
  async function peopleIn(id: number) {
    const people = new Map((await store.people(id)).map((p) => [p.userId, p]));
    return [...people.values()].sort((a, b) => a.name.localeCompare(b.name) || a.userId - b.userId);
  }

  async function showPeople(id: number) {
    const people = await peopleIn(id);
    for (const c of connections) {
      const room = c.rooms.get(id);
      if (!room || room.waiting || room.shownPeople === JSON.stringify(people)) continue;
      room.shownPeople = JSON.stringify(people);
      send(c, { type: "people", requestId: id, people });
    }
  }

  async function open(c: Connection, { user, person }: NonNullable<Connection["session"]>, id: number) {
    let allowed: LiveAccess;
    try {
      allowed = await access(user, id);
    } catch {
      return send(c, { type: "denied", requestId: id });
    }
    const room: Room = { canEdit: allowed.canEdit, waiting: [], shownPeople: "" };
    c.rooms.set(id, room);
    await store.arrive(id, c.id, person);
    const [draft, people] = await Promise.all([store.draft(id), peopleIn(id)]);
    const fields = Object.fromEntries(Object.entries(draft).map(([field, value]) => [field, JSON.parse(value)]));
    send(c, { type: "opened", requestId: id, version: allowed.version, fields, people });
    room.shownPeople = JSON.stringify(people);
    room.waiting?.forEach((message) => forward(c, message));
    room.waiting = null;
    await store.publish({ type: "people", requestId: id });
  }

  async function leave(c: Connection, id: number) {
    if (!c.rooms.delete(id)) return;
    await store.leave(id, c.id);
    await store.publish({ type: "people", requestId: id });
  }

  async function deny(c: Connection, id: number) {
    send(c, { type: "denied", requestId: id });
    await leave(c, id);
  }

  async function handle(c: Connection, data: string) {
    if (c.socket.readyState !== c.socket.OPEN) return;
    let message: z.infer<typeof fromClient>;
    try {
      message = fromClient.parse(JSON.parse(data));
    } catch {
      return c.socket.close(NONSENSE, "Unknown message");
    }

    if (message.type === "hello") {
      try {
        const user = await signIn(message.token);
        c.session = { token: message.token, user, person: { userId: user.id, name: user.displayName ?? user.email } };
      } catch {
        return c.socket.close(UNAUTHENTICATED, "Sign in again");
      }
      return send(c, { type: "ready" });
    }
    if (!c.session) return c.socket.close(UNAUTHENTICATED, "Sign in first");
    if (message.type === "open") return open(c, c.session, message.requestId);
    if (message.type === "close") return leave(c, message.requestId);

    const room = c.rooms.get(message.requestId);
    if (!room) return;
    if (!room.canEdit) return deny(c, message.requestId);
    const fields = shareable(message.fields);
    await store.edit({ type: "edit", requestId: message.requestId, fields, by: c.session.person, from: c.id });
  }

  server.on("connection", (socket: WebSocket) => {
    const c: Connection = { id: randomUUID(), socket, isAlive: true, rooms: new Map() };
    connections.add(c);
    const failed = (err: unknown) => {
      // The web app connects again, and then starts from the current state.
      logger.warn({ err }, "Live editing failed");
      socket.close(RESTARTING, "Try again");
    };
    // One after the other, so that edits keep their order.
    let queue = Promise.resolve();
    socket.on("message", (data) => {
      queue = queue.then(() => handle(c, data.toString())).catch(failed);
    });
    socket.on("pong", () => (c.isAlive = true));
    socket.on("error", (err) => logger.info({ err }, "WebSocket error"));
    socket.on("close", () => {
      connections.delete(c);
      queue = queue
        .then(async () => {
          for (const id of [...c.rooms.keys()]) await leave(c, id);
        })
        .catch((err: unknown) => logger.warn({ err }, "Could not leave a request"));
    });
  });

  /** Ends what is over: dead connections, expired sign-ins and access that was taken away. */
  async function check(c: Connection) {
    if (!c.isAlive) return c.socket.terminate();
    c.isAlive = false;
    c.socket.ping();
    if (!c.session) return c.socket.close(UNAUTHENTICATED, "Sign in first");
    const { token, person } = c.session;
    try {
      c.session.user = await signIn(token);
    } catch {
      return c.socket.close(UNAUTHENTICATED, "Sign in again");
    }
    for (const [id, room] of [...c.rooms]) {
      const allowed = await access(c.session.user, id).catch(() => null);
      if (!allowed) {
        await deny(c, id);
      } else if (c.rooms.has(id)) {
        room.canEdit = allowed.canEdit;
        await store.arrive(id, c.id, person);
      }
    }
  }
  const heartbeat = setInterval(() => {
    const roomIds = new Set([...connections].flatMap((c) => [...c.rooms.keys()]));
    const checks = [...connections].map(check);
    // Also notices people whose server stopped without a word.
    void Promise.all([...checks, ...[...roomIds].map(showPeople)]).catch((err: unknown) => logger.warn({ err }, "Could not check live connections"));
  }, heartbeatMs);
  heartbeat.unref();

  const announce = (message: LiveMessage) => store.publish(message).catch((err: unknown) => logger.warn({ err }, "Could not announce a change"));

  return {
    handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
      if (req.url?.split("?")[0] !== PATH) return void socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      server.handleUpgrade(req, socket, head, (ws) => server.emit("connection", ws, req));
    },

    /** These never fail: what they announce has already happened. */
    async changed(collectionId: number) {
      await announce({ type: "changed", collectionId });
    },
    async saved(user: User, id: number, version: number, content: RequestContent) {
      try {
        const saved: Fields = { ...content, url: { url: content.url, params: content.params } };
        for (const [field, value] of Object.entries(await store.draft(id))) {
          if (isDeepStrictEqual(JSON.parse(value), saved[field as keyof Fields])) await store.forget(id, field, value);
        }
      } catch (err) {
        logger.warn({ err }, "Could not clean up a shared draft");
      }
      await announce({ type: "saved", requestId: id, version, by: { userId: user.id, name: user.displayName ?? user.email } });
    },

    close() {
      clearInterval(heartbeat);
      for (const { socket } of connections) socket.close(RESTARTING, "The server is restarting");
    },
  };
}
export type Live = ReturnType<typeof createLive>;

/** Credentials that someone typed are only shared once they save them, after a warning. */
function shareable(fields: Fields): Fields {
  const typed = { auth: fields.auth ?? { type: "none" as const }, headers: fields.headers ?? [] };
  const clean = withoutCredentials(typed).request;
  const { auth, headers, ...rest } = fields;
  return {
    ...rest,
    ...(auth && isDeepStrictEqual(clean.auth, auth) && { auth }),
    ...(headers && isDeepStrictEqual(clean.headers, headers) && { headers }),
  };
}
