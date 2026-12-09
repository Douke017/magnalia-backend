import type { CodigoIncidenciaProceso } from '../../../../common/constants/app.constants.js';
import type { EnunciadoMimeType } from '../../../../common/validation/file-magic.js';
import type {
  EjercicioReferencia,
  EnunciadoDescargaMetadata,
  ExamenDetalle,
  ExamenResumen,
} from '../types/examenes.types.js';

export const EXAMENES_REPOSITORY_PORT = Symbol('EXAMENES_REPOSITORY_PORT');

export interface IdempotenciaExamenHit {
  readonly huellaSolicitud: string;
  readonly examen: ExamenResumen;
}

export interface RegistrarObjetoPendienteInput {
  readonly id: string;
  readonly claveAlmacenamiento: string;
  readonly mimeType: EnunciadoMimeType;
  readonly tamanoBytes: number;
  readonly sha256: string;
  readonly creadoEn: string;
}

export interface ConfirmarExamenConTrabajoInput {
  readonly docenteId: string;
  readonly paraleloId: string;
  readonly elementoId: string;
  readonly idempotencyKey: string;
  readonly huellaSolicitud: string;
  readonly objetoEnunciadoId: string;
  readonly examenId: string;
  readonly trabajoId: string;
  readonly titulo: string;
  readonly puntajeMaximo: number | null;
  readonly maxIntentos: number;
  readonly ahoraIso: string;
}

export type ConfirmarExamenConTrabajoResult =
  | { readonly resultado: 'CREADO'; readonly examen: ExamenResumen }
  | { readonly resultado: 'REPLAY'; readonly examen: ExamenResumen }
  | { readonly resultado: 'CLAVE_REUTILIZADA' }
  | { readonly resultado: 'NO_ENCONTRADO' }
  | { readonly resultado: 'OBJETO_EXPIRADO' };

export type SolicitarReintentoResult =
  | { readonly resultado: 'ACEPTADO'; readonly examen: ExamenResumen }
  | { readonly resultado: 'NO_ENCONTRADO' }
  | { readonly resultado: 'REINTENTO_NO_DISPONIBLE' };

export interface TrabajoReferenciaReclamado {
  readonly trabajoId: string;
  readonly examenId: string;
  readonly objetoEnunciadoId: string;
  readonly claveAlmacenamiento: string;
  readonly mimeType: EnunciadoMimeType;
  readonly enunciadoSha256: string;
  readonly puntajeMaximo: number | null;
  readonly intentos: number;
  readonly maxIntentos: number;
  readonly leaseToken: string;
}

export interface ObjetoPendienteReconciliable {
  readonly id: string;
  readonly claveAlmacenamiento: string;
  readonly yaReclamado: boolean;
  readonly reconciliacionEn: string;
}

export interface ExamenesRepositoryPort {
  esTitularDeParalelo(docenteId: string, paraleloId: string): boolean;
  elementoPerteneceAParalelo(
    docenteId: string,
    paraleloId: string,
    elementoId: string,
  ): boolean;
  listarExamenesPorParalelo(
    docenteId: string,
    paraleloId: string,
  ): ExamenResumen[] | null;
  obtenerDetalleExamen(
    docenteId: string,
    paraleloId: string,
    examenId: string,
  ): ExamenDetalle | null;
  obtenerMetadataEnunciado(
    docenteId: string,
    paraleloId: string,
    examenId: string,
  ): EnunciadoDescargaMetadata | null;
  buscarIdempotenciaExamen(
    docenteId: string,
    idempotencyKey: string,
  ): IdempotenciaExamenHit | null;
  registrarObjetoPendiente(input: RegistrarObjetoPendienteInput): void;
  programarLimpiezaObjetoNoConfirmado(
    objetoId: string,
    ahoraIso: string,
  ): void;
  marcarObjetoEliminado(
    objetoId: string,
    expectedReconciliacionEn?: string,
  ): void;
  confirmarExamenConTrabajo(
    input: ConfirmarExamenConTrabajoInput,
  ): ConfirmarExamenConTrabajoResult;
  solicitarReintentoReferencia(
    docenteId: string,
    paraleloId: string,
    examenId: string,
    ahoraIso: string,
  ): SolicitarReintentoResult;
  reclamarSiguienteTrabajoReferencia(
    ahoraIso: string,
    leaseSeconds: number,
  ): TrabajoReferenciaReclamado | null;
  renovarLeaseTrabajo(
    trabajoId: string,
    leaseToken: string,
    leaseSeconds: number,
    ahoraIso: string,
  ): boolean;
  completarTrabajoReferenciaLista(input: {
    readonly trabajoId: string;
    readonly leaseToken: string;
    readonly examenId: string;
    readonly referenciaId: string;
    readonly objetoEnunciadoId: string;
    readonly enunciadoSha256: string;
    readonly modelo: string;
    readonly ejercicios: readonly EjercicioReferencia[];
    readonly ahoraIso: string;
  }): boolean;
  marcarTrabajoReferenciaIncompleta(input: {
    readonly trabajoId: string;
    readonly leaseToken: string;
    readonly examenId: string;
    readonly mensaje: string;
    readonly ahoraIso: string;
  }): boolean;
  marcarTrabajoReferenciaFallida(input: {
    readonly trabajoId: string;
    readonly leaseToken: string;
    readonly examenId: string;
    readonly codigo: CodigoIncidenciaProceso;
    readonly mensaje: string;
    readonly intentos: number;
    readonly maxIntentos: number;
    readonly ahoraIso: string;
  }): boolean;
  reclamarObjetosPendientesParaLimpieza(
    cutoffIso: string,
    ahoraIso: string,
    limit: number,
  ): ObjetoPendienteReconciliable[];
}
