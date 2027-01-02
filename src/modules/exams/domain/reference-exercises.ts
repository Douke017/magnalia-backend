import { exerciseIdentity } from '../../../common/validation/exercise-identity.js';
import type { ResultCriterion } from './result-criterion.js';

export const identifyReferenceExercise = exerciseIdentity;

export interface ReferenceStep {
  readonly numero: number;
  readonly latex: string;
}

export interface ReferenceExercise {
  readonly enunciado?: string;
  readonly ejercicio: string;
  readonly pasos: readonly ReferenceStep[];
  readonly criterioResultado?: ResultCriterion | null;
}

export function parentExerciseKeys(
  reference: readonly { readonly clavePadre: string | null }[],
): Set<string> {
  return new Set(reference.flatMap(({ clavePadre }) => clavePadre === null ? [] : [clavePadre]));
}

export function stripGroupingCriteria(reference: readonly ReferenceExercise[]): ReferenceExercise[] {
  const identities = reference.map(({ ejercicio }) => identifyReferenceExercise(ejercicio));
  const parents = parentExerciseKeys(identities.map(({ parentKey }) => ({ clavePadre: parentKey })));
  return reference.map((entry, index) => (
    entry.criterioResultado && parents.has(identities[index]!.key)
      ? { ejercicio: entry.ejercicio, ...(entry.enunciado ? { enunciado: entry.enunciado } : {}), pasos: entry.pasos }
      : entry
  ));
}

export function isReferenceExerciseLabel(label: string): boolean {
  return label.length > 0 && Array.from(label).length <= 80;
}

export function isReferenceStepNumber(number: number, seen: ReadonlySet<number>): boolean {
  return Number.isInteger(number) && number >= 1 && !seen.has(number);
}

export function isReferenceStepContent(latex: string): boolean {
  return latex.length > 0 && Array.from(latex).length <= 9000;
}
