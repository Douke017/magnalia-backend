export type ExamCycleStatus = 'ABIERTO' | 'REABIERTO' | 'CERRADO';

export interface RubricCriterionView {
  readonly id: string;
  readonly grupoCodigo: string;
  readonly orden: number;
  readonly nombre: string;
  readonly descripcion: string;
  readonly activo: boolean;
}

export interface SubjectRubricView {
  readonly docenteMateriaId: string;
  readonly materia: {
    readonly codigo: string;
    readonly nombre: string;
  };
  readonly confirmada: boolean;
  readonly confirmadaEn: string | null;
  readonly rubricaHash: string | null;
  readonly criterios: readonly RubricCriterionView[];
}

export interface ImpactExamItemView {
  readonly examenId: string;
  readonly titulo: string;
  readonly paraleloId: string;
  readonly designacion: string;
  readonly estadoCiclo: ExamCycleStatus;
  readonly puntajeTotal: number | null;
}

export interface RubricImpactPreviewView {
  readonly tipoCambio: 'RUBRICA_ASIGNATURA';
  readonly docenteMateriaId: string;
  readonly materia: {
    readonly codigo: string;
    readonly nombre: string;
  };
  readonly semestreVigente: {
    readonly id: string;
    readonly periodo: string;
  } | null;
  readonly afectados: readonly ImpactExamItemView[];
  readonly excluidosCerrados: readonly ImpactExamItemView[];
}

export interface SaveRubricCriterionInput {
  readonly id?: string;
  readonly grupoCodigo: string;
  readonly orden: number;
  readonly nombre: string;
  readonly descripcion: string;
  readonly activo: boolean;
}

export interface SaveSubjectRubricCommand {
  readonly teacherId: string;
  readonly sectionId: string;
  readonly idempotencyKey: string;
  readonly impactHash?: string;
  readonly baseHash: string | null;
  readonly criteria: readonly SaveRubricCriterionInput[];
}

export interface SavedSubjectRubricResult {
  readonly rubrica: SubjectRubricView;
  readonly impacto: RubricImpactPreviewView;
}

export class StaleRubricImpactError extends Error {
  constructor() {
    super('Los enunciados afectados cambiaron. Revisa el alcance actualizado antes de confirmar.');
  }
}

export class StaleRubricVersionError extends Error {
  constructor(
    readonly rubricaHashActual: string | null,
    message = 'La rubrica de la asignatura cambio en otra sesion. Recargue la version vigente antes de guardar.',
  ) {
    super(message);
    this.name = 'StaleRubricVersionError';
  }
}

export class RubricIdempotencyKeyReusedError extends Error {
  constructor(
    message = 'La clave de idempotencia ya fue utilizada con un contenido de rubrica distinto.',
  ) {
    super(message);
    this.name = 'RubricIdempotencyKeyReusedError';
  }
}
