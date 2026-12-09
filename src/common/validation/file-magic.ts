import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';

export type DetectedMagicType =
  | 'application/pdf'
  | 'image/jpeg'
  | 'image/png'
  | 'application/zip'
  | null;

export type EnunciadoMimeType = 'application/pdf' | 'image/jpeg' | 'image/png';
export type PaginaMimeType = 'image/jpeg' | 'image/png';

export const ENUNCIADO_MAX_FILE_BYTES = 16 * 1024 * 1024;
export const CUADERNILLO_MAX_PAGINAS = 10;
export const CUADERNILLO_MAX_FOTO_BYTES = 8 * 1024 * 1024;
export const CUADERNILLO_MAX_LOTE_BYTES = 48 * 1024 * 1024;

const ALLOWED_ENUNCIADO_MIMES = new Set<string>([
  'application/pdf',
  'image/jpeg',
  'image/png',
]);

const ALLOWED_PAGINA_MIMES = new Set<string>(['image/jpeg', 'image/png']);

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

export type InspectedEnunciadoFileResult =
  | {
      readonly ok: true;
      readonly mimeType: EnunciadoMimeType;
      readonly sizeBytes: number;
      readonly sha256: string;
    }
  | {
      readonly ok: false;
      readonly reason: 'TOO_LARGE' | 'INVALID_TYPE';
    };

export type InspectedPaginaFileResult =
  | {
      readonly ok: true;
      readonly mimeType: PaginaMimeType;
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

function isEnunciadoMimeType(
  value: DetectedMagicType,
): value is EnunciadoMimeType {
  return value !== null && ALLOWED_ENUNCIADO_MIMES.has(value);
}

function isPaginaMimeType(value: DetectedMagicType): value is PaginaMimeType {
  return value !== null && ALLOWED_PAGINA_MIMES.has(value);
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

export async function inspectEnunciadoFile(
  filePath: string,
  declaredMimeType: string | undefined,
  maxBytes: number = ENUNCIADO_MAX_FILE_BYTES,
): Promise<InspectedEnunciadoFileResult> {
  const fileStat = await stat(filePath);
  if (fileStat.size > maxBytes) {
    return { ok: false, reason: 'TOO_LARGE' };
  }
  if (fileStat.size <= 0) {
    return { ok: false, reason: 'INVALID_TYPE' };
  }

  const normalizedMime = normalizeDeclaredMime(declaredMimeType);
  if (!ALLOWED_ENUNCIADO_MIMES.has(normalizedMime)) {
    return { ok: false, reason: 'INVALID_TYPE' };
  }

  const detected = detectBinaryMagicType(await readHeaderBytes(filePath));
  if (!isEnunciadoMimeType(detected) || detected !== normalizedMime) {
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

export async function inspectPaginaFile(
  filePath: string,
  declaredMimeType: string | undefined,
  maxBytes: number = CUADERNILLO_MAX_FOTO_BYTES,
): Promise<InspectedPaginaFileResult> {
  const fileStat = await stat(filePath);
  if (fileStat.size > maxBytes) {
    return { ok: false, reason: 'TOO_LARGE' };
  }
  if (fileStat.size <= 0) {
    return { ok: false, reason: 'INVALID_TYPE' };
  }

  const normalizedMime = normalizeDeclaredMime(declaredMimeType);
  if (!ALLOWED_PAGINA_MIMES.has(normalizedMime)) {
    return { ok: false, reason: 'INVALID_TYPE' };
  }

  const detected = detectBinaryMagicType(await readHeaderBytes(filePath));
  if (!isPaginaMimeType(detected) || detected !== normalizedMime) {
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
