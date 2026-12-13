import { equal, parseExactScalar, type Rational } from '../../../common/validation/exact-rational.js';
import { stripAnswerFormatting } from '../../../common/validation/exact-result-expression.js';
import { exerciseIdentity } from '../../../common/validation/exercise-identity.js';
import { parentExerciseKeys } from '../../exams/application/reference-identity.js';
import type { ExtendedResultTarget, ReferenceEntry, ResultTarget } from '../../exams/application/types/exams.types.js';
import { assessExtendedResult } from './extended-result-assessment.js';
import type { ResultAssessment, ResultAssessmentItem, TranscribedStep } from './types/booklets.types.js';

type TargetValue =
  | { kind: 'other' | 'indeterminate' }
  | { kind: 'exact' | 'exclusion'; value: Rational };

type TargetMatch = 'same' | 'other' | 'indeterminate';
type AssociatedStep = { step: TranscribedStep; confirmed: boolean };
type ScalarTarget = Exclude<ResultTarget, ExtendedResultTarget>;

const RELATION = /(=|≠|≈|≃|<|>|≤|≥|∈|\\neq?(?![a-zA-Z])|\\(?:approx|simeq|sim|leq?|geq?|in)\b)/u;
const EXCLUSION = /^(?:≠|\\neq?)$/u;
const SCALAR_COMMENT = /^(?:fin(?: del (?:ejercicio|inciso))?)[.!]?$/iu;
const ANSWER_ANNOTATION = /^(?:respuesta|resultado)(?:\s+final)?\s*[:=]\s*(.*)$/isu;
const OPEN_ARITHMETIC = /[=+*/-]\s*$/u;

function targetMatch(side: string, target: Exclude<ScalarTarget, { tipo: 'VALOR' }>): TargetMatch {
  // Keep numeric spacing intact for the rational parser. Only strip formatting
  // on the side used to identify the variable or function.
  const identity = side
    .replace(/\\(?:quad|qquad|enspace|thinspace|medspace|thickspace)\b|\\[,!:; ]|~/gu, ' ')
    .trim();
  if (target.tipo === 'VARIABLE') {
    const variable = /^\(\s*([a-zA-Z][a-zA-Z0-9]*)\s*\)$/u.exec(identity)?.[1] ?? identity;
    return variable === target.nombre ? 'same' : 'other';
  }
  const call = /^([a-zA-Z][a-zA-Z0-9]*)\s*\(([\s\S]+)\)$/u.exec(identity);
  if (call?.[1] !== target.nombre) return 'other';
  const argument = parseExactScalar(call[2]!);
  const expected = parseExactScalar(target.argumento);
  if (!argument || !expected) return 'indeterminate';
  return equal(argument, expected) ? 'same' : 'other';
}

function targetValue(latex: string, target: ScalarTarget, markedAnswer = false): TargetValue {
  const source = stripAnswerFormatting(latex.replace(/\\(?:left|right)\s*(?=[()[\]])/gu, ''));
  const annotation = source.replace(/^\\text\{([^{}]+)\}$/u, '$1').trim();
  if (target.tipo === 'VALOR') {
    if (!markedAnswer && SCALAR_COMMENT.test(annotation)) {
      return { kind: 'other' };
    }
    const value = parseExactScalar(source);
    return value ? { kind: 'exact', value } : { kind: 'indeterminate' };
  }
  const possibleAnswerText = ANSWER_ANNOTATION.exec(annotation)?.[1];
  const parts = (possibleAnswerText ?? source).split(RELATION);
  const sides = parts.filter((_, index) => index % 2 === 0);
  if (sides.length < 2) return { kind: markedAnswer || possibleAnswerText !== undefined ? 'indeterminate' : 'other' };
  const matches = sides.map((side) => targetMatch(side, target));
  if (matches.every((match) => match === 'other')) return { kind: 'other' };
  if (possibleAnswerText !== undefined || sides.length !== 2 || matches.includes('indeterminate') ||
      matches[0] === matches[1]) return { kind: 'indeterminate' };
  const relation = parts[1]!;
  const kind = relation === '=' ? 'exact' : EXCLUSION.test(relation) ? 'exclusion' : null;
  if (!kind) return { kind: 'indeterminate' };
  const value = parseExactScalar(sides[matches[0] === 'same' ? 1 : 0]!);
  return value ? { kind, value } : { kind: 'indeterminate' };
}

