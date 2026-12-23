import mysql from "mysql2/promise";
import { pino } from "pino";
import { createApp, type AppDeps } from "./app.js";
import { createDevAuth } from "./auth/dev.js";
import { createSsoVerifier } from "./auth/verifier.js";
import { loadConfig, type Config } from "./config.js";
import { deleteExpired } from "./history/history.js";
import { createSecretBox } from "./environments/secret-box.js";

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
const app = createApp({ pool, logger, runnerUrl: config.runnerUrl, secrets: createSecretBox(config.encryptionKey), ...(await authDeps(config.auth)) });

const server = app.listen(config.port, (err) => {
  if (err) throw err;
  logger.info({ port: config.port, authMode: config.auth.mode }, "Core API listening");
});

async function cleanUp() {
  try {
    const deleted = await deleteExpired(pool);
    if (deleted) logger.info({ deleted }, "Deleted expired history");
  } catch (err) {
    logger.error({ err }, "Could not delete expired history");
  }
}
void cleanUp();
const cleaning = setInterval(cleanUp, 60 * 60 * 1000);

// Kubernetes sends SIGTERM: finish open requests, then let go of MySQL.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    logger.info({ signal }, "Shutting down");
    clearInterval(cleaning);
    server.close(() => void pool.end().then(() => process.exit(0)));
  });
}
