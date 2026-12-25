import type { RosterRowErrorCode } from '../../../../common/constants/app.constants.js';

export type { RosterRowErrorCode };

export interface RosterRowError {
  readonly fila: number;
  readonly codigo: RosterRowErrorCode;
}

export interface CatalogTerm {
  readonly id: string;
  readonly periodo: string;
  readonly vigente: boolean;
}

export interface CompetencyItemView {
  readonly id: string;
  readonly nombre: string;
}

export interface EnrollmentView {
  readonly id: string;
  readonly nombre: string;
  readonly correo: string;
}

export interface CreateSectionCommand {
  readonly teacherId: string;
  readonly subjectCode: string;
  readonly subjectName: string;
  readonly termId: string;
  readonly designation: string;
}

export interface RawRosterRow {
  readonly rowNumber: number;
  readonly name: string;
  readonly email: string;
}

export interface ValidatedRosterRow {
  readonly rowNumber: number;
  readonly cleanName: string;
  readonly nameNorm: string;
  readonly emailNorm: string;
}

export interface RosterImportOutcome {
  readonly creadas: number;
  readonly existentes: number;
}

export interface RosterFileInput {
  readonly filePath: string;
  readonly mimeType: string;
}

export class AcademicResourceNotFoundError extends Error {
  constructor(message = 'Recurso no encontrado.') {
    super(message);
    this.name = 'AcademicResourceNotFoundError';
  }
}

export class AcademicConflictError extends Error {
  constructor(
    message = 'No fue posible completar el registro por un conflicto con la oferta academica vigente.',
  ) {
    super(message);
    this.name = 'AcademicConflictError';
  }
}

export class InvalidAcademicRequestError extends Error {
  constructor(message = 'La solicitud contiene datos invalidos.') {
    super(message);
    this.name = 'InvalidAcademicRequestError';
  }
}

export class RosterFileTooLargeError extends Error {
  constructor(
    message = 'El archivo de nomina supera el limite permitido de tamano o filas.',
  ) {
    super(message);
    this.name = 'RosterFileTooLargeError';
  }
}

export class InvalidRosterFileTypeError extends Error {
  constructor(
    message = 'El archivo de nomina debe ser un CSV UTF-8 o un XLSX valido.',
  ) {
    super(message);
    this.name = 'InvalidRosterFileTypeError';
  }
}

export class InvalidRosterError extends Error {
  constructor(
    readonly filas: readonly RosterRowError[],
    message = 'La nomina contiene filas invalidas y no se aplicaron cambios.',
  ) {
    super(message);
    this.name = 'InvalidRosterError';
  }
}

export class AcademicDependencyUnavailableError extends Error {
  constructor(
    message = 'La base de datos esta temporalmente ocupada. Intente nuevamente.',
  ) {
    super(message);
    this.name = 'AcademicDependencyUnavailableError';
  }
}