function canChangeResult(actual: Rational, other: TargetValue): boolean {
  switch (other.kind) {
    case 'other': return false;
    case 'indeterminate': return true;
    case 'exact': return !equal(actual, other.value);
    case 'exclusion': return equal(actual, other.value);
  }
}

function evidence(step: TranscribedStep | undefined, exerciseLabel: string): ResultAssessmentItem['evidencia'] {
  if (!step) return null;
  return {
    pagina: step.pagina,
    paso: step.paso,
    ...(step.ejercicio === exerciseLabel ? {} : { ejercicio: step.ejercicio }),
  };
}

function isExplicitUnfinished(source: string | null): boolean {
  if (source === null) return false;
  const text = source.trim().replace(/^\\text\{([^{}]+)\}$/u, '$1').normalize('NFC');
  return /^(?:no (?:termin[eé]|pude resolver(?:lo)?|lo resolv[ií])(?: el (?:ejercicio|inciso))?|sin resolver)[.!]?$/iu.test(text);
}

function showsUnfinishedWork(source: string | null, target: ScalarTarget): boolean {
  if (source === null || source.trim().startsWith('\\text{')) return false;
  if (target.tipo === 'VALOR') return OPEN_ARITHMETIC.test(source);
  if (!source.includes('=') && !OPEN_ARITHMETIC.test(source)) return false;
  if (target.tipo === 'FUNCION') {
    const calls = source.match(/[a-zA-Z][a-zA-Z0-9]*\s*\([^()]*\)/gu) ?? [];
    return calls.some((call) => targetMatch(call, target) === 'same');
  }
  const symbols: readonly string[] = source.match(/[a-zA-Z][a-zA-Z0-9]*/gu) ?? [];
  return symbols.includes(target.nombre) && /[=+*/0-9-]/u.test(source);
}

