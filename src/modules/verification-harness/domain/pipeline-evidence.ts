import { OBSERVATION_CATEGORIES } from '../../../common/constants/app.constants.js';
import type {
  BookletIssue,
  Phase1Observation,
  StepRegion,
  TranscribedStep,
} from './booklet-evaluation.types.js';

export const UNCERTAIN_READING_MESSAGE =
  'Algunos pasos requieren revisión por lectura dudosa.';

export function isBoundedText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    Array.from(value).length <= max
  );
}

function isUncertainStep(step: TranscribedStep): boolean {
  return step.lectura === 'DUDOSA' || step.latex === null;
}

type ReadingStep = Pick<
  TranscribedStep,
  'ejercicio' | 'latex' | 'lectura' | 'marcaCierre' | 'region'
>;

export function normalizeStepRegion(input: unknown): StepRegion | undefined {
  if (input === null || input === undefined || typeof input !== 'object') {
    return undefined;
  }
  const candidate = input as Record<string, unknown>;
  const x = candidate['x'];
  const y = candidate['y'];
  const width = candidate['ancho'];
  const height = candidate['alto'];
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isSafeInteger(x) ||
    !Number.isSafeInteger(y) ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    x < 0 ||
    y < 0 ||
    width <= 0 ||
    height <= 0 ||
    x + width > 1000 ||
    y + height > 1000
  ) {
    return undefined;
  }
  return { x, y, ancho: width, alto: height };
}

export function normalizeReadingStep(input: {
  readonly ejercicio: unknown;
  readonly latex: unknown;
  readonly lectura: unknown;
  readonly marcaCierre?: unknown;
  readonly region?: unknown;
}): ReadingStep | undefined {
  const {
    ejercicio: exercise,
    latex,
    lectura: reading,
    marcaCierre: ending,
    region: rawRegion,
  } = input;
  if (
    !isBoundedText(exercise, 80) ||
    (reading !== 'LEGIBLE' && reading !== 'DUDOSA') ||
    (latex !== null && !isBoundedText(latex, 9000)) ||
    (ending !== undefined && ending !== 'RESPUESTA' && ending !== 'INCONCLUSO' && ending !== 'LIMITE_VISIBLE') ||
    (ending === 'LIMITE_VISIBLE' && reading !== 'LEGIBLE') ||
    (reading === 'LEGIBLE' && latex === null)
  ) {
    return;
  }
  const region = normalizeStepRegion(rawRegion);
  return {
    ejercicio: exercise.trim(),
    latex: reading === 'DUDOSA' ? null : latex!.trim(),
    lectura: reading,
    ...(ending === undefined ? {} : { marcaCierre: ending }),
    ...(region === undefined ? {} : { region }),
  };
}

export function uncertainReadingIssue(
  transcription: readonly TranscribedStep[],
  observations: readonly Phase1Observation[],
): BookletIssue[] {
  return transcription.some(isUncertainStep) ||
    observations.some((o) => o.categoria === 'DUDA_DE_LECTURA')
    ? [
        {
          codigo: 'LECTURA_DUDOSA',
          mensaje: UNCERTAIN_READING_MESSAGE,
          reintentable: false,
        },
      ]
    : [];
}

function anchor(
  step: Pick<TranscribedStep, 'ejercicio' | 'pagina' | 'paso'>,
): string {
  return JSON.stringify([step.ejercicio, step.pagina, step.paso]);
}

export function uncertainReadingObservations(
  transcription: readonly TranscribedStep[],
): Phase1Observation[] {
  return transcription
    .filter(isUncertainStep)
    .map(({ ejercicio: exercise, pagina: page, paso: step }) => ({
      ejercicio: exercise,
      pagina: page,
      paso: step,
      categoria: 'DUDA_DE_LECTURA',
      detalle:
        'No se distingue con certeza el desarrollo de este paso en la página indicada.',
    }));
}

export function anchorComparisonObservations(
  transcription: readonly TranscribedStep[],
  proposed: readonly Phase1Observation[],
): Phase1Observation[] {
  const exactSources = new Map(
    transcription.map((step) => [anchor(step), step]),
  );
  const byPageStep = new Map<string, TranscribedStep[]>();
  for (const step of transcription) {
    const key = `${step.pagina}:${step.paso}`;
    const list = byPageStep.get(key) ?? [];
    list.push(step);
    byPageStep.set(key, list);
  }

  const observations = uncertainReadingObservations(transcription);
  const warned = new Set<number>();
  for (const step of transcription) {
    if (!step.continuityReviewFor || isUncertainStep(step) || warned.has(step.pagina)) continue;
    warned.add(step.pagina);
    observations.push({
      ejercicio: step.ejercicio, pagina: step.pagina, paso: step.paso,
      categoria: 'PROCEDIMIENTO_POR_REVISAR',
      detalle: 'Revisa el inicio de esta hoja. La numeración se repite y no permite identificar el ejercicio con certeza.',
    });
  }
  for (const observation of proposed) {
    if (!observation) continue;
    const step =
      exactSources.get(anchor(observation)) ??
      (() => {
        const candidates = byPageStep.get(
          `${observation.pagina}:${observation.paso}`,
        );
        return candidates?.length === 1 ? candidates[0] : undefined;
      })();
    if (
      !step ||
      !isBoundedText(observation.detalle, 4000) ||
      !OBSERVATION_CATEGORIES.includes(observation.categoria)
    ) {
      continue;
    }
    if (!isUncertainStep(step) && !step.continuityReviewFor) {
      observations.push({
        ejercicio: step.ejercicio,
        pagina: step.pagina,
        paso: step.paso,
        categoria: observation.categoria,
        detalle: observation.detalle.trim(),
      });
    }
  }

  return observations;
}
