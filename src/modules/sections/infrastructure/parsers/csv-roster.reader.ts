import { parse as parseCsvSync } from 'csv-parse/sync';
import { InvalidRosterFileTypeError } from '../../application/types/academic-setup.types.js';
import type { ParsedTabularRow } from '../roster-file.parser.js';

interface CsvRecordWithInfo {
  readonly record: string[];
  readonly raw: string;
  readonly info: {
    readonly lines: number;
  };
}

/**
 * Parse UTF-8 CSV strictly under RFC 4180 with csv-parse.
 * Reject unclosed or improperly escaped quotes and retain the one-based
 * physical row number with a BOM or newlines inside quoted fields.
 */
export function readCsvRosterRows(buffer: Buffer): ParsedTabularRow[] {
  if (buffer.includes(0x00)) {
    throw new InvalidRosterFileTypeError();
  }

  let decodedUtf8: string;
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    decodedUtf8 = decoder.decode(buffer);
  } catch {
    throw new InvalidRosterFileTypeError();
  }

  // Normalize CRLF and CR line endings to LF before parsing so
  // info.lines counts physical lines consistently across platforms.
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
      throw new InvalidRosterFileTypeError();
    }
    records = parsed as CsvRecordWithInfo[];
  } catch {
    throw new InvalidRosterFileTypeError(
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
