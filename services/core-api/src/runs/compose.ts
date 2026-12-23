import { z } from "zod";
import { basicCredentials } from "./resolve.js";

const pair = z.object({ key: z.string().min(1), value: z.string() });

const activeId = z.number().int().nullable().default(null);

export const methodSchema = z.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]);
export const authSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("none") }),
  z.object({ type: z.literal("bearer"), token: z.string() }),
  z.object({ type: z.literal("basic"), username: z.string(), password: z.string() }),
  z.object({ type: z.literal("apikey"), key: z.string().min(1), value: z.string(), in: z.enum(["header", "query"]) }),
]);

/** A request as edited in the web app, with auth and body still in structured form. */
export const runRequest = z.object({
  method: methodSchema,
  url: z.string().trim().min(1),
  headers: z.array(pair),
  auth: authSchema,
  body: z.discriminatedUnion("type", [
    z.object({ type: z.literal("none") }),
    z.object({ type: z.literal("json"), content: z.string() }),
    z.object({ type: z.literal("raw"), content: z.string() }),
    z.object({ type: z.literal("urlencoded"), fields: z.array(pair) }),
  ]),
  environments: z.object({ personalId: activeId, teamId: activeId }).prefault({}),
});
export type RunRequest = z.infer<typeof runRequest>;

type Header = { key: string; value: string };
export type WireRequest = { method: string; url: string; headers: Header[]; body?: string };

/** Turns the structured request into exactly what goes over the wire. Headers the user typed always win. */
export function compose(request: RunRequest): WireRequest {
  const { method, auth } = request;
  let url = request.url;
  const headers = [...request.headers];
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
  }
}

function addQuery(url: string, key: string, value: string) {
  const [base = "", ...fragment] = url.split("#");
  const query = `${encodeURIComponent(key)}=${encodeURIComponent(value)}`;
  return [`${base}${base.includes("?") ? "&" : "?"}${query}`, ...fragment].join("#");
}
