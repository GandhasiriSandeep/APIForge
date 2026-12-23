import type { ActivityEntry } from "../lib/api";

/** What the person did, to follow their name. */
export function describe({ action, subject, details: d }: ActivityEntry): string {
  const name = subject ?? "(unknown)";
  const whom = d.person ?? d.team ?? "someone who no longer exists";
  switch (action) {
    case "team.created":
      return `created the team ${name}`;
    case "team.renamed":
      return `renamed the team ${name} to ${d.to}`;
    case "team.deleted":
      return `deleted the team ${name}`;
    case "team.member_added":
      return `added ${whom} to the team as ${d.role}`;
    case "team.member_removed":
      return d.self ? "left the team" : `removed ${whom} from the team`;
    case "team.role_changed":
      return `changed the role of ${whom} from ${d.from} to ${d.to}`;
    case "channel.added":
      return `added ${CHANNELS[d.type!] ?? "a channel"} for notifications`;
    case "channel.removed":
      return `removed ${CHANNELS[d.type!] ?? "a channel"} for notifications`;
    case "collection.created":
      return `created the collection ${name}${d.importedFrom ? ` by importing a ${d.importedFrom} file` : ""}${d.forkedFrom ? ` as a fork of ${d.forkedFrom}` : ""}`;
    case "collection.renamed":
      return `renamed the collection ${name} to ${d.to}`;
    case "collection.deleted":
      return `deleted the collection ${name}`;
    case "collection.request_deleted":
      return `deleted the request ${d.request} from ${name}`;
    case "collection.folder_deleted":
      return `deleted the folder ${d.folder} from ${name}`;
    case "collection.shared":
      return `shared the collection ${name} with ${whom} as ${d.permission}`;
    case "collection.unshared":
      return d.self ? `left the collection ${name}` : `stopped sharing the collection ${name} with ${whom}`;
    case "collection.forked":
      return `forked the collection ${name} as ${d.as}`;
    case "collection.exported":
      return `exported the collection ${name}`;
    case "collection.published":
      return `published the collection ${name} in the marketplace`;
    case "collection.unpublished":
      return `took the collection ${name} out of the marketplace`;
    case "environment.created":
      return `created the environment ${name}`;
    case "environment.deleted":
      return `deleted the environment ${name}`;
    case "environment.changed":
      return `changed the environment ${name}: ${changes(d)}`;
    case "secret.used":
      return `used ${d.keys?.join(", ")} from ${name} in ${d.method} ${d.host}`;
    default:
      return `${action} ${name}`;
  }
}

const CHANNELS: Record<string, string> = { slack: "a Slack channel", email: "an email address" };

function changes({ renamedTo, added, changed, removed }: ActivityEntry["details"]) {
  const lists = Object.entries({ added, changed, removed }).filter(([, keys]) => keys?.length);
  return [...(renamedTo ? [`renamed to ${renamedTo}`] : []), ...lists.map(([verb, keys]) => `${verb} ${keys!.join(", ")}`)].join(", ");
}
