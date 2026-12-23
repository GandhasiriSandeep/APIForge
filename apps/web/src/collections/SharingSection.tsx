import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, type Collection, type NewPermission, type Permission } from "../lib/api";
import { useTeams } from "../teams/use-teams";

const LEVELS: { level: Permission["permission"]; name: string }[] = [
  { level: "viewer", name: "Viewer" },
  { level: "editor", name: "Editor" },
  { level: "admin", name: "Admin" },
];

type Props = { token: string; collection: Collection; busy: boolean; change: (action: () => Promise<unknown>) => Promise<unknown> };

/** Who may use one collection, besides the team or person it belongs to. */
export function SharingSection({ token, collection, busy, change }: Props) {
  const queryClient = useQueryClient();
  const queryKey = ["permissions", collection.id];
  const permissions = useQuery({ queryKey, queryFn: () => api.permissions(token, collection.id) });
  const grant = (input: NewPermission) => change(async () => queryClient.setQueryData(queryKey, await api.grantPermission(token, collection.id, input)));
  const revoke = (id: number) => change(() => api.revokePermission(token, collection.id, id).then(() => queryClient.invalidateQueries({ queryKey })));
  // The view around this shows a failure.
  const ignore = () => {};

  return (
    <>
      <h2>Sharing</h2>
      <p className="muted">
        {collection.teamName ? `Everyone in ${collection.teamName} can use this collection.` : "Only you can use this collection, unless you share it."} Viewers use it, editors
        also change it, and admins also share and delete it.
      </p>
      <ShareForm token={token} ownTeamId={collection.teamId} busy={busy} onShare={grant} />
      {permissions.isError && <p role="alert">{permissions.error.message}</p>}
      <table className="members">
        <tbody>
          {permissions.data?.map((p) => (
            <tr key={p.id}>
              <td>
                <div>
                  {p.name}
                  {p.kind === "team" && <span className="muted"> (team)</span>}
                </div>
                {p.email && p.email !== p.name && <div className="muted">{p.email}</div>}
              </td>
              <td>
                <select
                  aria-label={`Permission of ${p.name}`}
                  disabled={busy}
                  value={p.permission}
                  onChange={(e) => {
                    const permission = e.target.value as Permission["permission"];
                    grant(p.email ? { email: p.email, permission } : { teamId: p.teamId!, permission }).catch(ignore);
                  }}
                >
                  <LevelOptions />
                </select>
                <button className="button quiet" aria-label={`Stop sharing with ${p.name}`} disabled={busy} onClick={() => void revoke(p.id).catch(ignore)}>
                  Remove
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function ShareForm({ token, ownTeamId, busy, onShare }: { token: string; ownTeamId: number | null; busy: boolean; onShare: (input: NewPermission) => Promise<unknown> }) {
  const [target, setTarget] = useState("person");
  const [email, setEmail] = useState("");
  const [permission, setPermission] = useState<Permission["permission"]>("viewer");
  const teams = (useTeams(token).data ?? []).filter((t) => t.id !== ownTeamId);
  return (
    <form
      className="detail-form"
      onSubmit={(e) => {
        e.preventDefault();
        // The view shows a failure; keep the address so it can be corrected.
        onShare(target === "person" ? { email, permission } : { teamId: Number(target), permission }).then(() => setEmail(""), () => {});
      }}
    >
      {teams.length > 0 && (
        <select aria-label="Person or team" value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="person">Person</option>
          {teams.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      )}
      {target === "person" && (
        <>
          <label htmlFor="share-with">Share with</label>
          <input id="share-with" type="email" required placeholder="Work email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </>
      )}
      <select aria-label="Permission for them" value={permission} onChange={(e) => setPermission(e.target.value as Permission["permission"])}>
        <LevelOptions />
      </select>
      <button className="button" disabled={busy}>
        Share
      </button>
    </form>
  );
}

function LevelOptions() {
  return LEVELS.map(({ level, name }) => (
    <option key={level} value={level}>
      {name}
    </option>
  ));
}
