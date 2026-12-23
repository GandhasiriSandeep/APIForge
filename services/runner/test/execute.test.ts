import { createServer, type IncomingMessage, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { afterEach, expect, test } from "vitest";
import { createAddressGuard } from "../src/address-guard.js";
import { createExecutor, type ExecuteRequest } from "../src/execute.js";

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) {
    s.closeAllConnections();
    s.close();
  }
});
async function serve(handler: RequestListener) {
  const server = createServer(handler).listen(0, "127.0.0.1");
  servers.push(server);
  await new Promise((r) => server.once("listening", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
async function read(req: IncomingMessage) {
  let text = "";
  for await (const chunk of req) text += chunk;
  return text;
}

const local = createAddressGuard(["127.0.0.0/8", "::1/128"]);
const execute = createExecutor({ guard: local, timeoutMs: 2000, maxResponseBytes: 1000 });
const get = (url: string, extra: Partial<ExecuteRequest> = {}): ExecuteRequest => ({ method: "GET", url, headers: [], ...extra });

test("sends the method, headers and body, and returns the response", async () => {
  const url = await serve(async (req, res) => {
    const seen = { method: req.method, url: req.url, headers: req.headersDistinct, body: await read(req) };
    res.writeHead(201, "Made", { "content-type": "application/json", "set-cookie": ["a=1", "b=2"] });
    res.end(JSON.stringify(seen));
  });
  const result = await execute(
    get(`${url}/orders?q=1`, {
      method: "POST",
      headers: [{ key: "X-Tag", value: "one" }, { key: "x-tag", value: "two" }, { key: "Content-Length", value: "999" }],
      body: "héllo",
    }),
  );
  if (result.outcome !== "response") throw new Error(result.message);
  expect(result).toMatchObject({ status: 201, statusText: "Made", url: `${url}/orders?q=1`, redirects: 0, truncated: false });
  expect(result.headers.filter((h) => h.key.toLowerCase() === "set-cookie").map((h) => h.value)).toEqual(["a=1", "b=2"]);
  expect(result.body.encoding).toBe("utf8");
  expect(JSON.parse(result.body.data)).toMatchObject({
    method: "POST",
    url: "/orders?q=1",
    body: "héllo",
    headers: { "x-tag": ["one", "two"], "content-length": ["6"] },
  });
  expect(result.timeMs).toBeGreaterThanOrEqual(0);
});

test("a URL without a scheme uses http", async () => {
  const url = await serve((_req, res) => res.end("ok"));
  expect(await execute(get(url.replace("http://", "")))).toMatchObject({ outcome: "response", url: `${url}/` });
});

test("GET may carry a body", async () => {
  const url = await serve(async (req, res) => res.end(await read(req)));
  expect(await execute(get(url, { body: "query" }))).toMatchObject({ body: { data: "query" } });
});

test("decompresses gzip and brotli, and reports the size on the wire", async () => {
  const text = "a".repeat(500);
  const zipped = gzipSync(text);
  const url = await serve((req, res) => {
    const br = req.url === "/br";
    res.writeHead(200, { "content-encoding": br ? "br" : "gzip" }).end(br ? brotliCompressSync(text) : zipped);
  });
  expect(await execute(get(url))).toMatchObject({ body: { data: text }, sizeBytes: zipped.length });
  expect(await execute(get(`${url}/br`))).toMatchObject({ body: { data: text } });
});

test("cuts off a long body, including one that is small until decompressed", async () => {
  const url = await serve((req, res) => {
    const big = "é".repeat(5000);
    if (req.url === "/zip") res.writeHead(200, { "content-encoding": "gzip" }).end(gzipSync(big));
    else res.end(`x${big}`);
  });
  for (const path of ["/", "/zip"]) {
    const result = await execute(get(url + path));
    if (result.outcome !== "response") throw new Error(result.message);
    expect(result.truncated).toBe(true);
    expect(result.body.encoding).toBe("utf8");
    expect(Buffer.byteLength(result.body.data)).toBeGreaterThan(990);
    expect(Buffer.byteLength(result.body.data)).toBeLessThanOrEqual(1000);
  }
});

test("a body that is not text comes back as base64, and a declared charset is honoured", async () => {
  const bytes = Buffer.from([0xff, 0xfe, 0x00, 0x80]);
  const url = await serve((req, res) => {
    if (req.url === "/latin") res.writeHead(200, { "content-type": "text/plain; charset=iso-8859-1" }).end(Buffer.from([0xe9]));
    else res.end(bytes);
  });
  expect(await execute(get(url))).toMatchObject({ body: { encoding: "base64", data: bytes.toString("base64") } });
  expect(await execute(get(`${url}/latin`))).toMatchObject({ body: { encoding: "utf8", data: "é" } });
});

test("HEAD and 204 have an empty body", async () => {
  const url = await serve((req, res) => res.writeHead(req.method === "HEAD" ? 200 : 204, { "content-encoding": "gzip" }).end());
  expect(await execute(get(url, { method: "HEAD" }))).toMatchObject({ status: 200, body: { data: "" } });
  expect(await execute(get(url))).toMatchObject({ status: 204, body: { data: "" } });
});

test("reports a body that does not match its encoding", async () => {
  const url = await serve((req, res) => res.writeHead(200, { "content-encoding": req.url!.slice(1) }).end("not compressed"));
  for (const encoding of ["gzip", "deflate", "br"]) {
    expect(await execute(get(`${url}/${encoding}`)), encoding).toMatchObject({ outcome: "error", code: "bad_encoding" });
  }
});

test("a 302 after POST becomes a GET, a 307 repeats the POST", async () => {
  const url = await serve(async (req, res) => {
    if (req.url === "/302" || req.url === "/307") {
      req.resume();
      res.writeHead(Number(req.url.slice(1)), { location: "/end" }).end();
    } else res.end(`${req.method}:${await read(req)}:${req.headers["content-type"] ?? ""}`);
  });
  const post = (path: string) =>
    execute(get(url + path, { method: "POST", body: "hi", headers: [{ key: "Content-Type", value: "text/plain" }] }));
  expect(await post("/302")).toMatchObject({ redirects: 1, url: `${url}/end`, body: { data: "GET::" } });
  expect(await post("/307")).toMatchObject({ redirects: 1, body: { data: "POST:hi:text/plain" } });
});

test("credentials are not forwarded when a redirect leaves the origin", async () => {
  const other = await serve((req, res) => res.end(JSON.stringify(req.headers)));
  const url = await serve((req, res) => res.writeHead(302, { location: req.url === "/away" ? other : "/x" }).end());
  const headers = [
    { key: "Authorization", value: "Bearer s" },
    { key: "Cookie", value: "c=1" },
    { key: "X-Trace", value: "t" },
  ];
  const result = await execute(get(`${url}/away`, { headers }));
  if (result.outcome !== "response") throw new Error(result.message);
  const seen = JSON.parse(result.body.data);
  expect(seen).toMatchObject({ "x-trace": "t", host: new URL(other).host });
  expect(seen).not.toHaveProperty("authorization");
  expect(seen).not.toHaveProperty("cookie");
});

test("stops after too many redirects", async () => {
  const url = await serve((_req, res) => res.writeHead(302, { location: "/" }).end());
  expect(await execute(get(url))).toMatchObject({ outcome: "error", code: "too_many_redirects" });
});

test("blocked addresses are refused as an IP, as a name and as a redirect target", async () => {
  let hits = 0;
  const secret = await serve((_req, res) => {
    hits++;
    res.end("secret");
  });
  const port = new URL(secret).port;
  const strict = createExecutor({ guard: createAddressGuard([]), timeoutMs: 2000, maxResponseBytes: 1000 });
  for (const host of ["127.0.0.1", "localhost", "2130706433", "[::ffff:127.0.0.1]"]) {
    expect(await strict(get(`http://${host}:${port}/`)), host).toMatchObject({ outcome: "error", code: "blocked_address" });
  }

  // Only 127.0.0.1 is open, so the redirect to 127.0.0.2 must be stopped.
  const one = createExecutor({ guard: createAddressGuard(["127.0.0.1/32"]), timeoutMs: 2000, maxResponseBytes: 1000 });
  const redirecting = await serve((_req, res) => res.writeHead(302, { location: `http://127.0.0.2:${port}/` }).end());
  expect(await one(get(redirecting))).toMatchObject({ outcome: "error", code: "blocked_address" });
  expect(hits).toBe(0);
});

test("explains common failures", async () => {
  const url = await serve((_req, res) => res.end("plain http"));
  expect(await execute(get(url.replace("http:", "https:")))).toMatchObject({ outcome: "error", code: "tls_error" });
  expect(await execute(get("http://127.0.0.1:1/"))).toMatchObject({ outcome: "error", code: "connection_refused" });
  expect(await execute(get("http://no-such-host.invalid/"))).toMatchObject({ outcome: "error", code: "host_not_found" });
  expect(await execute(get("ftp://127.0.0.1/"))).toMatchObject({ outcome: "error", code: "invalid_request" });
  expect(await execute(get("http://"))).toMatchObject({ outcome: "error", code: "invalid_request" });
  expect(await execute(get(url, { headers: [{ key: "bad name", value: "x" }] }))).toMatchObject({ outcome: "error", code: "invalid_request" });
});

test("times out on a server that stalls before or during the body", async () => {
  const quick = createExecutor({ guard: local, timeoutMs: 150, maxResponseBytes: 1000 });
  const url = await serve((req, res) => {
    if (req.url === "/partial") res.write("some");
  });
  expect(await quick(get(url))).toMatchObject({ outcome: "error", code: "timeout" });
  expect(await quick(get(`${url}/partial`))).toMatchObject({ outcome: "error", code: "timeout" });
});

test("cancelling closes the connection to the target", async () => {
  const closed = Promise.withResolvers<void>();
  const arrived = Promise.withResolvers<void>();
  const url = await serve((req) => {
    arrived.resolve();
    req.on("close", () => closed.resolve());
  });
  const cancel = new AbortController();
  const running = execute(get(url), cancel.signal);
  await arrived.promise;
  cancel.abort();
  expect(await running).toMatchObject({ outcome: "error", code: "cancelled" });
  await closed.promise;
});

test("a base64 body is sent as the bytes it stands for, also after a redirect", async () => {
  const bytes = Buffer.from([0, 255, 10, 128]);
  let received: Buffer | undefined;
  const url = await serve(async (req, res) => {
    if (req.url === "/old") return void res.writeHead(307, { location: "/new" }).end();
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    received = Buffer.concat(chunks);
    res.end();
  });
  await execute(get(`${url}/old`, { method: "PUT", body: bytes.toString("base64"), bodyEncoding: "base64" }));
  expect(received).toEqual(bytes);
});
