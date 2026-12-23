import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const VERSION = "v1";
const TAG_BYTES = 16;

export type SecretBox = {
  /** Encrypts `text`. `context` names where it belongs; it must be the same to open it. */
  seal(text: string, context: string): string;
  open(sealed: string, context: string): string;
};

/** AES-256-GCM with a random nonce, stored as `v1.<nonce>.<tag>.<ciphertext>`. */
export function createSecretBox(base64Key: string): SecretBox {
  const key = Buffer.from(base64Key, "base64");
  if (key.length !== 32) throw new Error("ENCRYPTION_KEY must be 32 bytes in base64. Make one with: openssl rand -base64 32");

  return {
    seal(text, context) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", key, nonce).setAAD(Buffer.from(context));
      const ciphertext = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
      return [VERSION, ...[nonce, cipher.getAuthTag(), ciphertext].map((b) => b.toString("base64"))].join(".");
    },
    open(sealed, context) {
      const [version, ...parts] = sealed.split(".");
      const [nonce, tag, ciphertext] = parts.map((p) => Buffer.from(p, "base64"));
      if (version !== VERSION || !nonce || !tag || !ciphertext) throw new Error("Not a sealed value");
      const decipher = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG_BYTES }).setAAD(Buffer.from(context)).setAuthTag(tag);
      return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    },
  };
}
