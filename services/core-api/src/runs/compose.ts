import { randomUUID } from "node:crypto";
import { z } from "zod";
import { basicCredentials } from "./resolve.js";

const pair = z.object({ key: z.string().min(1), value: z.string() });

/** `data` is base64. */
const upload = z.object({ name: z.string(), type: z.string(), data: z.string() });
type Upload = z.infer<typeof upload>;

const MAX_UPLOAD_BYTES = 10_000_000;

const activeId = z.number().int().nullable().default(null);
export const activeEnvironments = z.object({ personalId: activeId, teamId: activeId }).prefault({});
export const pairsSchema = z.array(pair);

export const methodSchema = z.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
/** Every request has a method. "GRPC" marks one that calls the gRPC method in its `grpc` part. */
export const anyMethodSchema = z.enum([...methodSchema.options, "GRPC"]);

const MAX_PROTO_LENGTH = 1_000_000;
export const protosSchema = z
  .array(z.object({ name: z.string().min(1).max(255), content: z.string() }))
  .refine((files) => files.reduce((sum, f) => sum + f.content.length, 0) <= MAX_PROTO_LENGTH, "The .proto files of a request can have up to 1 MB together");
/** Without `protos`, the server is asked to describe its own methods. */
export const grpcTarget = z.object({ service: z.string().max(255), method: z.string().max(255), protos: protosSchema });

/** For use in `refine`, on requests both as sent and as saved. */
export function fitsProtocol({ method, grpc, body }: { method: string; grpc?: unknown; body: { type: string } }) {
  if (method !== "GRPC") return grpc === undefined;
  return grpc !== undefined && (body.type === "none" || body.type === "json");
}
export const PROTOCOL_ERROR = "Only a gRPC request has a service, and its message is JSON";

export const authSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("none") }),
  z.object({ type: z.literal("bearer"), token: z.string() }),
  z.object({ type: z.literal("basic"), username: z.string(), password: z.string() }),
  z.object({ type: z.literal("apikey"), key: z.string().min(1), value: z.string(), in: z.enum(["header", "query"]) }),
]);

/** A request as edited in the web app, with auth and body still in structured form. */
export const runRequest = z.object({
  method: anyMethodSchema,
  url: z.string().trim().min(1),
  headers: z.array(pair),
  auth: authSchema,
  body: z.discriminatedUnion("type", [
    z.object({ type: z.literal("none") }),
    z.object({ type: z.literal("json"), content: z.string() }),
    z.object({ type: z.literal("raw"), content: z.string() }),
    z.object({ type: z.literal("urlencoded"), fields: z.array(pair) }),
    z.object({ type: z.literal("form-data"), fields: z.array(z.union([z.object({ key: z.string().min(1), file: upload }), pair])) }),
    z.object({ type: z.literal("binary"), file: upload }),
  ]).refine((body) => uploadedBytes(body) <= MAX_UPLOAD_BYTES, "The files of a request can have up to 10 MB together"),
  grpc: grpcTarget.refine((g) => g.service && g.method, "Choose a method to call").optional(),
  environments: activeEnvironments,
}).refine(fitsProtocol, PROTOCOL_ERROR);
export type RunRequest = z.infer<typeof runRequest>;

function uploadedBytes(body: { type: string; file?: Upload; fields?: { key: string; file?: Upload }[] }) {
  const files = [body.file, ...(body.fields ?? []).map((f) => f.file)];
  return files.reduce((sum, file) => sum + (file ? Buffer.byteLength(file.data, "base64") : 0), 0);
}

type Header = { key: string; value: string };
export type WireRequest = { method: string; url: string; headers: Header[]; body?: string; bodyEncoding?: "base64" };

/** Turns the structured request into exactly what goes over the wire. Headers the user typed always win. */
export function compose(request: RunRequest): WireRequest {
  const { method, auth } = request;
  let url = request.url;
  let headers = [...request.headers];
  const addDefault = (key: string, value: string) => {
    if (!headers.some((h) => h.key.toLowerCase() === key.toLowerCase())) headers.push({ key, value });
  };

  switch (auth.type) {
    case "bearer":
      addDefault("Authorization", `Bearer ${auth.token}`);
      break;
    case "basic":
      addDefault("Authorization", `Basic ${basicCredentials(auth.username, auth.password)}`);
      break;
    case "apikey":
      if (auth.in === "header") addDefault(auth.key, auth.value);
      else url = addQuery(url, auth.key, auth.value);
      break;
  }

  switch (request.body.type) {
    case "none":
      return { method, url, headers };
    case "json":
      addDefault("Content-Type", "application/json");
      return { method, url, headers, body: request.body.content };
    case "raw":
      addDefault("Content-Type", "text/plain");
      return { method, url, headers, body: request.body.content };
    case "urlencoded":
      addDefault("Content-Type", "application/x-www-form-urlencoded");
      return { method, url, headers, body: new URLSearchParams(request.body.fields.map((f) => [f.key, f.value])).toString() };
    case "binary":
      addDefault("Content-Type", request.body.file.type || "application/octet-stream");
      return { method, url, headers, body: request.body.file.data, bodyEncoding: "base64" };
    case "form-data": {
      // Only we know the boundary, so this header cannot be typed.
      headers = headers.filter((h) => !(h.key.toLowerCase() === "content-type" && /^multipart\/form-data/i.test(h.value.trim())));
      const boundary = `----APIForge${randomUUID()}`;
      addDefault("Content-Type", `multipart/form-data; boundary=${boundary}`);
      return { method, url, headers, body: multipart(request.body.fields, boundary).toString("base64"), bodyEncoding: "base64" };
    }
  }
}

export type GrpcWireRequest = { url: string; headers: Header[]; service: string; method: string; message: string; protos: { name: string; content: string }[] };

/** Auth goes into the metadata, which are the headers of gRPC. */
export function composeGrpc(request: RunRequest & { grpc: NonNullable<RunRequest["grpc"]> }): GrpcWireRequest {
  const { auth, body, grpc } = request;
  const { url, headers } = compose({
    ...request,
    // There is no query string to put a key in.
    auth: auth.type === "apikey" ? { ...auth, in: "header" } : auth,
    body: { type: "none" },
  });
  return { url, headers, ...grpc, message: body.type === "json" ? body.content : "" };
}

function multipart(fields: ({ key: string; value: string } | { key: string; file: Upload })[], boundary: string) {
  // The escaping that browsers use.
  const quote = (text: string) => `"${text.replaceAll('"', "%22").replaceAll("\r", "%0D").replaceAll("\n", "%0A")}"`;
  const parts = fields.flatMap((field) => {
    const start = `--${boundary}\r\nContent-Disposition: form-data; name=${quote(field.key)}`;
    if (!("file" in field)) return [Buffer.from(`${start}\r\n\r\n${field.value}\r\n`)];
    const { name, type, data } = field.file;
    // A line break here would let a file add headers of its own.
    const contentType = type.replace(/[\r\n]/g, "") || "application/octet-stream";
    return [Buffer.from(`${start}; filename=${quote(name)}\r\nContent-Type: ${contentType}\r\n\r\n`), Buffer.from(data, "base64"), Buffer.from("\r\n")];
  });
  return Buffer.concat([...parts, Buffer.from(`--${boundary}--\r\n`)]);
}

function addQuery(url: string, key: string, value: string) {
  const [base = "", ...fragment] = url.split("#");
  const query = `${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
  return [`${base}${base.includes("?") ? "&" : "?"}${query}`, ...fragment].join("#");
}
