import express, { Router } from "express";
import helmet from "helmet";
import type { Pool } from "mysql2/promise";
import type { Logger } from "pino";
import { pinoHttp } from "pino-http";
import { z } from "zod";
import { activityPage, createActivity } from "./audit/activity.js";
import type { IssueDevToken } from "./auth/dev.js";
import type { VerifyToken } from "./auth/identity.js";
import { requireUser } from "./auth/require-user.js";
import { createCollections, type Collections } from "./collections/collections.js";
import { collectionRoutes } from "./collections/routes.js";
import { createMarketplace } from "./collections/marketplace.js";
import { createPermissions } from "./collections/permissions.js";
import { createVersions } from "./collections/versions.js";
import { createEnvironments } from "./environments/environments.js";
import { environmentRoutes } from "./environments/routes.js";
import type { SecretBox } from "./environments/secret-box.js";
import { createHistory } from "./history/history.js";
import { historyRoutes } from "./history/routes.js";
import { createChannels } from "./notifications/channels.js";
import { createLive, type Live } from "./live/live.js";
import { createMemoryStore, type LiveStore } from "./live/store.js";
import { createMessenger, type Messenger } from "./notifications/messenger.js";
import { channelRoutes } from "./notifications/routes.js";
import { describeHandler } from "./runs/describe.js";
import { runHandler } from "./runs/runs.js";
import { teamRoutes } from "./teams/routes.js";
import { createTeams } from "./teams/teams.js";
import { syncUser } from "./users/users.js";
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
  grpcRunnerUrl: string;
  secrets: SecretBox;
  /** Without it, Slack works and email does not. */
  messenger?: Messenger;
  /** Without it, live editing only connects people on the same server. */
  liveStore?: LiveStore;
  liveHeartbeatMs?: number;
};

export function createApp({ pool, logger, verify, publicConfig, issueDevToken, runnerUrl, grpcRunnerUrl, secrets, messenger = createMessenger({}), liveStore = createMemoryStore(), liveHeartbeatMs }: AppDeps) {
  const app = express();
  app.use(helmet());
  app.use(
    pinoHttp({
      logger,
      redact: ["req.headers.authorization", "req.headers.cookie"],
      autoLogging: { ignore: (req) => req.url === "/health" || req.url === "/ready" },
    }),
  );
  // The import checks the size of the file itself, which is larger here because it is sent inside JSON.
  app.use("/api/v1/collections/import", express.json({ limit: "25mb" }));
  // The same goes for the files of a request.
  app.use("/api/v1/runs", express.json({ limit: "25mb" }));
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
  const teams = createTeams(pool);
  api.use("/teams", teamRoutes(teams));
  const activity = createActivity(pool, teams);
  api.get("/activity", async (req, res) => {
    res.json(await activity.ofEveryone(res.locals.user, activityPage.parse(req.query)));
  });
  api.get("/teams/:id/activity", async (req, res) => {
    res.json(await activity.ofTeam(res.locals.user, z.coerce.number().int().parse(req.params.id), activityPage.parse(req.query)));
  });
  api.use("/teams/:teamId/channels", channelRoutes(createChannels({ pool, teams, secrets, messenger })));
  const environments = createEnvironments(pool, secrets);
  const live: Live = createLive({
    store: liveStore,
    logger,
    signIn: async (token) => syncUser(pool, await verify(token)),
    access: (user, requestId) => collections.liveAccess(user, requestId),
    heartbeatMs: liveHeartbeatMs,
  });
  const collections: Collections = createCollections(pool, environments, live);
  api.use(collectionRoutes(collections, createVersions(pool, collections), createPermissions(pool, collections), createMarketplace(pool, collections)));
  api.use("/environments", environmentRoutes(environments));
  const history = createHistory(pool);
  api.use("/history", historyRoutes(history));
  api.post("/runs", runHandler({ pool, environments, history, runnerUrl, grpcRunnerUrl }));
  api.post("/grpc/describe", describeHandler({ pool, environments, grpcRunnerUrl }));
  app.use("/api/v1", requireUser(pool, verify), api);

  app.use(notFound);
  app.use(errorHandler);
  /** For the "upgrade" event of the HTTP server, and before it closes. */
  return Object.assign(app, { handleUpgrade: live.handleUpgrade, closeLive: live.close });
}

const devTokenBody = z.object({ email: z.email(), name: z.string().trim().min(1).optional() });

function devTokenHandler(issue: IssueDevToken): express.RequestHandler {
  return async (req, res) => {
    const { email, name } = devTokenBody.parse(req.body);
    res.json({ token: await issue({ ssoId: `dev:${email.toLowerCase()}`, email, displayName: name ?? null }) });
  };
}
