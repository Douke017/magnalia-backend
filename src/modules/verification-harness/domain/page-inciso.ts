import { exerciseIdentity } from '../../../common/validation/exercise-identity.js';
import type { TranscribedStep } from './booklet-evaluation.types.js';

interface IncisoReference {
  readonly claveEjercicio: string;
  readonly clavePadre?: string | null;
  readonly enunciado?: string;
}

// Compare the printed question only. Keep signs, indices, exponents and
// delimiters. This is an identity check, not mathematical simplification.
function expression(source: string): string {
  return (
    source
      .trim()
      .replace(/^\\text\{[^{}]*\}\s*/u, '')
      .replace(/\\(?:left|right)\b/gu, '')
      // Juxtaposition with a named function is common. Never join numbers.
      .replace(/\\cdot(?=\s*\\(?:operatorname|sin|cos|tan|log|ln)\b)/gu, '')
      .replace(/\\(?:,|;|!| )|\s/gu, '')
      .replace(/[.;]$/u, '')
  );
}

export function identifyPageInciso(
  page: readonly TranscribedStep[],
  previousKey: string | undefined,
  reference: readonly IncisoReference[],
  closed: ReadonlySet<string>,
): { key: string; length: number } | undefined {
  const first = page[0];
  if (
    !previousKey ||
    !first?.latex ||
    first.lectura !== 'LEGIBLE' ||
    first.ejercicioId !== undefined ||
    first.corregido ||
    first.continuityReviewFor
  )
    return;
  const prior = /^(\d+(?:\.\d+)*)([a-z])$/u.exec(previousKey);
  if (!prior) return;
  const family = prior[1]!;
  const letter = prior[2]!.charCodeAt(0);
  const candidateKey = family + String.fromCharCode(letter + 1);
  const nextLetter = String.fromCharCode(letter + 2);
  if (closed.has(candidateKey)) return;
  const raw = exerciseIdentity(first.ejercicio);
  const localLetter = raw.key.replace(/[.)]$/u, '');
  if (
    raw.ambiguous ||
    (!closed.has(raw.key) &&
      (!/^[a-z]$/u.test(localLetter) ||
        reference.some((item) => item.claveEjercicio === family + localLetter)))
  )
    return;
  if (
    reference.some(
      (item) => item.claveEjercicio === raw.key && !closed.has(raw.key),
    )
  )
    return;

  const length = page.findIndex((step) => step.ejercicio !== first.ejercicio);
  if (
    length < 1 ||
    page
      .slice(0, length)
      .some(
        (step) =>
          step.ejercicioId !== undefined ||
          step.corregido ||
          step.continuityReviewFor,
      )
  )
    return;
  const next = page[length]!;
  if (
    next.ejercicioId !== undefined ||
    next.corregido ||
    next.continuityReviewFor
  )
    return;
  const nextKey = exerciseIdentity(next.ejercicio).key;
  if (
    nextKey !== family + nextLetter &&
    nextKey.replace(/[.)]$/u, '') !== nextLetter
  )
    return;
  if (!reference.some((item) => item.claveEjercicio === family + nextLetter))
    return;

  const opening = expression(first.latex).replace(/=$/u, '');
  if (opening.length < 16 || !opening.includes('\\')) return;
  const matches = reference.filter(
    (item) => item.enunciado && expression(item.enunciado) === opening,
  );
  if (
    matches.length !== 1 ||
    matches[0]?.claveEjercicio !== candidateKey ||
    matches[0].clavePadre !== family
  )
    return;
  return { key: candidateKey, length };
}
