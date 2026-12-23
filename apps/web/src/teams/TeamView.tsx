import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { environmentsKey } from "../environments/use-environments";
import { ConfirmButton } from "../layout/ConfirmButton";
import { api, type Member, type Role, type TeamDetails } from "../lib/api";
import { teamKey, teamsKey } from "./use-teams";

const ROLES: { role: Role; name: string }[] = [
  { role: "owner", name: "Owner" },
  { role: "admin", name: "Admin" },
  { role: "member", name: "Member" },
  { role: "viewer", name: "Viewer" },
];
const nameOf = (person: Member) => person.displayName ?? person.email;

export function TeamView({ token, teamId, userId }: { token: string; teamId: number; userId: number }) {
  const team = useQuery({ queryKey: teamKey(teamId), queryFn: () => api.team(token, teamId) });
  return (
    <main className="detail">
      {team.isPending && <p className="muted">Loading…</p>}
      {team.data ? <Team token={token} team={team.data} userId={userId} /> : team.isError && <p role="alert">{team.error.message}</p>}
    </main>
  );
}

function Team({ token, team, userId }: { token: string; team: TeamDetails; userId: number }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const isOwner = team.role === "owner";
  const isManager = isOwner || team.role === "admin";
  // The server applies the same rule: only owners may touch owners.
  const grantable = ROLES.filter((r) => isOwner || r.role !== "owner");

  // One mutation for every change, so that one message and one busy state cover them all.
  const change = useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    // Your own role may have changed, and with it what you can do elsewhere.
    onSuccess: () => Promise.all([teamsKey, environmentsKey].map((queryKey) => queryClient.invalidateQueries({ queryKey }))),
  });
  const leave = useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSuccess: async () => {
      await navigate("/teams");
      queryClient.removeQueries({ queryKey: teamKey(team.id) });
      await Promise.all([teamsKey, environmentsKey].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
    },
  });
  const show = (updated: TeamDetails) => queryClient.setQueryData(teamKey(team.id), updated);
  const reload = () => queryClient.invalidateQueries({ queryKey: teamKey(team.id) });
  const busy = change.isPending || leave.isPending;
  const error = change.error ?? leave.error;

  return (
    <>
      <TeamName key={team.name} name={team.name} editable={isManager} busy={busy} onRename={(name) => change.mutate(() => api.renameTeam(token, team.id, name).then(reload))} />
      {error && <p role="alert">{error.message}</p>}

      <h2>People</h2>
      {isManager && <AddMember roles={grantable} busy={busy} onAdd={async (email, role) => change.mutateAsync(async () => show(await api.addMember(token, team.id, email, role)))} />}
      <table className="members">
        <tbody>
          {team.members.map((person) => {
            const editable = isManager && (isOwner || person.role !== "owner");
            return (
              <tr key={person.userId}>
                <td>
                  <div>
                    {nameOf(person)}
                    {person.userId === userId && <span className="muted"> (you)</span>}
                  </div>
                  {person.displayName && <div className="muted">{person.email}</div>}
                </td>
                <td>
                  {editable ? (
                    <select
                      aria-label={`Role of ${nameOf(person)}`}
                      disabled={busy}
                      value={person.role}
                      onChange={(e) => {
                        const role = e.target.value as Role;
                        change.mutate(async () => show(await api.setRole(token, team.id, person.userId, role)));
                      }}
                    >
                      {grantable.map((r) => (
                        <option key={r.role} value={r.role}>
                          {r.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    ROLES.find((r) => r.role === person.role)!.name
                  )}
                  {editable && person.userId !== userId && (
                    <button className="button quiet" aria-label={`Remove ${nameOf(person)}`} disabled={busy} onClick={() => change.mutate(() => api.removeMember(token, team.id, person.userId).then(reload))}>
                      Remove
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="muted note">
        Members use and edit what the team shares. Viewers only use it. Admins also manage people, and owners can delete the team.
      </p>

      <div className="detail-actions">
        <ConfirmButton label="Leave team" confirmLabel={`Leave ${team.name}`} disabled={busy} onConfirm={() => leave.mutate(() => api.removeMember(token, team.id, userId))} />
        {isOwner && <ConfirmButton label="Delete team" confirmLabel={`Delete ${team.name}`} disabled={busy} onConfirm={() => leave.mutate(() => api.deleteTeam(token, team.id))} />}
      </div>
    </>
  );
}

function TeamName({ name, editable, busy, onRename }: { name: string; editable: boolean; busy: boolean; onRename: (name: string) => void }) {
  const [draft, setDraft] = useState(name);
  if (!editable) return <h1>{name}</h1>;
  return (
    <form
      className="detail-title"
      onSubmit={(e) => {
        e.preventDefault();
        onRename(draft);
      }}
    >
      <input aria-label="Team name" required maxLength={100} value={draft} onChange={(e) => setDraft(e.target.value)} />
      <button className="button" disabled={busy || draft.trim() === name}>
        Rename
      </button>
    </form>
  );
}

function AddMember({ roles, busy, onAdd }: { roles: typeof ROLES; busy: boolean; onAdd: (email: string, role: Role) => Promise<unknown> }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("member");
  return (
    <form
      className="detail-form"
      onSubmit={(e) => {
        e.preventDefault();
        // The team view shows a failure; keep the address so it can be corrected.
        onAdd(email, role).then(() => setEmail(""), () => {});
      }}
    >
      <label htmlFor="add-member">Add by email</label>
      <input id="add-member" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      <select aria-label="Role of the new member" value={role} onChange={(e) => setRole(e.target.value as Role)}>
        {roles.map((r) => (
          <option key={r.role} value={r.role}>
            {r.name}
          </option>
        ))}
      </select>
      <button className="button" disabled={busy}>
        Add
      </button>
    </form>
  );
}
