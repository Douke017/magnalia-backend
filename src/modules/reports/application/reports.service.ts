import { Inject, Injectable } from '@nestjs/common';
import {
  OBJECT_STORAGE_PORT,
  ObjectNotFoundError,
  type ObjectStoragePort,
  ObjectStorageUnavailableError,
  type StoredObjectStream,
} from '../../../storage/object-storage.port.js';
import {
  ReportDatabaseUnavailableError,
  type ReportLocator,
  REPORTS_REPOSITORY_PORT,
  type ReportsRepositoryPort,
} from './ports/reports-repository.port.js';

export class ReportNotFoundError extends Error {}
export class ReportPendingError extends Error {}
export class ReportUnavailableError extends Error {}

@Injectable()
export class ReportsService {
  constructor(
    @Inject(REPORTS_REPOSITORY_PORT)
    private readonly repository: ReportsRepositoryPort,
    @Inject(OBJECT_STORAGE_PORT)
    private readonly storage: ObjectStoragePort,
  ) {}

  async download(
    ids: ReportLocator,
  ): Promise<StoredObjectStream & { version: number }> {
    let report;
    try {
      report = await this.repository.findReport(ids);
    } catch (error) {
      if (error instanceof ReportDatabaseUnavailableError) {
        throw new ReportUnavailableError();
      }
      throw error;
    }
    if (!report) throw new ReportNotFoundError();
    if (report.status === 'pending') throw new ReportPendingError();
    if (report.status === 'inconsistent')
      throw new ReportUnavailableError();

    try {
      const object = await this.storage.getObjectStream(report.storageKey);
      if (
        object.contentLength !== undefined &&
        object.contentLength !== report.sizeBytes
      ) {
        object.stream.destroy();
        throw new ReportUnavailableError();
      }
      return {
        stream: object.stream,
        contentLength: report.sizeBytes,
        version: report.version,
      };
    } catch (error) {
      if (
        error instanceof ObjectNotFoundError ||
        error instanceof ObjectStorageUnavailableError
      ) {
        throw new ReportUnavailableError();
      }
      throw error;
    }
  }
}
