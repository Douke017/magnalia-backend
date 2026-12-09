import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  CUADERNILLO_MAX_FOTO_BYTES,
  CUADERNILLO_MAX_LOTE_BYTES,
  CUADERNILLO_MAX_PAGINAS,
  inspectPaginaFile,
  type PaginaMimeType,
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
  CUADERNILLOS_REPOSITORY_PORT,
  type CuadernillosRepositoryPort,
  type PaginaConfirmadaInput,
  type RegistrarObjetoPaginaInput,
} from './ports/cuadernillos-repository.port.js';
import {
  ArchivoCuadernilloGrandeError,
  ClaveIdempotenciaCuadernilloReutilizadaError,
  type CuadernilloDetalle,
  type CuadernilloResumen,
  DependenciaCuadernilloNoDisponibleError,
  type PaginaDescarga,
  type RecibirCuadernilloInput,
  RecursoCuadernilloNoEncontradoError,
  ReintentoCuadernilloNoDisponibleError,
  SolicitudCuadernilloInvalidaError,
  TipoArchivoCuadernilloInvalidoError,
} from './types/cuadernillos.types.js';

const MIME_TO_EXTENSION: Record<PaginaMimeType, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
};

interface InspectedPagina {
  readonly numero: number;
  readonly filePath: string;
  readonly mimeType: PaginaMimeType;
  readonly sizeBytes: number;
  readonly sha256: string;
}

function buildHuellaPaginas(
  examenId: string,
  inscripcionId: string,
  paginas: readonly InspectedPagina[],
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        examenId,
        inscripcionId,
        paginas: paginas.map((p) => [
          p.numero,
          p.mimeType,
          p.sizeBytes,
          p.sha256,
        ]),
      }),
    )
    .digest('hex');
}

function buildHuellaSolicitud(
  paraleloId: string,
  examenId: string,
  inscripcionId: string,
  paginas: readonly InspectedPagina[],
): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        paraleloId,
        examenId,
        inscripcionId,
        paginas: paginas.map((p) => [
          p.numero,
          p.mimeType,
          p.sizeBytes,
          p.sha256,
        ]),
      }),
    )
    .digest('hex');
}

@Injectable()
export class CuadernillosService {
  constructor(
    @Inject(CUADERNILLOS_REPOSITORY_PORT)
    private readonly repository: CuadernillosRepositoryPort,
    @Inject(OBJECT_STORAGE_PORT)
    private readonly objectStorage: ObjectStoragePort,
    @Inject(APP_CONFIG_KEY)
    private readonly config: AppConfig,
  ) {}

  listarCuadernillos(
    docenteId: string,
    paraleloId: string,
    examenId: string,
  ): CuadernilloResumen[] {
    const lista = this.repository.listarCuadernillosPorExamen(
      docenteId,
      paraleloId.toLowerCase(),
      examenId.toLowerCase(),
    );
    if (!lista) {
      throw new RecursoCuadernilloNoEncontradoError();
    }
    return lista;
  }

  obtenerDetalleCuadernillo(
    docenteId: string,
    paraleloId: string,
    examenId: string,
    cuadernilloId: string,
  ): CuadernilloDetalle {
    const detalle = this.repository.obtenerDetalleCuadernillo(
      docenteId,
      paraleloId.toLowerCase(),
      examenId.toLowerCase(),
      cuadernilloId.toLowerCase(),
    );
    if (!detalle) {
      throw new RecursoCuadernilloNoEncontradoError();
    }
    return detalle;
  }

  async leerPagina(
    docenteId: string,
    paraleloId: string,
    examenId: string,
    cuadernilloId: string,
    numero: number,
  ): Promise<PaginaDescarga> {
    if (!Number.isSafeInteger(numero) || numero < 1) {
      throw new SolicitudCuadernilloInvalidaError(
        'El numero de pagina debe ser un entero positivo valido.',
      );
    }

    const metadata = this.repository.obtenerMetadataPagina(
      docenteId,
      paraleloId.toLowerCase(),
      examenId.toLowerCase(),
      cuadernilloId.toLowerCase(),
      numero,
    );
    if (!metadata) {
      throw new RecursoCuadernilloNoEncontradoError();
    }

    try {
      const stored = await this.objectStorage.getObjectStream(
        metadata.claveAlmacenamiento,
      );
      return {
        stream: stored.stream,
        mimeType: metadata.mimeType,
        contentLength: stored.contentLength ?? metadata.tamanoBytes,
      };
    } catch (error) {
      if (
        error instanceof ObjectStorageUnavailableError ||
        error instanceof ObjectNotFoundError
      ) {
        throw new DependenciaCuadernilloNoDisponibleError(
          'No fue posible recuperar la pagina original desde almacenamiento privado.',
        );
      }
      throw error;
    }
  }

