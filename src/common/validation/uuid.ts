export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value);
}

export function assertValidUuid(value: unknown, fieldLabel: string): string {
  if (typeof value !== 'string' || !UUID_REGEX.test(value)) {
    throw new Error(
      `Identificador invalido para ${fieldLabel}: se requiere un UUID valido.`,
    );
  }
  return value.toLowerCase();
}
