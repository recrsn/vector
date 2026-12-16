import { useCallback, useSyncExternalStore } from "react";
import { useNavigate } from "react-router";

/** Matches Tailwind's `lg` breakpoint, where list and detail sit side by side. */
const WIDE = "(min-width: 1024px)";

function subscribe(onChange: () => void) {
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** True when list and detail show side by side; false for stack navigation. */
export function useWide(): boolean {
  return useSyncExternalStore(subscribe, () => window.matchMedia(WIDE).matches);
}

/**
 * Stack navigation for narrow screens. `open` pushes a detail screen over the
 * list, or replaces the current detail so the stack never grows past one.
 * `back` pops to the screen below, or replaces the entry with the list when
 * the page opened straight on a detail.
 */
export function useStack(listPath: string) {
  const navigate = useNavigate();

  const open = useCallback(
    (path: string, onDetail: boolean) => navigate(path, { replace: onDetail }),
    [navigate],
  );

  const back = useCallback(() => {
    // React Router keeps the entry's index in history.state; 0 means the
    // page opened here, so there is no app screen below to pop to.
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) navigate(-1);
    else navigate(listPath, { replace: true });
  }, [navigate, listPath]);

  return { open, back };
}
