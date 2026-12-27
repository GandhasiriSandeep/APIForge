import http, { type IncomingMessage, type OutgoingHttpHeaders } from "node:http";
import https from "node:https";
import { performance } from "node:perf_hooks";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import zlib from "node:zlib";
import { BlockedAddressError, type AddressGuard } from "./address-guard.js";

export type Header = { key: string; value: string };
export type ExecuteRequest = { method: string; url: string; headers: Header[]; body?: string; bodyEncoding?: "utf8" | "base64" };

export type ExecuteResult =
  | {
      outcome: "response";
      status: number;
      statusText: string;
      headers: Header[];
      body: { encoding: "utf8" | "base64"; data: string };
      /** True when the body was longer than the limit and only its start is returned. */
      truncated: boolean;
      /** Body bytes received, before decompression. */
      sizeBytes: number;
      timeMs: number;
      /** The URL that answered, after any redirects. */
      url: string;
      redirects: number;
    }
  | { outcome: "error"; code: string; message: string; timeMs: number };

export type Executor = (request: ExecuteRequest, cancel?: AbortSignal) => Promise<ExecuteResult>;

type Options = { guard: AddressGuard; timeoutMs: number; maxResponseBytes: number };

const MAX_REDIRECTS = 10;
const DEFAULT_HEADERS: Header[] = [
  { key: "User-Agent", value: "APIForge" },
  { key: "Accept", value: "*/*" },
  { key: "Accept-Encoding", value: "gzip, deflate, br" },
];

class RequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** Sends a request on a user's behalf. A target that fails is a result, not an exception. */
export function createExecutor({ guard, timeoutMs, maxResponseBytes }: Options): Executor {
  return async (request, cancel) => {
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = cancel ? AbortSignal.any([timeout, cancel]) : timeout;

    try {
      const { response, url, redirects } = await sendFollowingRedirects(request, guard, signal);
      const body = await readBody(response, maxResponseBytes, signal);
      return {
        outcome: "response",
        status: response.statusCode!,
        statusText: response.statusMessage ?? "",
        headers: headerList(response.rawHeaders),
        body: decode(body.bytes, body.truncated, response.headers["content-type"]),
        truncated: body.truncated,
        sizeBytes: body.sizeBytes,
        timeMs: elapsed(),
        url: url.toString(),
        redirects,
      };
    } catch (err) {
      const { code, message } = cancel?.aborted
        ? new RequestError("cancelled", "The request was cancelled")
        : timeout.aborted
          ? new RequestError("timeout", `No complete response within ${timeoutMs / 1000} seconds`)
          : explain(err);
      return { outcome: "error", code, message, timeMs: elapsed() };
    }
  };
}

async function sendFollowingRedirects(request: ExecuteRequest, guard: AddressGuard, signal: AbortSignal) {
  let url = parseUrl(request.url);
  let { method, headers } = request;
  let payload = request.body === undefined ? undefined : Buffer.from(request.body, request.bodyEncoding);

  for (let redirects = 0; ; redirects++) {
    const response = await send({ method, url, headers, payload }, guard, signal);
    const status = response.statusCode!;
    const location = response.headers.location;
    if (![301, 302, 303, 307, 308].includes(status) || !location) return { response, url, redirects };

    response.destroy();
    if (redirects === MAX_REDIRECTS) throw new RequestError("too_many_redirects", `Stopped after ${MAX_REDIRECTS} redirects`);

    const next = parseUrl(URL.parse(location, url)?.toString() ?? location);
    // Browsers and curl do the same: 303, and 301/302 after a POST, continue as a GET.
    if ((status === 303 && method !== "HEAD") || (status <= 302 && method === "POST")) {
      method = "GET";
      payload = undefined;
      headers = without(headers, ["content-type"]);
    }
    if (next.origin !== url.origin) headers = without(headers, ["authorization", "cookie", "host"]);
    url = next;
  }
}

function parseUrl(input: string): URL {
  // "localhost:3000/x" is a valid URL with the scheme "localhost:", so look for "://".
  const text = /^[a-z][a-z0-9+.-]*:\/\//i.test(input.trim()) ? input : `http://${input.trim()}`;
  const url = URL.parse(text);
  if (!url) throw new RequestError("invalid_request", `"${input}" is not a valid URL`);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new RequestError("invalid_request", `Only http and https URLs are supported, not ${url.protocol}//`);
  }
  url.hash = "";
  return url;
}

function send(
  { method, url, headers, payload }: { method: string; url: URL; headers: Header[]; payload?: Buffer },
  guard: AddressGuard,
  signal: AbortSignal,
): Promise<IncomingMessage> {
  guard.checkHost(url.hostname);

  return new Promise((resolve, reject) => {
    const client = url.protocol === "https:" ? https : http;
    const outgoing = client.request(url, {
      method,
      headers: outgoingHeaders(headers, payload),
      lookup: guard.lookup,
      signal,
      agent: false,
    });
    outgoing.on("response", resolve);
    outgoing.on("error", reject);
    outgoing.end(payload);
  });
}

