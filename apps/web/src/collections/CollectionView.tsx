import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { ConfirmButton } from "../layout/ConfirmButton";
import { NameForm } from "../layout/NameForm";
import { api, type Collection } from "../lib/api";
import { collectionsKey, folderPaths, useCollections } from "./use-collections";

/** Where a collection's folders and requests are renamed and deleted. */
export function CollectionView({ token, collectionId }: { token: string; collectionId: number }) {
  const collections = useCollections(token);
  const collection = collections.data?.find((c) => c.id === collectionId && c.canEdit);
  return (
    <main className="detail">
      {collection ? <Manage token={token} collection={collection} /> : <p className="muted">{collections.isPending ? "Loading…" : "That collection does not exist, or you cannot change it."}</p>}
    </main>
  );
}

function Manage({ token, collection }: { token: string; collection: Collection }) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const change = useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: collectionsKey }),
  });
  const busy = change.isPending;
  const folders = folderPaths(collection);
  const pathOf = (folderId: number | null) => folders.find((f) => f.id === folderId)?.path;

  return (
    <>
      <NameForm key={collection.name} label="Collection name" name={collection.name} busy={busy} onRename={(name) => change.mutate(() => api.renameCollection(token, collection.id, name))} />
      {change.isError && <p role="alert">{change.error.message}</p>}

      <h2>Folders</h2>
      <AddFolder folders={folders} busy={busy} onAdd={(name, parentId) => change.mutateAsync(() => api.addFolder(token, collection.id, name, parentId))} />
      {collection.folders.length > 0 && (
        <table className="members">
          <tbody>
            {folders.map(({ id, path }) => {
              const { name } = collection.folders.find((f) => f.id === id)!;
              return (
                <tr key={id}>
                  <td>
                    <NameForm key={name} label={`Name of folder ${path}`} name={name} busy={busy} onRename={(next) => change.mutate(() => api.renameFolder(token, id, next))} />
                    {path !== name && <div className="muted">{path}</div>}
                  </td>
                  <td>
                    <ConfirmButton label="Delete" confirmLabel="Delete with contents" disabled={busy} onConfirm={() => change.mutate(() => api.deleteFolder(token, id))} />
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
                <NameForm key={r.name} label={`Name of request ${r.name}`} name={r.name} busy={busy} onRename={(next) => change.mutate(() => api.renameRequest(token, r.id, next))} />
                <div className="muted">
                  {r.method}
                  {r.folderId !== null && ` in ${pathOf(r.folderId)}`}, version {r.version}
                </div>
              </td>
              <td>
                <ConfirmButton label="Delete" confirmLabel="Delete all versions" disabled={busy} onConfirm={() => change.mutate(() => api.deleteRequest(token, r.id))} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="detail-actions">
        <ConfirmButton
          label="Delete collection"
          confirmLabel={`Delete ${collection.name}`}
          disabled={busy}
          onConfirm={() =>
            change.mutate(async () => {
              await api.deleteCollection(token, collection.id);
              await navigate("/collections");
            })
          }
        />
      </div>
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
      {folders.length > 0 && (
        <select aria-label="Inside" value={parentId ?? ""} onChange={(e) => setParentId(e.target.value ? Number(e.target.value) : null)}>
          <option value="">At the top</option>
          {folders.map((f) => (
            <option key={f.id} value={f.id}>
              In {f.path}
            </option>
          ))}
        </select>
      )}
      <button className="button" disabled={busy}>
        Add folder
      </button>
    </form>
  );
}
