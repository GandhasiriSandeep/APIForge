import { useState } from "react";

type Props = { label: string; confirmLabel: string; disabled?: boolean; onConfirm: () => void };

/** A button for something that cannot be undone. It asks again in place before it acts. */
export function ConfirmButton({ label, confirmLabel, disabled, onConfirm }: Props) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button type="button" className="button quiet" onClick={() => setAsking(true)}>
        {label}
      </button>
    );
  }
  return (
    <>
      <button
        type="button"
        className="button"
        disabled={disabled}
        onClick={() => {
          setAsking(false);
          onConfirm();
        }}
      >
        {confirmLabel}
      </button>
      <button type="button" className="button quiet" onClick={() => setAsking(false)}>
        Cancel
      </button>
    </>
  );
}
