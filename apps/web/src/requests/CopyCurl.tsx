import { useState } from "react";
import { activeVariables } from "../environments/variables";
import type { ActiveEnvironments, Environment } from "../lib/api";
import type { RequestDraft } from "./tabs";
import { toCurl } from "./to-curl";

type Props = { draft: RequestDraft; environments: Environment[]; active: ActiveEnvironments };
type Copied = { draft: RequestDraft; left: string[]; /** Set when the browser refused to copy. */ command?: string };

export function CopyCurl({ draft, environments, active }: Props) {
  const [copied, setCopied] = useState<Copied | null>(null);

  async function copy() {
    const { command, left } = toCurl(draft, activeVariables(environments, active));
    try {
      await navigator.clipboard.writeText(command);
      setCopied({ draft, left });
    } catch {
      setCopied({ draft, left, command });
    }
  }

  // What it says is about the request as it was copied, so an edit clears it.
  const shown = copied?.draft === draft ? copied : null;
  const fillIn = shown?.left.length ? `Fill in ${shown.left.map((name) => `{{${name}}}`).join(", ")} yourself before you run it.` : "";
  return (
    <div className="copy-curl">
      <button type="button" className="link" disabled={!draft.url.trim()} onClick={() => void copy()}>
        Copy as cURL
      </button>
      {shown && <span role="status">{[shown.command ? "Your browser did not allow copying. Copy it from here:" : "Copied.", fillIn].filter(Boolean).join(" ")}</span>}
      {shown?.command && <textarea aria-label="cURL command" readOnly rows={5} value={shown.command} onFocus={(e) => e.target.select()} />}
    </div>
  );
}
