import { createHash, randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { Inject, Injectable } from '@nestjs/common';
import {
  ENUNCIADO_MAX_FILE_BYTES,
  type EnunciadoMimeType,
  inspectEnunciadoFile,
} from '../../../common/validation/file-magic.js';
import { isValidUuid } from '../../../common/validation/uuid.js';
import { APP_CONFIG_KEY, type AppConfig } from '../../../config/app.config.js';
import {
  OBJECT_STORAGE_PORT,
  ObjectNotFoundError,
  type ObjectStoragePort,
  ObjectStorageUnavailableError,
} from '../../../storage/object-storage.port.js';
import {
  EXAMENES_REPOSITORY_PORT,
  type ExamenesRepositoryPort,
} from './ports/examenes-repository.port.js';
import {
  ArchivoEnunciadoGrandeError,
  ClaveIdempotenciaReutilizadaError,
  DependenciaExamenNoDisponibleError,
  type ExamenDetalle,
  type ExamenResumen,
  RecursoExamenNoEncontradoError,
  ReintentoNoDisponibleError,
  SolicitudExamenInvalidaError,
  TipoArchivoEnunciadoInvalidoError,
} from './types/examenes.types.js';

export interface RegistrarExamenInput {
  readonly docenteId: string;
  readonly paraleloId: string;
  readonly idempotencyKey: string;
  readonly elementoId: string;
  readonly titulo: string;
  readonly puntajeMaximo: number | null;
  readonly filePath: string;
  readonly declaredMimeType: string | undefined;
}

export interface DescargaEnunciadoResult {
  readonly stream: Readable;
  readonly mimeType: EnunciadoMimeType;
  readonly contentLength?: number;
  readonly safeFileName: string;
}

const MIME_TO_EXTENSION: Record<EnunciadoMimeType, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
};

function computeSolicitudHuella(params: {
  readonly paraleloId: string;
  readonly elementoId: string;
  readonly titulo: string;
  readonly puntajeMaximo: number | null;
  readonly mimeType: EnunciadoMimeType;
  readonly sizeBytes: number;
  readonly sha256: string;
}): string {
  const canonical = JSON.stringify([
    params.paraleloId,
    params.elementoId,
    params.titulo,
    params.puntajeMaximo,
    params.mimeType,
    params.sizeBytes,
    params.sha256,
  ]);
  return createHash('sha256').update(canonical).digest('hex');
}

function normalizeTitulo(raw: string): string {
  const trimmed = raw.trim();
  const len = Array.from(trimmed).length;
  if (len < 1 || len > 180) {
    throw new SolicitudExamenInvalidaError(
      'El titulo del examen debe tener entre 1 y 180 caracteres.',
    );
  }
  return trimmed;
}

@Injectable()
export class ExamenesService {
  constructor(
    @Inject(EXAMENES_REPOSITORY_PORT)
    private readonly repository: ExamenesRepositoryPort,
    @Inject(OBJECT_STORAGE_PORT)
    private readonly objectStorage: ObjectStoragePort,
    @Inject(APP_CONFIG_KEY)
    private readonly config: AppConfig,
  ) {}

  listarExamenes(docenteId: string, paraleloId: string): ExamenResumen[] {
    const items = this.repository.listarExamenesPorParalelo(
      docenteId,
      paraleloId,
    );
    if (!items) {
      throw new RecursoExamenNoEncontradoError();
    }
    return items;
  }

  obtenerDetalleExamen(
    docenteId: string,
    paraleloId: string,
    examenId: string,
  ): ExamenDetalle {
    const detail = this.repository.obtenerDetalleExamen(
      docenteId,
      paraleloId,
      examenId,
    );
    if (!detail) {
      throw new RecursoExamenNoEncontradoError();
    }
    return detail;
  }

  async descargarEnunciado(
    docenteId: string,
    paraleloId: string,
    examenId: string,
  ): Promise<DescargaEnunciadoResult> {
    const meta = this.repository.obtenerMetadataEnunciado(
      docenteId,
      paraleloId,
      examenId,
    );
    if (!meta) {
      throw new RecursoExamenNoEncontradoError();
    }

    try {
      const stored = await this.objectStorage.getObjectStream(
        meta.claveAlmacenamiento,
      );
      const ext = MIME_TO_EXTENSION[meta.mimeType];
      return {
        stream: stored.stream,
        mimeType: meta.mimeType,
        contentLength: stored.contentLength ?? meta.tamanoBytes,
        safeFileName: `enunciado-${meta.examenId.slice(0, 8)}.${ext}`,
      };
    } catch (error) {
      if (
        error instanceof ObjectStorageUnavailableError ||
        error instanceof ObjectNotFoundError
      ) {
        throw new DependenciaExamenNoDisponibleError(
          'El enunciado privado no esta disponible temporalmente en almacenamiento.',
        );
      }
      throw error;
    }
  }

