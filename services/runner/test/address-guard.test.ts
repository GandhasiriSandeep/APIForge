import { expect, test } from "vitest";
import { createAddressGuard } from "../src/address-guard.js";

test("public addresses are allowed", () => {
  const guard = createAddressGuard([]);
  for (const ip of ["8.8.8.8", "172.15.0.1", "172.32.0.1", "2606:4700::1111"]) expect(guard.isAllowed(ip), ip).toBe(true);
});

test("private, local and metadata addresses are blocked", () => {
  const guard = createAddressGuard([]);
  const blocked = [
    "127.0.0.1", "0.0.0.0", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "224.0.0.1",
    "::1", "::", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:a9fe:a9fe", "64:ff9b::7f00:1",
  ];
  for (const ip of blocked) expect(guard.isAllowed(ip), ip).toBe(false);
});

test("listed ranges are opened, and only those", () => {
  const guard = createAddressGuard(["10.20.0.0/16", "::1/128"]);
  expect(guard.isAllowed("10.20.3.4")).toBe(true);
  expect(guard.isAllowed("::ffff:10.20.3.4")).toBe(true);
  expect(guard.isAllowed("::1")).toBe(true);
  expect(guard.isAllowed("10.21.0.1")).toBe(false);
});

test("a malformed range is refused at startup", () => {
  expect(() => createAddressGuard(["10.0.0.0"])).toThrow(/10\.0\.0\.0/);
  expect(() => createAddressGuard(["nope/8"])).toThrow(/nope/);
});
