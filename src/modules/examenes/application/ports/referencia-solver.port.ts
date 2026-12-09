import type { EnunciadoMimeType } from '../../../../common/validation/file-magic.js';
import type { EjercicioReferencia } from '../types/examenes.types.js';

export const REFERENCIA_SOLVER_PORT = Symbol('REFERENCIA_SOLVER_PORT');

export interface ResolverEnunciadoInput {
  readonly bytes: Buffer;
  readonly mimeType: EnunciadoMimeType;
  readonly puntajeMaximo: number | null;
}

export type ResolverEnunciadoOutput =
  | {
      readonly estado: 'COMPLETA';
      readonly modelo: string;
      readonly ejercicios: readonly EjercicioReferencia[];
    }
  | {
      readonly estado: 'INCOMPLETA';
      readonly modelo: string;
      readonly mensaje: string;
    };

export class ReferenciaProveedorTemporalError extends Error {
  constructor(
    message = 'El proveedor de solucion de referencia no esta disponible temporalmente.',
  ) {
    super(message);
    this.name = 'ReferenciaProveedorTemporalError';
  }
}

export class ReferenciaResultadoInvalidoError extends Error {
  constructor(
    message = 'La salida del proveedor no cumple el formato estructurado de ejercicios y pasos.',
  ) {
    super(message);
    this.name = 'ReferenciaResultadoInvalidoError';
  }
}

export interface ReferenciaSolverPort {
  resolverEnunciado(
    input: ResolverEnunciadoInput,
  ): Promise<ResolverEnunciadoOutput>;
}