function outgoingHeaders(headers: Header[], payload?: Buffer): OutgoingHttpHeaders {
  const own = new Set(headers.map((h) => h.key.toLowerCase()));
  // We frame the body ourselves, so a typed length could only be wrong.
  const all = [...DEFAULT_HEADERS.filter((h) => !own.has(h.key.toLowerCase())), ...without(headers, ["content-length", "transfer-encoding"])];

  const result = new Map<string, { key: string; values: string[] }>();
  for (const { key, value } of all) {
    const entry = result.get(key.toLowerCase());
    if (entry) entry.values.push(value);
    else result.set(key.toLowerCase(), { key, values: [value] });
  }
  if (payload) result.set("content-length", { key: "Content-Length", values: [String(payload.length)] });
  return Object.fromEntries([...result.values()].map(({ key, values }) => [key, values.length === 1 ? values[0] : values]));
}

function without(headers: Header[], names: string[]) {
  return headers.filter((h) => !names.includes(h.key.toLowerCase()));
}

function headerList(raw: string[]): Header[] {
  const headers: Header[] = [];
  for (let i = 0; i < raw.length; i += 2) headers.push({ key: raw[i]!, value: raw[i + 1]! });
  return headers;
}

async function readBody(response: IncomingMessage, limit: number, signal: AbortSignal) {
  let sizeBytes = 0;
  const count = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      sizeBytes += chunk.length;
      done(null, chunk);
    },
  });

  const chunks: Buffer[] = [];
  let kept = 0;
  let truncated = false;
  const collect = async (source: AsyncIterable<Buffer>) => {
    for await (const chunk of source) {
      chunks.push(chunk.subarray(0, limit - kept));
      if (kept + chunk.length > limit) {
        truncated = true;
        return;
      }
      kept += chunk.length;
    }
  };

  const decoder = decompressor(response.headers["content-encoding"]);
  try {
    if (decoder) await pipeline(response, count, decoder, collect, { signal });
    else await pipeline(response, count, collect, { signal });
  } catch (err) {
    // Leaving the loop early closes the streams before their end, which is what we want.
    // An empty body (HEAD, 204) is not valid gzip, but there is nothing to decode either.
    if (!truncated && !(sizeBytes === 0 && isDecodingError(err))) throw err;
  }
  response.destroy();
  return { bytes: Buffer.concat(chunks), truncated, sizeBytes };
}

function decompressor(encoding: string | undefined) {
  switch (encoding?.trim().toLowerCase()) {
    case "gzip":
    case "x-gzip":
      return zlib.createGunzip();
    case "deflate":
      return zlib.createInflate();
    case "br":
      return zlib.createBrotliDecompress();
    default:
      return null;
  }
}

function decode(bytes: Buffer, truncated: boolean, contentType = ""): { encoding: "utf8" | "base64"; data: string } {
  const charset = /charset="?([^\s;"]+)/i.exec(contentType)?.[1] ?? "utf-8";
  try {
    // `stream` accepts a character that the size limit cut in half.
    const text = new TextDecoder(charset, { fatal: true }).decode(bytes, { stream: truncated });
    if (!text.includes("\0")) return { encoding: "utf8", data: text };
  } catch {
    // Not text in that charset, or an unknown charset.
  }
  return { encoding: "base64", data: bytes.toString("base64") };
}

function isDecodingError(err: unknown) {
  // Brotli reports codes such as ERR__ERROR_FORMAT_PADDING_1.
  return /^(Z_|ERR_BROTLI|ERR__ERROR)/.test((err as NodeJS.ErrnoException).code ?? "");
}

function explain(err: unknown): { code: string; message: string } {
  if (err instanceof RequestError) return err;
  if (err instanceof BlockedAddressError) {
    return { code: "blocked_address", message: `${err.message} is on a private network that APIForge may not reach` };
  }
  const { code = "", message } = err as NodeJS.ErrnoException;
  switch (code) {
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return { code: "host_not_found", message: "Could not find that host. Check the URL for typos." };
    case "ECONNREFUSED":
      return { code: "connection_refused", message: "The server refused the connection. Check the port and that it is running." };
    case "ECONNRESET":
    case "EPIPE":
      return { code: "connection_closed", message: "The server closed the connection before it finished answering" };
    case "ETIMEDOUT":
    case "EHOSTUNREACH":
    case "ENETUNREACH":
      return { code: "unreachable", message: "Could not reach that server" };
    case "ERR_INVALID_HTTP_TOKEN":
    case "ERR_INVALID_CHAR":
      return { code: "invalid_request", message };
  }
  if (/CERT|TLS|SSL|EPROTO|SELF_SIGNED|ISSUER/.test(code)) return { code: "tls_error", message: `Secure connection failed: ${message}` };
  if (isDecodingError(err)) {
    return { code: "bad_encoding", message: "The response is not valid for its Content-Encoding header" };
  }
  return { code: "request_failed", message: message || "The request failed" };
}
