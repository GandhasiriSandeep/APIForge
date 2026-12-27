import { useInfiniteQuery } from "@tanstack/react-query";
import { api } from "../lib/api";

export const historyKey = ["history"];

export function useHistory(token: string) {
  return useInfiniteQuery({
    queryKey: historyKey,
    queryFn: ({ pageParam }) => api.history(token, pageParam),
    initialPageParam: null as number | null,
    getNextPageParam: (page) => page.nextBefore,
  });
}