  async registrarExamen(input: RegistrarExamenInput): Promise<ExamenResumen> {
    if (!isValidUuid(input.idempotencyKey)) {
      throw new SolicitudExamenInvalidaError(
        'La cabecera Idempotency-Key debe ser un UUID valido.',
      );
    }
    if (!isValidUuid(input.elementoId)) {
      throw new SolicitudExamenInvalidaError(
        'El campo elementoId debe ser un UUID valido.',
      );
    }

    const idempotencyKey = input.idempotencyKey.toLowerCase();
    const elementoId = input.elementoId.toLowerCase();
    const titulo = normalizeTitulo(input.titulo);

    if (
      input.puntajeMaximo !== null &&
      (!Number.isFinite(input.puntajeMaximo) ||
        input.puntajeMaximo <= 0 ||
        input.puntajeMaximo > 1000)
    ) {
      throw new SolicitudExamenInvalidaError(
        'puntajeMaximo debe ser mayor a 0 y menor o igual a 1000.',
      );
    }

    const inspected = await inspectEnunciadoFile(
      input.filePath,
      input.declaredMimeType,
      ENUNCIADO_MAX_FILE_BYTES,
    );
    if (!inspected.ok) {
      if (inspected.reason === 'TOO_LARGE') {
        throw new ArchivoEnunciadoGrandeError();
      }
      throw new TipoArchivoEnunciadoInvalidoError();
    }

    if (!this.repository.esTitularDeParalelo(input.docenteId, input.paraleloId)) {
      throw new RecursoExamenNoEncontradoError();
    }

    const huellaSolicitud = computeSolicitudHuella({
      paraleloId: input.paraleloId,
      elementoId,
      titulo,
      puntajeMaximo: input.puntajeMaximo,
      mimeType: inspected.mimeType,
      sizeBytes: inspected.sizeBytes,
      sha256: inspected.sha256,
    });

    const existingHit = this.repository.buscarIdempotenciaExamen(
      input.docenteId,
      idempotencyKey,
    );
    if (existingHit) {
      if (existingHit.huellaSolicitud === huellaSolicitud) {
        return existingHit.examen;
      }
      throw new ClaveIdempotenciaReutilizadaError();
    }

    if (
      !this.repository.elementoPerteneceAParalelo(
        input.docenteId,
        input.paraleloId,
        elementoId,
      )
    ) {
      throw new RecursoExamenNoEncontradoError();
    }

    const objetoId = randomUUID();
    const examenId = randomUUID();
    const trabajoId = randomUUID();
    const ext = MIME_TO_EXTENSION[inspected.mimeType];
    const claveAlmacenamiento = `enunciados/${input.paraleloId}/${examenId}/${objetoId}.${ext}`;
    const ahoraIso = new Date().toISOString();

    this.repository.registrarObjetoPendiente({
      id: objetoId,
      claveAlmacenamiento,
      mimeType: inspected.mimeType,
      tamanoBytes: inspected.sizeBytes,
      sha256: inspected.sha256,
      creadoEn: ahoraIso,
    });

    try {
      await this.objectStorage.putObjectFromFile({
        key: claveAlmacenamiento,
        filePath: input.filePath,
        contentType: inspected.mimeType,
        contentLength: inspected.sizeBytes,
      });
    } catch (error) {
      this.programarLimpiezaObjetoBestEffort(objetoId);
      if (error instanceof ObjectStorageUnavailableError) {
        throw new DependenciaExamenNoDisponibleError(
          'No fue posible almacenar el enunciado privado en este momento.',
        );
      }
      throw error;
    }

    const confirmacionAhoraIso = new Date().toISOString();
    let confirmed: ReturnType<
      ExamenesRepositoryPort['confirmarExamenConTrabajo']
    >;
    try {
      confirmed = this.repository.confirmarExamenConTrabajo({
        docenteId: input.docenteId,
        paraleloId: input.paraleloId,
        elementoId,
        idempotencyKey,
        huellaSolicitud,
        objetoEnunciadoId: objetoId,
        examenId,
        trabajoId,
        titulo,
        puntajeMaximo: input.puntajeMaximo,
        maxIntentos: this.config.referenceMaxAttempts,
        ahoraIso: confirmacionAhoraIso,
      });
    } catch (error) {
      this.programarLimpiezaObjetoBestEffort(objetoId);
      throw error;
    }

    if (confirmed.resultado === 'CREADO') {
      return confirmed.examen;
    }

    await this.cleanupUnconfirmedObjectBestEffort(
      objetoId,
      claveAlmacenamiento,
      confirmacionAhoraIso,
    );

    if (confirmed.resultado === 'OBJETO_EXPIRADO') {
      throw new DependenciaExamenNoDisponibleError(
        'La confirmacion del enunciado expiro antes de asentarse; puede reenviar con la misma clave.',
      );
    }

    if (confirmed.resultado === 'REPLAY') {
      return confirmed.examen;
    }
    if (confirmed.resultado === 'CLAVE_REUTILIZADA') {
      throw new ClaveIdempotenciaReutilizadaError();
    }
    throw new RecursoExamenNoEncontradoError();
  }

  reintentarReferencia(
    docenteId: string,
    paraleloId: string,
    examenId: string,
  ): ExamenResumen {
    const result = this.repository.solicitarReintentoReferencia(
      docenteId,
      paraleloId,
      examenId,
      new Date().toISOString(),
    );
    if (result.resultado === 'NO_ENCONTRADO') {
      throw new RecursoExamenNoEncontradoError();
    }
    if (result.resultado === 'REINTENTO_NO_DISPONIBLE') {
      throw new ReintentoNoDisponibleError();
    }
    return result.examen;
  }

  private programarLimpiezaObjetoBestEffort(objetoId: string): void {
    try {
      this.repository.programarLimpiezaObjetoNoConfirmado(
        objetoId,
        new Date().toISOString(),
      );
    } catch {
      // Si SQLite tampoco responde, no enmascara el 503 del fallo principal.
    }
  }

  private async cleanupUnconfirmedObjectBestEffort(
    objetoId: string,
    claveAlmacenamiento: string,
    expectedReconciliacionEn?: string,
  ): Promise<void> {
    try {
      await this.objectStorage.deleteObject(claveAlmacenamiento);
      this.repository.marcarObjetoEliminado(objetoId, expectedReconciliacionEn);
    } catch {
      // Queda en PENDIENTE con reconciliacion_en poblado para reintentar borrado sin confirmar.
    }
  }
}
