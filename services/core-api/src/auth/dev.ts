import { randomBytes } from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import { identityFromClaims, type Identity, type VerifyToken } from "./identity.js";

export type IssueDevToken = (identity: Identity) => Promise<string>;

/**
 * Stands in for the company SSO on a developer's machine. Without a fixed
 * secret, tokens stop working when the process restarts.
 */
export function createDevAuth(secret = randomBytes(32).toString("hex")): { verify: VerifyToken; issue: IssueDevToken } {
  const key = new TextEncoder().encode(secret);
  return {
    issue: ({ ssoId, email, displayName }) =>
      new SignJWT({ sub: ssoId, email, ...(displayName && { name: displayName }) })
        .setProtectedHeader({ alg: "HS256" })
        .setExpirationTime("12h")
        .sign(key),
    verify: async (token) => {
      const { payload } = await jwtVerify(token, key, { algorithms: ["HS256"] });
      return identityFromClaims(payload, { id: "sub", email: "email", name: "name" });
    },
  };
}