function assessItem(
  exercise: ReferenceEntry,
  steps: readonly AssociatedStep[],
  ambiguous: boolean,
  completePages: boolean,
): ResultAssessmentItem {
  const criterion = exercise.criterioResultado;
  const item: ResultAssessmentItem = {
    ejercicioId: exercise.ejercicioId,
    ejercicio: exercise.ejercicio,
    estado: 'PENDIENTE',
    motivo: 'El ítem requiere un objetivo y resultado esperado confirmados.',
    resultadoEsperado: criterion?.resultadoEsperado ?? null,
    resultadoLeido: null,
    puntajeMaximo: criterion?.puntajeMaximo ?? null,
    puntos: null,
    evidencia: null,
  };
  if (!criterion) return item;
  const pendingAt = (step: TranscribedStep | undefined, reason: string): ResultAssessmentItem => ({
    ...item, motivo: reason, resultadoLeido: step?.latex ?? null,
    evidencia: evidence(step, exercise.ejercicio),
  });
  if (ambiguous) return pendingAt(steps.at(-1)?.step, 'La etiqueta no identifica un único ítem de referencia.');
  if (steps.length === 0) return pendingAt(undefined, 'La transcripción no aporta evidencia para confirmar que el ítem quedó en blanco.');
  const target = criterion.objetivo;
  if (target.tipo !== 'VALOR' && target.tipo !== 'VARIABLE' && target.tipo !== 'FUNCION') {
    const verdict = assessExtendedResult(target, criterion.resultadoEsperado, steps, completePages);
    return {
      ...item, estado: verdict.status,
      puntos: verdict.status === 'PENDIENTE' || criterion.puntajeMaximo === null
        ? null : verdict.status === 'CORRECTO' ? criterion.puntajeMaximo : 0,
      motivo: verdict.reason ?? (verdict.status === 'CORRECTO'
        ? 'La respuesta completa es equivalente a la referencia.'
        : 'La respuesta completa difiere de la referencia.'),
      resultadoLeido: verdict.text ?? verdict.step?.latex ?? null,
      evidencia: evidence(verdict.step, exercise.ejercicio),
    };
  }

  const expected = parseExactScalar(criterion.resultadoEsperado);
  if (!expected) return { ...item, motivo: 'El resultado esperado no se puede comprobar como racional exacto.' };
  const lines = steps.map(({ step, confirmed }) => ({
    step, confirmed,
    response: step.latex === null ? { kind: 'other' } as const
      : targetValue(step.latex, target, step.marcaCierre === 'RESPUESTA'),
  }));
  const marked = lines.filter(({ step, confirmed, response }) => {
    if (!confirmed || step.marcaCierre === undefined) return false;
    return step.marcaCierre !== 'RESPUESTA' || step.latex === null ||
      response.kind === 'exact' || response.kind === 'indeterminate';
  });
  // A visible boundary records where the work ends, even when an answer precedes it.
  const mark = marked.findLast(({ step }) => step.marcaCierre !== 'LIMITE_VISIBLE') ?? marked.at(-1);
  const lastMark = mark?.step;
  const markIndex = mark ? lines.indexOf(mark) : -1;
  const doubt = lines.find(({ step }, index) => step.lectura === 'DUDOSA' &&
    (step.marcaCierre !== undefined || index >= markIndex));
  if (doubt) return pendingAt(doubt.step, 'La lectura del cierre es dudosa.');

  if (lastMark?.marcaCierre === 'INCONCLUSO' || lastMark?.marcaCierre === 'LIMITE_VISIBLE') {
    const legible = lines.every(({ step }) => step.lectura === 'LEGIBLE');
    const declared = lastMark.marcaCierre === 'INCONCLUSO' && isExplicitUnfinished(lastMark.latex);
    const visibleStop = lastMark.marcaCierre === 'LIMITE_VISIBLE' &&
      showsUnfinishedWork(lastMark.latex, target);
    const unfinishedOperation = visibleStop && mark?.response.kind === 'indeterminate' &&
      OPEN_ARITHMETIC.test(lastMark.latex ?? '');
    // An explicit statement of abandonment or an unfinished operator can
    // establish the boundary. Any other possible answer must be reviewed.
    const possibleAnswer = lines.find(({ step, response }) => response.kind !== 'other' &&
      (step !== lastMark || (!declared && !unfinishedOperation)));
    if (possibleAnswer) {
      return pendingAt(possibleAnswer.step, 'Hay un posible resultado que requiere revisión antes de declarar inconcluso el ítem.');
    }
    if (!completePages || !legible || lines.at(-1)?.step !== lastMark ||
        (!visibleStop && (!declared || steps.length < 2))) {
      return pendingAt(lastMark, completePages
        ? 'El manuscrito no permite establecer dónde se detuvo sin resolver el objetivo.'
        : 'El docente aún no confirmó todas las hojas de esta versión.');
    }
    return {
      ...item, estado: 'INCONCLUSO', puntos: criterion.puntajeMaximo === null ? null : 0,
      motivo: 'El desarrollo legible terminó sin resolver el objetivo en el cuadernillo completo.',
      resultadoLeido: lastMark.latex, evidencia: evidence(lastMark, exercise.ejercicio),
    };
  }

  if (!mark || mark.step.latex === null) {
    const unconfirmed = lines.findLast(({ confirmed, response }) => !confirmed && response.kind !== 'other');
    return pendingAt(unconfirmed?.step ?? lines.at(-1)?.step, 'No se identificó una respuesta explícita al objetivo.');
  }
  const actual = mark.response;
  if (actual.kind !== 'exact') {
    return pendingAt(mark.step, 'La respuesta no es un racional verificable para el objetivo.');
  }
  const conflictingLater = lines.slice(markIndex + 1).find(({ response }) => canChangeResult(actual.value, response));
  const conflictingMark = marked.some(({ step, response }) =>
    step !== mark.step && step.marcaCierre === 'RESPUESTA' && canChangeResult(actual.value, response));
  const conflicting = conflictingLater?.step ?? (conflictingMark ? mark.step : undefined);
  if (conflicting) {
    return pendingAt(conflicting, 'Otra línea del mismo objetivo puede cambiar la respuesta y requiere revisión.');
  }

  const correct = equal(actual.value, expected);
  return {
    ...item,
    estado: correct ? 'CORRECTO' : 'INCORRECTO',
    motivo: correct ? 'El resultado es equivalente al esperado.' : 'El resultado difiere del esperado.',
    resultadoLeido: mark.step.latex,
    evidencia: evidence(mark.step, exercise.ejercicio),
    puntos: correct ? criterion.puntajeMaximo : criterion.puntajeMaximo === null ? null : 0,
  };
}

