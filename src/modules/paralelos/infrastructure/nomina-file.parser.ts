import { readFile } from 'node:fs/promises';
import { Injectable } from '@nestjs/common';
import { detectBinaryMagicType } from '../../../common/validation/file-magic.js';
import type { INominaFileParser } from '../application/ports/base-academica.port.js';
import {
  NominaInvalidaError,
  TipoArchivoNominaInvalidoError,
  type ArchivoNominaEntrada,
  type FilaNominaCruda,
} from '../application/types/base-academica.types.js';
import { readCsvNominaRows } from './parsers/csv-nomina.reader.js';
import { readXlsxNominaRows } from './parsers/xlsx-nomina.reader.js';

export interface ParsedTabularRow {
  readonly fila: number;
  readonly cells: ReadonlyMap<number, string>;
}

const ALLOWED_CSV_MIMES = new Set([
  'text/csv',
  'application/csv',
  'text/plain',
  'application/vnd.ms-excel',
  'application/octet-stream',
  '',
]);

const ALLOWED_XLSX_MIMES = new Set([
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/zip',
  'application/octet-stream',
  '',
]);

function extractValidatedNominaRows(
  nonEmptyRows: readonly ParsedTabularRow[],
): FilaNominaCruda[] {
  const firstRow = nonEmptyRows[0];
  const col0 = (firstRow?.cells.get(0) ?? '').trim().toLowerCase();
  const col1 = (firstRow?.cells.get(1) ?? '').trim().toLowerCase();
  let hasUnexpectedHeaderColumn = false;

  if (firstRow) {
    for (const [colIdx, val] of firstRow.cells.entries()) {
      if (colIdx > 1 && val.trim().length > 0) {
        hasUnexpectedHeaderColumn = true;
        break;
      }
    }
  }

  const isValidHeader =
    firstRow !== undefined &&
    firstRow.fila === 1 &&
    col0 === 'nombre' &&
    col1 === 'correo' &&
    !hasUnexpectedHeaderColumn;

  if (!isValidHeader) {
    throw new NominaInvalidaError(
      [{ fila: 1, codigo: 'CABECERA_INVALIDA' }],
      'La cabecera del archivo de nomina debe ser exactamente nombre,correo en la fila 1.',
    );
  }

  return nonEmptyRows.slice(1).map((row) => ({
    fila: row.fila,
    nombre: row.cells.get(0) ?? '',
    correo: row.cells.get(1) ?? '',
  }));
}

@Injectable()
export class NominaFileParser implements INominaFileParser {
  async parse(input: ArchivoNominaEntrada): Promise<readonly FilaNominaCruda[]> {
    const buffer = await readFile(input.filePath);
    const normalizedMime =
      input.mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
    const magic = detectBinaryMagicType(buffer);

    if (
      magic === 'application/pdf' ||
      magic === 'image/jpeg' ||
      magic === 'image/png'
    ) {
      throw new TipoArchivoNominaInvalidoError();
    }

    if (magic === 'application/zip') {
      if (!ALLOWED_XLSX_MIMES.has(normalizedMime)) {
        throw new TipoArchivoNominaInvalidoError();
      }
      return extractValidatedNominaRows(readXlsxNominaRows(buffer));
    }

    if (!ALLOWED_CSV_MIMES.has(normalizedMime)) {
      throw new TipoArchivoNominaInvalidoError();
    }

    return extractValidatedNominaRows(readCsvNominaRows(buffer));
  }
}
