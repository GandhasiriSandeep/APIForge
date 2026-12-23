import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { NavLink, useNavigate } from "react-router";
import { api, type Environment, type NewEnvironment, type User } from "../lib/api";
import { environmentsKey, type EnvironmentsQuery } from "./use-environments";

type Props = { token: string; user: User; environments: EnvironmentsQuery; hasDraft: (id: number) => boolean };

/** The sidebar list, grouped by who can see each environment. */
export function EnvironmentsPanel({ token, user, environments, hasDraft }: Props) {
  const list = environments.data ?? [];
  const groups = Map.groupBy(list, (e) => (e.scope === "team" ? e.teamName! : e.scope === "personal" ? "Personal" : "Global"));

  return (
    <>
      <h2>Environments</h2>
      {environments.isError && <p role="alert">{environments.error.message}</p>}
      {environments.data && (
        <>
          <NewEnvironmentForm token={token} canAddGlobal={user.isPlatformAdmin && !groups.has("Global")} />
          {list.length === 0 && <p className="muted">An environment holds variables. Write {"{{name}}"} in a request to use one.</p>}
        </>
      )}
      {[...groups].map(([title, members]) => (
        <section key={title}>
          <h3>{title}</h3>
          <ul className="env-list">
            {members.map((e) => (
              <li key={e.id}>
                <NavLink to={`/environments/${e.id}`}>
                  {e.name}
                  {hasDraft(e.id) && <span className="muted"> Unsaved</span>}
                </NavLink>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

function NewEnvironmentForm({ token, canAddGlobal }: { token: string; canAddGlobal: boolean }) {
  const [name, setName] = useState("");
  const [owner, setOwner] = useState("personal");
  const teams = useQuery({ queryKey: ["teams"], queryFn: () => api.teams(token) });
  const editableTeams = (teams.data ?? []).filter((t) => t.role !== "viewer");
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const create = useMutation({
    mutationFn: (input: NewEnvironment) => api.createEnvironment(token, input),
    onSuccess: (created) => {
      queryClient.setQueryData<Environment[]>(environmentsKey, (all = []) => [...all, created]);
      setName("");
      setOwner("personal");
      void navigate(`/environments/${created.id}`);
    },
  });

  return (
    <form
      className="new-env"
      onSubmit={(e) => {
        e.preventDefault();
        create.mutate(owner === "personal" || owner === "global" ? { name, scope: owner } : { name, scope: "team", teamId: Number(owner) });
      }}
    >
      <label htmlFor="new-environment">New environment</label>
      <input id="new-environment" required maxLength={255} placeholder="Staging" value={name} onChange={(e) => setName(e.target.value)} />
      {(editableTeams.length > 0 || canAddGlobal) && (
        <select aria-label="Who can use it" value={owner} onChange={(e) => setOwner(e.target.value)}>
          <option value="personal">Only me</option>
          {editableTeams.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
          {canAddGlobal && <option value="global">Everyone</option>}
        </select>
      )}
      {create.isError && <p role="alert">{create.error.message}</p>}
      <button className="button" disabled={create.isPending}>
        Create
      </button>
    </form>
  );
}
