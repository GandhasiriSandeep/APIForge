import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api, type Publication } from "../lib/api";

/** Lets an admin of a collection open it to everyone. */
export function PublishSection({ token, collectionId }: { token: string; collectionId: number }) {
  const queryClient = useQueryClient();
  const queryKey = ["publication", collectionId];
  const publication = useQuery({ queryKey, queryFn: () => api.publication(token, collectionId) });
  const change = useMutation({
    mutationFn: (action: () => Promise<unknown>) => action(),
    onSuccess: () => Promise.all([queryKey, ["marketplace"], ["listing", collectionId]].map((key) => queryClient.invalidateQueries({ queryKey: key }))),
  });
  const error = publication.error ?? change.error;

  return (
    <>
      <h2>Marketplace</h2>
      <p className="muted">
        {publication.data?.isPublic ? "This collection is in the marketplace. Everyone" : "This collection is not in the marketplace. If you publish it, everyone"} in APIForge can
        see, fork and export the newest version of every request, also of those you save later. They cannot change it, and do not see earlier versions or comments. Credentials
        typed under Auth or in headers are left out. Check URLs and bodies yourself.
      </p>
      {error && <p role="alert">{error.message}</p>}
      {publication.data && (
        <PublishForm
          publication={publication.data}
          busy={change.isPending}
          onPublish={(description) => change.mutate(() => api.publish(token, collectionId, description))}
          onStop={() => change.mutate(() => api.unpublish(token, collectionId))}
        />
      )}
    </>
  );
}

type FormProps = { publication: Publication; busy: boolean; onPublish: (description: string | null) => void; onStop: () => void };

function PublishForm({ publication, busy, onPublish, onStop }: FormProps) {
  const [description, setDescription] = useState(publication.description ?? "");
  return (
    <form
      className="publish-form"
      onSubmit={(e) => {
        e.preventDefault();
        onPublish(description.trim() || null);
      }}
    >
      <label htmlFor="publish-description">Description</label>
      <textarea
        id="publish-description"
        rows={2}
        maxLength={5000}
        placeholder="What these requests are for, and who to ask"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />
      <button className="button" disabled={busy}>
        {publication.isPublic ? "Update description" : "Publish"}
      </button>
      {publication.isPublic && (
        <button type="button" className="button quiet" disabled={busy} onClick={onStop}>
          Stop publishing
        </button>
      )}
    </form>
  );
}
