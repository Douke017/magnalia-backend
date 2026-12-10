import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';

export type DetectedMagicType =
  | 'application/pdf'
  | 'image/jpeg'
  | 'image/png'
  | 'application/zip'
  | null;

export type StatementMimeType = 'application/pdf' | 'image/jpeg' | 'image/png';
export type PageMimeType = 'image/jpeg' | 'image/png';

export const STATEMENT_MAX_FILE_BYTES = 16 * 1024 * 1024;
export const BOOKLET_MAX_PAGES = 10;
export const BOOKLET_MAX_PHOTO_BYTES = 8 * 1024 * 1024;
export const BOOKLET_MAX_BATCH_BYTES = 48 * 1024 * 1024;

const ALLOWED_STATEMENT_MIMES = new Set<string>([
  'application/pdf',
  'image/jpeg',
  'image/png',
]);

const ALLOWED_PAGE_MIMES = new Set<string>(['image/jpeg', 'image/png']);

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PDF_MAGIC = Buffer.from('%PDF-', 'ascii');

export function detectBinaryMagicType(headerBytes: Buffer): DetectedMagicType {
  if (
    headerBytes.length >= PNG_MAGIC.length &&
    headerBytes.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC)
  ) {
    return 'image/png';
  }

  if (
    headerBytes.length >= 3 &&
    headerBytes[0] === 0xff &&
    headerBytes[1] === 0xd8 &&
    headerBytes[2] === 0xff
  ) {
    return 'image/jpeg';
  }

  if (
    headerBytes.length >= PDF_MAGIC.length &&
    headerBytes.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC)
  ) {
    return 'application/pdf';
  }

  if (
    headerBytes.length >= 4 &&
    headerBytes[0] === 0x50 &&
    headerBytes[1] === 0x4b &&
    ((headerBytes[2] === 0x03 && headerBytes[3] === 0x04) ||
      (headerBytes[2] === 0x05 && headerBytes[3] === 0x06))
  ) {
    return 'application/zip';
  }

  return null;
}

export type InspectedStatementFileResult =
  | {
      readonly ok: true;
      readonly mimeType: StatementMimeType;
      readonly sizeBytes: number;
      readonly sha256: string;
    }
  | {
      readonly ok: false;
      readonly reason: 'TOO_LARGE' | 'INVALID_TYPE';
    };

export type InspectedPageFileResult =
  | {
      readonly ok: true;
      readonly mimeType: PageMimeType;
      readonly sizeBytes: number;
      readonly sha256: string;
    }
  | {
      readonly ok: false;
      readonly reason: 'TOO_LARGE' | 'INVALID_TYPE';
    };

function normalizeDeclaredMime(rawMime: string | undefined): string {
  if (!rawMime) {
    return '';
  }
  return rawMime.split(';')[0]!.trim().toLowerCase();
}

async function computeFileSha256(filePath: string): Promise<string> {
  return new Promise<string>((resolvePromise, rejectPromise) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => {
      hash.update(chunk);
    });
    stream.on('error', rejectPromise);
    stream.on('end', () => {
      resolvePromise(hash.digest('hex'));
    });
  });
}

function isStatementMimeType(
  value: DetectedMagicType,
): value is StatementMimeType {
  return value !== null && ALLOWED_STATEMENT_MIMES.has(value);
}

function isPageMimeType(value: DetectedMagicType): value is PageMimeType {
  return value !== null && ALLOWED_PAGE_MIMES.has(value);
}

async function readHeaderBytes(filePath: string): Promise<Buffer> {
  const headerBuffer = Buffer.alloc(16);
  const handle = await open(filePath, 'r');
  let bytesRead = 0;
  try {
    const readResult = await handle.read(
      headerBuffer,
      0,
      headerBuffer.length,
      0,
    );
    bytesRead = readResult.bytesRead;
  } finally {
    await handle.close();
  }
  return headerBuffer.subarray(0, bytesRead);
}

export async function inspectStatementFile(
  filePath: string,
  declaredMimeType: string | undefined,
  maxBytes: number = STATEMENT_MAX_FILE_BYTES,
): Promise<InspectedStatementFileResult> {
  const fileStat = await stat(filePath);
  if (fileStat.size > maxBytes) {
    return { ok: false, reason: 'TOO_LARGE' };
  }
  if (fileStat.size <= 0) {
    return { ok: false, reason: 'INVALID_TYPE' };
  }

  const normalizedMime = normalizeDeclaredMime(declaredMimeType);
  if (!ALLOWED_STATEMENT_MIMES.has(normalizedMime)) {
    return { ok: false, reason: 'INVALID_TYPE' };
  }

  const detected = detectBinaryMagicType(await readHeaderBytes(filePath));
  if (!isStatementMimeType(detected) || detected !== normalizedMime) {
    return { ok: false, reason: 'INVALID_TYPE' };
  }

  const sha256 = await computeFileSha256(filePath);
  return {
    ok: true,
    mimeType: detected,
    sizeBytes: fileStat.size,
    sha256,
  };
}

export async function inspectPageFile(
  filePath: string,
  declaredMimeType: string | undefined,
  maxBytes: number = BOOKLET_MAX_PHOTO_BYTES,
): Promise<InspectedPageFileResult> {
  const fileStat = await stat(filePath);
  if (fileStat.size > maxBytes) {
    return { ok: false, reason: 'TOO_LARGE' };
  }
  if (fileStat.size <= 0) {
    return { ok: false, reason: 'INVALID_TYPE' };
  }

  const normalizedMime = normalizeDeclaredMime(declaredMimeType);
  if (!ALLOWED_PAGE_MIMES.has(normalizedMime)) {
    return { ok: false, reason: 'INVALID_TYPE' };
  }

  const detected = detectBinaryMagicType(await readHeaderBytes(filePath));
  if (!isPageMimeType(detected) || detected !== normalizedMime) {
    return { ok: false, reason: 'INVALID_TYPE' };
  }

  const sha256 = await computeFileSha256(filePath);
  return {
    ok: true,
    mimeType: detected,
    sizeBytes: fileStat.size,
    sha256,
  };
}
