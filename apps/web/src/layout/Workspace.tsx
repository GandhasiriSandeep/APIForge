import { Navigate, NavLink, Route, Routes } from "react-router";
import type { User } from "../lib/api";
import { RequestEditor } from "../requests/RequestEditor";
import { CollectionsIcon, EnvironmentsIcon, HistoryIcon, Logo, MarketplaceIcon, TeamsIcon } from "./icons";

const SECTIONS = [
  { path: "/collections", name: "Collections", Icon: CollectionsIcon, about: "Saved requests, grouped in folders and shared with your team." },
  { path: "/environments", name: "Environments", Icon: EnvironmentsIcon, about: "Sets of variables for development, staging and production." },
  { path: "/history", name: "History", Icon: HistoryIcon, about: "The requests you sent in the last 30 days." },
  { path: "/teams", name: "Teams", Icon: TeamsIcon, about: "The people you share collections and environments with." },
  { path: "/marketplace", name: "Marketplace", Icon: MarketplaceIcon, about: "Collections that other teams have made public." },
];

export function Workspace({ user, token, onSignOut }: { user: User; token: string; onSignOut: () => void }) {
  return (
    <div className="workspace">
      <header className="topbar">
        <Logo size={22} />
        <strong>APIForge</strong>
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
          {SECTIONS.map(({ path, name, about }) => (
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
      {/* Outside the routes, so switching section never loses an open request. */}
      <RequestEditor token={token} />
    </div>
  );
}
