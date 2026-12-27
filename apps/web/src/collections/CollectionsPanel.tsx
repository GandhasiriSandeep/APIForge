import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { NavLink, useNavigate } from "react-router";
import { api } from "../lib/api";
import { CollectionTree } from "./CollectionTree";
import { ImportForm } from "./ImportForm";
import { OwnerSelect, toTeamId } from "./OwnerSelect";
import { collectionsKey, useCollections } from "./use-collections";

type Props = { token: string; onOpen: (requestId: number) => void; openError: string | null };

export function CollectionsPanel({ token, onOpen, openError }: Props) {
  const collections = useCollections(token);
  return (
    <>
      <h2>Collections</h2>
      <NewCollectionForm token={token} />
      <ImportForm token={token} />
      {collections.isError && <p role="alert">{collections.error.message}</p>}
      {openError && <p role="alert">{openError}</p>}
      {collections.data?.length === 0 && <p className="muted">A collection holds saved requests. Create one, then use Save next to the request URL.</p>}
      <div className="tree">
        {collections.data?.map((c) => (
          <details key={c.id} open>
            <summary>
              <span className="tree-name">
                {c.name}
                {(c.teamName ?? c.ownerName) && <span className="muted"> {c.teamName ?? c.ownerName}</span>}
              </span>
              <NavLink to={`/collections/${c.id}`} aria-label={c.canEdit ? `Manage ${c.name}` : `Details of ${c.name}`}>
                {c.canEdit ? "Manage" : "Details"}
              </NavLink>
            </summary>
            <CollectionTree collection={c} folderId={null} onOpen={onOpen} />
          </details>
        ))}
      </div>
    </>
  );
}

function NewCollectionForm({ token }: { token: string }) {
  const [name, setName] = useState("");
  const [owner, setOwner] = useState("personal");
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const create = useMutation({
    mutationFn: () => api.createCollection(token, name, toTeamId(owner)),
    onSuccess: async ({ id }) => {
      setName("");
      await queryClient.invalidateQueries({ queryKey: collectionsKey });
      await navigate(`/collections/${id}`);
    },
  });

  return (
    <form
      className="side-form"
      onSubmit={(e) => {
        e.preventDefault();
        create.mutate();
      }}
    >
      <label htmlFor="new-collection">New collection</label>
      <input id="new-collection" required maxLength={255} placeholder="Orders API" value={name} onChange={(e) => setName(e.target.value)} />
      <OwnerSelect token={token} label="Who can use it" value={owner} onChange={setOwner} />
      {create.isError && <p role="alert">{create.error.message}</p>}
      <button className="button" disabled={create.isPending}>
        Create
      </button>
    </form>
  );
}
