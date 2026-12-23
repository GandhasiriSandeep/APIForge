import type { RequestHandler } from "express";
import type { Pool } from "mysql2/promise";
import { audit } from "../audit/audit.js";
import type { Environments } from "../environments/environments.js";
import { ApiError } from "../errors.js";
import type { History } from "../history/history.js";
import type { User } from "../users/users.js";
import { compose, composeGrpc, runRequest } from "./compose.js";
import { resolveVariables, type Variable } from "./resolve.js";

// Longer than the runner's own limit, so that its explanation arrives first.
const RUNNER_TIMEOUT_MS = 40_000;

type Deps = { pool: Pool; environments: Environments; history: History; runnerUrl: string; grpcRunnerUrl: string };

/** Fills in variables, sends the request through the runner and returns the runner's result. */
export function runHandler({ pool, environments, history, runnerUrl, grpcRunnerUrl }: Deps): RequestHandler {
  return async (req, res) => {
    const input = runRequest.parse(req.body);
    const { variables, active } = await environments.variablesFor(res.locals.user, input.environments);
    const { request, usedSecrets, usedVariables, mask } = resolveVariables(input, variables);
    const { grpc } = request;
    const wire = grpc ? composeGrpc({ ...request, grpc }) : compose(request);
    // Says which method was called, like the path of an HTTP request.
    const fullUrl = grpc ? `${wire.url.replace(/\/+$/, "")}/${grpc.service}/${grpc.method}` : wire.url;
    await auditSecrets(pool, res.locals.user, usedSecrets, { method: request.method, host: mask(hostOf(wire.url)) });

    // The request has gone out, so its answer matters more than its place in history.
    const record = (result: Record<string, unknown>) =>
      history
        .record(res.locals.user, { input, url: fullUrl, environments: active, variables: usedVariables, result, mask })
        .catch((err: unknown) => req.log.error({ err }, "Could not record the run in history"));

    const cancel = new AbortController();
    res.on("close", () => cancel.abort());
    let result: Record<string, unknown>;
    try {
      result = await callRunner(grpc ? grpcRunnerUrl : runnerUrl, "/execute", wire, cancel.signal);
    } catch (err) {
      if (cancel.signal.aborted) {
        // Nobody is waiting for an answer, but the request may have reached its target.
        await record({ outcome: "error", code: "cancelled", message: "Cancelled before the response arrived" });
        return;
      }
      req.log.error({ err }, "Runner call failed");
      throw runnerUnavailable(err);
    }

    await record(result);

    // These repeat parts of our request, so a secret could show up in them.
    for (const field of ["url", "message"]) {
      if (typeof result[field] === "string") result[field] = mask(result[field]);
    }
    res.json(result);
  };
}

export const runnerUnavailable = (cause: unknown) =>
  new ApiError(502, "runner_unavailable", "The request runner is not available. Try again in a moment.", { cause });

export async function callRunner(runnerUrl: string, path: "/execute" | "/describe", body: object, cancelled: AbortSignal) {
  const response = await fetch(new URL(path, runnerUrl), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.any([cancelled, AbortSignal.timeout(RUNNER_TIMEOUT_MS)]),
  });
  if (!response.ok) throw new Error(`Runner answered ${response.status}: ${(await response.text()).slice(0, 500)}`);
  return (await response.json()) as Record<string, unknown>;
}

/** One entry per environment, written before the request goes out. */
export async function auditSecrets(pool: Pool, user: User, used: Variable[], target: { method: string; host: string }) {
  for (const [environmentId, list] of Map.groupBy(used, (v) => v.environmentId)) {
    const metadata = { keys: list.map((v) => v.key), ...target };
    await audit(pool, user, { action: "secret.used", entityType: "environment", entityId: environmentId, metadata });
  }
}

export function hostOf(url: string) {
  // Like the runner, read "localhost:3000" as a host and not as a scheme.
  return URL.parse(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `http://${url}`)?.host ?? "";
}
