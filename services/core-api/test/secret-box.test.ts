import { randomBytes } from "node:crypto";
import { expect, test } from "vitest";
import { createSecretBox } from "../src/environments/secret-box.js";

const key = randomBytes(32).toString("base64");

test("opens what it sealed, and never seals the same way twice", () => {
  const box = createSecretBox(key);
  const a = box.seal("pä$$", "env:1");
  expect(a).not.toContain("pä$$");
  expect(box.seal("pä$$", "env:1")).not.toBe(a);
  expect(box.open(a, "env:1")).toBe("pä$$");
  expect(box.open(box.seal("", "env:1"), "env:1")).toBe("");
});

test("refuses another key, another context and altered text", () => {
  const box = createSecretBox(key);
  const sealed = box.seal("secret", "env:1");
  expect(() => createSecretBox(randomBytes(32).toString("base64")).open(sealed, "env:1")).toThrow();
  expect(() => box.open(sealed, "env:2")).toThrow();
  const [v, iv, tag, text] = sealed.split(".");
  expect(() => box.open([v, iv, tag, Buffer.from("SECRET").toString("base64")].join("."), "env:1")).toThrow();
  expect(() => box.open([v, iv, tag!.slice(0, 6), text].join("."), "env:1")).toThrow();
});

test("needs a 32-byte key", () => {
  expect(() => createSecretBox("short")).toThrow(/32 bytes/);
});
