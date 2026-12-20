import { useQuery, useQueryClient } from "@tanstack/react-query";

// A local sidebar preference. Store only project IDs, never names or paths.
const key = ["ui", "favoriteProjects"] as const;
const storageKey = "kepler.favoriteProjects";

function read(): string[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    if (Array.isArray(ids)) return ids.filter((id): id is string => typeof id === "string");
  } catch {
    // The window can still keep its own favorites if storage is disabled.
  }
  return [];
}

export function useProjectFavorites() {
  const client = useQueryClient();
  const { data: ids } = useQuery({
    queryKey: key,
    queryFn: read,
    initialData: read,
    staleTime: Infinity,
  });
  function toggle(id: string) {
    const next = ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id];
    client.setQueryData(key, next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      /* Session only. */
    }
  }
  return { ids, toggle };
}
