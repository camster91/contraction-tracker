import test from 'node:test';
import assert from 'node:assert/strict';

import { clearRetiredBackupCopies } from '../../src/lib/backup.ts';

test('retired in-app backup copies are removed and live records are kept', () => {
  const values = new Map([
    ['contraction-tracker:backup:1', '{"old":1}'],
    ['contraction-tracker:backup:2', '{"old":2}'],
    ['contraction-tracker:backup:3', ''],
    ['contraction-tracker:v1', '{"contractions":[]}'],
    ['contraction-tracker:backup-dismissed', '123'],
  ]);
  globalThis.localStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
  clearRetiredBackupCopies();
  assert.deepEqual([...values.keys()].sort(), ['contraction-tracker:backup-dismissed', 'contraction-tracker:v1']);
});

test('clearing retired copies never throws when storage is blocked', () => {
  globalThis.localStorage = {
    removeItem: () => { throw new DOMException('blocked', 'SecurityError'); },
  };
  assert.doesNotThrow(() => clearRetiredBackupCopies());
});
