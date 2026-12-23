import { useState } from "react";

type Props = { label: string; name: string; busy: boolean; maxLength?: number; onRename: (name: string) => void };

/** A name that can be edited in place. Give it `key={name}` so that it follows a rename. */
export function NameForm({ label, name, busy, maxLength = 255, onRename }: Props) {
  const [draft, setDraft] = useState(name);
  return (
    <form
      className="name-form"
      onSubmit={(e) => {
        e.preventDefault();
        onRename(draft);
      }}
    >
      <input aria-label={label} required maxLength={maxLength} value={draft} onChange={(e) => setDraft(e.target.value)} />
      <button className="button" disabled={busy || !draft.trim() || draft.trim() === name}>
        Rename
      </button>
    </form>
  );
}
