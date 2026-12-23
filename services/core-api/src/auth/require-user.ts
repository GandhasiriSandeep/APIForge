import type { RequestHandler } from "express";
import type { Pool } from "mysql2/promise";
import { ApiError } from "../errors.js";
import { syncUser, type User } from "../users/users.js";
import type { Identity, VerifyToken } from "./identity.js";

declare global {
  namespace Express {
    interface Locals {
      /** Set by `requireUser`; only read it on routes behind that middleware. */
      user: User;
    }
  }
}

export function requireUser(pool: Pool, verify: VerifyToken): RequestHandler {
  return async (req, res, next) => {
    const token = req.get("authorization")?.match(/^Bearer (\S+)$/i)?.[1];
    if (!token) throw new ApiError(401, "unauthenticated", "Sign in to continue");

    let identity: Identity;
    try {
      identity = await verify(token);
    } catch (err) {
      // The reason matters when setting up SSO, so log it but do not return it.
      req.log.info({ reason: (err as Error).message }, "Rejected token");
      throw new ApiError(401, "unauthenticated", "Your session is not valid. Sign in again.");
    }

    res.locals.user = await syncUser(pool, identity);
    next();
  };
}
