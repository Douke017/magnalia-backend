export type DetectedMagicType =
  | 'application/pdf'
  | 'image/jpeg'
  | 'image/png'
  | 'application/zip'
  | null;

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
