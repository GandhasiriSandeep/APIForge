import { pino } from "pino";
import { z } from "zod";
import { createAddressGuard } from "./address-guard.js";
import { createApp } from "./app.js";
import { createExecutor } from "./execute.js";

const env = z
  .object({
    PORT: z.coerce.number().int().positive().default(4001),
    LOG_LEVEL: z.string().default("info"),
    TIMEOUT_MS: z.coerce.number().int().positive().default(30_000),
    MAX_RESPONSE_BYTES: z.coerce.number().int().positive().default(5 * 1024 * 1024),
    /** Comma-separated private ranges that requests may reach, e.g. "10.20.0.0/16". */
    OPEN_PRIVATE_CIDRS: z.string().default(""),
  })
  .parse(process.env);

const logger = pino({ level: env.LOG_LEVEL });
const openCidrs = env.OPEN_PRIVATE_CIDRS.split(",").map((s) => s.trim()).filter(Boolean);
const execute = createExecutor({
  guard: createAddressGuard(openCidrs),
  timeoutMs: env.TIMEOUT_MS,
  maxResponseBytes: env.MAX_RESPONSE_BYTES,
});

const server = createApp({ execute, logger }).listen(env.PORT, (err) => {
  if (err) throw err;
  logger.info({ port: env.PORT, openCidrs }, "Runner listening");
});

// Requests in progress may finish: each one ends within TIMEOUT_MS.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => server.close(() => process.exit(0)));
}
