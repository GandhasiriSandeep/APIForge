import type { ActiveEnvironments, Environment } from "../lib/api";

type Props = { environments: Environment[]; active: ActiveEnvironments; onChange: (active: ActiveEnvironments) => void };

export function EnvironmentPicker({ environments, active, onChange }: Props) {
  const select = (scope: "team" | "personal", field: keyof ActiveEnvironments) => {
    const options = environments.filter((e) => e.scope === scope);
    if (options.length === 0) return null;
    return (
      <select
        aria-label={`${scope === "team" ? "Team" : "Personal"} environment`}
        value={active[field] ?? ""}
        onChange={(e) => onChange({ ...active, [field]: e.target.value ? Number(e.target.value) : null })}
      >
        <option value="">No {scope} environment</option>
        {options.map((e) => (
          <option key={e.id} value={e.id}>
            {e.teamName ? `${e.teamName}: ${e.name}` : e.name}
          </option>
        ))}
      </select>
    );
  };
  return (
    <div className="picker">
      {select("team", "teamId")}
      {select("personal", "personalId")}
    </div>
  );
}
