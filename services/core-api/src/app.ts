import express, { Router } from "express";
import helmet from "helmet";
import type { Pool } from "mysql2/promise";
import type { Logger } from "pino";
import { pinoHttp } from "pino-http";
import { z } from "zod";
import type { IssueDevToken } from "./auth/dev.js";
import type { VerifyToken } from "./auth/identity.js";
import { requireUser } from "./auth/require-user.js";
import { runHandler } from "./runs/runs.js";
import { errorHandler, notFound } from "./errors.js";

export type AppDeps = {
  pool: Pool;
  logger: Logger;
  verify: VerifyToken;
  /** Sent to the browser before sign-in, so it must not hold anything private. */
  publicConfig: { authMode: "dev" } | { authMode: "sso"; ssoLoginUrl: string };
  /** Only given in dev mode. Without it the dev sign-in endpoint does not exist. */
  issueDevToken?: IssueDevToken;
  runnerUrl: string;
};

export function createApp({ pool, logger, verify, publicConfig, issueDevToken, runnerUrl }: AppDeps) {
  const app = express();
  app.use(helmet());
  app.use(
    pinoHttp({
      logger,
      redact: ["req.headers.authorization", "req.headers.cookie"],
      autoLogging: { ignore: (req) => req.url === "/health" || req.url === "/ready" },
    }),
  );
  app.use(express.json({ limit: "10mb" }));

  // Liveness must not depend on MySQL, or an outage there would restart every pod.
  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });
  app.get("/ready", async (req, res) => {
    try {
      await pool.query("SELECT 1");
      res.json({ status: "ok" });
    } catch (err) {
      req.log.warn({ err }, "Not ready: MySQL is unreachable");
      res.status(503).json({ status: "unavailable" });
    }
  });

  app.get("/api/v1/config", (_req, res) => {
    res.json(publicConfig);
  });
  if (issueDevToken) app.post("/api/v1/dev/token", devTokenHandler(issueDevToken));

  const api = Router();
  api.get("/me", (_req, res) => {
    res.json(res.locals.user);
  });
  api.post("/runs", runHandler(runnerUrl));
  app.use("/api/v1", requireUser(pool, verify), api);

  app.use(notFound);
  app.use(errorHandler);
  return app;
}

const devTokenBody = z.object({ email: z.email(), name: z.string().trim().min(1).optional() });

function devTokenHandler(issue: IssueDevToken): express.RequestHandler {
  return async (req, res) => {
    const { email, name } = devTokenBody.parse(req.body);
    res.json({ token: await issue({ ssoId: `dev:${email.toLowerCase()}`, email, displayName: name ?? null }) });
  };
}
