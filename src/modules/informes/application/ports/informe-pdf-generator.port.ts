import type {
  IncidenciaCuadernillo,
  ObservacionFase1,
  PasoTranscrito,
} from '../../../cuadernillos/application/types/cuadernillos.types.js';
import type { EjercicioReferencia } from '../../../examenes/application/types/examenes.types.js';

export const INFORME_PDF_GENERATOR_PORT = Symbol('INFORME_PDF_GENERATOR_PORT');

export interface GenerarInformePdfInput {
  readonly cuadernilloId: string;
  readonly version: number;
  readonly paralelo: {
    readonly materiaCodigo: string;
    readonly materiaNombre: string;
    readonly semestrePeriodo: string;
    readonly designacion: string;
  };
  readonly examen: {
    readonly titulo: string;
    readonly puntajeMaximo: number | null;
  };
  readonly estudiante: {
    readonly nombre: string;
    readonly correo: string;
  };
  readonly referencia: readonly EjercicioReferencia[];
  readonly transcripcion: readonly PasoTranscrito[];
  readonly observaciones: readonly ObservacionFase1[];
  readonly puntajeEstimado: number | null;
  readonly incidencia: readonly IncidenciaCuadernillo[];
}

export interface GenerarInformePdfOutput {
  readonly pdfBytes: Buffer;
  readonly sha256: string;
  readonly tamanoBytes: number;
}

export interface InformePdfGeneratorPort {
  generar(input: GenerarInformePdfInput): Promise<GenerarInformePdfOutput>;
}

export class CompilacionInformeError extends Error {
  constructor() {
    super('No se pudo compilar el informe de revisión docente.');
    this.name = 'CompilacionInformeError';
  }
}
