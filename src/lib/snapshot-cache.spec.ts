import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createSnapshot } from './snapshot-cache';

const MEMORY_TTL_MS = 300_000;

let time = 0;

function setup({ complete = true } = {}) {
  const io = {
    load: vi.fn(async () => ({ value: 'loaded', complete })),
    readShared: vi.fn<() => Promise<string | null>>(async () => null),
    writeShared: vi.fn<(value: string) => Promise<void>>(async () => {}),
  };
  const snapshot = createSnapshot({
    ...io,
    memoryTtlMs: MEMORY_TTL_MS,
    now: () => time,
  });
  return { ...io, snapshot };
}

beforeEach(() => {
  time = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('createSnapshot', () => {
  test('loads, publishes, then answers from memory', async () => {
    const { snapshot, load, readShared, writeShared } = setup();
    expect(await snapshot.get()).toBe('loaded');
    expect(await snapshot.get()).toBe('loaded');
    expect(load).toHaveBeenCalledTimes(1);
    expect(readShared).toHaveBeenCalledTimes(1);
    expect(writeShared).toHaveBeenCalledWith('loaded');
  });

  test('uses the shared value without loading', async () => {
    const { snapshot, load, readShared, writeShared } = setup();
    readShared.mockResolvedValue('shared');
    expect(await snapshot.get()).toBe('shared');
    expect(load).not.toHaveBeenCalled();
    expect(writeShared).not.toHaveBeenCalled();
  });

  test('coalesces concurrent calls', async () => {
    const { snapshot, load, readShared } = setup();
    expect(await Promise.all([snapshot.get(), snapshot.get()])).toEqual([
      'loaded',
      'loaded',
    ]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(readShared).toHaveBeenCalledTimes(1);
  });

  test('keeps an incomplete value private and only briefly', async () => {
    const { snapshot, load, writeShared } = setup({ complete: false });
    await snapshot.get();
    time = 59_999;
    await snapshot.get();
    expect(load).toHaveBeenCalledTimes(1);
    expect(writeShared).not.toHaveBeenCalled();
    time = 60_000;
    await snapshot.get();
    expect(load).toHaveBeenCalledTimes(2);
  });

  test('refreshes once the memory value expires', async () => {
    const { snapshot, readShared } = setup();
    await snapshot.get();
    time = MEMORY_TTL_MS - 1;
    await snapshot.get();
    expect(readShared).toHaveBeenCalledTimes(1);
    time = MEMORY_TTL_MS;
    await snapshot.get();
    expect(readShared).toHaveBeenCalledTimes(2);
  });

  test('loads when the shared read fails', async () => {
    const { snapshot, readShared } = setup();
    readShared.mockRejectedValue(new Error('down'));
    expect(await snapshot.get()).toBe('loaded');
  });

  test('still returns and caches the value when the shared write fails', async () => {
    const { snapshot, load, writeShared } = setup();
    writeShared.mockRejectedValue(new Error('down'));
    expect(await snapshot.get()).toBe('loaded');
    expect(await snapshot.get()).toBe('loaded');
    expect(load).toHaveBeenCalledTimes(1);
  });
});
