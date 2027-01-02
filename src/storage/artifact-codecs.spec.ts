import { describe, expect, it } from 'vitest';
import { InMemoryObjectStorage } from '../../test/doubles/in-memory-object-storage.js';
import { ArtifactCache, prepareUtf8Artifact } from './artifact-cache.js';
import {
  parseExerciseSolutionDocument,
  parseExerciseSolutionMarkdown,
  resolveVerifiedExerciseStatement,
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
      subjectCode: 'MAT-103',
      subjectName: 'Álgebra Lineal',
      competencyElement: 'EC1: Resuelve sistemas lineales.',
      statementLatex:
        '\\text{Resolver el sistema } A x = b.\n### Paso 3\n## Pasos\n~~~latex\nx = 0',
      steps,
    });
    expect(md).toContain('# Solución de referencia');
    expect(md).toContain('- Formato: `magnalia.exercise-solution.v2`');
    expect(md).toContain('- Asignatura: MAT-103 · Álgebra Lineal');
    expect(md).toContain('- Elemento de competencia: EC1: Resuelve sistemas lineales.');
    expect(md).toContain('## Enunciado');
    const parsedDoc = parseExerciseSolutionDocument(md);
    expect(parsedDoc.isVersion2Format).toBe(true);
    expect(parsedDoc.hasStatementSection).toBe(true);
    expect(parsedDoc.statementLatex).toContain('### Paso 3');
    expect(parseExerciseSolutionMarkdown(md)).toEqual(steps);

    // Authentic v2 statement identical to step 1 is preserved, whereas legacy step-1 copy is suppressed.
    const sameAsStepMd = serializeExerciseSolutionMarkdown({
      exerciseLabel: '1',
      exerciseKey: '1',
      statementLatex: 'x = 2',
      steps: [{ numero: 1, latex: 'x = 2' }],
    });
    expect(
      resolveVerifiedExerciseStatement({
        storedStatementLatex: 'x = 2',
        exerciseLabel: '1',
        parsedDocument: parseExerciseSolutionDocument(sameAsStepMd),
      }),
    ).toBe('x = 2');

    const legacyMdWithoutFormat = [
      '# Solución de referencia · 1',
      '',
      '- Clave: `1`',
      '',
      '## Pasos',
      '',
      '### Paso 1',
      '~~~latex',
      'x = 2',
      '~~~',
      '',
    ].join('\n');
    expect(
      resolveVerifiedExerciseStatement({
        storedStatementLatex: 'x = 2',
        exerciseLabel: '1',
        parsedDocument: parseExerciseSolutionDocument(legacyMdWithoutFormat),
      }),
    ).toBeUndefined();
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
      subjectName: 'Cálculo I',
      termPeriod: '1-2026',
      confirmedAt: '2026-12-25T20:00:00.000Z',
      competencyElements: [
        {
          id: '33333333-3333-4333-8333-333333333333',
          sectionDesignation: '1',
          order: 1,
          name: 'EC1: Evalúa límites algebraicos y continuidad.',
        },
      ],
      criteria: [
        {
          id: '22222222-2222-4222-8222-222222222222',
          groupCode: 'GENERAL',
          order: 1,
          name: 'Métodos admitidos',
          description:
            'El procedimiento emplea un método autorizado por el docente para la asignatura y congruente con el elemento de competencia evaluado.',
          active: true,
        },
      ],
    });
    expect(rubricYaml).toContain('format: "magnalia.subject-context.v2"');
    const parsedRubricV2 = parseSubjectRubricYaml(rubricYaml);
    expect(parsedRubricV2.subjectName).toBe('Cálculo I');
    expect(parsedRubricV2.termPeriod).toBe('1-2026');
    expect(parsedRubricV2.competencyElements).toEqual([
      {
        id: '33333333-3333-4333-8333-333333333333',
        sectionDesignation: '1',
        order: 1,
        name: 'EC1: Evalúa límites algebraicos y continuidad.',
      },
    ]);
    expect(parsedRubricV2.criteria).toHaveLength(1);

    const legacyV1Yaml = [
      'format: "magnalia.subject-rubric.v1"',
      'teacherSubjectId: "11111111-1111-4111-8111-111111111111"',
      'subjectCode: "MAT-101"',
      'confirmedAt: "2026-12-20T10:00:00.000Z"',
      'criteria:',
      '  - id: "22222222-2222-4222-8222-222222222222"',
      '    groupCode: "GENERAL"',
      '    order: 1',
      '    name: "Métodos admitidos"',
      '    description: "Regla histórica v1."',
      '    active: true',
      '',
    ].join('\n');
    const parsedLegacyV1 = parseSubjectRubricYaml(legacyV1Yaml);
    expect(parsedLegacyV1.competencyElements).toEqual([]);
    expect(parsedLegacyV1.criteria).toHaveLength(1);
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
