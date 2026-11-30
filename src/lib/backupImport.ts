// Build backups for export, and plan backup imports.
//
// Plan a backup import: merge the imported records into what is stored now and
// list the localStorage writes needed. Nothing is written here; the caller
// commits `entries` as one batch so a failed import leaves data unchanged.

import { buildBackup, mergeBackup, type BackupData, type ImportResult } from './backup.ts';
import { getChecklist, type ChecklistItem } from './checklist.ts';
import type { Contraction } from './contractions.ts';
import { getExams, type CervicalExam } from './hospital.ts';
import { JOURNEY_STORAGE_KEY, mergeJourney, type JourneyDocument } from './journey.ts';
import { getPeople, getSessions, type Person, type Session } from './sessions.ts';

export const CONTRACTIONS_STORAGE_KEY = 'contraction-tracker:v1';

export type BackupImportPlan = {
  result: ImportResult;
  entries: { key: string; value: string; shadow: boolean }[];
  contractions: Contraction[];
  sessions: Session[];
  journey: JourneyDocument;
};

export function planBackupImport(
  migrated: BackupData,
  contractions: Contraction[],
  journey: JourneyDocument,
): BackupImportPlan {
  const liveSessions = getSessions();
  const existingContractions = new Map<string, Contraction>(contractions.map((c) => [c.id, c]));
  const existingSessions = new Map<string, Session>(liveSessions.map((s) => [s.id, s]));
  const existingPeople = new Map<string, Person>(getPeople().map((p) => [p.id, p]));
  const existingExams = new Map<string, Map<string, CervicalExam>>();
  const existingChecklists = new Map<string, Map<string, ChecklistItem>>();
  for (const s of liveSessions) {
    existingExams.set(s.id, new Map(getExams(s.id).map((x) => [x.id, x])));
    existingChecklists.set(s.id, new Map(getChecklist(s.id).map((i) => [i.id, i])));
  }

  const result = mergeBackup(migrated, {
    contractions: existingContractions,
    sessions: existingSessions,
    people: existingPeople,
    exams: existingExams,
    checklists: existingChecklists,
  });

  const nextContractions = [...existingContractions.values()];
  const nextSessions = [...existingSessions.values()];
  const nextJourney = mergeJourney(journey, migrated.journey);
  const entries = [
    { key: CONTRACTIONS_STORAGE_KEY, value: JSON.stringify({ contractions: nextContractions }), shadow: true },
    { key: 'contraction-tracker:sessions', value: JSON.stringify(nextSessions), shadow: true },
    { key: 'contraction-tracker:people', value: JSON.stringify([...existingPeople.values()]), shadow: true },
    { key: JOURNEY_STORAGE_KEY, value: JSON.stringify(nextJourney), shadow: true },
  ];
  for (const [sid, exams] of existingExams) {
    entries.push({ key: `contraction-tracker:cervical-exams:${sid}`, value: JSON.stringify([...exams.values()]), shadow: true });
  }
  for (const [sid, items] of existingChecklists) {
    entries.push({ key: `contraction-tracker:checklist:${sid}`, value: JSON.stringify([...items.values()]), shadow: true });
  }
  return { result, entries, contractions: nextContractions, sessions: nextSessions, journey: nextJourney };
}

/** Build a full portable backup from the current records and stored sessions, contacts, exams and checklists. */
export function collectBackup(
  contractions: Contraction[],
  current: Contraction | null,
  journey: JourneyDocument,
): BackupData {
  const sessions = getSessions();
  const exams: Record<string, unknown[]> = {};
  const checklists: Record<string, unknown[]> = {};
  for (const s of sessions) {
    exams[s.id] = getExams(s.id);
    checklists[s.id] = getChecklist(s.id);
  }
  return buildBackup({ contractions, current, sessions, people: getPeople(), exams, checklists, journey });
}
