import { z } from "zod";

export type ClaimNames = { id: string; email: string; name: string };

export type SsoAuthConfig = {
  mode: "sso";
  loginUrl: string;
  issuer: string;
  audience: string;
  key: { type: "jwks"; url: string } | { type: "pem"; pem: string };
  claims: ClaimNames;
};
export type DevAuthConfig = { mode: "dev"; secret?: string };

export type Config = {
  port: number;
  logLevel: string;
  databaseUrl: string;
  runnerUrl: string;
  encryptionKey: string;
  auth: SsoAuthConfig | DevAuthConfig;
};

const common = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  LOG_LEVEL: z.string().default("info"),
  DATABASE_URL: z.string(),
  RUNNER_URL: z.url(),
  ENCRYPTION_KEY: z.string(),
});

const devSchema = common.extend({
  AUTH_MODE: z.literal("dev"),
  DEV_JWT_SECRET: z.string().min(32).optional(),
});

const ssoSchema = common.extend({
  AUTH_MODE: z.literal("sso"),
  SSO_LOGIN_URL: z.url(),
  JWT_ISSUER: z.string(),
  JWT_AUDIENCE: z.string(),
  JWT_JWKS_URL: z.url().optional(),
  JWT_PUBLIC_KEY: z.string().optional(),
  JWT_CLAIM_ID: z.string().default("sub"),
  JWT_CLAIM_EMAIL: z.string().default("email"),
  JWT_CLAIM_NAME: z.string().default("name"),
});

const schema = z.discriminatedUnion("AUTH_MODE", [devSchema, ssoSchema]);

export function loadConfig(env: Record<string, string | undefined>): Config {
  // An empty variable in a manifest or .env file means "not set".
  const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value));
  const parsed = schema.safeParse(present);
  if (!parsed.success) throw new Error(`Invalid configuration:\n${z.prettifyError(parsed.error)}`);
  const e = parsed.data;

  return { port: e.PORT, logLevel: e.LOG_LEVEL, databaseUrl: e.DATABASE_URL, runnerUrl: e.RUNNER_URL, encryptionKey: e.ENCRYPTION_KEY, auth: authConfig(e) };
}

function authConfig(e: z.infer<typeof schema>): Config["auth"] {
  if (e.AUTH_MODE === "dev") {
    if (e.NODE_ENV === "production") throw new Error("AUTH_MODE=dev lets anyone sign in and is refused in production");
    return { mode: "dev", secret: e.DEV_JWT_SECRET };
  }

  if (Boolean(e.JWT_JWKS_URL) === Boolean(e.JWT_PUBLIC_KEY)) {
    throw new Error("Set exactly one of JWT_JWKS_URL or JWT_PUBLIC_KEY");
  }
  return {
    mode: "sso",
    loginUrl: e.SSO_LOGIN_URL,
    issuer: e.JWT_ISSUER,
    audience: e.JWT_AUDIENCE,
    key: e.JWT_JWKS_URL ? { type: "jwks", url: e.JWT_JWKS_URL } : { type: "pem", pem: e.JWT_PUBLIC_KEY! },
    claims: { id: e.JWT_CLAIM_ID, email: e.JWT_CLAIM_EMAIL, name: e.JWT_CLAIM_NAME },
  };
}
