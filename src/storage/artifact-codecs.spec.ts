import { describe, expect, it } from 'vitest';
import { InMemoryObjectStorage } from '../../test/doubles/in-memory-object-storage.js';
import { ArtifactCache, prepareUtf8Artifact } from './artifact-cache.js';
import {
  parseExerciseSolutionMarkdown,
  serializeExerciseSolutionMarkdown,
} from './markdown-solution.js';
import {
  parsePageTranscriptionYaml,
  parseSubjectRubricYaml,
  serializePageTranscriptionYaml,
  serializeSubjectRubricYaml,
} from './yaml-document.js';

describe('Cloudflare R2 zero-JSON YAML/Markdown codecs and SHA-256 LRU cache', () => {
  it('round-trips multiline LaTeX exercise solutions in Markdown losslessly', () => {
    const steps = [
      {
        numero: 1,
        latex: '\\begin{pmatrix} 1 & 0 \\\\\n 0 & 1 \\end{pmatrix} = I_2',
      },
      {
        numero: 2,
        latex: '\\lim_{x \\to 2} \\frac{x^2 - 4}{x - 2} = "4" ~~~ test',
      },
    ];
    const md = serializeExerciseSolutionMarkdown({
      exerciseLabel: 'Ejercicio 1 (a)',
      exerciseKey: '1.a',
      steps,
    });
    expect(md).toContain('# Solución de referencia');
    expect(parseExerciseSolutionMarkdown(md)).toEqual(steps);
  });

  it('round-trips page transcriptions and subject rubrics in strict YAML without JSON', () => {
    const txYaml = serializePageTranscriptionYaml({
      model: 'gemini-4-hydrogen',
      pageNumber: 2,
      steps: [
        {
          ejercicio: 'Ejercicio 5\\text{)}',
          lectura: 'LEGIBLE',
          latex: 'f(x) = \\frac{"a"}{b}\n= 2.91',
          marcaCierre: 'RESPUESTA',
          region: { x: 10, y: 20, width: 320, height: 48 },
        },
        {
          ejercicio: 'Sin identificar',
          lectura: 'DUDOSA',
          latex: null,
          region: null,
        },
      ],
    });
    expect(parsePageTranscriptionYaml(txYaml)).toEqual({
      model: 'gemini-4-hydrogen',
      pageNumber: 2,
      steps: [
        {
          ejercicio: 'Ejercicio 5\\text{)}',
          lectura: 'LEGIBLE',
          latex: 'f(x) = \\frac{"a"}{b}\n= 2.91',
          marcaCierre: 'RESPUESTA',
          region: { x: 10, y: 20, width: 320, height: 48 },
        },
        {
          ejercicio: 'Sin identificar',
          lectura: 'DUDOSA',
          latex: null,
          region: null,
        },
      ],
    });

    const rubricYaml = serializeSubjectRubricYaml({
      teacherSubjectId: '11111111-1111-4111-8111-111111111111',
      subjectCode: 'MAT-101',
      confirmedAt: '2026-12-25T20:00:00.000Z',
      criteria: [
        {
          id: '22222222-2222-4222-8222-222222222222',
          groupCode: 'GENERAL',
          order: 1,
          name: 'Equivalencia algebraica',
          description: 'Cada paso conserva equivalencia; método excluido vale 0.00.',
          active: true,
        },
      ],
    });
    expect(parseSubjectRubricYaml(rubricYaml).criteria).toHaveLength(1);
  });

  it('serves cached R2 artifacts by SHA-256 with zero repeat storage reads and rejects tampered bytes', async () => {
    const storage = new InMemoryObjectStorage();
    const cache = new ArtifactCache(storage, 2, 1024);

    const prepared = prepareUtf8Artifact('format: "magnalia.subject-rubric.v1"\n');
    await storage.putObjectBytes({
      key: 'rubricas/dm-1.yaml',
      bytes: prepared.bytes,
      contentType: 'application/yaml',
    });

    const firstRead = await cache.getTextBySha256(
      'rubricas/dm-1.yaml',
      prepared.sha256,
    );
    const secondRead = await cache.getTextBySha256(
      'rubricas/dm-1.yaml',
      prepared.sha256,
    );
    expect(firstRead).toBe(secondRead);
    expect(storage.readsFor('rubricas/dm-1.yaml')).toBe(1);

    await expect(
      cache.getTextBySha256('rubricas/dm-1.yaml', '0'.repeat(64)),
    ).rejects.toThrow(/SHA-256/);
  });
});
