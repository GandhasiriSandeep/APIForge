import type { FileWarning } from "../lib/api";

/** What could not be brought over between APIForge and a file. */
export function WarningList({ warnings }: { warnings: FileWarning[] }) {
  if (!warnings.length) return null;
  return (
    <>
      <p className="warning">Check these:</p>
      <ul>
        {warnings.map((w) => (
          <li key={w.message}>
            {w.message}.{w.requests.length > 0 && <span className="muted"> {w.requests.join(", ")}</span>}
          </li>
        ))}
      </ul>
    </>
  );
}
