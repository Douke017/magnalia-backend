import { exerciseIdentity } from '../../../common/validation/exercise-identity.js';
import type {
  StepRegion,
  TranscribedStep,
} from './booklet-evaluation.types.js';
import type { StoredClosingMark } from './step-normalizer.js';

export interface RawHarnessPageStep {
  readonly pasoId?: string;
  readonly sharedFamilyKey?: string;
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

export interface AmbiguousPagePrefix {
  readonly length: number;
  readonly openKey: string;
}

export function isUnidentifiedExerciseLabel(label: string): boolean {
  const { key } = exerciseIdentity(label);
  return key === 'sin identificar';
}

type PreviousStep = Pick<
  OrderedHarnessStep,
  'pagina' | 'marcaCierre' | 'latex' | 'resolvedExerciseId'
>;

function isConsecutiveOrdinalStage(
  previous: PreviousStep,
  firstNextPageLabel: string | undefined,
): boolean {
  if (previous.marcaCierre !== 'LIMITE_VISIBLE') {
    return false;
  }
  const previousOrdinal = /^\s*(\d{1,3})[.)](?=\s|\\|[a-zA-Z])/u.exec(
    previous.latex ?? '',
  );
  const nextNumber = /^(\d{1,3})[.)]?$/u.exec(firstNextPageLabel?.trim() ?? '');
  if (!previousOrdinal || !nextNumber) {
    return false;
  }
  return Number(nextNumber[1]) === Number(previousOrdinal[1]) + 1;
}

function isReferenceFamilyClosed(
  numericKey: string,
  closedKeys: ReadonlySet<string>,
  reference: readonly HarnessReferenceDescriptor[],
): boolean {
  const children = reference.filter((item) => item.clavePadre === numericKey);
  return children.length > 0
    ? children.every((child) => closedKeys.has(child.claveEjercicio))
    : closedKeys.has(numericKey);
}

export function detectAmbiguousPagePrefix(input: {
  readonly page: RawHarnessPage;
  readonly previousStep: PreviousStep | undefined;
  readonly closedKeys: ReadonlySet<string>;
  readonly reference: readonly HarnessReferenceDescriptor[];
  readonly keyByExerciseId: ReadonlyMap<string, string>;
}): AmbiguousPagePrefix | undefined {
  const { page, previousStep, closedKeys, reference, keyByExerciseId } = input;
  if (
    !previousStep ||
    previousStep.pagina + 1 !== page.pageNumber ||
    !previousStep.resolvedExerciseId ||
    closedKeys.size === 0
  ) {
    return undefined;
  }

  const continuesOrdinalStage = isConsecutiveOrdinalStage(
    previousStep,
    page.steps[0]?.ejercicio,
  );
  if (previousStep.marcaCierre && !continuesOrdinalStage) {
    return undefined;
  }

  const openKey = keyByExerciseId.get(previousStep.resolvedExerciseId);
  if (!openKey) {
    return undefined;
  }
  const openNumericRoot = /^(\d+)/u.exec(openKey)?.[1];
  if (
    !openNumericRoot ||
    (closedKeys.has(openKey) && !continuesOrdinalStage)
  ) {
    return undefined;
  }

  let prefixLength = 0;
  for (const step of page.steps) {
    if (typeof step.ejercicioId === 'string') break;
    const trimmedLabel = step.ejercicio.trim();
    if (prefixLength > 0 && isUnidentifiedExerciseLabel(trimmedLabel)) {
      prefixLength += 1;
      continue;
    }
    const candidateNumber = /^(\d+)[.)]?$/u.exec(trimmedLabel)?.[1];
    if (
      !candidateNumber ||
      Number(candidateNumber) >= Number(openNumericRoot) ||
      !isReferenceFamilyClosed(candidateNumber, closedKeys, reference)
    ) {
      break;
    }
    prefixLength += 1;
  }

  return prefixLength > 0 ? { length: prefixLength, openKey } : undefined;
}
