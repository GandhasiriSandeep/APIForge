export type Person = { userId: number; name: string };

/** What servers tell each other. `from` is the connection that an edit came in on. */
export type LiveMessage =
  | { type: "edit"; requestId: number; fields: Record<string, unknown>; by: Person; from: string }
  | { type: "saved"; requestId: number; version: number; by: Person }
  | { type: "people"; requestId: number }
  | { type: "changed"; collectionId: number };
export type LiveEdit = Extract<LiveMessage, { type: "edit" }>;

/**
 * What all servers share: messages, who has a request open, and its unsaved
 * draft. A draft holds the fields that were edited, each as JSON text.
 */
export interface LiveStore {
  /** Every server gets all messages about a request in the same order, its own included. */
  onMessage(handler: (message: LiveMessage) => void): void;
  publish(message: LiveMessage): Promise<void>;
  /** Puts the fields in the draft and publishes the message, as one step. */
  edit(message: LiveEdit): Promise<void>;
  draft(requestId: number): Promise<Record<string, string>>;
  /** Takes a field out of the draft, unless someone changed it again. */
  forget(requestId: number, field: string, value: string): Promise<void>;
  /** Has to be repeated while the person stays. */
  arrive(requestId: number, connectionId: string, person: Person): Promise<void>;
  /** The draft goes with the last person. */
  leave(requestId: number, connectionId: string): Promise<void>;
  /** One entry for each connection. */
  people(requestId: number): Promise<Person[]>;
  close(): Promise<void>;
}

/** For a single server. */
export function createMemoryStore(): LiveStore {
  const handlers: ((message: LiveMessage) => void)[] = [];
  const rooms = new Map<number, { draft: Map<string, string>; people: Map<string, Person> }>();
  const room = (id: number) => {
    const found = rooms.get(id) ?? { draft: new Map<string, string>(), people: new Map<string, Person>() };
    rooms.set(id, found);
    return found;
  };
  const publish = async (message: LiveMessage) => handlers.forEach((handle) => handle(message));

  return {
    onMessage: (handler) => void handlers.push(handler),
    publish,
    async edit(message) {
      for (const [field, value] of Object.entries(message.fields)) room(message.requestId).draft.set(field, JSON.stringify(value));
      await publish(message);
    },
    draft: async (id) => Object.fromEntries(rooms.get(id)?.draft ?? []),
    async forget(id, field, value) {
      if (rooms.get(id)?.draft.get(field) === value) rooms.get(id)!.draft.delete(field);
    },
    arrive: async (id, connectionId, person) => void room(id).people.set(connectionId, person),
    async leave(id, connectionId) {
      rooms.get(id)?.people.delete(connectionId);
      if (rooms.get(id)?.people.size === 0) rooms.delete(id);
    },
    people: async (id) => [...(rooms.get(id)?.people.values() ?? [])],
    close: async () => {},
  };
}
