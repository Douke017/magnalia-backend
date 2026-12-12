import { createHash } from 'node:crypto';
import type { ReferenceEntry, ReferenceExercise } from './types/exams.types.js';

function stableExerciseId(versionId: string, index: number): string {
  const hash = createHash('sha256').update(`${versionId}:${index}`).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export function readReferenceEntries(versionId: string, json: string): ReferenceEntry[] {
  const exercises = JSON.parse(json) as (ReferenceExercise & Partial<ReferenceEntry>)[];
  return exercises.map((exercise, index) => {
    if (exercise.ejercicioId && exercise.claveEjercicio) return exercise as ReferenceEntry;

    const label = exercise.ejercicio.normalize('NFC').trim().toLowerCase();
    const unprefixed = label.replace(/^(?:ejercicio|problema|inciso)\s+/u, '');
    const numbered = /^(\d+[a-z]?(?:\.\d+[a-z]?)*)(?:$|\s*[.:)–—-]\s*|\s+)/u.exec(unprefixed)?.[1];
    const parent = numbered?.includes('.')
      ? numbered.slice(0, numbered.lastIndexOf('.'))
      : numbered && /[a-z]$/u.test(numbered) ? numbered.slice(0, -1) : null;

    return {
      ejercicio: exercise.ejercicio,
      pasos: exercise.pasos,
      ejercicioId: stableExerciseId(versionId, index),
      claveEjercicio: numbered ?? unprefixed,
      clavePadre: parent,
    };
  });
}