// A JS number's shortest decimal can have a negative exponent down to -324.
function scoreUnits(score: number): bigint {
  const [coefficient, exponent = '0'] = score.toString().split('e');
  const [integer, fraction = ''] = coefficient!.split('.');
  return BigInt(integer + fraction) * 10n ** BigInt(324 + Number(exponent) - fraction.length);
}

export function assessBookletResults(input: {
  readonly reference: readonly ReferenceEntry[];
  readonly transcription: readonly TranscribedStep[];
  readonly referenceId: string;
  readonly version: number;
  readonly maximum: number | null;
  readonly completePages: boolean;
}): { assessment: ResultAssessment; total: number | null } {
  const groups = new Map<string, AssociatedStep[]>();
  const counts = new Map<string, number>();
  const parents = parentExerciseKeys(input.reference);
  for (const entry of input.reference) counts.set(entry.claveEjercicio, (counts.get(entry.claveEjercicio) ?? 0) + 1);
  // Each checkpoint already preserves reading order within a page. Step numbers
  // are local to an exercise, so they cannot order two different labels.
  const readingOrder = [...input.transcription].sort((left, right) => left.pagina - right.pagina);
  let activeExercises: readonly string[] = [];
  let unassociatedEvidence: TranscribedStep | undefined;
  for (const step of readingOrder) {
    const identity = exerciseIdentity(step.ejercicio);
    const confirmed = identity.key !== 'sin identificar' && !identity.ambiguous;
    if (confirmed) activeExercises = [identity.key];
    if (identity.ambiguous) {
      activeExercises = identity.alternatives ?? input.reference
        .filter(({ clavePadre }) => clavePadre === identity.parentKey)
        .map(({ claveEjercicio }) => claveEjercicio);
      activeExercises = [...new Set([...activeExercises, identity.key])];
    }
    if (!confirmed || !counts.has(identity.key) || parents.has(identity.key)) {
      unassociatedEvidence ??= step;
    }
    for (const candidate of activeExercises) {
      const association = { step, confirmed };
      const previous = groups.get(candidate);
      if (previous) previous.push(association);
      else groups.set(candidate, [association]);
    }
  }
  const items = input.reference
    .filter((entry) => !parents.has(entry.claveEjercicio) && (entry.pasos.length > 0 || entry.criterioResultado !== null))
    .map((entry) => {
      const rows = groups.get(entry.claveEjercicio);
      const ambiguous = counts.get(entry.claveEjercicio) !== 1 ||
        exerciseIdentity(entry.ejercicio).ambiguous === true || (!rows && unassociatedEvidence !== undefined);
      return assessItem(entry, rows ?? (unassociatedEvidence ? [{ step: unassociatedEvidence, confirmed: false }] : []),
        ambiguous, input.completePages);
    });
  let points = 0n;
  let maximum = 0n;
  let assessed = 0;
  for (const item of items) {
    if (item.puntajeMaximo === null || item.puntos === null) continue;
    assessed++;
    points += scoreUnits(item.puntos);
    maximum += scoreUnits(item.puntajeMaximo);
  }
  const subtotal = assessed === 0 ? null : {
    puntos: Number(`${points}e-324`),
    puntajeMaximo: Number(`${maximum}e-324`),
  };
  return {
    assessment: {
      referenciaVersion: input.referenceId, cuadernilloVersion: input.version,
      puntajeMaximo: input.maximum, items, subtotal,
    },
    total: assessed === items.length && input.maximum !== null && maximum === scoreUnits(input.maximum)
      ? subtotal?.puntos ?? null : null,
  };
}
