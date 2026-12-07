import { detectBinaryMagicType } from './file-magic.js';

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const VALID_JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const VALID_PDF = Buffer.from('%PDF-1.7\n1 0 obj\n', 'ascii');
const VALID_ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);

describe('file-magic (deteccion de magic bytes para carga de nomina)', () => {
  it('detecta magic bytes de PNG, JPEG, PDF y ZIP y devuelve null para texto plano', () => {
    expect(detectBinaryMagicType(VALID_PNG)).toBe('image/png');
    expect(detectBinaryMagicType(VALID_JPG)).toBe('image/jpeg');
    expect(detectBinaryMagicType(VALID_PDF)).toBe('application/pdf');
    expect(detectBinaryMagicType(VALID_ZIP)).toBe('application/zip');
    expect(detectBinaryMagicType(Buffer.from('nombre,correo\n'))).toBeNull();
  });
});
