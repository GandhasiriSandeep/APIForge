import express, { type ErrorRequestHandler } from "express";
import type { Logger } from "pino";
import { pinoHttp } from "pino-http";
import { ZodError, z } from "zod";
import type { Executor } from "./execute.js";

const executeBody = z.object({
  method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]),
  url: z.string().min(1),
  headers: z.array(z.object({ key: z.string().min(1), value: z.string() })),
  body: z.string().optional(),
  bodyEncoding: z.enum(["utf8", "base64"]).optional(),
});

/** Internal service: only the Core API may call it, which a NetworkPolicy enforces. */
export function createApp({ execute, logger }: { execute: Executor; logger: Logger }) {
  const app = express();
  app.disable("x-powered-by");
  app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.url === "/health" } }));
  app.use(express.json({ limit: "25mb" }));

  app.get("/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.post("/execute", async (req, res) => {
    const instruction = executeBody.parse(req.body);
    // If the caller goes away, stop bothering the target.
    const cancel = new AbortController();
    res.on("close", () => cancel.abort());
    res.json(await execute(instruction, cancel.signal));
  });

  app.use(errorHandler);
  return app;
}

const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  if (err instanceof ZodError) {
    res.status(400).json({ error: { code: "invalid_request", message: z.prettifyError(err) } });
  } else if (err.expose === true) {
    res.status(err.status).json({ error: { code: "invalid_request", message: err.message } });
  } else {
    req.log.error({ err }, "Unhandled error");
    res.status(500).json({ error: { code: "internal", message: "Something went wrong" } });
  }
};
