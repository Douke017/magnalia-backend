import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import { isValidUuid } from '../../../common/validation/uuid.js';
import { APP_CONFIG_KEY, type AppConfig } from '../../../config/app.config.js';
import {
  OBJECT_STORAGE_PORT,
  type ObjectStoragePort,
} from '../../../storage/object-storage.port.js';
import type { GenerarInformePdfOutput } from './ports/informe-pdf-generator.port.js';
import {
  INFORMES_REPOSITORY_PORT,
  type InformesRepositoryPort,
} from './ports/informes-repository.port.js';

@Injectable()
export class InformeStorageService {
  constructor(
    @Inject(INFORMES_REPOSITORY_PORT)
    private readonly repository: InformesRepositoryPort,
    @Inject(OBJECT_STORAGE_PORT)
    private readonly storage: ObjectStoragePort,
    @Inject(APP_CONFIG_KEY)
    private readonly config: AppConfig,
  ) {}

  async guardarInformeTemporal(
    cuadernilloId: string,
    pdf: GenerarInformePdfOutput,
  ): Promise<string> {
    if (!isValidUuid(cuadernilloId))
      throw new TypeError('ID de cuadernillo inválido.');

    const root = await mkdtemp(join(tmpdir(), 'magnalia-informe-'));
    try {
      const filePath = join(root, 'informe.pdf');
      await writeFile(filePath, pdf.pdfBytes, { mode: 0o600 });
      const id = randomUUID();
      const clave = `informes/${cuadernilloId.toLowerCase()}/${id}.pdf`;
      const ahora = Date.now();
      this.repository.reservarObjeto({
        id,
        clave,
        tamanoBytes: pdf.tamanoBytes,
        sha256: pdf.sha256,
        ahoraIso: new Date(ahora).toISOString(),
        expiraIso: new Date(
          ahora + this.config.pendingObjectReconcileAgeSeconds * 1000,
        ).toISOString(),
      });

      // Si el PUT queda en estado ambiguo, la reserva permite reconciliarlo.
      await this.storage.putObjectFromFile({
        key: clave,
        filePath,
        contentType: 'application/pdf',
        contentLength: pdf.tamanoBytes,
      });

      return id;
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
