import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, type SavedRequest } from "../lib/api";
import type { Tab } from "../requests/tabs";
import { baselineOf, hasTypedCredential, toContent } from "./content";
import { collectionsKey, folderPaths, useCollections } from "./use-collections";

type Props = {
  token: string;
  tab: Tab;
  /** `baseline` is the content that was saved. The tab may have changed since. */
  onSaved: (saved: SavedRequest, baseline: string) => void;
  onClose: () => void;
};

/** Asks where to save a new request, or what changed in one that is already saved. */
export function SaveForm({ token, tab, onSaved, onClose }: Props) {
  const canAddVersion = tab.saved?.canEdit === true;
  const [asNew, setAsNew] = useState(!canAddVersion);
  const [name, setName] = useState(tab.saved?.name ?? "");
  const [place, setPlace] = useState<string>();
  const [comment, setComment] = useState(asNew ? "First version" : "");
  const [isBreakingChange, setBreaking] = useState(false);

  const collections = useCollections(token);
  const places = (collections.data ?? [])
    .filter((c) => c.canEdit)
    .flatMap((c) => {
      const owner = c.teamName ?? c.ownerName;
      const title = owner ? `${owner}: ${c.name}` : c.name;
      return [
        { value: `${c.id}`, label: title },
        ...folderPaths(c).map((f) => ({ value: `${c.id}/${f.id}`, label: `${title} / ${f.path}` })),
      ];
    });
  const chosen = place ?? places[0]?.value;

  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: async () => {
      const content = toContent(tab);
      const baseline = baselineOf(tab);
      if (!asNew) return { baseline, saved: await api.saveVersion(token, tab.saved!.requestId, { content, comment, isBreakingChange }) };
      const [collectionId, folderId] = chosen!.split("/").map(Number);
      return { baseline, saved: await api.addRequest(token, collectionId!, { name, folderId: folderId ?? null, content, comment }) };
    },
    onSuccess: ({ saved, baseline }) => {
      void queryClient.invalidateQueries({ queryKey: collectionsKey });
      onSaved(saved, baseline);
    },
  });

  if (asNew && collections.data && places.length === 0) {
    return (
      <div className="save-form">
        <p>Create a collection first, under Collections on the left. Your request stays here.</p>
        <button className="button quiet" onClick={onClose}>
          Close
        </button>
      </div>
    );
  }

  return (
    <form
      className="save-form"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className="fields">
        {asNew && (
          <>
            <label htmlFor="save-name">Request name</label>
            <input id="save-name" required maxLength={255} autoFocus value={name} onChange={(e) => setName(e.target.value)} />
            <label htmlFor="save-place">Save in</label>
            <select id="save-place" value={chosen} onChange={(e) => setPlace(e.target.value)}>
              {places.map((p) => (
                <option key={p.value} value={p.value}>
                  {p.label}
                </option>
              ))}
            </select>
          </>
        )}
        <label htmlFor="save-comment">{asNew ? "Comment" : "What changed"}</label>
        <input id="save-comment" required maxLength={5000} autoFocus={!asNew} value={comment} onChange={(e) => setComment(e.target.value)} />
        {!asNew && (
          <label className="save-breaking">
            <input type="checkbox" checked={isBreakingChange} onChange={(e) => setBreaking(e.target.checked)} />
            This is a breaking change
          </label>
        )}
      </div>
      {hasTypedCredential(tab) && (
        <p className="warning">Everyone who can open this collection can see the credentials typed under Auth. Use a secret variable such as {"{{token}}"} to keep them private.</p>
      )}
      {save.isError && <p role="alert">{save.error.message}</p>}
      <div className="save-actions">
        <button className="button primary" disabled={save.isPending || (asNew && !chosen)}>
          {asNew ? "Save request" : "Save version"}
        </button>
        {canAddVersion && !asNew && (
          <button
            type="button"
            className="button"
            onClick={() => {
              setAsNew(true);
              setComment("First version");
            }}
          >
            Save as a new request
          </button>
        )}
        <button type="button" className="button quiet" onClick={onClose}>
          Close
        </button>
      </div>
    </form>
  );
}
