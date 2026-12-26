const scoreScale = 324;

export function isScoreValue(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1000 &&
    /^\d+(?:\.\d{1,2})?$/u.test(value.toString())
  );
}

export function isScoreMaximum(value: unknown): value is number {
  return isScoreValue(value) && value > 0;
}

export function scoreUnits(value: number): bigint {
  const [coefficient, exponent = '0'] = value.toString().split('e');
  const [integer, decimals = ''] = coefficient!.split('.');
  return BigInt(integer + decimals) * 10n ** BigInt(scoreScale + Number(exponent) - decimals.length);
}

export function scoreFromUnits(value: bigint): number {
  return Number(String(value) + 'e-' + String(scoreScale));
}
