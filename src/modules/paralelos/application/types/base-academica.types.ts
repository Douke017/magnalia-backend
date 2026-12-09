import type { ErrorFilaNominaCodigo } from '../../../../common/constants/app.constants.js';

export type { ErrorFilaNominaCodigo };

export interface ErrorFilaNominaItem {
  readonly fila: number;
  readonly codigo: ErrorFilaNominaCodigo;
}

export interface SemestreLecturaCatalogo {
  readonly id: string;
  readonly periodo: string;
  readonly vigente: boolean;
}

export interface ElementoLectura {
  readonly id: string;
  readonly nombre: string;
}

export interface InscripcionLectura {
  readonly id: string;
  readonly nombre: string;
  readonly correo: string;
}

export interface AltaParaleloCommand {
  readonly docenteId: string;
  readonly materiaCodigo: string;
  readonly materiaNombre: string;
  readonly semestreId: string;
  readonly designacion: string;
}

export interface FilaNominaCruda {
  readonly fila: number;
  readonly nombre: string;
  readonly correo: string;
}

export interface FilaNominaValidada {
  readonly fila: number;
  readonly nombreLimpio: string;
  readonly nombreNorm: string;
  readonly correoNorm: string;
}

export interface ResultadoImportacionDomain {
  readonly creadas: number;
  readonly existentes: number;
}

export interface ArchivoNominaEntrada {
  readonly filePath: string;
  readonly mimeType: string;
}

export class RecursoAcademicoNoEncontradoError extends Error {
  constructor(message = 'Recurso no encontrado.') {
    super(message);
    this.name = 'RecursoAcademicoNoEncontradoError';
  }
}

export class ConflictoAcademicoError extends Error {
  constructor(
    message = 'No fue posible completar el registro por un conflicto con la oferta academica vigente.',
  ) {
    super(message);
    this.name = 'ConflictoAcademicoError';
  }
}

export class SolicitudAcademicaInvalidaError extends Error {
  constructor(message = 'La solicitud contiene datos invalidos.') {
    super(message);
    this.name = 'SolicitudAcademicaInvalidaError';
  }
}

export class ArchivoNominaGrandeError extends Error {
  constructor(
    message = 'El archivo de nomina supera el limite permitido de tamano o filas.',
  ) {
    super(message);
    this.name = 'ArchivoNominaGrandeError';
  }
}

export class TipoArchivoNominaInvalidoError extends Error {
  constructor(
    message = 'El archivo de nomina debe ser un CSV UTF-8 o un XLSX valido.',
  ) {
    super(message);
    this.name = 'TipoArchivoNominaInvalidoError';
  }
}

export class NominaInvalidaError extends Error {
  constructor(
    readonly filas: readonly ErrorFilaNominaItem[],
    message = 'La nomina contiene filas invalidas y no se aplicaron cambios.',
  ) {
    super(message);
    this.name = 'NominaInvalidaError';
  }
}
