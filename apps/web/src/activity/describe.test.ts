import type { ActivityEntry } from "../lib/api";
import { describe as sentence } from "./describe";

const say = (action: string, details: object = {}, subject: string | null = "Orders") => sentence({ id: 1, at: "", action, actor: "Asha", subject, details } as ActivityEntry);

test.each([
  ["team.member_added", { person: "Ben", role: "viewer" }, "added Ben to the team as viewer"],
  ["team.member_removed", { person: "Ben", role: "viewer" }, "removed Ben from the team"],
  ["team.member_removed", { person: "Asha", role: "viewer", self: true }, "left the team"],
  ["team.role_changed", { person: "Ben", from: "viewer", to: "admin" }, "changed the role of Ben from viewer to admin"],
  ["collection.created", { importedFrom: "Postman" }, "created the collection Orders by importing a Postman file"],
  ["collection.created", { forkedFrom: "Shop" }, "created the collection Orders as a fork of Shop"],
  ["collection.created", {}, "created the collection Orders"],
  ["collection.shared", { person: "Ben", permission: "editor" }, "shared the collection Orders with Ben as editor"],
  ["collection.unshared", { team: null, permission: "editor" }, "stopped sharing the collection Orders with someone who no longer exists"],
  ["collection.unshared", { person: "Asha", self: true }, "left the collection Orders"],
  ["collection.request_deleted", { request: "Pay" }, "deleted the request Pay from Orders"],
  ["environment.changed", { added: ["a"], changed: ["b", "c"], removed: [], renamedTo: "EU" }, "changed the environment Orders: renamed to EU, added a, changed b, c"],
  ["secret.used", { keys: ["token"], method: "GET", host: "x.test" }, "used token from Orders in GET x.test"],
  ["channel.added", { type: "slack" }, "added a Slack channel for notifications"],
])("%s %j", (action, details, expected) => {
  expect(say(action, details)).toBe(expected);
});

test("an action this version does not know is still shown", () => {
  expect(say("robot.danced")).toBe("robot.danced Orders");
  expect(say("collection.deleted", {}, null)).toBe("deleted the collection (unknown)");
});
