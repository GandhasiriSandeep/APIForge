type Props = { label: string; file: File | undefined; name: string; onChange: (file: File) => void };

/** Shows the chosen file, also after its tab was closed and only the name is known. */
export function FilePicker({ label, file, name, onChange }: Props) {
  return (
    <label className="file-picker">
      <span className="file-button">Choose file</span>
      <input
        type="file"
        aria-label={label}
        onChange={(e) => {
          const chosen = e.target.files?.[0];
          // Cleared so that the same file can be chosen again after it changed.
          e.target.value = "";
          if (chosen) onChange(chosen);
        }}
      />
      {name ? <span>{name}</span> : <span className="muted">No file chosen</span>}
      {name && !file && <span className="warning">Choose it again to send it</span>}
    </label>
  );
}
