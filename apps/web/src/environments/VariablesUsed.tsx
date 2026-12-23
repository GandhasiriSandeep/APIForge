import type { ActiveEnvironments, Environment } from "../lib/api";
import type { RequestDraft } from "../requests/tabs";
import { activeVariables, usedVariables } from "./variables";

export function VariablesUsed({ draft, environments, active }: { draft: RequestDraft; environments: Environment[]; active: ActiveEnvironments }) {
  const known = activeVariables(environments, active);
  return (
    <ul className="variables" aria-label="Variables used">
      {usedVariables(draft).map((name) => {
        const variable = known.get(name);
        return (
          <li key={name} data-missing={!variable} title={variable && `From ${variable.environment.name}`}>
            {variable ? `${name} = ${variable.value ?? "••••••••"}` : `${name} has no value`}
          </li>
        );
      })}
    </ul>
  );
}
