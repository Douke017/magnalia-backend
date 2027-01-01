import {
  exerciseIdentity,
  exerciseKeyInReference,
} from '../../../common/validation/exercise-identity.js';
import { createStepCounter } from './booklet-step-identity.js';
import type {
  Phase1Observation,
  StepRegion,
  TranscribedStep,
} from './booklet-evaluation.types.js';

export type HarnessStepState =
  | 'VALIDO'
  | 'ERROR_INICIAL'
  | 'ERROR_ARRASTRE'
  | 'RECTIFICADO'
  | 'METODO_NO_ADMITIDO'
  | 'DUDA_LECTURA'
  | 'NO_VERIFICABLE';

export type StoredClosingMark = 'RESPUESTA' | 'FINAL' | null;

export interface RawHarnessPageStep {
  readonly pasoId?: string;
  readonly ejercicioId?: string | null;
  readonly corregido?: boolean;
  readonly latexOriginal?: string | null;
  readonly region?: StepRegion | null;
  readonly ejercicio: string;
  readonly latex: string | null;
  readonly lectura: TranscribedStep['lectura'];
  readonly marcaCierre?: TranscribedStep['marcaCierre'];
}

export interface RawHarnessPage {
  readonly pageNumber: number;
  readonly steps: readonly RawHarnessPageStep[];
}

export interface HarnessReferenceDescriptor {
  readonly ejercicioId: string;
  readonly claveEjercicio: string;
  readonly clavePadre: string | null;
}

export interface OrderedHarnessStep extends TranscribedStep {
  readonly pageOrder: number;
  readonly resolvedExerciseId: string | null;
  readonly storedClosingMark: StoredClosingMark;
}

export interface PersistedDevelopmentStepRow {
  readonly stepId?: string;
  readonly exerciseId: string | null;
  readonly exerciseLabel: string;
  readonly pageNumber: number;
  readonly pageOrder: number;
  readonly stepNumber: number;
  readonly region: StepRegion | null;
  readonly readLatex: string | null;
  readonly storedClosingMark: StoredClosingMark;
  readonly stepState: HarnessStepState;
  readonly errorTypeCode: string | null;
  readonly verificationDetail: string | null;
}

function normalizeStepLatex(
  reading: TranscribedStep['lectura'],
  latex: string | null,
): string | null {
  if (reading === 'DUDOSA' || latex === null) {
    return null;
  }
  const normalized = latex.replace(/\r\n?/gu, '\n').trim();
  return normalized.length > 0 ? normalized : null;
}

function toStoredClosingMark(
  mark: TranscribedStep['marcaCierre'],
): StoredClosingMark {
  if (mark === 'RESPUESTA') {
    return 'RESPUESTA';
  }
  if (mark === 'LIMITE_VISIBLE') {
    return 'FINAL';
  }
  return null;
}

export function fromStoredClosingMark(
  mark: string | null,
): TranscribedStep['marcaCierre'] {
  if (mark === 'RESPUESTA') {
    return 'RESPUESTA';
  }
  if (mark === 'FINAL') {
    return 'LIMITE_VISIBLE';
  }
  return undefined;
}

function isUnidentifiedExerciseLabel(label: string): boolean {
  const { key } = exerciseIdentity(label);
  return key === 'sin identificar';
}

// Quarantine only a prefix that repeats closed exercise numbers while
// another development remains open on the immediately preceding page.
function suspectPrefix(
  page: RawHarnessPage,
  previous: OrderedHarnessStep | undefined,
  closed: ReadonlySet<string>,
  reference: readonly HarnessReferenceDescriptor[],
  keyByExerciseId: ReadonlyMap<string, string>,
): { length: number; openKey: string } | undefined {
  if (!previous || previous.pagina + 1 !== page.pageNumber ||
      previous.marcaCierre || !previous.resolvedExerciseId || !closed.size) return;
  const openKey = keyByExerciseId.get(previous.resolvedExerciseId);
  if (!openKey) return;
  const parent = /^(\d+)/u.exec(openKey)?.[1];
  if (!parent || closed.has(openKey)) return;

  let length = 0;
  for (const step of page.steps) {
    const label = step.ejercicio.trim();
    if (length && isUnidentifiedExerciseLabel(label)) {
      length++;
      continue;
    }
    const number = /^(\d+)[.)]?$/u.exec(label)?.[1];
    if (!number || Number(number) >= Number(parent)) break;
    const children = reference.filter(item => item.clavePadre === number);
    const alreadyClosed = children.length
      ? children.every(child => closed.has(child.claveEjercicio))
      : closed.has(number);
    if (!alreadyClosed) break;
    length++;
  }
  return length ? { length, openKey } : undefined;
}

