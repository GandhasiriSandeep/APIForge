import type { RequestHandler } from "express";
import { ApiError } from "../errors.js";
import { compose, runRequest } from "./compose.js";

// Longer than the runner's own limit, so that its explanation arrives first.
const RUNNER_TIMEOUT_MS = 40_000;

/** Sends the user's request through the runner and returns the runner's result as is. */
export function runHandler(runnerUrl: string): RequestHandler {
  return async (req, res) => {
    const wire = compose(runRequest.parse(req.body));
    const cancel = new AbortController();
    res.on("close", () => cancel.abort());

    let result: unknown;
    try {
      const response = await fetch(new URL("/execute", runnerUrl), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(wire),
        signal: AbortSignal.any([cancel.signal, AbortSignal.timeout(RUNNER_TIMEOUT_MS)]),
      });
      if (!response.ok) throw new Error(`Runner answered ${response.status}: ${(await response.text()).slice(0, 500)}`);
      result = await response.json();
    } catch (err) {
      if (cancel.signal.aborted) return; // Nobody is waiting for an answer.
      req.log.error({ err }, "Runner call failed");
      throw new ApiError(502, "runner_unavailable", "The request runner is not available. Try again in a moment.", { cause: err });
    }
    res.json(result);
  };
}
