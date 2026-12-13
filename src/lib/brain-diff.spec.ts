import { describe, expect, test } from 'vitest';
import {
  computeManifest,
  diffManifests,
  hashFact,
  type ManifestEntry,
} from './brain-diff';

const EMBEDDING = 'model/1536/RETRIEVAL_DOCUMENT';
const manifest = (facts: string[], embedding = EMBEDDING) =>
  computeManifest(facts, embedding);
const entry = (fact: string, embedding = EMBEDDING): ManifestEntry => ({
  id: hashFact(fact),
  embedding,
});

describe('hashFact', () => {
  test('is deterministic for the same text', () => {
    expect(hashFact('My name is Jared.')).toBe(hashFact('My name is Jared.'));
  });

  test('changes when the text changes, even by one character', () => {
    expect(hashFact('My name is Jared.')).not.toBe(
      hashFact('My name is Jared!'),
    );
  });

  test('is prefixed with fact_ and truncated to 12 hex chars', () => {
    const id = hashFact('My name is Jared.');
    expect(id).toMatch(/^fact_[0-9a-f]{12}$/);
  });
});

describe('computeManifest', () => {
  test('maps each fact to its hashed-ID entry, in input order', () => {
    const facts = ['fact one', 'fact two'];
    expect(manifest(facts)).toEqual([entry('fact one'), entry('fact two')]);
  });

  test('returns an empty manifest for an empty facts list', () => {
    expect(manifest([])).toEqual([]);
  });
});

describe('diffManifests', () => {
  test('no-op diff: identical manifests produce no add/remove', () => {
    const current = manifest(['a', 'b']);
    expect(diffManifests(current, current)).toEqual({
      toAdd: [],
      toRemove: [],
    });
  });

  test('pure addition: a new fact is added with nothing removed', () => {
    const previous = manifest(['a']);
    const next = manifest(['a', 'b']);
    expect(diffManifests(previous, next)).toEqual({
      toAdd: [entry('b')],
      toRemove: [],
    });
  });

  test('pure removal: a deleted fact is removed with nothing added', () => {
    const previous = manifest(['a', 'b']);
    const next = manifest(['a']);
    expect(diffManifests(previous, next)).toEqual({
      toAdd: [],
      toRemove: [entry('b')],
    });
  });

  test('mixed add+remove: an edited fact removes the old hash and adds the new one', () => {
    const previous = manifest(['a', 'b']);
    const next = manifest(['a', 'b (edited)']);
    expect(diffManifests(previous, next)).toEqual({
      toAdd: [entry('b (edited)')],
      toRemove: [entry('b')],
    });
  });

  test('starting from an empty manifest reports every fact as toAdd', () => {
    const next = manifest(['a', 'b', 'c']);
    expect(diffManifests([], next)).toEqual({ toAdd: next, toRemove: [] });
  });

  test('re-embeds every fact in place when the embedding settings change', () => {
    const previous = manifest(['a', 'b'], 'model/1536/');
    const next = manifest(['a', 'b']);
    expect(diffManifests(previous, next)).toEqual({
      toAdd: next,
      toRemove: [],
    });
  });

  test('treats entries without recorded settings as stale', () => {
    const previous: ManifestEntry[] = [{ id: hashFact('a') }];
    const next = manifest(['a']);
    expect(diffManifests(previous, next)).toEqual({
      toAdd: next,
      toRemove: [],
    });
  });
});
