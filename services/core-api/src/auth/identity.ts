import type { JWTPayload } from "jose";
import type { ClaimNames } from "../config.js";

/** Who a token says the caller is, before it is matched to a user row. */
export type Identity = { ssoId: string; email: string; displayName: string | null };

/** Resolves to the caller's identity, or rejects if the token is not valid. */
export type VerifyToken = (token: string) => Promise<Identity>;

export function identityFromClaims(payload: JWTPayload, claims: ClaimNames): Identity {
  const ssoId = text(payload[claims.id]);
  const email = text(payload[claims.email]);
  if (!ssoId) throw new Error(`Token has no "${claims.id}" claim`);
  if (!email) throw new Error(`Token has no "${claims.email}" claim`);
  return { ssoId, email, displayName: text(payload[claims.name]) };
}

function text(value: unknown): string | null {
  if (typeof value === "number") return String(value);
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
