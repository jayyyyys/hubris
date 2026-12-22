"use client";

import { liveQuery } from "dexie";
import { useEffect, useState } from "react";

/** Re-runs a local-database query whenever the data it reads changes (including changes from sync). */
export function useLive<T>(querier: () => Promise<T>, deps: readonly unknown[]): T | undefined {
  const [value, setValue] = useState<T | undefined>(undefined);
  useEffect(() => {
    const sub = liveQuery(querier).subscribe({
      next: setValue,
      error: (e: unknown) => console.error("Local query failed", e),
    });
    return () => sub.unsubscribe();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return value;
}
