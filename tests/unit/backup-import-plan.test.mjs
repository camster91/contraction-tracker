import test from 'node:test';
import assert from 'node:assert/strict';

function installStorage(seed = {}) {
  const values = new Map(Object.entries(seed));
  globalThis.localStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
    clear: () => values.clear(),
    key: () => null,
    get length() { return values.size; },
  };
  return values;
}

const { collectBackup, planBackupImport } = await import('../../src/lib/backupImport.ts');
const { createDefaultJourney } = await import('../../src/lib/journey.ts');
const { migrateBackup } = await import('../../src/lib/backup.ts');

const NOW = '2026-11-30T12:00:00.000Z';
const kept = { id: 'c-1', start: '2026-11-30T10:00:00.000Z', end: '2026-11-30T10:01:00.000Z', sessionId: 'primary' };

test('import plan keeps existing records and adds only new ids', () => {
  installStorage({
    'contraction-tracker:people': JSON.stringify([{ id: 'p-1', name: 'Sam', relationship: 'partner', createdAt: NOW }]),
  });
  const journey = createDefaultJourney(NOW, 'journey-local');
  const imported = migrateBackup({
    version: 2,
    app: 'olive-contraction-tracker',
    savedAt: NOW,
    contractions: [
      { ...kept, note: 'imported copy must not replace the local record' },
      { id: 'c-2', start: '2026-11-30T10:05:00.000Z', end: '2026-11-30T10:06:00.000Z', sessionId: 'primary' },
    ],
    current: null,
    sessions: [],
    people: [
      { id: 'p-1', name: 'Imported Sam', relationship: 'partner', createdAt: NOW },
      { id: 'p-2', name: 'Alex', relationship: 'friend', createdAt: NOW },
    ],
    exams: {},
    checklists: {},
    journey: createDefaultJourney(NOW, 'journey-imported'),
  }, NOW, journey.profile.id);

  const plan = planBackupImport(imported, [kept], journey);

  assert.equal(plan.result.contractions, 1);
  assert.equal(plan.result.people, 1);
  assert.deepEqual(plan.contractions.map((c) => c.id), ['c-1', 'c-2']);
  assert.equal(plan.contractions[0].note, undefined, 'local record wins');
  assert.equal(plan.journey.profile.id, 'journey-local');
  const keys = plan.entries.map((entry) => entry.key);
  for (const key of ['contraction-tracker:v1', 'contraction-tracker:sessions', 'contraction-tracker:people', 'olive:journey:v1']) {
    assert.ok(keys.includes(key), `${key} is written`);
  }
  assert.ok(plan.entries.every((entry) => entry.shadow === true));
  const people = JSON.parse(plan.entries.find((entry) => entry.key === 'contraction-tracker:people').value);
  assert.deepEqual(people.map((p) => p.name), ['Sam', 'Alex']);
});

test('planning an import does not write any records', () => {
  // getChecklist() seeds the default hospital-bag list on first read; that
  // pre-existing behaviour is not part of the import plan.
  const values = installStorage();
  const journey = createDefaultJourney(NOW, 'journey-local');
  const imported = migrateBackup({
    version: 2, app: 'olive-contraction-tracker', savedAt: NOW,
    contractions: [kept], current: null, sessions: [], people: [], exams: {}, checklists: {},
    journey: createDefaultJourney(NOW, 'journey-imported'),
  }, NOW, journey.profile.id);
  planBackupImport(imported, [], journey);
  for (const key of ['contraction-tracker:v1', 'contraction-tracker:sessions', 'contraction-tracker:people', 'olive:journey:v1']) {
    assert.equal(values.has(key), false, `${key} is not written while planning`);
  }
});

test('collected backup includes records, sessions and the journey', () => {
  installStorage();
  const journey = createDefaultJourney(NOW, 'journey-local');
  const data = collectBackup([kept], null, journey);
  assert.equal(data.version, 2);
  assert.equal(data.app, 'olive-contraction-tracker');
  assert.deepEqual(data.contractions, [kept]);
  assert.ok(data.sessions.some((s) => s.id === 'primary'));
  assert.ok('primary' in data.exams && 'primary' in data.checklists);
  assert.equal(data.journey.profile.id, 'journey-local');
});
