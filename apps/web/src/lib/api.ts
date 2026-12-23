import type { Method } from "../requests/tabs";

export type User = {
  id: number;
  email: string;
  displayName: string | null;
  avatarUrl: string | null;
  isPlatformAdmin: boolean;
};
export type PublicConfig = { authMode: "dev" } | { authMode: "sso"; ssoLoginUrl: string };

type Pair = { key: string; value: string };
type Auth =
  | { type: "none" }
  | { type: "bearer"; token: string }
  | { type: "basic"; username: string; password: string }
  | { type: "apikey"; key: string; value: string; in: "header" | "query" };
/** `data` is base64. History has only the name and type. */
export type Upload = { name: string; type: string; data?: string };
export type GrpcTarget = { service: string; method: string; /** When empty, the server describes its own methods. */ protos: { name: string; content: string }[] };
export type GrpcService = { name: string; methods: { name: string; clientStreaming: boolean; serverStreaming: boolean; /** A message to fill in. */ example: string }[] };
export type DescribeRequest = Pick<RunRequest, "url" | "headers" | "auth" | "environments"> & Pick<GrpcTarget, "protos">;
export type RunRequest = {
  method: string;
  url: string;
  headers: Pair[];
  auth: Auth;
  /** The active environments. The global one always applies. */
  environments: ActiveEnvironments;
  body:
    | { type: "none" }
    | { type: "json" | "raw"; content: string }
    | { type: "urlencoded"; fields: Pair[] }
    | { type: "form-data"; fields: (Pair | { key: string; file: Upload })[] }
    | { type: "binary"; file: Upload };
  /** Only when `method` is GRPC. Then `url` is host:port, and `headers` are the metadata. */
  grpc?: GrpcTarget;
};
export type RunResponse = {
  outcome: "response";
  /** Missing for HTTP. */
  protocol?: "grpc";
  /** What a gRPC server said about an error. */
  message?: string;
  status: number;
  statusText: string;
  headers: Pair[];
  body: { encoding: "utf8" | "base64"; data: string };
  truncated: boolean;
  sizeBytes: number;
  timeMs: number;
  url: string;
  redirects: number;
};
export type RunResult = RunResponse | { outcome: "error"; code: string; message: string; timeMs: number };

export type ActiveEnvironments = { personalId: number | null; teamId: number | null };
export type Environment = {
  id: number;
  name: string;
  scope: "personal" | "team" | "global";
  teamId: number | null;
  teamName: string | null;
  canEdit: boolean;
  /** `value` is null for a secret, which the server never sends back. */
  variables: { id: number; key: string; value: string | null; isSecret: boolean }[];
};
export type NewEnvironment = { name: string } & ({ scope: "personal" | "global" } | { scope: "team"; teamId: number });
/** Leaving out `value` keeps the stored value of the secret with that `id`. */
export type EnvironmentContent = { name: string; variables: { id?: number; key: string; value?: string; isSecret: boolean }[] };
export type Role = "owner" | "admin" | "member" | "viewer";
export type Team = { id: number; name: string; /** The signed-in person's own role. */ role: Role };
export type Member = { userId: number; email: string; displayName: string | null; role: Role };
export type TeamDetails = Team & { members: Member[] };
export type ActivityKind = "changes" | "secrets";
export type ActivityEntry = {
  id: number;
  at: string;
  /** null when the server did it by itself. */
  actor: string | null;
  action: string;
  /** The name that the team, collection or environment had at the time. */
  subject: string | null;
  /** What else is known, depending on the action. */
  details: {
    [key in "role" | "from" | "to" | "type" | "importedFrom" | "forkedFrom" | "request" | "folder" | "permission" | "as" | "renamedTo" | "method" | "host"]?: string;
  } & { person?: string | null; team?: string | null; self?: boolean; added?: string[]; changed?: string[]; removed?: string[]; keys?: string[] };
};
export type Channel = {
  id: number;
  type: "email" | "slack";
  /** The address, or the end of the webhook, which is itself a secret. */
  label: string;
  isEnabled: boolean;
  lastDelivery: { status: "pending" | "sent" | "failed"; error: string | null; at: string } | null;
};

