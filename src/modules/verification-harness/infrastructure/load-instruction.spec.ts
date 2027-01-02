import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  OBSERVATION_CATEGORIES,
  STEP_READINGS,
} from '../../../common/constants/app.constants.js';
import {
  CONTINUITY_REVIEW,
  SHARED_CONTEXT,
  RESULT_ASSESSMENT_STATUSES,
  STEP_CLOSING_MARKS,
} from '../domain/booklet-evaluation.types.js';
import { loadInstruction } from './load-instruction.js';

describe('loadInstruction modular prompt composition and packaging invariants', () => {
  it('preserves Markdown paragraph breaks in both transcription and comparison instructions', () => {
    const transcriptionPrompt = loadInstruction('transcripcion');
    const comparisonPrompt = loadInstruction('comparacion');

    expect(transcriptionPrompt).toContain('\n\n');
    expect(transcriptionPrompt).toContain('Delimita mentalmente cada bloque');
    expect(transcriptionPrompt).toContain('box2d');

    expect(comparisonPrompt).toContain('\n\n');
    expect(comparisonPrompt).toContain('Nunca calcules puntos');
    expect(comparisonPrompt.match(/^## .+$/gmu)).toEqual([
      '## Prioridad de la evidencia',
      '## Reglas de valoración por ejercicio',
      '## 1. Continuidad entre hojas y subincisos',
      '## 2. Fidelidad de la lectura',
      '## 3. Retroalimentación y observaciones ancladas',
    ]);
  });

  it('uses only uppercase status, reading, closing-mark, and observation tokens recognized by the schema', () => {
    const allowedTokens = new Set<string>([
      ...RESULT_ASSESSMENT_STATUSES,
      ...OBSERVATION_CATEGORIES,
      ...STEP_READINGS,
      ...STEP_CLOSING_MARKS,
      CONTINUITY_REVIEW,
      SHARED_CONTEXT,
      'JSON',
    ]);

    for (const role of ['transcripcion', 'comparacion'] as const) {
      const content = loadInstruction(role);
      const uppercaseTokens = content.match(/\b[A-Z_]{4,}\b/gu) ?? [];
      for (const token of uppercaseTokens) {
        expect(
          allowedTokens.has(token),
          `Unexpected uppercase token "${token}" in ${role} prompt`,
        ).toBe(true);
      }
    }
  });

  it('declares context and skills Markdown assets in nest-cli.json and keeps them unblocked in .dockerignore', () => {
    const backendRoot = process.cwd();
    const nestCli = JSON.parse(
      readFileSync(resolve(backendRoot, 'nest-cli.json'), 'utf8'),
    ) as { compilerOptions?: { assets?: string[] } };
    const assets = nestCli.compilerOptions?.assets ?? [];

    expect(assets).toContain(
      'modules/verification-harness/context/transcripcion.md',
    );
    expect(assets).toContain(
      'modules/verification-harness/context/comparacion.md',
    );
    expect(assets).toContain('modules/verification-harness/skills/*.md');

    const dockerIgnore = readFileSync(
      resolve(backendRoot, '.dockerignore'),
      'utf8',
    )
      .split(/\r?\n/u)
      .map((line) => line.trim());
    expect(dockerIgnore).not.toContain(
      'src/modules/verification-harness/skills',
    );
    expect(
      existsSync(
        resolve(backendRoot, 'src/modules/verification-harness/evaluation'),
      ),
    ).toBe(false);
  });
});

it('packages the crop instructions separately from the initial reading and assessment', () => {
  const initial = loadInstruction('transcripcion');
  const crop = loadInstruction('relectura-radicales');
  expect(crop.startsWith(initial + '\n\n')).toBe(true);
  expect(crop).toContain('recorte de renglones');
  expect(initial).not.toContain('recorte de renglones');
  expect(crop).not.toContain('Reglas de valoración');
  const config = readFileSync(resolve('nest-cli.json'), 'utf8');
  expect(config).toContain('modules/verification-harness/context/relectura-radicales.md');
});
