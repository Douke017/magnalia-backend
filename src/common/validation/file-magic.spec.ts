import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  detectBinaryMagicType,
  inspectStatementFile,
  inspectPageFile,
} from './file-magic.js';

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const VALID_JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const VALID_PDF = Buffer.from('%PDF-1.7\n1 0 obj\n', 'ascii');
const VALID_ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);

describe('Magic bytes for rosters and statements', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'magnalia-file-magic-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('detects PNG, JPEG, PDF, and ZIP magic bytes and returns null for plain text', () => {
    expect(detectBinaryMagicType(VALID_PNG)).toBe('image/png');
    expect(detectBinaryMagicType(VALID_JPG)).toBe('image/jpeg');
    expect(detectBinaryMagicType(VALID_PDF)).toBe('application/pdf');
    expect(detectBinaryMagicType(VALID_ZIP)).toBe('application/zip');
    expect(detectBinaryMagicType(Buffer.from('nombre,correo\n'))).toBeNull();
  });

  it('checks MIME type against magic bytes, size limits, and SHA-256 for exam statements', async () => {
    const pdfPath = join(tempDir, 'enunciado.pdf');
    writeFileSync(pdfPath, VALID_PDF);

    const okPdf = await inspectStatementFile(pdfPath, 'application/pdf');
    expect(okPdf).toMatchObject({
      ok: true,
      mimeType: 'application/pdf',
      sizeBytes: VALID_PDF.length,
    });
    if (okPdf.ok) {
      expect(okPdf.sha256).toMatch(/^[0-9a-f]{64}$/);
    }

    const mismatch = await inspectStatementFile(pdfPath, 'image/png');
    expect(mismatch).toEqual({ ok: false, reason: 'INVALID_TYPE' });

    const tooLarge = await inspectStatementFile(pdfPath, 'application/pdf', 4);
    expect(tooLarge).toEqual({ ok: false, reason: 'TOO_LARGE' });

    const fakePdfPath = join(tempDir, 'falso.pdf');
    writeFileSync(fakePdfPath, Buffer.from('esto no es un pdf'));
    expect(await inspectStatementFile(fakePdfPath, 'application/pdf')).toEqual({
      ok: false,
      reason: 'INVALID_TYPE',
    });
  });

  it('accepts consistent JPEG and PNG booklet pages and rejects PDFs, empty files, and mismatches', async () => {
    const pngPath = join(tempDir, 'pagina-1.png');
    const jpgPath = join(tempDir, 'pagina-2.jpg');
    const pdfPath = join(tempDir, 'doc.pdf');
    const emptyPath = join(tempDir, 'vacio.png');
    writeFileSync(pngPath, VALID_PNG);
    writeFileSync(jpgPath, VALID_JPG);
    writeFileSync(pdfPath, VALID_PDF);
    writeFileSync(emptyPath, Buffer.alloc(0));

    expect(await inspectPageFile(pngPath, 'image/png')).toMatchObject({
      ok: true,
      mimeType: 'image/png',
      sizeBytes: VALID_PNG.length,
    });
    expect(await inspectPageFile(jpgPath, 'image/jpeg')).toMatchObject({
      ok: true,
      mimeType: 'image/jpeg',
      sizeBytes: VALID_JPG.length,
    });
    expect(await inspectPageFile(pdfPath, 'application/pdf')).toEqual({
      ok: false,
      reason: 'INVALID_TYPE',
    });
    expect(await inspectPageFile(pngPath, 'image/jpeg')).toEqual({
      ok: false,
      reason: 'INVALID_TYPE',
    });
    expect(await inspectPageFile(emptyPath, 'image/png')).toEqual({
      ok: false,
      reason: 'INVALID_TYPE',
    });
    expect(await inspectPageFile(pngPath, 'image/png', 4)).toEqual({
      ok: false,
      reason: 'TOO_LARGE',
    });
  });
});