type Row = Pair & { enabled: boolean };
export type RequestContent = {
  method: Method;
  url: string;
  params: Row[];
  headers: Row[];
  auth: Auth;
  body:
    | { type: "none" }
    | { type: "json" | "raw"; content: string }
    | { type: "urlencoded"; fields: Row[] }
    | { type: "form-data"; fields: (Row & { isFile: boolean })[] }
    | { type: "binary"; fileName: string };
  grpc?: GrpcTarget;
};
/** The parts of a request that are edited together. The last write to each wins. */
export type LiveFields = Pick<RequestContent, "method" | "headers" | "auth" | "body"> & { url: Pick<RequestContent, "url" | "params">; grpc: GrpcTarget };
export type LivePerson = { userId: number; name: string };
export type LiveMessage =
  | { type: "opened"; requestId: number; version: number; fields: Partial<LiveFields>; people: LivePerson[] }
  | { type: "people"; requestId: number; people: LivePerson[] }
  | { type: "edit"; requestId: number; fields: Partial<LiveFields>; by: LivePerson; mine: boolean }
  | { type: "saved"; requestId: number; version: number; by: LivePerson }
  /** The request is gone, or may not be opened or edited. */
  | { type: "denied"; requestId: number }
  | { type: "changed"; collectionId: number };
export type Permission = {
  id: number;
  kind: "user" | "team";
  name: string;
  /** null for a team. */
  email: string | null;
  /** null for a person. */
  teamId: number | null;
  permission: "viewer" | "editor" | "admin";
};
export type NewPermission = { permission: Permission["permission"] } & ({ email: string } | { teamId: number });
export type Collection = {
  id: number;
  name: string;
  teamId: number | null;
  teamName: string | null;
  /** Whose personal collection this is. null when it is one's own or a team's. */
  ownerName: string | null;
  access: Permission["permission"];
  canEdit: boolean;
  forkedFromId: number | null;
  /** Whether it was shared with this person directly, which they can give up. */
  canLeave: boolean;
  folders: { id: number; parentId: number | null; name: string }[];
  requests: { id: number; folderId: number | null; name: string; method: Method; version: number }[];
};
/** A collection as everyone sees it once it is published. */
export type Listing = { id: number; name: string; description: string | null; /** A team or a person. */ owner: string };
export type ListingDetails = Listing & Pick<Collection, "folders" | "requests">;
export type Publication = { isPublic: boolean; description: string | null };
export type FileWarning = { message: string; requests: string[] };
export type ImportResult = {
  id: number;
  name: string;
  folderCount: number;
  requestCount: number;
  /** The environment made for the collection's variables, if it had any. */
  environmentName: string | null;
  /** What could not be brought over, and the requests it concerns. */
  warnings: FileWarning[];
};
export type SavedRequest = {
  id: number;
  collectionId: number;
  name: string;
  canEdit: boolean;
  content: RequestContent;
  version: { number: number; comment: string; isBreakingChange: boolean; createdBy: string; createdAt: string };
};

export type VersionSummary = SavedRequest["version"] & { commentCount: number };
export type VersionComment = { id: number; body: string; author: string; isMine: boolean; createdAt: string };
export type VersionDetails = { number: number; content: RequestContent; comments: VersionComment[] };

