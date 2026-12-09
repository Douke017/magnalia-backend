import { Inject, Injectable } from '@nestjs/common';
import {
  OBJECT_STORAGE_PORT,
  ObjectNotFoundError,
  type ObjectStoragePort,
  ObjectStorageUnavailableError,
  type StoredObjectStream,
} from '../../../storage/object-storage.port.js';
import {
  type IdentificarInforme,
  INFORMES_REPOSITORY_PORT,
  type InformesRepositoryPort,
} from './ports/informes-repository.port.js';

export class RecursoInformeNoEncontradoError extends Error {}
export class InformePendienteError extends Error {}
export class InformeNoDisponibleError extends Error {}

@Injectable()
export class InformesService {
  constructor(
    @Inject(INFORMES_REPOSITORY_PORT)
    private readonly repository: InformesRepositoryPort,
    @Inject(OBJECT_STORAGE_PORT)
    private readonly storage: ObjectStoragePort,
  ) {}

  async descargar(
    ids: IdentificarInforme,
  ): Promise<StoredObjectStream & { version: number }> {
    const informe = this.repository.buscarInforme(ids);
    if (!informe) throw new RecursoInformeNoEncontradoError();
    if (informe.estado === 'PENDIENTE') throw new InformePendienteError();
    if (informe.estado === 'INCONSISTENTE')
      throw new InformeNoDisponibleError();

    try {
      const objeto = await this.storage.getObjectStream(informe.clave);
      if (
        objeto.contentLength !== undefined &&
        objeto.contentLength !== informe.tamanoBytes
      ) {
        objeto.stream.destroy();
        throw new InformeNoDisponibleError();
      }
      return {
        stream: objeto.stream,
        contentLength: informe.tamanoBytes,
        version: informe.version,
      };
    } catch (error) {
      if (
        error instanceof ObjectNotFoundError ||
        error instanceof ObjectStorageUnavailableError
      ) {
        throw new InformeNoDisponibleError();
      }
      throw error;
    }
  }
}
