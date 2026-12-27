import type { ActiveEnvironments, Environment } from "../lib/api";
import type { Param } from "../requests/query";
import { sentBody, type RequestDraft } from "../requests/tabs";

export type ActiveVariable = { value: string | null; environment: Environment };

/** What each variable is now, and where that comes from. Same order as the server: personal, team, global. */
export function activeVariables(environments: Environment[], active: ActiveEnvironments): Map<string, ActiveVariable> {
  const layers = [
    environments.find((e) => e.id === active.personalId),
    environments.find((e) => e.id === active.teamId),
    environments.find((e) => e.scope === "global"),
  ];
  const found = new Map<string, ActiveVariable>();
  for (const environment of layers) {
    for (const { key, value } of environment?.variables ?? []) {
      if (!found.has(key)) found.set(key, { value, environment: environment! });
    }
  }
  return found;
}

/** Names of the variables in the parts of a draft that will be sent, in order of appearance. */
export function usedVariables(draft: RequestDraft): string[] {
  const { url, headers, auth } = draft;
  const body = sentBody(draft);
  const rows = (list: Param[]) => list.filter((r) => r.enabled).flatMap((r) => [r.key, r.value]);
  const authText = {
    none: [],
    bearer: [auth.token],
    basic: [auth.username, auth.password],
    apikey: [auth.key, auth.value],
  }[auth.type];
  const bodyText = {
    none: [],
    json: [body.content],
    raw: [body.content],
    urlencoded: rows(body.fields),
    // The name of a file is not filled in.
    "form-data": rows(body.form.map((r) => (r.isFile ? { ...r, value: "" } : r))),
    binary: [],
  }[body.type];

  const text = [url, ...rows(headers), ...authText, ...bodyText].join("\n");
  return [...new Set([...text.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].map((m) => m[1]!))];
}
