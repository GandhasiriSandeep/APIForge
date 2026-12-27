import { useMutation, useQuery } from "@tanstack/react-query";
import { CollectionTree } from "../collections/CollectionTree";
import { ExportSection } from "../collections/ExportSection";
import { ForkForm } from "../collections/ForkForm";
import { api, type RequestContent } from "../lib/api";

type Props = { token: string; collectionId: number; onOpen: (content: RequestContent) => void };

/** A published collection, to look at and copy but not to change. */
export function ListingView({ token, collectionId, onOpen }: Props) {
  const listing = useQuery({ queryKey: ["listing", collectionId], queryFn: () => api.listing(token, collectionId) });
  const open = useMutation({ mutationFn: (id: number) => api.listedRequest(token, id), onSuccess: ({ content }) => onOpen(content) });
  const collection = listing.data;

  return (
    <main className="detail">
      {listing.isPending && <p className="muted">Loading…</p>}
      {listing.isError && <p role="alert">{listing.error.message}</p>}
      {collection && (
        <>
          <h1>{collection.name}</h1>
          <p className="muted">Published by {collection.owner}</p>
          {collection.description && <p className="listing-description">{collection.description}</p>}
          <h2>Requests</h2>
          <p className="muted">Open one to try it. It opens as an unsaved copy, so nothing changes here.</p>
          {open.isError && <p role="alert">{open.error.message}</p>}
          <div className="tree">
            <CollectionTree collection={collection} folderId={null} onOpen={open.mutate} />
          </div>
          <ForkForm token={token} collection={collection} />
          <ExportSection token={token} collection={collection} fromMarketplace />
        </>
      )}
    </main>
  );
}
