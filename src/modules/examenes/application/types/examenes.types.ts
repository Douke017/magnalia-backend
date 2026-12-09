import type {
  CodigoIncidenciaProceso,
  EstadoReferencia,
} from '../../../../common/constants/app.constants.js';
import type { EnunciadoMimeType } from '../../../../common/validation/file-magic.js';

export const TIPO_OPERACION_IDEMPOTENCIA_EXAMEN = 'EXAMEN';
export const TIPO_TRABAJO_REFERENCIA_EXAMEN = 'REFERENCIA_EXAMEN';

export interface PasoReferencia {
  readonly numero: number;
  readonly latex: string;
}

export interface EjercicioReferencia {
  readonly ejercicio: string;
  readonly pasos: readonly PasoReferencia[];
}

export interface IncidenciaProceso {
  readonly codigo: CodigoIncidenciaProceso;
  readonly mensaje: string;
  readonly reintentable: boolean;
}

export interface ExamenResumen {
  readonly id: string;
  readonly elementoId: string;
  readonly titulo: string;
  readonly puntajeMaximo: number | null;
  readonly estadoReferencia: EstadoReferencia;
  readonly actualizadoEn: string;
}

export interface ExamenDetalle extends ExamenResumen {
  readonly referenciaVersion: string | null;
  readonly referencia: readonly EjercicioReferencia[];
  readonly incidencia: readonly IncidenciaProceso[];
}

export interface EnunciadoDescargaMetadata {
  readonly examenId: string;
  readonly claveAlmacenamiento: string;
  readonly mimeType: EnunciadoMimeType;
  readonly tamanoBytes: number;
}

export class RecursoExamenNoEncontradoError extends Error {
  constructor(message = 'Recurso no encontrado.') {
    super(message);
    this.name = 'RecursoExamenNoEncontradoError';
  }
}

export class SolicitudExamenInvalidaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SolicitudExamenInvalidaError';
  }
}

export class ClaveIdempotenciaReutilizadaError extends Error {
  constructor(
    message = 'La clave de idempotencia ya fue utilizada con datos o ruta distintos.',
  ) {
    super(message);
    this.name = 'ClaveIdempotenciaReutilizadaError';
  }
}

export class ReintentoNoDisponibleError extends Error {
  constructor(
    message = 'El estado actual del examen no admite reintentar la referencia.',
  ) {
    super(message);
    this.name = 'ReintentoNoDisponibleError';
  }
}

export class ArchivoEnunciadoGrandeError extends Error {
  constructor(
    message = 'El archivo de enunciado supera el limite permitido de 16 MiB.',
  ) {
    super(message);
    this.name = 'ArchivoEnunciadoGrandeError';
  }
}

export class TipoArchivoEnunciadoInvalidoError extends Error {
  constructor(
    message = 'El enunciado debe ser un archivo PDF, PNG o JPG valido.',
  ) {
    super(message);
    this.name = 'TipoArchivoEnunciadoInvalidoError';
  }
}

export class DependenciaExamenNoDisponibleError extends Error {
  constructor(
    message = 'Una dependencia requerida no esta disponible temporalmente.',
  ) {
    super(message);
    this.name = 'DependenciaExamenNoDisponibleError';
  }
}