export function orderStepsForHarness(
  pages: readonly RawHarnessPage[],
  referenceExercises: readonly HarnessReferenceDescriptor[] = [],
): OrderedHarnessStep[] {
  const sortedPages = [...pages].sort((a, b) => a.pageNumber - b.pageNumber);
  const referenceKeys = referenceExercises.map((item) => item.claveEjercicio);
  const exerciseIdByKey = new Map(
    referenceExercises.map((item) => [item.claveEjercicio, item.ejercicioId]),
  );

  const keyByExerciseId = new Map(
    referenceExercises.map((item) => [item.ejercicioId, item.claveEjercicio]),
  );
  const closed = new Set<string>();
  const nextStep = createStepCounter();
  let previousResolvedExerciseId: string | null = null;
  const ordered: OrderedHarnessStep[] = [];

  for (const page of sortedPages) {
    const prefix = suspectPrefix(page, ordered.at(-1), closed, referenceExercises, keyByExerciseId);
    for (let index = 0; index < page.steps.length; index += 1) {
      const raw = page.steps[index]!;
      const label = raw.ejercicio.trim() || 'Sin identificar';
      const normalizedLatex = normalizeStepLatex(raw.lectura, raw.latex);
      const effectiveReading: TranscribedStep['lectura'] =
        normalizedLatex === null ? 'DUDOSA' : raw.lectura;
      const stepNumber = nextStep(label);

      let resolvedExerciseId: string | null = null;
      const reviewFor = prefix && index < prefix.length ? prefix.openKey : undefined;
      if (reviewFor) {
        previousResolvedExerciseId = null;
      } else if (referenceExercises.length > 0) {
        if (isUnidentifiedExerciseLabel(label)) {
          resolvedExerciseId = previousResolvedExerciseId;
        } else {
          const matchedKey = exerciseKeyInReference(label, referenceKeys);
          resolvedExerciseId = matchedKey
            ? (exerciseIdByKey.get(matchedKey) ?? null)
            : null;
        }
        previousResolvedExerciseId = resolvedExerciseId;
        // An unlabelled line may itself be the last line of the resolved exercise.
        const key = resolvedExerciseId && keyByExerciseId.get(resolvedExerciseId);
        if (key) {
          if (raw.marcaCierre === 'RESPUESTA' || raw.marcaCierre === 'LIMITE_VISIBLE') {
            closed.add(key);
          } else {
            closed.delete(key);
          }
        }
      }

      ordered.push({
        ...(raw.pasoId !== undefined ? { pasoId: raw.pasoId } : {}),
        ...(raw.ejercicioId !== undefined ? { ejercicioId: raw.ejercicioId } : {}),
        ...(raw.corregido !== undefined ? { corregido: raw.corregido } : {}),
        ...(raw.latexOriginal !== undefined ? { latexOriginal: raw.latexOriginal } : {}),
        ...(raw.region !== undefined ? { region: raw.region } : {}),
        ejercicio: label,
        pagina: page.pageNumber,
        paso: stepNumber,
        latex: normalizedLatex,
        lectura: effectiveReading,
        ...(raw.marcaCierre !== undefined
          ? { marcaCierre: raw.marcaCierre }
          : {}),
        ...(reviewFor ? { continuityReviewFor: reviewFor } : {}),
        pageOrder: index + 1,
        resolvedExerciseId: raw.ejercicioId !== undefined ? raw.ejercicioId : resolvedExerciseId,
        storedClosingMark: toStoredClosingMark(raw.marcaCierre),
      });
    }
  }

  return ordered;
}

export function orderTranscribedStepsForHarness(
  transcription: readonly TranscribedStep[],
  referenceExercises: readonly HarnessReferenceDescriptor[] = [],
): OrderedHarnessStep[] {
  const byPage = new Map<number, RawHarnessPageStep[]>();
  for (const step of transcription) {
    const list = byPage.get(step.pagina) ?? [];
    list.push({
      ...(step.pasoId !== undefined ? { pasoId: step.pasoId } : {}),
      ...(step.ejercicioId !== undefined ? { ejercicioId: step.ejercicioId } : {}),
      ...(step.corregido !== undefined ? { corregido: step.corregido } : {}),
      ...(step.latexOriginal !== undefined ? { latexOriginal: step.latexOriginal } : {}),
      ...(step.region !== undefined ? { region: step.region } : {}),
      ejercicio: step.ejercicio,
      latex: step.latex,
      lectura: step.lectura,
      ...(step.marcaCierre !== undefined
        ? { marcaCierre: step.marcaCierre }
        : {}),
    });
    byPage.set(step.pagina, list);
  }
  const pages: RawHarnessPage[] = [...byPage.entries()].map(
    ([pageNumber, steps]) => ({
      pageNumber,
      steps,
    }),
  );
  return orderStepsForHarness(pages, referenceExercises);
}

