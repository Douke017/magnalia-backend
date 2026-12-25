export const REPORTS_REPOSITORY_PORT = Symbol('REPORTS_REPOSITORY_PORT');

export interface ReportLocator {
  readonly teacherId: string;
  readonly sectionId: string;
  readonly examId: string;
  readonly bookletId: string;
}

export interface ReportReservation {
  readonly id: string;
  readonly storageKey: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly nowIso: string;
  readonly expiresAtIso: string;
}

export type ReportStatus =
  | { status: 'pending' }
  | { status: 'inconsistent' }
  | { status: 'available'; storageKey: string; sizeBytes: number; version: number };

export class ReportDatabaseUnavailableError extends Error {
  constructor(
    message = 'La base de datos esta temporalmente ocupada. Intente nuevamente.',
  ) {
    super(message);
    this.name = 'ReportDatabaseUnavailableError';
  }
}

export interface ReportsRepositoryPort {
  reserveObject(reservation: ReportReservation): Promise<void>;
  findReport(ids: ReportLocator): Promise<ReportStatus | undefined>;
}
