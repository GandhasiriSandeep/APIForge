import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError, z } from "zod";

/** An error that is safe to show to the caller. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

export const notFound: RequestHandler = () => {
  throw new ApiError(404, "not_found", "No such endpoint");
};

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  const known = toApiError(err);
  if (!known) req.log.error({ err }, "Unhandled error");
  const { status, code, message } = known ?? new ApiError(500, "internal", "Something went wrong");
  res.status(status).json({ error: { code, message } });
};

function toApiError(err: unknown): ApiError | null {
  if (err instanceof ApiError) return err;
  if (err instanceof ZodError) return new ApiError(400, "invalid_request", z.prettifyError(err));
  // Express's body parser marks errors whose message may be shown with `expose`.
  if (err instanceof Error && "expose" in err && err.expose === true && "status" in err) {
    return new ApiError(Number(err.status), "invalid_request", err.message);
  }
  return null;
}
