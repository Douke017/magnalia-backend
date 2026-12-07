import { XMLParser } from 'fast-xml-parser';
import {
  NominaInvalidaError,
  TipoArchivoNominaInvalidoError,
} from '../../application/types/base-academica.types.js';
import type { ParsedTabularRow } from '../nomina-file.parser.js';
import { extractZipEntriesWithinBudget } from './zip-budget.reader.js';

const MAX_EXCEL_ROW = 1_048_576;
const MAX_EXCEL_COL_INDEX = 16_383; // Columna XFD (0-based)
const CELL_REF_REGEX = /^([A-Z]{1,3})(\d{1,7})$/;

const ARRAY_TAG_NAMES = new Set([
  'sheet',
  'Relationship',
  'si',
  'r',
  'row',
  'c',
]);

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  trimValues: false,
  parseTagValue: false,
  processEntities: true,
  removeNSPrefix: true,
  isArray: (tagName) => ARRAY_TAG_NAMES.has(tagName),
});

function parseXmlObject(xml: string): Record<string, unknown> {
  try {
    const parsed: unknown = xmlParser.parse(xml);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new TipoArchivoNominaInvalidoError();
    }
    return parsed as Record<string, unknown>;
  } catch (err) {
    if (err instanceof TipoArchivoNominaInvalidoError) {
      throw err;
    }
    throw new TipoArchivoNominaInvalidoError();
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : value === undefined ? [] : [value];
}

function extractTextFromRichNode(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') {
    return String(node);
  }
  const rec = asRecord(node);
  if (!rec) {
    return '';
  }
  const textVal = rec['#text'];
  if (typeof textVal === 'string' || typeof textVal === 'number') {
    return String(textVal);
  }
  if ('t' in rec) {
    return extractTextFromRichNode(rec['t']);
  }
  if ('r' in rec) {
    return asArray(rec['r'])
      .map((run) => {
        const runRec = asRecord(run);
        return runRec ? extractTextFromRichNode(runRec['t']) : '';
      })
      .join('');
  }
  return '';
}

function parseSharedStrings(xml: string): string[] {
  const doc = parseXmlObject(xml);
  const sst = asRecord(doc['sst']);
  if (!sst) {
    return [];
  }
  return asArray(sst['si']).map((si) => extractTextFromRichNode(si));
}

function columnLettersToIndex(letters: string): number {
  let index = 0;
  for (let i = 0; i < letters.length; i += 1) {
    index = index * 26 + (letters.charCodeAt(i) - 64);
  }
  return index - 1;
}

function parseValidatedCellRef(
  ref: string,
): { readonly colIndex: number; readonly rowNum: number } {
  const match = CELL_REF_REGEX.exec(ref.trim().toUpperCase());
  if (!match) {
    throw new TipoArchivoNominaInvalidoError(
      'El archivo XLSX contiene referencias de celda invalidas.',
    );
  }
  const colIndex = columnLettersToIndex(match[1]!);
  const rowNum = Number.parseInt(match[2]!, 10);
  if (
    !Number.isInteger(rowNum) ||
    rowNum < 1 ||
    rowNum > MAX_EXCEL_ROW ||
    colIndex < 0 ||
    colIndex > MAX_EXCEL_COL_INDEX
  ) {
    throw new TipoArchivoNominaInvalidoError(
      'El archivo XLSX contiene coordenadas de celda fuera del rango admitido.',
    );
  }
  return { colIndex, rowNum };
}

function resolveWorksheetPaths(entries: Map<string, Buffer>): string[] {
  const workbookBuf = entries.get('xl/workbook.xml');
  if (!workbookBuf) {
    throw new TipoArchivoNominaInvalidoError();
  }

  const workbookDoc = parseXmlObject(workbookBuf.toString('utf8'));
  const workbook = asRecord(workbookDoc['workbook']);
  const sheetsContainer = asRecord(workbook?.['sheets']);
  const sheetNodes = asArray(sheetsContainer?.['sheet']);

  const relMap = new Map<string, string>();
  const relsBuf = entries.get('xl/_rels/workbook.xml.rels');
  if (relsBuf) {
    const relsDoc = parseXmlObject(relsBuf.toString('utf8'));
    const relationships = asRecord(relsDoc['Relationships']);
    for (const rel of asArray(relationships?.['Relationship'])) {
      const relRec = asRecord(rel);
      const id = typeof relRec?.['@_Id'] === 'string' ? relRec['@_Id'] : null;
      const target =
        typeof relRec?.['@_Target'] === 'string' ? relRec['@_Target'] : null;
      if (id && target) {
        const normalizedTarget = target.startsWith('/')
          ? target.slice(1)
          : target.startsWith('xl/')
            ? target
            : `xl/${target.replace(/^\.\//, '')}`;
        relMap.set(id, normalizedTarget);
      }
    }
  }

  const sheetPaths: string[] = [];
  if (sheetNodes.length === 0) {
    throw new TipoArchivoNominaInvalidoError();
  }

  for (const sheetNode of sheetNodes) {
    const sheetRec = asRecord(sheetNode);
    const relId =
      typeof sheetRec?.['@_id'] === 'string' ? sheetRec['@_id'] : null;
    if (!relId || !relMap.has(relId)) {
      throw new TipoArchivoNominaInvalidoError(
        'El archivo XLSX declara una hoja sin relacion valida en el paquete.',
      );
    }
    sheetPaths.push(relMap.get(relId)!);
  }

  return sheetPaths;
}

