import { useState } from "react";
import { Navigate, NavLink, Route, Routes, useMatch } from "react-router";
import { EnvironmentEditor, type EnvironmentDraft } from "../environments/EnvironmentEditor";
import { EnvironmentPicker } from "../environments/EnvironmentPicker";
import { EnvironmentsPanel } from "../environments/EnvironmentsPanel";
import { useActiveEnvironments, useEnvironments } from "../environments/use-environments";
import type { User } from "../lib/api";
import { RequestEditor } from "../requests/RequestEditor";
import { TeamsPanel } from "../teams/TeamsPanel";
import { TeamView } from "../teams/TeamView";
import { CollectionsIcon, EnvironmentsIcon, HistoryIcon, Logo, MarketplaceIcon, TeamsIcon } from "./icons";

const SECTIONS = [
  { path: "/collections", name: "Collections", Icon: CollectionsIcon, about: "Saved requests, grouped in folders and shared with your team." },
  { path: "/environments", name: "Environments", Icon: EnvironmentsIcon },
  { path: "/history", name: "History", Icon: HistoryIcon, about: "The requests you sent in the last 30 days." },
  { path: "/teams", name: "Teams", Icon: TeamsIcon },
  { path: "/marketplace", name: "Marketplace", Icon: MarketplaceIcon, about: "Collections that other teams have made public." },
];

export function Workspace({ user, token, onSignOut }: { user: User; token: string; onSignOut: () => void }) {
  const environments = useEnvironments(token);
  const list = environments.data ?? [];
  const [active, setActive] = useActiveEnvironments(user.id, list);
  const [drafts, setDrafts] = useState<Record<number, EnvironmentDraft | undefined>>({});
  const openId = Number(useMatch("/environments/:id")?.params.id);
  const teamId = Number(useMatch("/teams/:id")?.params.id);
  const open = list.find((e) => e.id === openId);

  return (
    <div className="workspace">
      <header className="topbar">
        <Logo size={22} />
        <strong>APIForge</strong>
        <EnvironmentPicker environments={list} active={active} onChange={setActive} />
        <span className="topbar-user" title={user.email}>
          {user.displayName ?? user.email}
        </span>
        <button className="button quiet" onClick={onSignOut}>
          Sign out
        </button>
      </header>
      <nav className="rail" aria-label="Sections">
        {SECTIONS.map(({ path, name, Icon }) => (
          <NavLink key={path} to={path}>
            <Icon />
            {name}
          </NavLink>
        ))}
      </nav>
      <aside className="sidebar">
        <Routes>
          <Route
            path="/environments/*"
            element={<EnvironmentsPanel token={token} user={user} environments={environments} hasDraft={(id) => drafts[id] !== undefined} />}
          />
          <Route path="/teams/*" element={<TeamsPanel token={token} />} />
          {SECTIONS.filter((s) => s.about).map(({ path, name, about }) => (
            <Route
              key={path}
              path={path}
              element={
                <>
                  <h2>{name}</h2>
                  <p className="muted">{about}</p>
                  <p className="muted">Not available yet.</p>
                </>
              }
            />
          ))}
          <Route path="*" element={<Navigate to="/collections" replace />} />
        </Routes>
      </aside>
      {open && (
        <EnvironmentEditor
          key={open.id}
          token={token}
          environment={open}
          draft={drafts[open.id]}
          onDraft={(draft) => setDrafts((all) => ({ ...all, [open.id]: draft }))}
        />
      )}
      {teamId > 0 && <TeamView key={teamId} token={token} teamId={teamId} userId={user.id} />}
      <RequestEditor token={token} hidden={open !== undefined || teamId > 0} environments={list} active={active} />
    </div>
  );
}
