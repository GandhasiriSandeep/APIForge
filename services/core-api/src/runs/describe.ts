import type { RequestHandler } from "express";
import type { Pool } from "mysql2/promise";
import { z } from "zod";
import type { Environments } from "../environments/environments.js";
import { activeEnvironments, authSchema, composeGrpc, pairsSchema, protosSchema } from "./compose.js";
import { resolveVariables } from "./resolve.js";
import { auditSecrets, callRunner, hostOf, runnerUnavailable } from "./runs.js";

const describeRequest = z.object({ url: z.string(), headers: pairsSchema, auth: authSchema, protos: protosSchema, environments: activeEnvironments });

type Deps = { pool: Pool; environments: Environments; grpcRunnerUrl: string };

/** Lists the services and methods in .proto files or, without any, those that the server itself names. */
export function describeHandler({ pool, environments, grpcRunnerUrl }: Deps): RequestHandler {
  return async (req, res) => {
    const { protos, ...input } = describeRequest.parse(req.body);
    let target: object = { url: "", headers: [], protos };
    let mask = (text: string) => text;
    if (protos.length === 0) {
      const { variables } = await environments.variablesFor(res.locals.user, input.environments);
      const grpc = { service: "", method: "", protos };
      const resolved = resolveVariables({ ...input, method: "GRPC", body: { type: "none" }, grpc }, variables);
      const { url, headers } = composeGrpc({ ...resolved.request, grpc });
      mask = resolved.mask;
      await auditSecrets(pool, res.locals.user, resolved.usedSecrets, { method: "GRPC", host: mask(hostOf(url)) });
      target = { url, headers, protos };
    }

    const cancel = new AbortController();
    res.on("close", () => cancel.abort());
    let result: Record<string, unknown>;
    try {
      result = await callRunner(grpcRunnerUrl, "/describe", target, cancel.signal);
    } catch (err) {
      if (cancel.signal.aborted) return;
      req.log.error({ err }, "gRPC runner call failed");
      throw runnerUnavailable(err);
    }
    if (typeof result.message === "string") result.message = mask(result.message);
    res.json(result);
  };
}