export type HistoryEntry = {
  id: number;
  method: Method;
  /** With every variable filled in and secret values masked. */
  url: string;
  /** null when no response arrived. */
  status: number | null;
  timeMs: number | null;
  executedAt: string;
};
export type HistoryDetails = HistoryEntry & {
  /** As it was typed, with its {{variables}}. */
  request: Omit<RunRequest, "environments" | "method"> & { method: Method };
  leftOut: ("credentials" | "body" | "files" | "protos")[];
  environments: { scope: Environment["scope"]; name: string }[];
  /** `value` is null for a secret. */
  variables: { key: string; value: string | null }[];
  result: RunResult;
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

type Options = { token?: string; method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown; signal?: AbortSignal };

async function call<T>(path: string, { token, body, signal, method = body === undefined ? "GET" : "POST" }: Options = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";

  const res = await fetch(`/api/v1${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  // A proxy in front of the API may answer with something other than JSON.
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data?.error?.message ?? `The server answered with ${res.status}`);
  return data as T;
}

export const api = {
  config: () => call<PublicConfig>("/config"),
  devToken: (email: string) => call<{ token: string }>("/dev/token", { body: { email } }),
  me: (token: string) => call<User>("/me", { token }),
  run: (token: string, body: RunRequest, signal: AbortSignal) => call<RunResult>("/runs", { token, body, signal }),
  describeGrpc: (token: string, body: DescribeRequest) =>
    call<{ outcome: "described"; services: GrpcService[] } | { outcome: "error"; message: string }>("/grpc/describe", { token, body }),

  history: (token: string, before: number | null) =>
    call<{ entries: HistoryEntry[]; nextBefore: number | null }>(`/history${before === null ? "" : `?before=${before}`}`, { token }),
  historyEntry: (token: string, id: number) => call<HistoryDetails>(`/history/${id}`, { token }),
  deleteHistoryEntry: (token: string, id: number) => call<null>(`/history/${id}`, { token, method: "DELETE" }),
  clearHistory: (token: string) => call<null>("/history", { token, method: "DELETE" }),

  teams: (token: string) => call<Team[]>("/teams", { token }),
  team: (token: string, id: number) => call<TeamDetails>(`/teams/${id}`, { token }),
  createTeam: (token: string, name: string) => call<Team>("/teams", { token, body: { name } }),
  renameTeam: (token: string, id: number, name: string) => call<Team>(`/teams/${id}`, { token, method: "PATCH", body: { name } }),
  deleteTeam: (token: string, id: number) => call<null>(`/teams/${id}`, { token, method: "DELETE" }),
  addMember: (token: string, id: number, email: string, role: Role) => call<TeamDetails>(`/teams/${id}/members`, { token, body: { email, role } }),
  setRole: (token: string, id: number, userId: number, role: Role) =>
    call<TeamDetails>(`/teams/${id}/members/${userId}`, { token, method: "PUT", body: { role } }),
  removeMember: (token: string, id: number, userId: number) => call<null>(`/teams/${id}/members/${userId}`, { token, method: "DELETE" }),

  /** Of the whole server when `teamId` is null. */
  activity: (token: string, teamId: number | null, show: ActivityKind, before: number | null) =>
    call<{ entries: ActivityEntry[]; nextBefore: number | null }>(
      `${teamId === null ? "" : `/teams/${teamId}`}/activity?show=${show}${before === null ? "" : `&before=${before}`}`,
      { token },
    ),
  channels: (token: string, teamId: number) => call<{ emailAvailable: boolean; channels: Channel[] }>(`/teams/${teamId}/channels`, { token }),
  addChannel: (token: string, teamId: number, type: Channel["type"], target: string) =>
    call<{ id: number }>(`/teams/${teamId}/channels`, { token, body: { type, target } }),
  setChannelEnabled: (token: string, teamId: number, id: number, isEnabled: boolean) =>
    call<null>(`/teams/${teamId}/channels/${id}`, { token, method: "PATCH", body: { isEnabled } }),
  removeChannel: (token: string, teamId: number, id: number) => call<null>(`/teams/${teamId}/channels/${id}`, { token, method: "DELETE" }),
  testChannel: (token: string, teamId: number, id: number) => call<null>(`/teams/${teamId}/channels/${id}/test`, { token, method: "POST" }),

  collections: (token: string) => call<Collection[]>("/collections", { token }),
  createCollection: (token: string, name: string, teamId: number | null) => call<{ id: number }>("/collections", { token, body: { name, teamId } }),
  importCollection: (token: string, teamId: number | null, file: string) =>
    call<ImportResult>("/collections/import", { token, body: { teamId, file } }),
  renameCollection: (token: string, id: number, name: string) => call<null>(`/collections/${id}`, { token, method: "PATCH", body: { name } }),
  deleteCollection: (token: string, id: number) => call<null>(`/collections/${id}`, { token, method: "DELETE" }),
  forkCollection: (token: string, id: number, name: string, teamId: number | null) =>
    call<{ id: number }>(`/collections/${id}/fork`, { token, body: { name, teamId } }),
  /** A file for Postman. */
  exportCollection: (token: string, id: number) => call<object>(`/collections/${id}/export`, { token }),
  exportOpenApi: (token: string, id: number) => call<{ file: object; warnings: FileWarning[] }>(`/collections/${id}/export/openapi`, { token }),
  permissions: (token: string, id: number) => call<Permission[]>(`/collections/${id}/permissions`, { token }),
  /** Also changes the permission of someone who already has one. */
  grantPermission: (token: string, id: number, body: NewPermission) => call<Permission[]>(`/collections/${id}/permissions`, { token, body }),
  revokePermission: (token: string, id: number, permissionId: number | "me") =>
    call<null>(`/collections/${id}/permissions/${permissionId}`, { token, method: "DELETE" }),
  publication: (token: string, id: number) => call<Publication>(`/collections/${id}/publication`, { token }),
  publish: (token: string, id: number, description: string | null) =>
    call<null>(`/collections/${id}/publication`, { token, method: "PUT", body: { description } }),
  unpublish: (token: string, id: number) => call<null>(`/collections/${id}/publication`, { token, method: "DELETE" }),
  marketplace: (token: string, search: string) =>
    call<{ collections: (Listing & { requestCount: number })[]; hasMore: boolean }>(`/marketplace?q=${encodeURIComponent(search)}`, { token }),
  listing: (token: string, id: number) => call<ListingDetails>(`/marketplace/${id}`, { token }),
  listedRequest: (token: string, id: number) => call<{ name: string; content: RequestContent }>(`/marketplace/requests/${id}`, { token }),
  addFolder: (token: string, collectionId: number, name: string, parentId: number | null) =>
    call<{ id: number }>(`/collections/${collectionId}/folders`, { token, body: { name, parentId } }),
  moveFolder: (token: string, id: number, parentId: number | null) => call<null>(`/folders/${id}`, { token, method: "PATCH", body: { parentId } }),
  renameFolder: (token: string, id: number, name: string) => call<null>(`/folders/${id}`, { token, method: "PATCH", body: { name } }),
  deleteFolder: (token: string, id: number) => call<null>(`/folders/${id}`, { token, method: "DELETE" }),

  request: (token: string, id: number) => call<SavedRequest>(`/requests/${id}`, { token }),
  addRequest: (token: string, collectionId: number, body: { name: string; folderId: number | null; content: RequestContent; comment: string }) =>
    call<SavedRequest>(`/collections/${collectionId}/requests`, { token, body }),
  saveVersion: (token: string, id: number, body: { content: RequestContent; comment: string; isBreakingChange: boolean }) =>
    call<SavedRequest>(`/requests/${id}/versions`, { token, body }),
  versions: (token: string, id: number) => call<VersionSummary[]>(`/requests/${id}/versions`, { token }),
  version: (token: string, id: number, number: number) => call<VersionDetails>(`/requests/${id}/versions/${number}`, { token }),
  addComment: (token: string, id: number, number: number, body: string) =>
    call<{ id: number }>(`/requests/${id}/versions/${number}/comments`, { token, body: { body } }),
  deleteComment: (token: string, id: number, number: number, commentId: number) =>
    call<null>(`/requests/${id}/versions/${number}/comments/${commentId}`, { token, method: "DELETE" }),
  moveRequest: (token: string, id: number, folderId: number | null) => call<null>(`/requests/${id}`, { token, method: "PATCH", body: { folderId } }),
  renameRequest: (token: string, id: number, name: string) => call<null>(`/requests/${id}`, { token, method: "PATCH", body: { name } }),
  deleteRequest: (token: string, id: number) => call<null>(`/requests/${id}`, { token, method: "DELETE" }),

  environments: (token: string) => call<Environment[]>("/environments", { token }),
  createEnvironment: (token: string, body: NewEnvironment) => call<Environment>("/environments", { token, body }),
  saveEnvironment: (token: string, id: number, body: EnvironmentContent) =>
    call<Environment>(`/environments/${id}`, { token, method: "PUT", body }),
  deleteEnvironment: (token: string, id: number) => call<null>(`/environments/${id}`, { token, method: "DELETE" }),
};
