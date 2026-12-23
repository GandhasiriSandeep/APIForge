import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, type ActiveEnvironments, type Environment } from "../lib/api";

export const environmentsKey = ["environments"];

export function useEnvironments(token: string) {
  // Teammates change these too, so look again when the person comes back to the page.
  return useQuery({ queryKey: environmentsKey, queryFn: () => api.environments(token), refetchOnWindowFocus: true });
}
export type EnvironmentsQuery = ReturnType<typeof useEnvironments>;

const NONE: ActiveEnvironments = { personalId: null, teamId: null };

/** The person's chosen environments, remembered in this browser. */
export function useActiveEnvironments(userId: number, environments: Environment[]) {
  const storageKey = `apiforge.active-environments.${userId}`;
  const [chosen, setChosen] = useState<ActiveEnvironments>(() => {
    try {
      return { ...NONE, ...JSON.parse(localStorage.getItem(storageKey) ?? "{}") };
    } catch {
      return NONE;
    }
  });

  function choose(next: ActiveEnvironments) {
    localStorage.setItem(storageKey, JSON.stringify(next));
    setChosen(next);
  }

  // One that was deleted, or is no longer shared with us, counts as not chosen.
  const present = (id: number | null) => (environments.some((e) => e.id === id) ? id : null);
  return [{ personalId: present(chosen.personalId), teamId: present(chosen.teamId) }, choose] as const;
}
