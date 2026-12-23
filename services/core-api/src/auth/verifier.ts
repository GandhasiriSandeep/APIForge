import { createPublicKey } from "node:crypto";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyOptions } from "jose";
import type { SsoAuthConfig } from "../config.js";
import { identityFromClaims, type VerifyToken } from "./identity.js";

// Public-key algorithms only. Allowing HS* here would let anyone who has the
// public key sign their own tokens.
const ALGORITHMS = ["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA"];

export async function createSsoVerifier(config: SsoAuthConfig): Promise<VerifyToken> {
  const options: JWTVerifyOptions = {
    issuer: config.issuer,
    audience: config.audience,
    algorithms: ALGORITHMS,
    requiredClaims: ["exp"],
    clockTolerance: 30,
  };

  if (config.key.type === "jwks") {
    const keySet = createRemoteJWKSet(new URL(config.key.url));
    return async (token) => identityFromClaims((await jwtVerify(token, keySet, options)).payload, config.claims);
  }

  const key = createPublicKey(config.key.pem);
  return async (token) => identityFromClaims((await jwtVerify(token, key, options)).payload, config.claims);
}