  async recibirCuadernillo(
    input: RecibirCuadernilloInput,
  ): Promise<CuadernilloResumen> {
    const idempotencyKey = input.idempotencyKey.trim().toLowerCase();
    if (!isValidUuid(idempotencyKey)) {
      throw new SolicitudCuadernilloInvalidaError(
        'La cabecera Idempotency-Key es obligatoria y debe ser un UUID valido.',
      );
    }

    const paraleloId = input.paraleloId.trim().toLowerCase();
    const examenId = input.examenId.trim().toLowerCase();
    const inscripcionId = input.inscripcionId.trim().toLowerCase();

    if (!isValidUuid(inscripcionId)) {
      throw new SolicitudCuadernilloInvalidaError(
        'inscripcionId debe ser un UUID valido.',
      );
    }

    if (input.paginas.length === 0) {
      throw new SolicitudCuadernilloInvalidaError(
        'Debe adjuntar al menos una pagina JPG o PNG en el campo paginas.',
      );
    }

    if (input.paginas.length > CUADERNILLO_MAX_PAGINAS) {
      throw new ArchivoCuadernilloGrandeError(
        `Un cuadernillo admite como maximo ${CUADERNILLO_MAX_PAGINAS} paginas.`,
      );
    }

    const inspectedPages: InspectedPagina[] = [];
    let totalBytes = 0;

    for (let index = 0; index < input.paginas.length; index += 1) {
      const entrada = input.paginas[index]!;
      const inspected = await inspectPaginaFile(
        entrada.filePath,
        entrada.declaredMimeType,
        CUADERNILLO_MAX_FOTO_BYTES,
      );
      if (!inspected.ok) {
        if (inspected.reason === 'TOO_LARGE') {
          throw new ArchivoCuadernilloGrandeError(
            'Cada foto del cuadernillo no puede superar los 8 MiB.',
          );
        }
        throw new TipoArchivoCuadernilloInvalidoError();
      }

      totalBytes += inspected.sizeBytes;
      if (totalBytes > CUADERNILLO_MAX_LOTE_BYTES) {
        throw new ArchivoCuadernilloGrandeError(
          'El lote completo de paginas supera el limite maximo de 48 MiB.',
        );
      }

      inspectedPages.push({
        numero: index + 1,
        filePath: entrada.filePath,
        mimeType: inspected.mimeType,
        sizeBytes: inspected.sizeBytes,
        sha256: inspected.sha256,
      });
    }

    if (!this.repository.esExamenDeDocente(input.docenteId, paraleloId, examenId)) {
      throw new RecursoCuadernilloNoEncontradoError();
    }

    const huellaSolicitud = buildHuellaSolicitud(
      paraleloId,
      examenId,
      inscripcionId,
      inspectedPages,
    );

    const existingHit = this.repository.buscarIdempotenciaCuadernillo(
      input.docenteId,
      idempotencyKey,
    );
    if (existingHit) {
      if (existingHit.huellaSolicitud === huellaSolicitud) {
        return existingHit.cuadernillo;
      }
      throw new ClaveIdempotenciaCuadernilloReutilizadaError();
    }

    if (
      !this.repository.inscripcionPerteneceAParalelo(
        input.docenteId,
        paraleloId,
        inscripcionId,
      )
    ) {
      throw new RecursoCuadernilloNoEncontradoError();
    }

    const huellaPaginas = buildHuellaPaginas(
      examenId,
      inscripcionId,
      inspectedPages,
    );

    const fastDedup = this.repository.vincularIdempotenciaADeduplicado({
      docenteId: input.docenteId,
      paraleloId,
      examenId,
      inscripcionId,
      idempotencyKey,
      huellaSolicitud,
      huellaPaginas,
      ahoraIso: new Date().toISOString(),
    });
    if (fastDedup.resultado === 'REPLAY' || fastDedup.resultado === 'DEDUPLICADO') {
      return fastDedup.cuadernillo;
    }
    if (fastDedup.resultado === 'CLAVE_REUTILIZADA') {
      throw new ClaveIdempotenciaCuadernilloReutilizadaError();
    }
    if (fastDedup.resultado === 'NO_ENCONTRADO') {
      throw new RecursoCuadernilloNoEncontradoError();
    }

    const cuadernilloId = randomUUID();
    const trabajoId = randomUUID();
    const registroAhoraMs = Date.now();
    const registroAhoraIso = new Date(registroAhoraMs).toISOString();
    const batchTimeoutMs = this.config.s3PutTimeoutMs * inspectedPages.length;
    const batchDeadlineMs = registroAhoraMs + batchTimeoutMs;
    const reservaExpiraEn = new Date(batchDeadlineMs).toISOString();

    const objetosPendientes: RegistrarObjetoPaginaInput[] = [];
    const paginasConfirmadas: PaginaConfirmadaInput[] = [];

    for (const pagina of inspectedPages) {
      const objetoId = randomUUID();
      const paginaId = randomUUID();
      const ext = MIME_TO_EXTENSION[pagina.mimeType];
      const claveAlmacenamiento = `cuadernillos/${paraleloId}/${examenId}/${cuadernilloId}/${pagina.numero}-${objetoId}.${ext}`;
      objetosPendientes.push({
        id: objetoId,
        claveAlmacenamiento,
        mimeType: pagina.mimeType,
        tamanoBytes: pagina.sizeBytes,
        sha256: pagina.sha256,
        creadoEn: registroAhoraIso,
        reservaExpiraEn,
      });
      paginasConfirmadas.push({
        id: paginaId,
        numero: pagina.numero,
        objetoId,
      });
    }

    this.repository.registrarObjetosPendientes(objetosPendientes);

    const allObjetoIds = objetosPendientes.map((item) => item.id);

    try {
      for (let index = 0; index < inspectedPages.length; index += 1) {
        const remainingBatchMs = batchDeadlineMs - Date.now();
        if (remainingBatchMs <= 0) {
          throw new ObjectStorageUnavailableError(
            'Se agoto el plazo total del lote al almacenar las paginas del cuadernillo.',
          );
        }
        const pagina = inspectedPages[index]!;
        const objeto = objetosPendientes[index]!;
        await this.objectStorage.putObjectFromFile({
          key: objeto.claveAlmacenamiento,
          filePath: pagina.filePath,
          contentType: pagina.mimeType,
          contentLength: pagina.sizeBytes,
          timeoutMs: Math.min(this.config.s3PutTimeoutMs, remainingBatchMs),
        });
      }
    } catch (error) {
      const limpiezaAhoraIso = new Date().toISOString();
      this.programarLimpiezaObjetosBestEffort(allObjetoIds, limpiezaAhoraIso);
      if (error instanceof ObjectStorageUnavailableError) {
        throw new DependenciaCuadernilloNoDisponibleError(
          'No fue posible almacenar las paginas privadas del cuadernillo en este momento.',
        );
      }
      throw error;
    }

    const confirmacionAhoraIso = new Date().toISOString();
    let confirmed: ReturnType<
      CuadernillosRepositoryPort['confirmarCuadernilloConTrabajo']
    >;
    try {
      confirmed = this.repository.confirmarCuadernilloConTrabajo({
        docenteId: input.docenteId,
        paraleloId,
        examenId,
        inscripcionId,
        idempotencyKey,
        huellaSolicitud,
        huellaPaginas,
        cuadernilloId,
        trabajoId,
        paginas: paginasConfirmadas,
        maxIntentos: this.config.referenceMaxAttempts,
        ahoraIso: confirmacionAhoraIso,
      });
    } catch (error) {
      this.programarLimpiezaObjetosBestEffort(allObjetoIds, confirmacionAhoraIso);
      throw error;
    }

    if (confirmed.resultado === 'CREADO') {
      return confirmed.cuadernillo;
    }

    if (confirmed.resultado === 'OBJETO_EXPIRADO') {
      throw new DependenciaCuadernilloNoDisponibleError(
        'La confirmacion del cuadernillo expiro antes de asentarse; puede reenviar con la misma clave.',
      );
    }
    if (
      confirmed.resultado === 'REPLAY' ||
      confirmed.resultado === 'DEDUPLICADO'
    ) {
      return confirmed.cuadernillo;
    }
    if (confirmed.resultado === 'CLAVE_REUTILIZADA') {
      throw new ClaveIdempotenciaCuadernilloReutilizadaError();
    }
    throw new RecursoCuadernilloNoEncontradoError();
  }

  reintentarCuadernillo(
    docenteId: string,
    paraleloId: string,
    examenId: string,
    cuadernilloId: string,
  ): CuadernilloResumen {
    const result = this.repository.solicitarReintentoCuadernillo(
      docenteId,
      paraleloId.toLowerCase(),
      examenId.toLowerCase(),
      cuadernilloId.toLowerCase(),
      new Date().toISOString(),
    );
    if (result.resultado === 'NO_ENCONTRADO') {
      throw new RecursoCuadernilloNoEncontradoError();
    }
    if (result.resultado === 'REINTENTO_NO_DISPONIBLE') {
      throw new ReintentoCuadernilloNoDisponibleError();
    }
    return result.cuadernillo;
  }

  private programarLimpiezaObjetosBestEffort(
    objetoIds: readonly string[],
    ahoraIso: string,
  ): void {
    try {
      this.repository.programarLimpiezaObjetosNoConfirmados(
        objetoIds,
        ahoraIso,
      );
    } catch {
      // Si SQLite tampoco responde, no enmascara el 503 del fallo principal.
    }
  }
}
