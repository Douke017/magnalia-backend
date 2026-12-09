import type { CodigoIncidenciaProceso } from '../../../../common/constants/app.constants.js';
import type { EtapaCuadernillo } from './cuadernillo-pipeline.port.js';
import type { PaginaMimeType } from '../../../../common/validation/file-magic.js';
import type {
  CuadernilloDetalle,
  CuadernilloResumen,
  ObservacionFase1,
  PaginaDescargaMetadata,
  PasoTranscrito,
} from '../types/cuadernillos.types.js';

export const CUADERNILLOS_REPOSITORY_PORT = Symbol(
  'CUADERNILLOS_REPOSITORY_PORT',
);

export interface IdempotenciaCuadernilloHit {
  readonly huellaSolicitud: string;
  readonly cuadernillo: CuadernilloResumen;
}

export interface RegistrarObjetoPaginaInput {
  readonly id: string;
  readonly claveAlmacenamiento: string;
  readonly mimeType: PaginaMimeType;
  readonly tamanoBytes: number;
  readonly sha256: string;
  readonly creadoEn: string;
  readonly reservaExpiraEn: string;
}

export interface PaginaConfirmadaInput {
  readonly id: string;
  readonly numero: number;
  readonly objetoId: string;
}

export interface ConfirmarCuadernilloConTrabajoInput {
  readonly docenteId: string;
  readonly paraleloId: string;
  readonly examenId: string;
  readonly inscripcionId: string;
  readonly idempotencyKey: string;
  readonly huellaSolicitud: string;
  readonly huellaPaginas: string;
  readonly cuadernilloId: string;
  readonly trabajoId: string;
  readonly paginas: readonly PaginaConfirmadaInput[];
  readonly maxIntentos: number;
  readonly ahoraIso: string;
}

export type ConfirmarCuadernilloConTrabajoResult =
  | { readonly resultado: 'CREADO'; readonly cuadernillo: CuadernilloResumen }
  | { readonly resultado: 'REPLAY'; readonly cuadernillo: CuadernilloResumen }
  | {
      readonly resultado: 'DEDUPLICADO';
      readonly cuadernillo: CuadernilloResumen;
    }
  | { readonly resultado: 'CLAVE_REUTILIZADA' }
  | { readonly resultado: 'NO_ENCONTRADO' }
  | { readonly resultado: 'OBJETO_EXPIRADO' };

export type VincularDeduplicadoResult =
  | { readonly resultado: 'SIN_COINCIDENCIA' }
  | { readonly resultado: 'REPLAY'; readonly cuadernillo: CuadernilloResumen }
  | {
      readonly resultado: 'DEDUPLICADO';
      readonly cuadernillo: CuadernilloResumen;
    }
  | { readonly resultado: 'CLAVE_REUTILIZADA' }
  | { readonly resultado: 'NO_ENCONTRADO' };

export type SolicitarReintentoCuadernilloResult =
  | { readonly resultado: 'ACEPTADO'; readonly cuadernillo: CuadernilloResumen }
  | { readonly resultado: 'NO_ENCONTRADO' }
  | { readonly resultado: 'REINTENTO_NO_DISPONIBLE' };

export interface PaginaTrabajoCuadernillo {
  readonly numero: number;
  readonly mimeType: PaginaMimeType;
  readonly claveAlmacenamiento: string;
}

export interface TrabajoCuadernilloReclamado {
  readonly trabajoId: string;
  readonly cuadernilloId: string;
  readonly examenId: string;
  readonly version: number;
  readonly intentos: number;
  readonly maxIntentos: number;
  readonly leaseToken: string;
  readonly etapa: EtapaCuadernillo;
  readonly paginas: readonly PaginaTrabajoCuadernillo[];
}

export interface CuadernillosRepositoryPort {
  esExamenDeDocente(
    docenteId: string,
    paraleloId: string,
    examenId: string,
  ): boolean;
  inscripcionPerteneceAParalelo(
    docenteId: string,
    paraleloId: string,
    inscripcionId: string,
  ): boolean;
  listarCuadernillosPorExamen(
    docenteId: string,
    paraleloId: string,
    examenId: string,
  ): CuadernilloResumen[] | null;
  obtenerDetalleCuadernillo(
    docenteId: string,
    paraleloId: string,
    examenId: string,
    cuadernilloId: string,
  ): CuadernilloDetalle | null;
  obtenerMetadataPagina(
    docenteId: string,
    paraleloId: string,
    examenId: string,
    cuadernilloId: string,
    numero: number,
  ): PaginaDescargaMetadata | null;
  buscarIdempotenciaCuadernillo(
    docenteId: string,
    idempotencyKey: string,
  ): IdempotenciaCuadernilloHit | null;
  vincularIdempotenciaADeduplicado(input: {
    readonly docenteId: string;
    readonly paraleloId: string;
    readonly examenId: string;
    readonly inscripcionId: string;
    readonly idempotencyKey: string;
    readonly huellaSolicitud: string;
    readonly huellaPaginas: string;
    readonly ahoraIso: string;
  }): VincularDeduplicadoResult;
  registrarObjetosPendientes(
    objetos: readonly RegistrarObjetoPaginaInput[],
  ): void;
  programarLimpiezaObjetosNoConfirmados(
    objetoIds: readonly string[],
    ahoraIso: string,
  ): void;
  confirmarCuadernilloConTrabajo(
    input: ConfirmarCuadernilloConTrabajoInput,
  ): ConfirmarCuadernilloConTrabajoResult;
  solicitarReintentoCuadernillo(
    docenteId: string,
    paraleloId: string,
    examenId: string,
    cuadernilloId: string,
    ahoraIso: string,
  ): SolicitarReintentoCuadernilloResult;
  reclamarSiguienteTrabajoCuadernillo(
    ahoraIso: string,
    leaseSeconds: number,
    continuarPipeline?: boolean,
  ): TrabajoCuadernilloReclamado | null;
  renovarLeaseTrabajoCuadernillo(
    trabajoId: string,
    leaseToken: string,
    leaseSeconds: number,
    ahoraIso: string,
  ): boolean;
  consolidarTranscripcionCuadernillo(input: {
    readonly trabajoId: string;
    readonly leaseToken: string;
    readonly cuadernilloId: string;
    readonly examenId: string;
    readonly transcripcion: readonly PasoTranscrito[];
    readonly continuarPipeline?: boolean;
    readonly ahoraIso: string;
  }): boolean;
  marcarTrabajoCuadernilloRequiereRevision(input: {
    readonly trabajoId: string;
    readonly leaseToken: string;
    readonly cuadernilloId: string;
    readonly codigo: CodigoIncidenciaProceso;
    readonly mensaje: string;
    readonly reintentable: boolean;
    readonly transcripcion?: readonly PasoTranscrito[];
    readonly observaciones?: readonly ObservacionFase1[];
    readonly ahoraIso: string;
  }): boolean;
  marcarTrabajoCuadernilloFallido(input: {
    readonly trabajoId: string;
    readonly leaseToken: string;
    readonly cuadernilloId: string;
    readonly codigo: CodigoIncidenciaProceso;
    readonly mensaje: string;
    readonly intentos: number;
    readonly maxIntentos: number;
    readonly ahoraIso: string;
  }): boolean;
}
