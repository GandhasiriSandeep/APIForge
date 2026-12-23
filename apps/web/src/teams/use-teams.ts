import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";

export const teamsKey = ["teams"];
export const teamKey = (id: number) => ["team", id];

export function useTeams(token: string) {
  return useQuery({ queryKey: teamsKey, queryFn: () => api.teams(token), refetchOnWindowFocus: true });
}
