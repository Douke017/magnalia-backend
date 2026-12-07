import { parse as parseCsvSync } from 'csv-parse/sync';
import { TipoArchivoNominaInvalidoError } from '../../application/types/base-academica.types.js';
import type { ParsedTabularRow } from '../nomina-file.parser.js';

interface CsvRecordWithInfo {
  readonly record: string[];
  readonly raw: string;
  readonly info: {
    readonly lines: number;
  };
}

/**
 * Parsea CSV UTF-8 de forma estricta (RFC 4180) mediante `csv-parse`,
 * rechazando comillas sin cerrar o mal escapadas y preservando la fila
 * fisica base 1 incluso cuando hay BOM o saltos de linea en campos citados.
 */
export function readCsvNominaRows(buffer: Buffer): ParsedTabularRow[] {
  if (buffer.includes(0x00)) {
    throw new TipoArchivoNominaInvalidoError();
  }

  let decodedUtf8: string;
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    decodedUtf8 = decoder.decode(buffer);
  } catch {
    throw new TipoArchivoNominaInvalidoError();
  }

  // Normalizar terminadores CRLF/CR a LF antes de pasar al parser para que
  // info.lines contabilice de forma identica lineas fisicas en Windows y POSIX.
  const normalized = decodedUtf8.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  let records: CsvRecordWithInfo[];
  try {
    const parsed: unknown = parseCsvSync(normalized, {
      bom: true,
      delimiter: ',',
      quote: '"',
      escape: '"',
      record_delimiter: '\n',
      info: true,
      raw: true,
      relax_column_count: true,
      skip_empty_lines: false,
    });
    if (!Array.isArray(parsed)) {
      throw new TipoArchivoNominaInvalidoError();
    }
    records = parsed as CsvRecordWithInfo[];
  } catch {
    throw new TipoArchivoNominaInvalidoError(
      'El archivo CSV contiene sintaxis invalida (por ejemplo, comillas sin cerrar).',
    );
  }

  const rows: ParsedTabularRow[] = [];
  for (const item of records) {
    const rawTrimmed = item.raw.endsWith('\n')
      ? item.raw.slice(0, -1)
      : item.raw;
    const newlinesInside = (rawTrimmed.match(/\n/g) ?? []).length;
    const physicalStartLine = item.info.lines - newlinesInside;

    const cells = new Map<number, string>();
    let hasContent = false;
    item.record.forEach((value, colIndex) => {
      if (value.trim().length > 0) {
        hasContent = true;
      }
      cells.set(colIndex, value);
    });

    if (hasContent) {
      rows.push({
        fila: physicalStartLine,
        cells,
      });
    }
  }

  return rows;
}
