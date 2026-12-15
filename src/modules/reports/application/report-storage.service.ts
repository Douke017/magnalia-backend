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
import type { GenerateReportPdfOutput } from './ports/report-pdf-generator.port.js';
import {
  REPORTS_REPOSITORY_PORT,
  type ReportsRepositoryPort,
} from './ports/reports-repository.port.js';

@Injectable()
export class ReportStorageService {
  constructor(
    @Inject(REPORTS_REPOSITORY_PORT)
    private readonly repository: ReportsRepositoryPort,
    @Inject(OBJECT_STORAGE_PORT)
    private readonly storage: ObjectStoragePort,
    @Inject(APP_CONFIG_KEY)
    private readonly config: AppConfig,
  ) {}

  async storeTemporaryReport(
    bookletId: string,
    pdf: GenerateReportPdfOutput,
  ): Promise<string> {
    if (!isValidUuid(bookletId))
      throw new TypeError('ID de cuadernillo inválido.');

    const root = await mkdtemp(join(tmpdir(), 'magnalia-informe-'));
    try {
      const filePath = join(root, 'informe.pdf');
      await writeFile(filePath, pdf.pdfBytes, { mode: 0o600 });
      const id = randomUUID();
      const key = `informes/${bookletId.toLowerCase()}/${id}.pdf`;
      const now = Date.now();
      await this.repository.reserveObject({
        id,
        storageKey: key,
        sizeBytes: pdf.sizeBytes,
        sha256: pdf.sha256,
        nowIso: new Date(now).toISOString(),
        expiresAtIso: new Date(
          now + this.config.pendingObjectReconcileAgeSeconds * 1000,
        ).toISOString(),
      });

      // The reservation makes an ambiguous PUT recoverable by reconciliation.
      await this.storage.putObjectFromFile({
        key: key,
        filePath,
        contentType: 'application/pdf',
        contentLength: pdf.sizeBytes,
      });

      return id;
    } finally {
      await rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
