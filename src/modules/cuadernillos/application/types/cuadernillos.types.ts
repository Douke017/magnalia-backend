import type { Readable } from 'node:stream';
import type {
  CategoriaObservacion,
  CodigoIncidenciaProceso,
  EstadoCuadernillo,
  LecturaPaso,
} from '../../../../common/constants/app.constants.js';
import type { PaginaMimeType } from '../../../../common/validation/file-magic.js';

export const TIPO_OPERACION_IDEMPOTENCIA_CUADERNILLO = 'RECIBIR_CUADERNILLO';
export const TIPO_TRABAJO_PROCESAR_CUADERNILLO = 'PROCESAR_CUADERNILLO';

export interface CuadernilloResumen {
  readonly id: string;
  readonly inscripcionId: string;
  readonly version: number;
  readonly estado: EstadoCuadernillo;
  readonly actualizadoEn: string;
}

export interface PaginaRecibida {
  readonly numero: number;
  readonly tipo: PaginaMimeType;
}

export interface PasoTranscrito {
  readonly ejercicio: string;
  readonly pagina: number;
  readonly paso: number;
  readonly latex: string | null;
  readonly lectura: LecturaPaso;
}

export interface ObservacionFase1 {
  readonly ejercicio: string;
  readonly pagina: number;
  readonly paso: number;
  readonly categoria: CategoriaObservacion;
  readonly detalle: string;
}

export interface IncidenciaCuadernillo {
  readonly codigo: CodigoIncidenciaProceso;
  readonly mensaje: string;
  readonly reintentable: boolean;
}

export interface CuadernilloDetalle extends CuadernilloResumen {
  readonly paginas: readonly PaginaRecibida[];
  readonly transcripcion: readonly PasoTranscrito[];
  readonly observaciones: readonly ObservacionFase1[];
  readonly puntajeEstimado: number | null;
  readonly puntajeMaximo: number | null;
  readonly incidencia: readonly IncidenciaCuadernillo[];
  readonly informeDisponible: boolean;
}

export interface PaginaDescargaMetadata {
  readonly claveAlmacenamiento: string;
  readonly mimeType: PaginaMimeType;
  readonly tamanoBytes: number;
}

export interface PaginaDescarga {
  readonly stream: Readable;
  readonly mimeType: PaginaMimeType;
  readonly contentLength?: number;
}

export interface PaginaArchivoEntrada {
  readonly filePath: string;
  readonly declaredMimeType: string | undefined;
}

export interface RecibirCuadernilloInput {
  readonly docenteId: string;
  readonly paraleloId: string;
  readonly examenId: string;
  readonly idempotencyKey: string;
  readonly inscripcionId: string;
  readonly paginas: readonly PaginaArchivoEntrada[];
}

export class RecursoCuadernilloNoEncontradoError extends Error {
  constructor(
    message: string = 'El recurso solicitado no existe o no pertenece al docente autenticado.',
  ) {
    super(message);
    this.name = 'RecursoCuadernilloNoEncontradoError';
  }
}

export class SolicitudCuadernilloInvalidaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SolicitudCuadernilloInvalidaError';
  }
}

export class ClaveIdempotenciaCuadernilloReutilizadaError extends Error {
  constructor(
    message: string = 'La clave Idempotency-Key ya fue utilizada con otro contenido o contexto.',
  ) {
    super(message);
    this.name = 'ClaveIdempotenciaCuadernilloReutilizadaError';
  }
}

export class ReintentoCuadernilloNoDisponibleError extends Error {
  constructor(
    message: string = 'El cuadernillo no admite reintentos en su estado actual o agoto el limite configurado.',
  ) {
    super(message);
    this.name = 'ReintentoCuadernilloNoDisponibleError';
  }
}

export class ArchivoCuadernilloGrandeError extends Error {
  constructor(
    message: string = 'El lote de paginas supera los limites permitidos (hasta 10 fotos, 8 MiB por foto y 48 MiB en total).',
  ) {
    super(message);
    this.name = 'ArchivoCuadernilloGrandeError';
  }
}

export class TipoArchivoCuadernilloInvalidoError extends Error {
  constructor(
    message: string = 'Solo se admiten imagenes JPG o PNG cuya firma binaria coincida con el tipo declarado.',
  ) {
    super(message);
    this.name = 'TipoArchivoCuadernilloInvalidoError';
  }
}

export class DependenciaCuadernilloNoDisponibleError extends Error {
  constructor(
    message: string = 'Dependencia temporalmente indisponible. Intente nuevamente.',
  ) {
    super(message);
    this.name = 'DependenciaCuadernilloNoDisponibleError';
  }
}
