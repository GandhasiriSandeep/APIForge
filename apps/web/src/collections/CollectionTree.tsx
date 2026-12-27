import type { Collection } from "../lib/api";

type Props = {
  collection: Pick<Collection, "folders" | "requests">;
  /** null is the top level. */
  folderId: number | null;
  onOpen: (requestId: number) => void;
};

export function CollectionTree({ collection, folderId, onOpen }: Props) {
  const folders = collection.folders.filter((f) => f.parentId === folderId);
  const requests = collection.requests.filter((r) => r.folderId === folderId);
  if (folders.length + requests.length === 0) return <p className="muted">Empty</p>;
  return (
    <>
      {folders.map((f) => (
        <details key={f.id}>
          <summary>
            <span className="tree-name">{f.name}</span>
          </summary>
          <CollectionTree collection={collection} folderId={f.id} onOpen={onOpen} />
        </details>
      ))}
      {requests.map((r) => (
        <button key={r.id} className="tree-request" onClick={() => onOpen(r.id)}>
          <span className="method" data-method={r.method}>
            {r.method}
          </span>{" "}
          <span>{r.name}</span>
        </button>
      ))}
    </>
  );
}
