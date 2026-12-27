import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { api, type Collection } from "../lib/api";
import { OwnerSelect, toTeamId } from "./OwnerSelect";
import { collectionsKey } from "./use-collections";

export function ForkForm({ token, collection }: { token: string; collection: Pick<Collection, "id" | "name"> }) {
  const [name, setName] = useState(`${collection.name} fork`.slice(0, 255));
  const [owner, setOwner] = useState("personal");
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const fork = useMutation({
    mutationFn: () => api.forkCollection(token, collection.id, name, toTeamId(owner)),
    onSuccess: async ({ id }) => {
      await queryClient.invalidateQueries({ queryKey: collectionsKey });
      await navigate(`/collections/${id}`);
    },
  });

  return (
    <>
      <h2>Fork</h2>
      <p className="muted">Makes a copy with the newest version of every request. Changes to the copy stay in the copy.</p>
      <form
        className="detail-form"
        onSubmit={(e) => {
          e.preventDefault();
          fork.mutate();
        }}
      >
        <label htmlFor="fork-name">Name of the fork</label>
        <input id="fork-name" required maxLength={255} value={name} onChange={(e) => setName(e.target.value)} />
        <OwnerSelect token={token} label="Who can use the fork" value={owner} onChange={setOwner} />
        <button className="button" disabled={fork.isPending}>
          Fork
        </button>
      </form>
      {fork.isError && <p role="alert">{fork.error.message}</p>}
    </>
  );
}
