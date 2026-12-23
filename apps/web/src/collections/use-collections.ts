import { useQuery } from "@tanstack/react-query";
import { api, type Collection } from "../lib/api";

export const collectionsKey = ["collections"];

export function useCollections(token: string) {
  return useQuery({ queryKey: collectionsKey, queryFn: () => api.collections(token), refetchOnWindowFocus: true });
}

/** Every folder with its full path, parents before children. Leaves out the folder `without` and what is inside it. */
export function folderPaths(collection: Collection, without?: number): { id: number; path: string }[] {
  const below = (parentId: number | null, prefix: string): { id: number; path: string }[] =>
    collection.folders
      .filter((f) => f.parentId === parentId && f.id !== without)
      .flatMap((f) => [{ id: f.id, path: prefix + f.name }, ...below(f.id, `${prefix}${f.name} / `)]);
  return below(null, "");
}
