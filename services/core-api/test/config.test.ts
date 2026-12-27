import { expect, test } from "vitest";
import { loadConfig } from "../src/config.js";

const base = { DATABASE_URL: "mysql://u:p@h/db", RUNNER_URL: "http://runner", GRPC_RUNNER_URL: "http://grpc-runner", ENCRYPTION_KEY: "k" };
const sso = {
  ...base,
  AUTH_MODE: "sso",
  SSO_LOGIN_URL: "https://sso.test/login",
  JWT_ISSUER: "https://sso.test",
  JWT_AUDIENCE: "apiforge",
  JWT_JWKS_URL: "https://sso.test/jwks",
  APP_URL: "https://forge.test",
  REDIS_URL: "rediss://redis.test:6380",
};

test("accepts a complete SSO configuration", () => {
  const config = loadConfig(sso);
  expect(config.port).toBe(4000);
  expect(config.auth).toMatchObject({
    mode: "sso",
    issuer: "https://sso.test",
    audience: "apiforge",
    claims: { id: "sub", email: "email", name: "name" },
  });
});

test("claim names can be mapped", () => {
  const config = loadConfig({ ...sso, JWT_CLAIM_ID: "employee_id" });
  expect(config.auth).toMatchObject({ claims: { id: "employee_id" } });
});

test("SSO mode needs an issuer and an audience", () => {
  expect(() => loadConfig({ ...sso, JWT_ISSUER: undefined })).toThrow(/JWT_ISSUER/);
  expect(() => loadConfig({ ...sso, JWT_AUDIENCE: "" })).toThrow(/JWT_AUDIENCE/);
});

test("SSO mode needs exactly one key source", () => {
  expect(() => loadConfig({ ...sso, JWT_JWKS_URL: undefined })).toThrow(/JWT_JWKS_URL or JWT_PUBLIC_KEY/);
  expect(() => loadConfig({ ...sso, JWT_PUBLIC_KEY: "pem" })).toThrow(/JWT_JWKS_URL or JWT_PUBLIC_KEY/);
});

test("dev sign-in is refused in production", () => {
  expect(loadConfig({ ...base, AUTH_MODE: "dev" }).auth.mode).toBe("dev");
  expect(() => loadConfig({ ...base, AUTH_MODE: "dev", NODE_ENV: "production" })).toThrow(/production/);
});

test("the auth mode must be chosen explicitly", () => {
  expect(() => loadConfig(base)).toThrow(/AUTH_MODE/);
});

test("the address of the app must be known, except in development", () => {
  expect(loadConfig({ ...base, AUTH_MODE: "dev" }).appUrl).toBe("http://localhost:5173");
  expect(() => loadConfig({ ...sso, APP_URL: undefined })).toThrow(/APP_URL/);
});

test("several servers need Redis, development does not", () => {
  expect(() => loadConfig({ ...sso, REDIS_URL: undefined })).toThrow(/REDIS_URL/);
  expect(loadConfig({ ...base, AUTH_MODE: "dev" }).redisUrl).toBeUndefined();
});

test("email needs both a server and a sender", () => {
  expect(loadConfig(sso).email).toBeUndefined();
  expect(loadConfig({ ...sso, SMTP_URL: "smtp://mail", MAIL_FROM: "a@x.test" }).email).toEqual({ smtpUrl: "smtp://mail", from: "a@x.test" });
  expect(() => loadConfig({ ...sso, SMTP_URL: "smtp://mail" })).toThrow(/MAIL_FROM/);
});
