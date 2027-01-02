import type {
  StepRegion,
  TranscribedStep,
} from './booklet-evaluation.types.js';

export type StoredClosingMark = 'RESPUESTA' | 'FINAL' | null;

export type ReadingStep = Pick<
  TranscribedStep,
  'ejercicio' | 'latex' | 'lectura' | 'marcaCierre' | 'region'
>;

export function isBoundedText(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    Array.from(value).length <= max
  );
}

export function isUncertainStep(
  step: Pick<TranscribedStep, 'lectura' | 'latex'>,
): boolean {
  return step.lectura === 'DUDOSA' || step.latex === null;
}

export function normalizeStepLatex(
  reading: TranscribedStep['lectura'],
  latex: string | null,
): string | null {
  if (reading === 'DUDOSA' || latex === null) {
    return null;
  }
  const normalized = latex.replace(/\r\n?/gu, '\n').trim();
  return normalized.length > 0 ? normalized : null;
}

export function toStoredClosingMark(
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
    (ending !== undefined &&
      ending !== 'RESPUESTA' &&
      ending !== 'INCONCLUSO' &&
      ending !== 'LIMITE_VISIBLE') ||
    (ending === 'LIMITE_VISIBLE' && reading !== 'LEGIBLE') ||
    (reading === 'LEGIBLE' && latex === null)
  ) {
    return undefined;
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
