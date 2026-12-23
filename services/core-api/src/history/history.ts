import type { Pool, ResultSetHeader, RowDataPacket } from "mysql2/promise";
import { ApiError } from "../errors.js";
import type { ActiveEnvironment } from "../environments/environments.js";
import type { RunRequest } from "../runs/compose.js";
import type { User } from "../users/users.js";
import { withoutCredentials } from "./credentials.js";

const PAGE_SIZE = 50;
const MAX_BODY_LENGTH = 256 * 1024;
const NOT_EXPIRED = "executed_at >= NOW() - INTERVAL 30 DAY";
const SUMMARY = "id, method, url, response_status AS status, response_time_ms AS timeMs, executed_at AS executedAt";

/** A run as it happened. `mask` hides the secret variables that it used. */
export type FinishedRun = {
  input: RunRequest;
  /** The final URL, with every variable filled in. For gRPC it ends with the service and method. */
  url: string;
  environments: ActiveEnvironment[];
  variables: { key: string; value: string; isSecret: boolean }[];
  result: Record<string, unknown>;
  mask: (text: string) => string;
};

export function createHistory(pool: Pool) {
  return {
    async record(user: User, { input, url, environments, variables, result, mask }: FinishedRun) {
      const { request, hide } = withoutCredentials(input);
      const clean = (text: string) => hide(mask(text));
      const leftOut = request === input ? [] : ["credentials"];
      const { environments: _active, ...rest } = request;
      const { body, hadFiles } = withoutFiles(rest.body);
      const kept = { ...rest, body };
      if (hadFiles) leftOut.push("files");
      if (JSON.stringify(kept.body).length > MAX_BODY_LENGTH) {
        kept.body = { type: "none" };
        leftOut.push("body");
      }
      if (kept.grpc && JSON.stringify(kept.grpc.protos).length > MAX_BODY_LENGTH) {
        kept.grpc = { ...kept.grpc, protos: [] };
        leftOut.push("protos");
      }
      const used = variables
        .map(({ key, value, isSecret }) => ({ key, value: isSecret ? null : clean(value) }))
        .sort((a, b) => a.key.localeCompare(b.key));

      await pool.execute(
        `INSERT INTO request_history (user_id, protocol, method, url, request, left_out, environments, resolved_variables, result, response_status, response_time_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          user.id,
          input.grpc ? "grpc" : "http",
          input.method,
          clean(url),
          JSON.stringify(kept),
          JSON.stringify(leftOut),
          JSON.stringify(environments.map(({ scope, name }) => ({ scope, name }))),
          JSON.stringify(used),
          JSON.stringify(cleanResult(result, clean)),
          typeof result.status === "number" ? result.status : null,
          typeof result.timeMs === "number" ? Math.round(result.timeMs) : null,
        ],
      );
    },

    /** Newest first. `nextBefore` leads to the next page. */
    async list(user: User, before: number | null) {
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT ${SUMMARY} FROM request_history WHERE user_id = ? AND ${NOT_EXPIRED} ${before === null ? "" : "AND id < ?"} ORDER BY id DESC LIMIT ${PAGE_SIZE + 1}`,
        before === null ? [user.id] : [user.id, before],
      );
      const entries = rows.slice(0, PAGE_SIZE);
      return { entries, nextBefore: rows.length > PAGE_SIZE ? (entries.at(-1)!.id as number) : null };
    },

    async get(user: User, id: number) {
      const [[entry]] = await pool.query<RowDataPacket[]>(
        `SELECT ${SUMMARY}, request, left_out AS leftOut, environments, resolved_variables AS variables, result
         FROM request_history WHERE id = ? AND user_id = ? AND ${NOT_EXPIRED}`,
        [id, user.id],
      );
      if (!entry) throw notFound();
      return entry;
    },

    async remove(user: User, id: number) {
      const [result] = await pool.execute<ResultSetHeader>("DELETE FROM request_history WHERE id = ? AND user_id = ?", [id, user.id]);
      if (result.affectedRows === 0) throw notFound();
    },

    async clear(user: User) {
      await pool.execute("DELETE FROM request_history WHERE user_id = ?", [user.id]);
    },
  };
}
export type History = ReturnType<typeof createHistory>;

const notFound = () => new ApiError(404, "not_found", "This request is no longer in your history");

/** Deletes entries past their 30 days, in small batches so that no lock is held for long. Safe to run in several pods. */
export async function deleteExpired(pool: Pool) {
  const BATCH = 1000;
  let deleted = 0;
  for (;;) {
    const [{ affectedRows }] = await pool.query<ResultSetHeader>(`DELETE FROM request_history WHERE NOT (${NOT_EXPIRED}) LIMIT ${BATCH}`);
    deleted += affectedRows;
    if (affectedRows < BATCH) return deleted;
  }
}

type Upload = { name: string; type: string; data?: string };
type KeptBody =
  | Exclude<RunRequest["body"], { type: "form-data" | "binary" }>
  | { type: "form-data"; fields: ({ key: string; value: string } | { key: string; file: Upload })[] }
  | { type: "binary"; file: Upload };

/** Keeps the names of uploaded files, but not what is in them. */
function withoutFiles(body: RunRequest["body"]): { body: KeptBody; hadFiles: boolean } {
  const nameOnly = ({ name, type }: Upload) => ({ name, type });
  if (body.type === "binary") return { body: { ...body, file: nameOnly(body.file) }, hadFiles: true };
  if (body.type !== "form-data") return { body, hadFiles: false };
  const fields = body.fields.map((f) => ("file" in f ? { ...f, file: nameOnly(f.file) } : f));
  return { body: { ...body, fields }, hadFiles: fields.some((f) => "file" in f) };
}

/** A target can repeat what it was sent, so everything it answered is masked too. */
function cleanResult(result: Record<string, unknown>, clean: (text: string) => string) {
  const kept = { ...result };
  for (const field of ["url", "message", "statusText"]) {
    if (typeof kept[field] === "string") kept[field] = clean(kept[field]);
  }
  if (Array.isArray(kept.headers)) {
    kept.headers = (kept.headers as { key: string; value: string }[]).map((h) => ({ key: clean(h.key), value: clean(h.value) }));
  }
  const body = kept.body as { encoding: string; data: string } | undefined;
  if (body?.encoding === "utf8") {
    const data = clean(body.data);
    // A cut can split a character in two, which MySQL refuses in JSON.
    kept.body = { ...body, data: data.slice(0, MAX_BODY_LENGTH).toWellFormed() };
    if (data.length > MAX_BODY_LENGTH) kept.truncated = true;
  } else if (body) {
    // Binary data cannot be shown, nor searched for secrets.
    kept.body = { ...body, data: "" };
  }
  return kept;
}