export function prepareComparisonSteps(
  steps: readonly TranscribedStep[],
  reference: readonly HarnessReferenceDescriptor[],
): TranscribedStep[] {
  return orderTranscribedStepsForHarness(steps, reference).map(
    ({ ejercicio, pagina, paso, latex, lectura, marcaCierre, continuityReviewFor }) => ({
      ...(continuityReviewFor ? { continuityReviewFor } : {}),
      ejercicio,
      pagina,
      paso,
      latex,
      lectura,
      ...(marcaCierre !== undefined ? { marcaCierre } : {}),
    }),
  );
}

function stepObservationKey(
  exercise: string,
  page: number,
  step: number,
): string {
  return JSON.stringify([exercise, page, step]);
}

function observationPriority(
  category: Phase1Observation['categoria'],
): number {
  switch (category) {
    case 'ERROR_SUSTENTADO':
      return 3;
    case 'PROCEDIMIENTO_POR_REVISAR':
      return 2;
    case 'DUDA_DE_LECTURA':
      return 1;
  }
}

export function mergeObservationsIntoHarnessSteps(
  orderedSteps: readonly OrderedHarnessStep[],
  observations: readonly Phase1Observation[],
): PersistedDevelopmentStepRow[] {
  const observationsByAnchor = new Map<string, Phase1Observation[]>();
  for (const obs of observations) {
    const key = stepObservationKey(obs.ejercicio, obs.pagina, obs.paso);
    const list = observationsByAnchor.get(key) ?? [];
    list.push(obs);
    observationsByAnchor.set(key, list);
  }

  return orderedSteps.map((step): PersistedDevelopmentStepRow => {
    const key = stepObservationKey(step.ejercicio, step.pagina, step.paso);
    const matched = observationsByAnchor.get(key) ?? [];

    const baseFields = {
      ...(step.pasoId !== undefined ? { stepId: step.pasoId } : {}),
      exerciseId: step.resolvedExerciseId,
      exerciseLabel: step.ejercicio,
      pageNumber: step.pagina,
      pageOrder: step.pageOrder,
      stepNumber: step.paso,
      region: step.region ?? null,
      storedClosingMark: step.storedClosingMark,
    } as const;

    if (step.lectura === 'DUDOSA' || step.latex === null) {
      const detail =
        matched.find((item) => item.categoria === 'DUDA_DE_LECTURA')?.detalle ??
        'No se distingue con certeza el desarrollo de este paso en la página indicada.';
      return {
        ...baseFields,
        readLatex: null,
        stepState: 'DUDA_LECTURA',
        errorTypeCode: 'LECTURA_DUDOSA',
        verificationDetail: detail,
      };
    }

    if (step.continuityReviewFor) {
      return {
        ...baseFields,
        exerciseId: null,
        readLatex: step.latex,
        stepState: 'NO_VERIFICABLE',
        errorTypeCode: 'CONTINUIDAD_POR_REVISAR',
        verificationDetail: matched.find(item => item.categoria === 'PROCEDIMIENTO_POR_REVISAR')?.detalle ?? null,
      };
    }

    if (matched.length === 0) {
      return {
        ...baseFields,
        readLatex: step.latex,
        stepState: 'VALIDO',
        errorTypeCode: null,
        verificationDetail: null,
      };
    }

    const sorted = [...matched].sort(
      (a, b) =>
        observationPriority(b.categoria) - observationPriority(a.categoria),
    );
    const primary = sorted[0]!;
    const combinedDetail = sorted
      .map((item) => item.detalle.trim())
      .filter((item, idx, arr) => item.length > 0 && arr.indexOf(item) === idx)
      .join(' ');

    if (primary.categoria === 'ERROR_SUSTENTADO') {
      return {
        ...baseFields,
        readLatex: step.latex,
        stepState: 'ERROR_INICIAL',
        errorTypeCode: 'ERROR_SUSTENTADO',
        verificationDetail: combinedDetail,
      };
    }

    if (primary.categoria === 'PROCEDIMIENTO_POR_REVISAR') {
      return {
        ...baseFields,
        readLatex: step.latex,
        stepState: 'NO_VERIFICABLE',
        errorTypeCode: 'PROCEDIMIENTO_POR_REVISAR',
        verificationDetail: combinedDetail,
      };
    }

    return {
      ...baseFields,
      readLatex: step.latex,
      stepState: 'DUDA_LECTURA',
      errorTypeCode: 'LECTURA_DUDOSA',
      verificationDetail: combinedDetail,
    };
  });
}

export function stepStateToObservationCategory(
  stepState: string,
): Phase1Observation['categoria'] | null {
  switch (stepState) {
    case 'DUDA_LECTURA':
      return 'DUDA_DE_LECTURA';
    case 'NO_VERIFICABLE':
      return 'PROCEDIMIENTO_POR_REVISAR';
    case 'ERROR_INICIAL':
    case 'ERROR_ARRASTRE':
    case 'METODO_NO_ADMITIDO':
      return 'ERROR_SUSTENTADO';
    default:
      return null;
  }
}
