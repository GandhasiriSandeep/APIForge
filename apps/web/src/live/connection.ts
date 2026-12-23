import type { LiveMessage } from "../lib/api";

const UNAUTHENTICATED = 4401;
const MAX_WAIT_MS = 30_000;
/** A connection that ends sooner counts as failed, for example while the server cannot reach Redis. */
const STABLE_MS = 10_000;

type Handlers = {
  /** Signed in, for the first time or again. Requests have to be opened after each. */
  onReady: () => void;
  onMessage: (message: LiveMessage) => void;
  onLost: () => void;
};

/** A connection for live editing that comes back by itself. Without one, everything else still works. */
export function connectLive(token: string, { onReady, onMessage, onLost }: Handlers) {
  let socket: WebSocket;
  let failures = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let isClosed = false;
  let isReady = false;
  let readyAt = 0;

  function connect() {
    socket = new WebSocket(`${window.location.protocol === "https:" ? "wss:" : "ws:"}//${window.location.host}/api/v1/live`);
    // Not in the address, which ends up in logs.
    socket.addEventListener("open", () => socket.send(JSON.stringify({ type: "hello", token })));
    socket.addEventListener("message", (e) => {
      if (isClosed) return;
      const message = JSON.parse(e.data as string) as LiveMessage | { type: "ready" };
      if (message.type !== "ready") return onMessage(message);
      isReady = true;
      readyAt = Date.now();
      onReady();
    });
    socket.addEventListener("close", (e) => {
      if (isClosed) return;
      if (isReady) onLost();
      if (isReady && Date.now() - readyAt > STABLE_MS) failures = 0;
      isReady = false;
      // The next request to the server says that the session ended.
      if (e.code === UNAUTHENTICATED) return;
      const wait = Math.min(MAX_WAIT_MS, 1000 * 2 ** failures++);
      // Spread out, so that not everyone returns at once after a restart.
      retry = setTimeout(connect, wait * (0.5 + Math.random() / 2));
    });
  }
  connect();

  return {
    isReady: () => isReady,
    send: (message: object) => socket.send(JSON.stringify(message)),
    close() {
      isClosed = true;
      clearTimeout(retry);
      socket.close();
    },
  };
}
