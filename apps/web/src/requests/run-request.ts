import type { ActiveEnvironments, DescribeRequest, HistoryDetails, RunRequest, Upload } from "../lib/api";
import { readParams, type Param } from "./query";
import { blankDraft, sentBody, type AuthDraft, type BodyDraft, type RequestDraft } from "./tabs";

/** What to send for a draft. Params are already part of the URL. Fails when a file is missing or cannot be read. */
export async function toRunRequest(draft: RequestDraft, environments: ActiveEnvironments): Promise<RunRequest> {
  const { method, url, headers, auth, grpc } = draft;
  if (method === "GRPC" && !grpc.method) throw new Error("Choose a method to call first.");
  return { method, url, headers: activeRows(headers), auth: toAuth(auth), body: await toBody(sentBody(draft)), ...(method === "GRPC" && { grpc }), environments };
}

export function toDescribeRequest({ url, headers, auth }: RequestDraft, protos: DescribeRequest["protos"], environments: ActiveEnvironments): DescribeRequest {
  return { url, headers: activeRows(headers), auth: toAuth(auth), protos, environments };
}

/** The reverse: a draft that sends a past request again. */
export function fromRunRequest({ method, url, headers, auth, body, grpc }: HistoryDetails["request"]): RequestDraft {
  const blank = blankDraft();
  const rows = (pairs: { key: string; value: string }[]) => pairs.map((p) => ({ ...p, enabled: true }));
  return {
    method,
    url,
    params: readParams(url, []),
    headers: rows(headers),
    auth: { ...blank.auth, ...auth },
    body: { ...blank.body, ...bodyDraft() },
    grpc: grpc ?? blank.grpc,
  };

  function bodyDraft(): Partial<BodyDraft> {
    switch (body.type) {
      case "urlencoded":
        return { type: body.type, fields: rows(body.fields) };
      case "form-data": {
        const form = body.fields.map((f) => ({ key: f.key, value: "file" in f ? f.file.name : f.value, enabled: true, isFile: "file" in f }));
        return { type: body.type, form };
      }
      case "binary":
        return { type: body.type, fileName: body.file.name };
      default:
        return body;
    }
  }
}

export function activeRows(rows: Param[]) {
  return rows.filter((r) => r.enabled && r.key).map(({ key, value }) => ({ key, value }));
}

export function toAuth(auth: AuthDraft): RunRequest["auth"] {
  switch (auth.type) {
    case "none":
      return { type: "none" };
    case "bearer":
      return { type: "bearer", token: auth.token };
    case "basic":
      return { type: "basic", username: auth.username, password: auth.password };
    case "apikey":
      return auth.key ? { type: "apikey", key: auth.key, value: auth.value, in: auth.in } : { type: "none" };
  }
}

async function toBody(body: BodyDraft): Promise<RunRequest["body"]> {
  switch (body.type) {
    case "none":
      return { type: "none" };
    case "urlencoded":
      return { type: "urlencoded", fields: activeRows(body.fields) };
    case "form-data": {
      const rows = body.form.filter((r) => r.enabled && r.key);
      const files = new Map(rows.filter((r) => r.isFile).map((r) => [r, chosen(r.file, r.value, ` for ${r.key}`)]));
      checkSize([...files.values()]);
      const fields = await Promise.all(
        rows.map(async (r) => {
          const file = files.get(r);
          return file ? { key: r.key, file: await toUpload(file) } : { key: r.key, value: r.value };
        }),
      );
      return { type: "form-data", fields };
    }
    case "binary": {
      const file = chosen(body.file, body.fileName, " to send");
      checkSize([file]);
      return { type: "binary", file: await toUpload(file) };
    }
    default:
      return { type: body.type, content: body.content };
  }
}

function chosen(file: File | undefined, name: string, purpose: string) {
  if (file) return file;
  throw new Error(name ? `Choose the file ${name}${purpose} again. Only its name was saved.` : `Choose a file${purpose}.`);
}

function checkSize(files: File[]) {
  // The server's limit.
  if (files.reduce((sum, f) => sum + f.size, 0) > 10_000_000) throw new Error("The files of a request can have up to 10 MB together.");
}

function toUpload(file: File): Promise<Upload> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    // "data:image/png;base64,iVBOR…"
    reader.onload = () => resolve({ name: file.name, type: file.type, data: (reader.result as string).split(",")[1] ?? "" });
    // For example when the file was changed or deleted since it was chosen.
    reader.onerror = () => reject(new Error(`The file ${file.name} can’t be read. Choose it again.`));
    reader.readAsDataURL(file);
  });
}
