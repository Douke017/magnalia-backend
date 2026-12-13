import { createHash } from 'node:crypto';
import { exerciseIdentity } from '../../../common/validation/exercise-identity.js';
import { normalizeStoredResultCriterion } from './result-criterion-parser.js';
import type { ReferenceEntry, ReferenceExercise } from './types/exams.types.js';

export function parentExerciseKeys(reference: readonly ReferenceEntry[]): Set<string> {
  return new Set(reference.flatMap(({ clavePadre }) => clavePadre === null ? [] : [clavePadre]));
}

function stableExerciseId(versionId: string, index: number): string {
  const hash = createHash('sha256').update(`${versionId}:${index}`).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-8${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export function readReferenceEntries(versionId: string, json: string): ReferenceEntry[] {
  const exercises = JSON.parse(json) as (ReferenceExercise & Partial<ReferenceEntry>)[];
  return exercises.map((exercise, index) => {
    const { key, parentKey } = exerciseIdentity(exercise.ejercicio);
    return {
      ejercicio: exercise.ejercicio,
      pasos: exercise.pasos,
      ejercicioId: exercise.ejercicioId ?? stableExerciseId(versionId, index),
      claveEjercicio: key,
      clavePadre: parentKey,
      criterioResultado: normalizeStoredResultCriterion(exercise.criterioResultado),
    };
  });
}
