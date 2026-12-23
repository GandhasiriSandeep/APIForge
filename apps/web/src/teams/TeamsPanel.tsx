import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { NavLink, useNavigate } from "react-router";
import { api } from "../lib/api";
import { teamsKey, useTeams } from "./use-teams";

export function TeamsPanel({ token }: { token: string }) {
  const teams = useTeams(token);
  const [name, setName] = useState("");
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const create = useMutation({
    mutationFn: () => api.createTeam(token, name),
    onSuccess: (team) => {
      setName("");
      void queryClient.invalidateQueries({ queryKey: teamsKey });
      void navigate(`/teams/${team.id}`);
    },
  });

  return (
    <>
      <h2>Teams</h2>
      <form
        className="side-form"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <label htmlFor="new-team">New team</label>
        <input id="new-team" required maxLength={100} placeholder="Payments" value={name} onChange={(e) => setName(e.target.value)} />
        {create.isError && <p role="alert">{create.error.message}</p>}
        <button className="button" disabled={create.isPending}>
          Create
        </button>
      </form>
      {teams.isError && <p role="alert">{teams.error.message}</p>}
      {teams.data?.length === 0 && <p className="muted">You are not in a team yet. Create one, or ask a team’s owner to add you.</p>}
      <ul className="side-list">
        {teams.data?.map((team) => (
          <li key={team.id}>
            <NavLink to={`/teams/${team.id}`}>{team.name}</NavLink>
          </li>
        ))}
      </ul>
    </>
  );
}
