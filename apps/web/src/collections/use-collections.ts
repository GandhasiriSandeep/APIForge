import { useQuery } from "@tanstack/react-query";
import { api, type Collection } from "../lib/api";

export const collectionsKey = ["collections"];

export function useCollections(token: string) {
  return useQuery({ queryKey: collectionsKey, queryFn: () => api.collections(token), refetchOnWindowFocus: true });
}

/** Every folder with its full path, parents before children. */
export function folderPaths(collection: Collection): { id: number; path: string }[] {
  const below = (parentId: number | null, prefix: string): { id: number; path: string }[] =>
    collection.folders
      .filter((f) => f.parentId === parentId)
      .flatMap((f) => [{ id: f.id, path: prefix + f.name }, ...below(f.id, `${prefix}${f.name} / `)]);
  return below(null, "");
}
