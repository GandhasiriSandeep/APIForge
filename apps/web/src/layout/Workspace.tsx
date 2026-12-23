import { useMutation } from "@tanstack/react-query";
import { useReducer, useState } from "react";
import { Navigate, NavLink, Route, Routes, useMatch, useNavigate } from "react-router";
import { ActivityView } from "../activity/ActivityView";
import { EnvironmentEditor, type EnvironmentDraft } from "../environments/EnvironmentEditor";
import { EnvironmentPicker } from "../environments/EnvironmentPicker";
import { EnvironmentsPanel } from "../environments/EnvironmentsPanel";
import { useActiveEnvironments, useEnvironments } from "../environments/use-environments";
import { CollectionsPanel } from "../collections/CollectionsPanel";
import { CollectionView } from "../collections/CollectionView";
import { baselineOf, fromContent } from "../collections/content";
import { VersionsView } from "../collections/VersionsView";
import { HistoryPanel } from "../history/HistoryPanel";
import { HistoryView } from "../history/HistoryView";
import { api, type RequestContent, type User } from "../lib/api";
import { reduceTabs } from "../live/reducer";
import { useLive } from "../live/use-live";
import { ListingView } from "../marketplace/ListingView";
import { MarketplacePanel } from "../marketplace/MarketplacePanel";
import { RequestEditor } from "../requests/RequestEditor";
import { fromRunRequest } from "../requests/run-request";
import { initialTabs, savedAs } from "../requests/tabs";
import { TeamsPanel } from "../teams/TeamsPanel";
import { TeamView } from "../teams/TeamView";
import { ActivityIcon, CollectionsIcon, EnvironmentsIcon, HistoryIcon, Logo, MarketplaceIcon, TeamsIcon } from "./icons";

const SECTIONS = [
  { path: "/collections", name: "Collections", Icon: CollectionsIcon },
  { path: "/environments", name: "Environments", Icon: EnvironmentsIcon },
  { path: "/history", name: "History", Icon: HistoryIcon },
  { path: "/teams", name: "Teams", Icon: TeamsIcon },
  { path: "/marketplace", name: "Marketplace", Icon: MarketplaceIcon },
];
const ADMIN_SECTIONS = [{ path: "/activity", name: "Activity", Icon: ActivityIcon }];

export function Workspace({ user, token, onSignOut }: { user: User; token: string; onSignOut: () => void }) {
  const environments = useEnvironments(token);
  const list = environments.data ?? [];
  const [active, setActive] = useActiveEnvironments(user.id, list);
  const [drafts, setDrafts] = useState<Record<number, EnvironmentDraft | undefined>>({});
  const openId = Number(useMatch("/environments/:id")?.params.id);
  const teamId = Number(useMatch("/teams/:id")?.params.id);
  const collectionId = Number(useMatch("/collections/:id")?.params.id);
  const versionsOf = Number(useMatch("/collections/requests/:id/versions")?.params.id);
  const historyId = Number(useMatch("/history/:id")?.params.id);
  const listingId = Number(useMatch("/marketplace/:id")?.params.id);
  const activityOf = Number(useMatch("/teams/:id/activity")?.params.id);
  const showsAllActivity = useMatch("/activity") !== null && user.isPlatformAdmin;
  const open = list.find((e) => e.id === openId);

  const [tabs, dispatch] = useReducer(reduceTabs, undefined, initialTabs);
  const live = useLive(token, user.id, tabs, dispatch);
  const navigate = useNavigate();
  const openRequest = useMutation({
    mutationFn: (id: number) => api.request(token, id),
    onSuccess: (request) => {
      const draft = fromContent(request.content);
      dispatch({ type: "openSaved", saved: savedAs(request, baselineOf(draft)), draft });
      void navigate("/collections");
    },
  });
  const openVersion = useMutation({
    mutationFn: async (content: RequestContent) => ({ content, latest: await api.request(token, versionsOf) }),
    onSuccess: ({ content, latest }) => {
      // Measured against the latest version, so an earlier one shows as unsaved changes.
      const saved = savedAs(latest, baselineOf(fromContent(latest.content)));
      dispatch({ type: "openVersion", saved, draft: fromContent(content) });
      void navigate("/collections");
    },
  });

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
        {[...SECTIONS, ...(user.isPlatformAdmin ? ADMIN_SECTIONS : [])].map(({ path, name, Icon }) => (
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
          <Route
            path="/collections/*"
            element={<CollectionsPanel token={token} onOpen={openRequest.mutate} openError={openRequest.error?.message ?? null} />}
          />
          <Route path="/history/*" element={<HistoryPanel token={token} />} />
          <Route path="/teams/*" element={<TeamsPanel token={token} />} />
          <Route path="/marketplace/*" element={<MarketplacePanel token={token} />} />
          {user.isPlatformAdmin && (
            <Route
              path="/activity"
              element={
                <>
                  <h2>Activity</h2>
                  <p className="muted">Only platform administrators see this section. Owners and admins of a team find its activity on the page of the team.</p>
                </>
              }
            />
          )}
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
      {collectionId > 0 && <CollectionView key={collectionId} token={token} collectionId={collectionId} />}
      {historyId > 0 && (
        <HistoryView
          key={historyId}
          token={token}
          entryId={historyId}
          onOpen={(request) => {
            dispatch({ type: "openDraft", draft: fromRunRequest(request) });
            void navigate("/history");
          }}
        />
      )}
      {activityOf > 0 && <ActivityView key={activityOf} token={token} teamId={activityOf} />}
      {showsAllActivity && <ActivityView key="all" token={token} teamId={null} />}
      {listingId > 0 && (
        <ListingView
          key={listingId}
          token={token}
          collectionId={listingId}
          onOpen={(content) => {
            dispatch({ type: "openDraft", draft: fromContent(content) });
            void navigate("/marketplace");
          }}
        />
      )}
      {versionsOf > 0 && (
        <VersionsView
          key={versionsOf}
          token={token}
          requestId={versionsOf}
          onOpenVersion={openVersion.mutate}
          openError={openVersion.error?.message ?? null}
          onClose={() => void navigate("/collections")}
        />
      )}
      <RequestEditor
        token={token}
        tabs={tabs}
        dispatch={dispatch}
        live={live}
        hidden={open !== undefined || teamId > 0 || collectionId > 0 || versionsOf > 0 || historyId > 0 || listingId > 0 || activityOf > 0 || showsAllActivity}
        environments={list}
        active={active}
        onShowVersions={(id) => void navigate(`/collections/requests/${id}/versions`)}
      />
    </div>
  );
}
