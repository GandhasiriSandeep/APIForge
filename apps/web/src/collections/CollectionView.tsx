import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { ConfirmButton } from "../layout/ConfirmButton";
import { NameForm } from "../layout/NameForm";
import { api, type Collection } from "../lib/api";
import { ExportSection } from "./ExportSection";
import { ForkForm } from "./ForkForm";
import { PublishSection } from "../marketplace/PublishSection";
import { SharingSection } from "./SharingSection";
import { collectionsKey, folderPaths, useCollections } from "./use-collections";

/** Where a collection is organized, shared and forked, as far as the person may. */
export function CollectionView({ token, collectionId }: { token: string; collectionId: number }) {
  const collections = useCollections(token);
  const collection = collections.data?.find((c) => c.id === collectionId);
  return (
    <main className="detail">
      {collection ? <Details key={collectionId} token={token} collection={collection} source={collections.data?.find((c) => c.id === collection.forkedFromId)} /> : <p className="muted">{collections.isPending ? "Loading…" : "That collection does not exist or is not shared with you."}</p>}
    </main>
  );
}

function Details({ token, collection, source }: { token: string; collection: Collection; source: Collection | undefined }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const change = useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: collectionsKey }),
  });
  const busy = change.isPending;
  const owner = collection.teamName ?? collection.ownerName;
  const leaveAfter = (action: () => Promise<unknown>) =>
    change.mutate(async () => {
      await action();
      await navigate("/collections");
    });

  return (
    <>
      {collection.canEdit ? (
        <NameForm key={collection.name} label="Collection name" name={collection.name} busy={busy} onRename={(name) => change.mutate(() => api.renameCollection(token, collection.id, name))} />
      ) : (
        <h1>{collection.name}</h1>
      )}
      {owner && <p className="muted">Belongs to {owner}</p>}
      {source && <p className="muted">Forked from {source.name}</p>}
      {change.isError && <p role="alert">{change.error.message}</p>}

      {collection.canEdit && <Contents token={token} collection={collection} busy={busy} change={change.mutateAsync} />}
      {collection.access === "admin" && <SharingSection token={token} collection={collection} busy={busy} change={change.mutateAsync} />}
      {collection.access === "admin" && <PublishSection token={token} collectionId={collection.id} />}
      <ForkForm token={token} collection={collection} />
      <ExportSection token={token} collection={collection} />

      <div className="detail-actions">
        {collection.access === "admin" && (
          <ConfirmButton
            label="Delete collection"
            confirmLabel={`Delete ${collection.name}`}
            disabled={busy}
            onConfirm={() => leaveAfter(() => api.deleteCollection(token, collection.id))}
          />
        )}
        {collection.canLeave && (
          <ConfirmButton
            label="Leave collection"
            confirmLabel={`Leave ${collection.name}`}
            disabled={busy}
            onConfirm={() => leaveAfter(() => api.revokePermission(token, collection.id, "me"))}
          />
        )}
      </div>
    </>
  );
}

type ContentsProps = { token: string; collection: Collection; busy: boolean; change: (action: () => Promise<unknown>) => Promise<unknown> };

/** The folders and requests, to rename and delete. */
function Contents({ token, collection, busy, change }: ContentsProps) {
  // The view around this shows a failure.
  const run = (action: () => Promise<unknown>) => void change(action).catch(() => {});
  const folders = folderPaths(collection);

  return (
    <>
      <h2>Folders</h2>
      <AddFolder folders={folders} busy={busy} onAdd={(name, parentId) => change(() => api.addFolder(token, collection.id, name, parentId))} />
      {collection.folders.length > 0 && (
        <table className="members">
          <tbody>
            {folders.map(({ id, path }) => {
              const { name, parentId } = collection.folders.find((f) => f.id === id)!;
              return (
                <tr key={id}>
                  <td>
                    <NameForm key={name} label={`Name of folder ${path}`} name={name} busy={busy} onRename={(next) => run(() => api.renameFolder(token, id, next))} />
                    {path !== name && <div className="muted">{path}</div>}
                  </td>
                  <td>
                    <FolderSelect label={`Place of folder ${path}`} folders={folderPaths(collection, id)} value={parentId} disabled={busy} onChange={(next) => run(() => api.moveFolder(token, id, next))} />
                  </td>
                  <td>
                    <ConfirmButton label="Delete" confirmLabel="Delete with contents" disabled={busy} onConfirm={() => run(() => api.deleteFolder(token, id))} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      <h2>Requests</h2>
      {collection.requests.length === 0 && <p className="muted">None yet. Write a request, then use Save next to its URL.</p>}
      <table className="members">
        <tbody>
          {collection.requests.map((r) => (
            <tr key={r.id}>
              <td>
                <NameForm key={r.name} label={`Name of request ${r.name}`} name={r.name} busy={busy} onRename={(next) => run(() => api.renameRequest(token, r.id, next))} />
                <div className="muted">
                  {r.method}, version {r.version}
                </div>
              </td>
              <td>
                <FolderSelect label={`Folder of request ${r.name}`} folders={folders} value={r.folderId} disabled={busy} onChange={(next) => run(() => api.moveRequest(token, r.id, next))} />
              </td>
              <td>
                <ConfirmButton label="Delete" confirmLabel="Delete all versions" disabled={busy} onConfirm={() => run(() => api.deleteRequest(token, r.id))} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function AddFolder({ folders, busy, onAdd }: { folders: { id: number; path: string }[]; busy: boolean; onAdd: (name: string, parentId: number | null) => Promise<unknown> }) {
  const [name, setName] = useState("");
  const [parentId, setParentId] = useState<number | null>(null);
  return (
    <form
      className="detail-form"
      onSubmit={(e) => {
        e.preventDefault();
        // The view shows a failure; keep the name so it can be tried again.
        onAdd(name, parentId).then(() => setName(""), () => {});
      }}
    >
      <label htmlFor="new-folder">New folder</label>
      <input id="new-folder" required maxLength={255} value={name} onChange={(e) => setName(e.target.value)} />
      <FolderSelect label="Inside" folders={folders} value={parentId} onChange={setParentId} />
      <button className="button" disabled={busy}>
        Add folder
      </button>
    </form>
  );
}

type FolderSelectProps = { label: string; folders: { id: number; path: string }[]; value: number | null; disabled?: boolean; onChange: (folderId: number | null) => void };

function FolderSelect({ label, folders, value, disabled, onChange }: FolderSelectProps) {
  if (!folders.length) return null;
  return (
    <select className="folder-select" aria-label={label} value={value ?? ""} disabled={disabled} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : null)}>
      <option value="">At the top</option>
      {folders.map((f) => (
        <option key={f.id} value={f.id}>
          In {f.path}
        </option>
      ))}
    </select>
  );
}
