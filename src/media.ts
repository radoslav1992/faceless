import { useCallback, useSyncExternalStore } from "react";

/** Whether the screen matches a media query, and again when that changes (not on the server: `false` there). */
export function useMedia(query: string) {
  const watch = useCallback((changed: () => void) => {
    const m = window.matchMedia?.(query);
    m?.addEventListener("change", changed);
    return () => m?.removeEventListener("change", changed);
  }, [query]);
  return useSyncExternalStore(watch, () => !!window.matchMedia?.(query).matches, () => false);
}
