import { useTeams } from "../teams/use-teams";

type Props = { token: string; label: string; value: string; onChange: (owner: string) => void };

/** Chooses between the person and the teams they may add to. Not shown when there is no such team. */
export function OwnerSelect({ token, label, value, onChange }: Props) {
  const teams = (useTeams(token).data ?? []).filter((t) => t.role !== "viewer");
  if (teams.length === 0) return null;
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="personal">Only me</option>
      {teams.map((t) => (
        <option key={t.id} value={t.id}>
          {t.name}
        </option>
      ))}
    </select>
  );
}

export const toTeamId = (owner: string) => (owner === "personal" ? null : Number(owner));
