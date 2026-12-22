export interface StorageHealth {
  supported: boolean;
  persisted: boolean | null;
  usageBytes: number | null;
  quotaBytes: number | null;
}

/**
 * Asks the browser not to evict our data under storage pressure. This is a request, not a
 * guarantee: users can still clear site data and the OS can reclaim space, which is why
 * cloud sync and full backups exist as well.
 */
export async function requestPersistentStorage(): Promise<StorageHealth> {
  if (typeof navigator === "undefined" || !navigator.storage) {
    return { supported: false, persisted: null, usageBytes: null, quotaBytes: null };
  }
  let persisted: boolean | null = null;
  try {
    persisted = (await navigator.storage.persisted?.()) ?? null;
    if (persisted === false && navigator.storage.persist) persisted = await navigator.storage.persist();
  } catch {
    persisted = null;
  }
  let usageBytes: number | null = null;
  let quotaBytes: number | null = null;
  try {
    const est = await navigator.storage.estimate?.();
    usageBytes = est?.usage ?? null;
    quotaBytes = est?.quota ?? null;
  } catch {
    /* estimate is optional */
  }
  return { supported: true, persisted, usageBytes, quotaBytes };
}
