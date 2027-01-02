import type {
  ObservationCategory,
  ProcessingIssueCode,
  StepReading,
} from '../../../common/constants/app.constants.js';

export const STEP_CLOSING_MARKS = ['RESPUESTA', 'INCONCLUSO', 'LIMITE_VISIBLE'] as const;
export const SHARED_CONTEXT = 'CONTEXTO_COMPARTIDO' as const;
export const CONTINUITY_REVIEW = 'POR_REVISAR' as const;
export const MAX_ASSESSMENT_REASON_LENGTH = 4000;

export interface StepRegion {
  readonly x: number;
  readonly y: number;
  readonly ancho: number;
  readonly alto: number;
}

export type StepOwnershipKind =
  | 'ITEM'
  | 'FAMILY_SHARED'
  | 'UNASSIGNED_REVIEW';

export interface TranscribedStep {
  /** Internal page-break conflict, never an assignment. */
  readonly continuityReviewFor?: string;
  /** Physical 1-based position within the page, monotonic across label resets. */
  readonly pageOrder?: number;
  /** Authoritative exercise ID resolved once by the ownership pass. */
  readonly resolvedExerciseId?: string | null;
  /** Ownership classification separating item evidence, shared parent setup, and unassigned review. */
  readonly ownershipKind?: StepOwnershipKind;
  /** Resolved family key when the step belongs to or targets a known exercise family. */
  readonly resolvedFamilyKey?: string | null;
  readonly pasoId?: string;
  readonly ejercicioId?: string | null;
  readonly corregido?: boolean;
  readonly latexOriginal?: string | null;
  readonly region?: StepRegion | null;
  readonly ejercicio: string;
  readonly pagina: number;
  readonly paso: number;
  readonly latex: string | null;
  readonly lectura: StepReading;
  readonly marcaCierre?: (typeof STEP_CLOSING_MARKS)[number];
}

export interface Phase1Observation {
  readonly ejercicio: string;
  readonly pagina: number;
  readonly paso: number;
  readonly categoria: ObservationCategory;
  readonly detalle: string;
}

export interface BookletIssue {
  readonly codigo: ProcessingIssueCode;
  readonly mensaje: string;
  readonly reintentable: boolean;
}

export const RESULT_ASSESSMENT_STATUSES = ['CORRECTO', 'INCORRECTO', 'INCONCLUSO', 'PENDIENTE'] as const;

export interface ResultAssessmentItem {
  readonly revisadoPorDocente?: boolean;
  readonly comentarioDocente?: string;
  readonly ejercicioId: string;
  readonly ejercicio: string;
  readonly estado: typeof RESULT_ASSESSMENT_STATUSES[number];
  readonly motivo: string;
  readonly resultadoEsperado: string | null;
  readonly resultadoLeido: string | null;
  readonly puntajeMaximo: number | null;
  readonly puntos: number | null;
  readonly evidencia: { readonly pagina: number; readonly paso: number; readonly ejercicio?: string } | null;
}

export interface ResultAssessment {
  readonly referenciaVersion: string;
  readonly cuadernilloVersion: number;
  readonly puntajeMaximo: number | null;
  readonly items: readonly ResultAssessmentItem[];
  readonly subtotal: { readonly puntos: number; readonly puntajeMaximo: number } | null;
}

export interface AcademicSubjectContext {
  readonly codigo: string;
  readonly nombre: string;
}

export type RubricRuleScope = 'GENERAL' | 'SPECIFIC';

export interface RubricRuleDescriptor {
  readonly nombre: string;
  readonly descripcion: string;
  readonly alcance?: RubricRuleScope;
  readonly ejercicios?: readonly string[];
}

export interface PartitionReferenceStep {
  readonly numero: number;
  readonly latex: string;
}

export interface PartitionReferenceCriterion {
  readonly resultadoEsperado: string;
  readonly puntajeMaximo: number | null;
}

export interface PartitionReferenceEntry {
  readonly ejercicioId: string;
  readonly ejercicio: string;
  readonly claveEjercicio: string;
  readonly clavePadre: string | null;
  readonly enunciado?: string;
  readonly elementoCompetencia?: string;
  readonly pasos: readonly PartitionReferenceStep[];
  readonly criterioResultado: PartitionReferenceCriterion | null;
}
