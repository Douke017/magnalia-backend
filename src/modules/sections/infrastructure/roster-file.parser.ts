import { readFile } from 'node:fs/promises';
import { Injectable } from '@nestjs/common';
import { detectBinaryMagicType } from '../../../common/validation/file-magic.js';
import type { IRosterFileParser } from '../application/ports/academic-setup.port.js';
import {
  InvalidRosterError,
  InvalidRosterFileTypeError,
  type RosterFileInput,
  type RawRosterRow,
} from '../application/types/academic-setup.types.js';
import { readCsvRosterRows } from './parsers/csv-roster.reader.js';
import { readXlsxRosterRows } from './parsers/xlsx-roster.reader.js';

export interface ParsedTabularRow {
  readonly fila: number;
  readonly cells: ReadonlyMap<number, string>;
}

const ALLOWED_CSV_MIMES = new Set([
  'text/csv',
  'application/csv',
  'text/comma-separated-values',
  'text/x-csv',
  'application/x-csv',
  'text/x-comma-separated-values',
  'text/plain',
  'application/vnd.ms-excel',
  'application/wps-office.csv',
  'application/octet-stream',
  '',
]);

const ALLOWED_XLSX_MIMES = new Set([
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/wps-office.xlsx',
  'application/vnd.ms-excel',
  'application/msexcel',
  'application/x-msexcel',
  'application/x-excel',
  'application/zip',
  'application/x-zip',
  'application/x-zip-compressed',
  'multipart/x-zip',
  'application/octet-stream',
  '',
]);

function extractValidatedRosterRows(
  nonEmptyRows: readonly ParsedTabularRow[],
): RawRosterRow[] {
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
    throw new InvalidRosterError(
      [{ fila: 1, codigo: 'CABECERA_INVALIDA' }],
      'La cabecera del archivo de nomina debe ser exactamente nombre,correo en la fila 1.',
    );
  }

  return nonEmptyRows.slice(1).map((row) => ({
    rowNumber: row.fila,
    name: row.cells.get(0) ?? '',
    email: row.cells.get(1) ?? '',
  }));
}

@Injectable()
export class RosterFileParser implements IRosterFileParser {
  async parse(input: RosterFileInput): Promise<readonly RawRosterRow[]> {
    const buffer = await readFile(input.filePath);
    const normalizedMime =
      input.mimeType.split(';')[0]?.trim().toLowerCase() ?? '';
    const magic = detectBinaryMagicType(buffer);

    if (
      magic === 'application/pdf' ||
      magic === 'image/jpeg' ||
      magic === 'image/png'
    ) {
      throw new InvalidRosterFileTypeError();
    }

    if (magic === 'application/zip') {
      if (!ALLOWED_XLSX_MIMES.has(normalizedMime)) {
        throw new InvalidRosterFileTypeError();
      }
      return extractValidatedRosterRows(readXlsxRosterRows(buffer));
    }

    if (!ALLOWED_CSV_MIMES.has(normalizedMime)) {
      throw new InvalidRosterFileTypeError();
    }

    return extractValidatedRosterRows(readCsvRosterRows(buffer));
  }
}
