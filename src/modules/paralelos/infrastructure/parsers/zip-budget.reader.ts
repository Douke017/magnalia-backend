import { inflateRawSync } from 'node:zlib';
import {
  ArchivoNominaGrandeError,
  TipoArchivoNominaInvalidoError,
} from '../../application/types/base-academica.types.js';

export const XLSX_MAX_UNCOMPRESSED_BYTES = 10 * 1024 * 1024;
// Techo defensivo contra zip directory bombs (archivos ZIP con miles de entradas de 0 bytes).
const XLSX_MAX_ZIP_ENTRIES = 2_048;

const ZIP_EOCD_SIGNATURE = 0x06054b50;
const ZIP_CD_SIGNATURE = 0x02014b50;
const ZIP_LFH_SIGNATURE = 0x04034b50;

interface ZipEntryRecord {
  readonly fileName: string;
  readonly compressionMethod: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
}

/**
 * Extrae entradas ZIP verificando estrictamente la cuota maxima de bytes
 * descomprimidos (10 MiB) y rechazando archivos cifrados o corruptos.
 */
export function extractZipEntriesWithinBudget(
  buffer: Buffer,
  maxUncompressedBytes = XLSX_MAX_UNCOMPRESSED_BYTES,
): Map<string, Buffer> {
  const minEocdPos = Math.max(0, buffer.length - 65_557);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minEocdPos; i -= 1) {
    if (buffer.readUInt32LE(i) === ZIP_EOCD_SIGNATURE) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new TipoArchivoNominaInvalidoError();
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const centralDirSize = buffer.readUInt32LE(eocdOffset + 12);
  const centralDirOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (
    totalEntries > XLSX_MAX_ZIP_ENTRIES ||
    centralDirOffset + centralDirSize > buffer.length
  ) {
    throw new TipoArchivoNominaInvalidoError();
  }

  const records: ZipEntryRecord[] = [];
  let cursor = centralDirOffset;
  let declaredTotalUncompressed = 0;

  for (let i = 0; i < totalEntries; i += 1) {
    if (
      cursor + 46 > buffer.length ||
      buffer.readUInt32LE(cursor) !== ZIP_CD_SIGNATURE
    ) {
      throw new TipoArchivoNominaInvalidoError();
    }
    const flags = buffer.readUInt16LE(cursor + 8);
    if ((flags & 0x0001) !== 0) {
      throw new TipoArchivoNominaInvalidoError();
    }
    const compressionMethod = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const fileNameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);

    const nameStart = cursor + 46;
    const nameEnd = nameStart + fileNameLen;
    if (nameEnd > buffer.length) {
      throw new TipoArchivoNominaInvalidoError();
    }
    const fileName = buffer.subarray(nameStart, nameEnd).toString('utf8');

    declaredTotalUncompressed += uncompressedSize;
    if (declaredTotalUncompressed > maxUncompressedBytes) {
      throw new ArchivoNominaGrandeError(
        'El contenido descomprimido del archivo XLSX supera el limite permitido de 10 MiB.',
      );
    }

    records.push({
      fileName,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });

    cursor = nameEnd + extraLen + commentLen;
  }

  const entries = new Map<string, Buffer>();
  let actualTotalUncompressed = 0;

  for (const rec of records) {
    if (rec.fileName.endsWith('/')) {
      continue;
    }
    const lh = rec.localHeaderOffset;
    if (
      lh + 30 > buffer.length ||
      buffer.readUInt32LE(lh) !== ZIP_LFH_SIGNATURE
    ) {
      throw new TipoArchivoNominaInvalidoError();
    }
    const lhNameLen = buffer.readUInt16LE(lh + 26);
    const lhExtraLen = buffer.readUInt16LE(lh + 28);
    const dataStart = lh + 30 + lhNameLen + lhExtraLen;
    const dataEnd = dataStart + rec.compressedSize;
    if (dataEnd > buffer.length) {
      throw new TipoArchivoNominaInvalidoError();
    }

    const compressedSlice = buffer.subarray(dataStart, dataEnd);
    const remainingBudget = maxUncompressedBytes - actualTotalUncompressed;
    if (remainingBudget < 0) {
      throw new ArchivoNominaGrandeError(
        'El contenido descomprimido del archivo XLSX supera el limite permitido de 10 MiB.',
      );
    }

    let content: Buffer;
    if (rec.compressionMethod === 0) {
      if (compressedSlice.length > remainingBudget) {
        throw new ArchivoNominaGrandeError(
          'El contenido descomprimido del archivo XLSX supera el limite permitido de 10 MiB.',
        );
      }
      content = compressedSlice;
    } else if (rec.compressionMethod === 8) {
      try {
        content = inflateRawSync(compressedSlice, {
          maxOutputLength: remainingBudget,
        });
      } catch (err) {
        const code =
          typeof err === 'object' && err !== null && 'code' in err
            ? String((err as { code: unknown }).code)
            : '';
        if (code === 'ERR_BUFFER_TOO_LARGE') {
          throw new ArchivoNominaGrandeError(
            'El contenido descomprimido del archivo XLSX supera el limite permitido de 10 MiB.',
          );
        }
        throw new TipoArchivoNominaInvalidoError();
      }
    } else {
      throw new TipoArchivoNominaInvalidoError();
    }

    actualTotalUncompressed += content.length;
    if (actualTotalUncompressed > maxUncompressedBytes) {
      throw new ArchivoNominaGrandeError(
        'El contenido descomprimido del archivo XLSX supera el limite permitido de 10 MiB.',
      );
    }

    entries.set(rec.fileName.replace(/^\/+/, ''), content);
  }

  return entries;
}
