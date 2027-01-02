import { reviewRadicalReadings } from './review-radical-readings.js';
import type { PageStep } from './ports/verification.port.js';
import { vi } from 'vitest';

const source: PageStep = {
  ejercicio: 'a',
  lectura: 'LEGIBLE',
  latex: '\\sqrt{1+x^2}',
  region: { x: 50, y: 120, ancho: 410, alto: 65 },
};
const second = { ...source, latex: '\\sqrt{1+x}' };

it('does not request extra readings for plain roots, powers outside a root or missing regions', async () => {
  const reread = vi.fn();
  const rows = [
    second,
    { ...second, latex: '\\sqrt{1+x}^2' },
    { ...source, region: undefined },
    { ...source, latex: '\\sqrt{x^{23}}' },
    { ...source, latex: '\\sqrt{x^2 3}' },
  ];
  expect(await reviewRadicalReadings(rows, reread)).toBe(rows);
  expect(reread).not.toHaveBeenCalled();
});

it.each([
  [source],
  [{ ...source, latex: '\\sqrt{1+x^{2}}' }],
  [second, second],
  [{ ...second, region: { ...source.region!, y: 400 } }],
  [{ ...second, latex: '\\sqrt{1-x}' }],
])(
  'does not replace genuine powers from unrelated or ambiguous readings %#',
  async (...rows) => {
    const reread = vi.fn().mockResolvedValue(rows);
    expect(await reviewRadicalReadings([source], reread)).toEqual([source]);
    expect(reread).toHaveBeenCalledTimes(1);
  },
);

it('preserves a confirmed original and marks unresolved conflicts as doubtful', async () => {
  for (const [third, expected] of [
    [[source], source],
    [[], { ...source, lectura: 'DUDOSA', latex: null }],
    [
      [{ ...source, latex: '\\sqrt{1+x^3}' }],
      { ...source, lectura: 'DUDOSA', latex: null },
    ],
  ] as const) {
    const reread = vi
      .fn()
      .mockResolvedValueOnce([second])
      .mockResolvedValueOnce(third);
    expect(await reviewRadicalReadings([source], reread)).toEqual([expected]);
    expect(reread).toHaveBeenCalledTimes(2);
  }
});

it('requires a matching repeated radicand and preserves unrelated powers', async () => {
  const original = {
    ...source,
    latex: '\\sqrt{1+0^2}+\\sqrt{1+x^{2}}=(1+x^2)+z^2',
  };
  const corrected = { ...source, latex: '\\sqrt{1+0}+\\sqrt{1+x}=(1+x)+z^2' };
  const reread = vi.fn().mockResolvedValue([corrected]);
  expect(await reviewRadicalReadings([original], reread)).toEqual([corrected]);
  expect(reread).toHaveBeenCalledTimes(2);
  reread.mockResolvedValue([
    { ...corrected, latex: corrected.latex.replace('z^2', 'z') },
  ]);
  expect(await reviewRadicalReadings([original], reread)).toEqual([original]);
});

it('accepts a repeated inciso prefix only for the same item and preserves the original label', async () => {
  const first = { ...source, ejercicio: '3a' };
  const confirmed = { ...second, ejercicio: '3a' };
  const tagged = { ...confirmed, latex: 'a) ' + confirmed.latex };
  const reread = vi
    .fn()
    .mockResolvedValueOnce([tagged])
    .mockResolvedValueOnce([confirmed]);
  expect(await reviewRadicalReadings([first], reread)).toEqual([confirmed]);
  for (const other of [
    { ...tagged, latex: 'b) ' + confirmed.latex },
    { ...tagged, ejercicio: '4a' },
  ]) {
    const unrelated = vi.fn().mockResolvedValue([other]);
    expect(await reviewRadicalReadings([first], unrelated)).toEqual([first]);
    expect(unrelated).toHaveBeenCalledTimes(1);
  }
});
