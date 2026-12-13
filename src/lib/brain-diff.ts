// Pure logic for the brain-as-code pipeline; `scripts/update-brain.ts` wraps it. Lives under src/
// so vitest's `src/**` glob covers it.
import { createHash } from 'node:crypto';

/** One entry of a brain manifest: a fact's content-hash ID and the settings it was embedded with. */
export type ManifestEntry = { id: string; embedding?: string };

/** Result of diffing two manifests by ID. */
export type ManifestDiff = {
  toAdd: ManifestEntry[];
  toRemove: ManifestEntry[];
};

/** `'fact_' + sha256(text)` truncated to 12 hex chars; stable across reorders, changes with the text. */
export function hashFact(text: string): string {
  return 'fact_' + createHash('sha256').update(text).digest('hex').slice(0, 12);
}

/** Maps each fact string to its hashed-ID manifest entry, in input order. */
export function computeManifest(
  facts: string[],
  embedding: string,
): ManifestEntry[] {
  return facts.map((fact) => ({ id: hashFact(fact), embedding }));
}

/**
 * Set-diff between the committed and freshly computed manifests.
 * `toAdd` is new, edited or re-embedded facts; `toRemove` is deleted or edited ones (an edit orphans the old ID).
 */
export function diffManifests(
  previous: ManifestEntry[],
  next: ManifestEntry[],
): ManifestDiff {
  const key = (e: ManifestEntry) => `${e.id}|${e.embedding ?? ''}`;
  const previousKeys = new Set(previous.map(key));
  const nextIds = new Set(next.map((e) => e.id));

  // A settings change re-adds the same ID; the upsert overwrites the old vector in place.
  const toAdd = next.filter((e) => !previousKeys.has(key(e)));
  const toRemove = previous.filter((e) => !nextIds.has(e.id));

  return { toAdd, toRemove };
}
