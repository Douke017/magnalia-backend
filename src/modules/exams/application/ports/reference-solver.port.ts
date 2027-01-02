import type { StatementMimeType } from '../../../../common/validation/file-magic.js';
import type { ReferenceExercise } from '../types/exams.types.js';

export const REFERENCE_SOLVER_PORT = Symbol('REFERENCE_SOLVER_PORT');

export interface SolveStatementInput {
  readonly bytes: Buffer;
  readonly mimeType: StatementMimeType;
  readonly maximumScore: number | null;
  readonly subject?: {
    readonly code: string;
    readonly name: string;
  };
  readonly competencyElement?: string;
}

export type SolveStatementOutput =
  | {
      readonly status: 'COMPLETA';
      readonly model: string;
      readonly exercises: readonly ReferenceExercise[];
    }
  | {
      readonly status: 'INCOMPLETA';
      readonly model: string;
      readonly message: string;
    };

export class ReferenceProviderUnavailableError extends Error {
  constructor(
    message = 'El proveedor de solucion de referencia no esta disponible temporalmente.',
  ) {
    super(message);
    this.name = 'ReferenceProviderUnavailableError';
  }
}

export class InvalidReferenceResultError extends Error {
  constructor(
    message = 'La salida del proveedor no cumple el formato estructurado de ejercicios y pasos.',
  ) {
    super(message);
    this.name = 'InvalidReferenceResultError';
  }
}

export interface ReferenceSolverPort {
  solveStatement(
    input: SolveStatementInput,
  ): Promise<SolveStatementOutput>;
}
