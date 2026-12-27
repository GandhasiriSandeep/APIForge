import mysql from "mysql2/promise";
import { pino } from "pino";
import { createApp, type AppDeps } from "./app.js";
import { createDevAuth } from "./auth/dev.js";
import { createSsoVerifier } from "./auth/verifier.js";
import { loadConfig, type Config } from "./config.js";
import { deleteExpired } from "./history/history.js";
import { createRedisStore } from "./live/redis-store.js";
import { createSecretBox } from "./environments/secret-box.js";
import { createDispatcher, deleteOldDeliveries } from "./notifications/dispatcher.js";
import { createMessenger } from "./notifications/messenger.js";

async function authDeps(auth: Config["auth"]): Promise<Pick<AppDeps, "verify" | "publicConfig" | "issueDevToken">> {
  if (auth.mode === "dev") {
    const { verify, issue } = createDevAuth(auth.secret);
    return { verify, issueDevToken: issue, publicConfig: { authMode: "dev" } };
  }
  return { verify: await createSsoVerifier(auth), publicConfig: { authMode: "sso", ssoLoginUrl: auth.loginUrl } };
}

const config = loadConfig(process.env);
const logger = pino({ level: config.logLevel });
const pool = mysql.createPool(config.databaseUrl);
const secrets = createSecretBox(config.encryptionKey);
const messenger = createMessenger(config);
const liveStore = config.redisUrl ? createRedisStore(config.redisUrl, { onError: (err) => logger.error({ err }, "Redis failed") }) : undefined;
const app = createApp({ pool, logger, runnerUrl: config.runnerUrl, grpcRunnerUrl: config.grpcRunnerUrl, secrets, messenger, liveStore, ...(await authDeps(config.auth)) });

const server = app.listen(config.port, (err) => {
  if (err) throw err;
  logger.info({ port: config.port, authMode: config.auth.mode }, "Core API listening");
});

server.on("upgrade", app.handleUpgrade);

async function cleanUp() {
  try {
    const deleted = await deleteExpired(pool);
    if (deleted) logger.info({ deleted }, "Deleted expired history");
    await deleteOldDeliveries(pool);
  } catch (err) {
    logger.error({ err }, "Could not delete old data");
  }
}
void cleanUp();
const cleaning = setInterval(cleanUp, 60 * 60 * 1000);

const dispatch = createDispatcher({ pool, secrets, messenger, appUrl: config.appUrl, logger });
let dispatching: Promise<unknown> | undefined;
const notifying = setInterval(() => {
  // A slow target must not let rounds pile up.
  dispatching ??= dispatch()
    .catch((err: unknown) => logger.error({ err }, "Could not send notifications"))
    .finally(() => (dispatching = undefined));
}, 5000);

// Kubernetes sends SIGTERM: finish open requests, then let go of MySQL.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    logger.info({ signal }, "Shutting down");
    clearInterval(cleaning);
    clearInterval(notifying);
    app.closeLive();
    server.close(() => void Promise.resolve(dispatching).then(() => liveStore?.close()).then(() => pool.end()).then(() => process.exit(0)));
  });
}
