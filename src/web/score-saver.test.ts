import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { type Draft, ScoreSaver } from './score-saver.ts';

const initial: Draft = { ticked: null, adjustment: 0, notes: '' };
let kept: Map<string, string>;
let send: ReturnType<typeof vi.fn<(draft: Draft, revision: number) => Promise<{ revision: number }>>>;

beforeEach(() => {
  vi.useFakeTimers();
  kept = new Map();
  send = vi.fn(async (_draft, revision) => ({ revision: revision + 1 }));
});
afterEach(() => { vi.useRealTimers(); });

const create = () => new ScoreSaver({
  key: 'q', initial, revision: 0, send,
  storage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v), removeItem: (k) => void kept.delete(k) },
});

test('groups quick changes into one save, then forgets the local copy', async () => {
  const saver = create();
  saver.update({ ticked: [1] });
  saver.update({ notes: 'a' });
  expect(kept.size).toBe(1);
  await vi.advanceTimersByTimeAsync(600);
  expect(send.mock.calls).toEqual([[{ ticked: [1], adjustment: 0, notes: 'a' }, 0]]);
  expect(saver.status.kind).toBe('saved');
  expect(kept.size).toBe(0);
});

test('keeps trying while offline', async () => {
  send.mockRejectedValueOnce(new TypeError('fetch failed')).mockRejectedValueOnce(new TypeError('fetch failed'));
  const saver = create();
  saver.update({ ticked: [] });
  await vi.advanceTimersByTimeAsync(600);
  expect(saver.status.kind).toBe('offline');
  expect(kept.size).toBe(1);
  await vi.advanceTimersByTimeAsync(6100);
  expect(saver.status.kind).toBe('saved');
  expect(send).toHaveBeenCalledTimes(3);
});

test('a reload picks up the unsaved change', async () => {
  send.mockRejectedValue(new TypeError('fetch failed'));
  create().update({ ticked: [2], notes: 'kept' });
  vi.clearAllTimers();
  send.mockReset().mockResolvedValue({ revision: 1 });
  const reloaded = create();
  expect(reloaded.draft.notes).toBe('kept');
  await vi.advanceTimersByTimeAsync(10);
  expect(send).toHaveBeenCalledWith({ ticked: [2], adjustment: 0, notes: 'kept' }, 0);
  expect(kept.size).toBe(0);
});

test('a change made during a save is saved next, with the new revision', async () => {
  let answer!: (value: { revision: number }) => void;
  send.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
  const saver = create();
  saver.update({ notes: 'one' });
  await vi.advanceTimersByTimeAsync(600);
  saver.update({ notes: 'two' });
  await vi.advanceTimersByTimeAsync(600);
  expect(send).toHaveBeenCalledTimes(1);
  answer({ revision: 1 });
  await vi.advanceTimersByTimeAsync(10);
  expect(send).toHaveBeenLastCalledWith({ ...initial, notes: 'two' }, 1);
  expect(saver.status.kind).toBe('saved');
});

test('stops and explains when the server refuses', async () => {
  send.mockRejectedValue(Object.assign(new Error('Changed elsewhere.'), { data: { code: 'CONFLICT' } }));
  const saver = create();
  saver.update({ notes: 'x' });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(saver.status).toEqual({ kind: 'refused', message: 'Changed elsewhere.' });
  expect(send).toHaveBeenCalledTimes(1);
  expect(kept.size).toBe(0);
});