function parseWorksheetRows(
  sheetXml: string,
  sharedStrings: readonly string[],
): ParsedTabularRow[] {
  const doc = parseXmlObject(sheetXml);
  const worksheet = asRecord(doc['worksheet']);
  if (!worksheet || !('sheetData' in worksheet)) {
    throw new TipoArchivoNominaInvalidoError(
      'El archivo XLSX contiene una hoja sin estructura worksheet/sheetData valida.',
    );
  }

  const rawSheetData = worksheet['sheetData'];
  if (rawSheetData === '') {
    return [];
  }

  const sheetData = asRecord(rawSheetData);
  if (!sheetData) {
    throw new TipoArchivoNominaInvalidoError(
      'El archivo XLSX contiene un bloque sheetData invalido.',
    );
  }

  const rows: ParsedTabularRow[] = [];
  let lastRowNumber = 0;

  for (const rawRow of asArray(sheetData['row'])) {
    const rowRec = asRecord(rawRow);
    if (!rowRec) {
      continue;
    }

    let physicalRow: number;
    const rawR = rowRec['@_r'];
    if (typeof rawR === 'string' && rawR.trim().length > 0) {
      if (!/^\d{1,7}$/.test(rawR.trim())) {
        throw new TipoArchivoNominaInvalidoError(
          'El archivo XLSX contiene un numero de fila invalido.',
        );
      }
      physicalRow = Number.parseInt(rawR.trim(), 10);
      if (physicalRow < 1 || physicalRow > MAX_EXCEL_ROW) {
        throw new TipoArchivoNominaInvalidoError(
          'El archivo XLSX contiene una fila fuera del rango admitido.',
        );
      }
    } else {
      physicalRow = lastRowNumber + 1;
      if (physicalRow > MAX_EXCEL_ROW) {
        throw new TipoArchivoNominaInvalidoError(
          'El archivo XLSX supera el rango maximo de filas.',
        );
      }
    }
    lastRowNumber = physicalRow;

    const rawCells = asArray(rowRec['c']);
    if (rawCells.length === 0) {
      // Fila vacia (incluida <row r="2"/> autocerrada): se omite sin desplazar filas posteriores
      continue;
    }

    const cells = new Map<number, string>();
    let nextColIndex = 0;
    let hasContent = false;

    for (const rawCell of rawCells) {
      const cellRec = asRecord(rawCell);
      if (!cellRec) {
        continue;
      }

      let colIndex = nextColIndex;
      const cellRef = cellRec['@_r'];
      if (typeof cellRef === 'string' && cellRef.trim().length > 0) {
        const parsedRef = parseValidatedCellRef(cellRef);
        colIndex = parsedRef.colIndex;
        if (typeof rawR !== 'string' || rawR.trim().length === 0) {
          physicalRow = parsedRef.rowNum;
          lastRowNumber = physicalRow;
        }
      } else if (colIndex > MAX_EXCEL_COL_INDEX) {
        throw new TipoArchivoNominaInvalidoError(
          'El archivo XLSX supera el rango maximo de columnas.',
        );
      }
      nextColIndex = colIndex + 1;

      const cellType =
        typeof cellRec['@_t'] === 'string' ? cellRec['@_t'] : '';

      let value = '';
      if (cellType === 'inlineStr') {
        value = extractTextFromRichNode(cellRec['is']);
      } else if ('v' in cellRec && cellRec['v'] !== undefined) {
        const rawV = extractTextFromRichNode(cellRec['v']);
        if (cellType === 's') {
          const idx = Number.parseInt(rawV, 10);
          value =
            Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length
              ? (sharedStrings[idx] ?? '')
              : '';
        } else {
          value = rawV;
        }
      }

      if (value.trim().length > 0) {
        hasContent = true;
        cells.set(colIndex, value);
      }
    }

    if (hasContent) {
      rows.push({
        fila: physicalRow,
        cells,
      });
    }
  }

  return rows;
}

/**
 * Parsea un libro XLSX mediante `fast-xml-parser` sobre un ZIP previamente
 * acotado a 10 MiB descomprimidos, preservando coordenadas exactas del libro.
 */
export function readXlsxNominaRows(buffer: Buffer): ParsedTabularRow[] {
  const entries = extractZipEntriesWithinBudget(buffer);
  const sheetPaths = resolveWorksheetPaths(entries);
  const sharedStringsBuf = entries.get('xl/sharedStrings.xml');
  const sharedStrings = sharedStringsBuf
    ? parseSharedStrings(sharedStringsBuf.toString('utf8'))
    : [];

  const nonEmptySheets: ParsedTabularRow[][] = [];

  for (const sheetPath of sheetPaths) {
    const sheetBuf = entries.get(sheetPath);
    if (!sheetBuf) {
      throw new TipoArchivoNominaInvalidoError(
        'El archivo XLSX declara una hoja faltante en el paquete.',
      );
    }
    const rows = parseWorksheetRows(sheetBuf.toString('utf8'), sharedStrings);
    if (rows.length > 0) {
      nonEmptySheets.push(rows);
    }
  }

  if (nonEmptySheets.length !== 1) {
    throw new NominaInvalidaError(
      [{ fila: 1, codigo: 'CABECERA_INVALIDA' }],
      'El archivo XLSX debe contener una unica hoja con datos y cabecera nombre,correo.',
    );
  }

  return nonEmptySheets[0]!;
}
