import type { RowDataPacket } from "mysql2/promise";
import { z } from "zod";
import { anyMethodSchema, authSchema, fitsProtocol, grpcTarget, PROTOCOL_ERROR } from "../runs/compose.js";

/** A table row as shown in the editor. Switched-off rows are saved too. */
const row = z.object({ key: z.string(), value: z.string(), enabled: z.boolean() });

/** For a file, `value` is its name. The file itself stays with the person who chose it. */
const formRow = row.extend({ isFile: z.boolean() });

/** What a version stores: the request as edited, with variables not filled in. */
export const requestContent = z.object({
  method: anyMethodSchema,
  url: z.string().max(20_000),
  params: z.array(row),
  headers: z.array(row),
  auth: authSchema,
  body: z.discriminatedUnion("type", [
    z.object({ type: z.literal("none") }),
    z.object({ type: z.literal("json"), content: z.string() }),
    z.object({ type: z.literal("raw"), content: z.string() }),
    z.object({ type: z.literal("urlencoded"), fields: z.array(row) }),
    z.object({ type: z.literal("form-data"), fields: z.array(formRow) }),
    z.object({ type: z.literal("binary"), fileName: z.string() }),
  ]),
  /** Only on a gRPC request, where `url` is host:port and `headers` are the metadata. */
  grpc: grpcTarget.optional(),
}).refine(fitsProtocol, PROTOCOL_ERROR);
export type RequestContent = z.infer<typeof requestContent>;

export const CONTENT_COLUMNS = ["method", "url", "query_params", "headers", "auth_config", "body_type", "body_content", "grpc_service", "grpc_method", "grpc_protos"];

/** Values for CONTENT_COLUMNS, in that order. */
export function toColumns({ method, url, params, headers, auth, body, grpc }: RequestContent): (string | null)[] {
  return [grpc ? null : method, url, JSON.stringify(params), JSON.stringify(headers), JSON.stringify(auth), body.type, bodyText(body), grpc?.service ?? null, grpc?.method ?? null, grpc ? JSON.stringify(grpc.protos) : null];
}

function bodyText(body: RequestContent["body"]) {
  switch (body.type) {
    case "none":
      return null;
    case "urlencoded":
    case "form-data":
      return JSON.stringify(body.fields);
    case "binary":
      return body.fileName;
    default:
      return body.content;
  }
}

export function fromColumns(columns: RowDataPacket): RequestContent {
  // The driver has already parsed the JSON columns. body_content is plain text.
  return requestContent.parse({
    method: columns.method ?? "GRPC",
    url: columns.url,
    params: columns.query_params,
    headers: columns.headers,
    auth: columns.auth_config,
    body: { type: columns.body_type, ...bodyFields(columns.body_type, columns.body_content) },
    ...(columns.method === null && { grpc: { service: columns.grpc_service, method: columns.grpc_method, protos: columns.grpc_protos } }),
  });
}

function bodyFields(type: string, text: string) {
  switch (type) {
    case "none":
      return {};
    case "urlencoded":
    case "form-data":
      return { fields: JSON.parse(text) };
    case "binary":
      return { fileName: text };
    default:
      return { content: text };
  }
}
