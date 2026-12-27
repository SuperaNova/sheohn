export interface Snapshot<T> {
  get(): Promise<T>;
}

const INCOMPLETE_TTL_MS = 60_000;

// Memory, then the shared store, then load(). Concurrent callers share one refresh.
export function createSnapshot<T>({
  load,
  readShared,
  writeShared,
  memoryTtlMs,
  now = () => Date.now(),
}: {
  load: () => Promise<{ value: T; complete: boolean }>;
  readShared: () => Promise<T | null>;
  writeShared: (value: T) => Promise<void>;
  memoryTtlMs: number;
  now?: () => number;
}): Snapshot<T> {
  let cached: { value: T; expiresAt: number } | undefined;
  let inFlight: Promise<T> | undefined;

  function remember(value: T, ttlMs: number): T {
    cached = { value, expiresAt: now() + ttlMs };
    return value;
  }

  async function refresh(): Promise<T> {
    try {
      const shared = await readShared();
      if (shared !== null) return remember(shared, memoryTtlMs);
    } catch (err) {
      console.error('[snapshot] shared read failed:', err);
    }

    const { value, complete } = await load();
    // A partial read must not be published to other instances.
    if (!complete) {
      return remember(value, Math.min(INCOMPLETE_TTL_MS, memoryTtlMs));
    }
    try {
      await writeShared(value);
    } catch (err) {
      console.error('[snapshot] shared write failed:', err);
    }
    return remember(value, memoryTtlMs);
  }

  return {
    get() {
      if (cached && now() < cached.expiresAt) {
        return Promise.resolve(cached.value);
      }
      inFlight ??= refresh().finally(() => {
        inFlight = undefined;
      });
      return inFlight;
    },
  };
}
