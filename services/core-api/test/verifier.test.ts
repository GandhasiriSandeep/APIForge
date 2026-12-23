import { SignJWT, exportSPKI, generateKeyPair } from "jose";
import { beforeAll, expect, test } from "vitest";
import type { SsoAuthConfig } from "../src/config.js";
import { createSsoVerifier } from "../src/auth/verifier.js";

let keys: Awaited<ReturnType<typeof generateKeyPair>>;
let config: SsoAuthConfig;

beforeAll(async () => {
  keys = await generateKeyPair("RS256", { extractable: true });
  config = {
    mode: "sso",
    loginUrl: "https://sso.test/login",
    issuer: "https://sso.test",
    audience: "apiforge",
    key: { type: "pem", pem: await exportSPKI(keys.publicKey) },
    claims: { id: "sub", email: "email", name: "name" },
  };
});

function token(claims: Record<string, unknown> = {}, opts: { iss?: string; aud?: string; exp?: string | null } = {}) {
  const jwt = new SignJWT({ sub: "u-1", email: "asha@example.com", name: "Asha", ...claims })
    .setProtectedHeader({ alg: "RS256" })
    .setIssuer(opts.iss ?? "https://sso.test")
    .setAudience(opts.aud ?? "apiforge");
  if (opts.exp !== null) jwt.setExpirationTime(opts.exp ?? "5m");
  return jwt.sign(keys.privateKey);
}

test("returns the identity in a valid token", async () => {
  const verify = await createSsoVerifier(config);
  expect(await verify(await token())).toEqual({ ssoId: "u-1", email: "asha@example.com", displayName: "Asha" });
});

test("reads mapped claims and accepts a numeric id", async () => {
  const verify = await createSsoVerifier({ ...config, claims: { id: "employee_id", email: "mail", name: "cn" } });
  expect(await verify(await token({ employee_id: 42, mail: "b@example.com" }))).toEqual({
    ssoId: "42",
    email: "b@example.com",
    displayName: null,
  });
});

test("rejects wrong issuer, wrong audience, expired and never-expiring tokens", async () => {
  const verify = await createSsoVerifier(config);
  await expect(verify(await token({}, { iss: "https://evil.test" }))).rejects.toThrow();
  await expect(verify(await token({}, { aud: "other-app" }))).rejects.toThrow();
  await expect(verify(await token({}, { exp: "-5m" }))).rejects.toThrow();
  await expect(verify(await token({}, { exp: null }))).rejects.toThrow();
});

test("rejects a token signed with the public key as an HMAC secret", async () => {
  const verify = await createSsoVerifier(config);
  const pem = config.key.type === "pem" ? config.key.pem : "";
  const forged = await new SignJWT({ sub: "u-1", email: "a@example.com" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("https://sso.test")
    .setAudience("apiforge")
    .setExpirationTime("5m")
    .sign(new TextEncoder().encode(pem));
  await expect(verify(forged)).rejects.toThrow();
});

test("rejects a token without an id or email", async () => {
  const verify = await createSsoVerifier(config);
  await expect(verify(await token({ email: undefined }))).rejects.toThrow(/email/);
  await expect(verify(await token({ sub: undefined }))).rejects.toThrow(/sub/);
});
