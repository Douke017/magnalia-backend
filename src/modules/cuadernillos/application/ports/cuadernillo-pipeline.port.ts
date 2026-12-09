import type {
  GenerarInformePdfInput,
  GenerarInformePdfOutput,
} from '../../../informes/application/ports/informe-pdf-generator.port.js';
import type { PaginaMimeType } from '../../../../common/validation/file-magic.js';
import type {
  ObservacionFase1,
  PasoTranscrito,
} from '../types/cuadernillos.types.js';
import type { TrabajoCuadernilloReclamado } from './cuadernillos-repository.port.js';

export const TRANSCRIPTOR_CUADERNILLO = Symbol('TRANSCRIPTOR_CUADERNILLO');
export const COMPARADOR_CUADERNILLO = Symbol('COMPARADOR_CUADERNILLO');
export const CUADERNILLO_PIPELINE_REPOSITORY = Symbol(
  'CUADERNILLO_PIPELINE_REPOSITORY',
);
export const CUADERNILLO_INFORME_STORAGE = Symbol(
  'CUADERNILLO_INFORME_STORAGE',
);

export type EtapaCuadernillo =
  'TRANSCRIBIENDO' | 'COMPARANDO' | 'GENERANDO_PDF';

export type PasoPagina = Pick<
  PasoTranscrito,
  'ejercicio' | 'latex' | 'lectura'
>;

export interface TranscripcionPagina {
  readonly modelo: string;
  readonly pasos: readonly PasoPagina[];
}

export interface TranscriptorCuadernillo {
  transcribir(input: {
    readonly bytes: Buffer;
    readonly mimeType: PaginaMimeType;
  }): Promise<{ readonly modelo: string; readonly pasos: unknown }>;
}

export type EntradaComparacion = Pick<
  GenerarInformePdfInput,
  'referencia' | 'transcripcion'
> & {
  readonly puntajeMaximo: number | null;
};

export interface ResultadoComparacion {
  readonly modelo: string;
  readonly observaciones: readonly ObservacionFase1[];
  readonly puntajeEstimado: number | null;
}

export interface ComparadorCuadernillo {
  comparar(input: EntradaComparacion): Promise<ResultadoComparacion>;
}

export interface AlmacenInformeCuadernillo {
  guardarInformeTemporal(
    cuadernilloId: string,
    resultado: GenerarInformePdfOutput,
  ): Promise<string>;
}

export interface CuadernilloPipelineRepository {
  paginasPendientes(cuadernilloId: string): number[];
  guardarCheckpoint(
    lease: TrabajoCuadernilloReclamado,
    pagina: number,
    resultado: TranscripcionPagina,
    ahoraIso: string,
  ): boolean;
  obtenerTranscripcion(cuadernilloId: string): PasoTranscrito[];
  obtenerEntrada(cuadernilloId: string): {
    referenciaId: string;
    informe: GenerarInformePdfInput;
  };
  consolidarComparacion(
    lease: TrabajoCuadernilloReclamado,
    referenciaId: string,
    resultado: ResultadoComparacion,
    lecturaDudosa: boolean,
    ahoraIso: string,
  ): boolean;
  consolidarInforme(
    lease: TrabajoCuadernilloReclamado,
    objetoId: string,
    lecturaDudosa: boolean,
    ahoraIso: string,
  ): boolean;
}

export class ResultadoCuadernilloInvalidoError extends Error {}
