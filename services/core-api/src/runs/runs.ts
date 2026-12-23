import type { RequestHandler } from "express";
import type { Pool } from "mysql2/promise";
import type { Environments } from "../environments/environments.js";
import { ApiError } from "../errors.js";
import type { User } from "../users/users.js";
import { compose, runRequest, type WireRequest } from "./compose.js";
import { resolveVariables, type Variable } from "./resolve.js";

// Longer than the runner's own limit, so that its explanation arrives first.
const RUNNER_TIMEOUT_MS = 40_000;

type Deps = { pool: Pool; environments: Environments; runnerUrl: string };

/** Fills in variables, sends the request through the runner and returns the runner's result. */
export function runHandler({ pool, environments, runnerUrl }: Deps): RequestHandler {
  return async (req, res) => {
    const input = runRequest.parse(req.body);
    const variables = await environments.variablesFor(res.locals.user, input.environments);
    const { request, usedSecrets, mask } = resolveVariables(input, variables);
    const wire = compose(request);
    await auditSecrets(pool, res.locals.user, usedSecrets, { method: wire.method, host: mask(hostOf(wire.url)) });

    const cancel = new AbortController();
    res.on("close", () => cancel.abort());
    let result: Record<string, unknown>;
    try {
      result = await callRunner(runnerUrl, wire, AbortSignal.any([cancel.signal, AbortSignal.timeout(RUNNER_TIMEOUT_MS)]));
    } catch (err) {
      if (cancel.signal.aborted) return; // Nobody is waiting for an answer.
      req.log.error({ err }, "Runner call failed");
      throw new ApiError(502, "runner_unavailable", "The request runner is not available. Try again in a moment.", { cause: err });
    }

    // These repeat parts of our request, so a secret could show up in them.
    for (const field of ["url", "message"]) {
      if (typeof result[field] === "string") result[field] = mask(result[field]);
    }
    res.json(result);
  };
}

async function callRunner(runnerUrl: string, wire: WireRequest, signal: AbortSignal) {
  const response = await fetch(new URL("/execute", runnerUrl), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(wire),
    signal,
  });
  if (!response.ok) throw new Error(`Runner answered ${response.status}: ${(await response.text()).slice(0, 500)}`);
  return (await response.json()) as Record<string, unknown>;
}

/** One entry per environment, written before the request goes out. */
async function auditSecrets(pool: Pool, user: User, used: Variable[], target: { method: string; host: string }) {
  for (const [environmentId, list] of Map.groupBy(used, (v) => v.environmentId)) {
    const metadata = JSON.stringify({ keys: list.map((v) => v.key), ...target });
    await pool.execute("INSERT INTO audit_log (actor_id, action, entity_type, entity_id, metadata) VALUES (?, 'secret.used', 'environment', ?, ?)", [
      user.id,
      environmentId,
      metadata,
    ]);
  }
}

function hostOf(url: string) {
  // Like the runner, read "localhost:3000" as a host and not as a scheme.
  return URL.parse(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `http://${url}`)?.host ?? "";
}
