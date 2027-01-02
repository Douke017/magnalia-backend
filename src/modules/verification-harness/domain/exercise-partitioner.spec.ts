import { describe, expect, it } from 'vitest';
import type {
  PartitionReferenceEntry,
  TranscribedStep,
} from './booklet-evaluation.types.js';
import {
  partitionBookletByExerciseFamily,
  planBookletFamilyPartitions,
} from './exercise-partitioner.js';

const FAMILY_REFERENCE: readonly PartitionReferenceEntry[] = [
  {
    ejercicioId: 'id-1',
    ejercicio: '1',
    claveEjercicio: '1',
    clavePadre: null,
    enunciado: 'Hallar el dominio de f(g(x)).',
    elementoCompetencia: 'EC1: Analiza funciones reales de una variable.',
    pasos: [{ numero: 1, latex: 'Dom = \\mathbb{R} \\setminus \\{-1, -2\\}' }],
    criterioResultado: {
      resultadoEsperado: '\\mathbb{R} \\setminus \\{-1, -2\\}',
      puntajeMaximo: 4,
    },
  },
  {
    ejercicioId: 'id-3',
    ejercicio: '3',
    claveEjercicio: '3',
    clavePadre: null,
    enunciado: 'Dado el sistema lineal A x = b con parámetro k:',
    elementoCompetencia: 'EC2: Resuelve sistemas mediante reducción matricial.',
    pasos: [{ numero: 1, latex: 'A = \\begin{pmatrix}1 & k\\\\0 & 2\\end{pmatrix}' }],
    criterioResultado: null,
  },
  {
    ejercicioId: 'id-3a',
    ejercicio: '3a',
    claveEjercicio: '3a',
    clavePadre: '3',
    enunciado: 'Determinar la solución para k = -2.',
    elementoCompetencia: 'EC2: Resuelve sistemas mediante reducción matricial.',
    pasos: [{ numero: 1, latex: 'x = 4, y = 1/2' }],
    criterioResultado: { resultadoEsperado: 'x = 4, y = 1/2', puntajeMaximo: 3 },
  },
  {
    ejercicioId: 'id-3b',
    ejercicio: '3b',
    claveEjercicio: '3b',
    clavePadre: '3',
    enunciado: 'Verificar consistencia en las ecuaciones originales.',
    elementoCompetencia: 'EC2: Resuelve sistemas mediante reducción matricial.',
    pasos: [{ numero: 1, latex: '4 - 2(1/2) = 3' }],
    criterioResultado: { resultadoEsperado: 'Consistente', puntajeMaximo: 3 },
  },
  {
    ejercicioId: 'id-4',
    ejercicio: '4',
    claveEjercicio: '4',
    clavePadre: null,
    enunciado: 'Analizar la continuidad de h(x) en x = 20.',
    elementoCompetencia: 'EC3: Demuestra continuidad mediante límites laterales.',
    pasos: [{ numero: 1, latex: 'h(20) = \\lim_{x \\to 20} h(x)' }],
    criterioResultado: { resultadoEsperado: 'Continua en x = 20', puntajeMaximo: 5 },
  },
];

describe('partitionBookletByExerciseFamily', () => {
  it('isolates independent exercises, groups sub-items with their parent prompt, and quarantines page-break collisions', () => {
    const transcription: TranscribedStep[] = [
      { ejercicio: '1', pagina: 1, paso: 1, lectura: 'LEGIBLE', latex: 'Dom = \\mathbb{R} - \\{-1,-2\\}', marcaCierre: 'RESPUESTA' },
      { ejercicio: 'Ejercicio 3', pagina: 1, paso: 1, lectura: 'LEGIBLE', latex: 'k = -2' },
      { ejercicio: '3a', pagina: 1, paso: 1, lectura: 'LEGIBLE', latex: 'x = 4, y = 1/2' },
      { ejercicio: 'Sin identificar', pagina: 2, paso: 1, lectura: 'LEGIBLE', latex: '4 - 1 = 3' },
      { ejercicio: 'b', pagina: 2, paso: 1, lectura: 'LEGIBLE', latex: 'Consistente', marcaCierre: 'RESPUESTA' },
      { ejercicio: '4', pagina: 2, paso: 1, lectura: 'LEGIBLE', latex: '1.\\ h(20) = 7/2' },
      { ejercicio: '1', pagina: 3, paso: 2, lectura: 'LEGIBLE', latex: '2.\\ \\lim_{x \\to 20} h(x)', continuityReviewFor: '4' },
    ];
    const rubric = [
      { nombre: 'General', descripcion: 'Justificar cada paso.' },
      { nombre: 'Matrices', descripcion: 'Usar Gauss-Jordan.', ejercicios: ['3a', '3b'] },
      { nombre: 'Continuidad', descripcion: 'Verificar las 3 condiciones.', ejercicios: ['4'] },
    ];

    const partitions = partitionBookletByExerciseFamily({
      referenceEntries: FAMILY_REFERENCE,
      transcription,
      rubric,
    });

    expect(partitions.map((p) => p.familyKey)).toEqual(['1', '3', '4']);

    expect(partitions[0]).toMatchObject({
      familyKey: '1',
      competencyElements: ['EC1: Analiza funciones reales de una variable.'],
      hasLegibleSteps: true,
    });
    expect(partitions[0]?.parentPrompt).toBeUndefined();
    expect(partitions[0]?.rubric.map((r) => r.nombre)).toEqual(['General']);
    expect(partitions[0]?.transcription).toHaveLength(1);
    expect(
      partitions[0]?.transcription.some((step) => step.continuityReviewFor),
    ).toBe(false);

    expect(partitions[1]).toMatchObject({
      familyKey: '3',
      parentPrompt: 'Dado el sistema lineal A x = b con parámetro k:',
      competencyElements: ['EC2: Resuelve sistemas mediante reducción matricial.'],
      hasLegibleSteps: true,
    });
    expect(partitions[1]?.scoreableEntries.map((e) => e.claveEjercicio)).toEqual([
      '3a',
      '3b',
    ]);
    expect(partitions[1]?.rubric.map((r) => r.nombre)).toEqual([
      'General',
      'Matrices',
    ]);
    expect(partitions[1]?.transcription.map((s) => s.ejercicio)).toEqual([
      'Ejercicio 3',
      '3a',
      'Sin identificar',
      'b',
    ]);

    expect(partitions[2]).toMatchObject({
      familyKey: '4',
      competencyElements: ['EC3: Demuestra continuidad mediante límites laterales.'],
    });
    expect(partitions[2]?.rubric.map((r) => r.nombre)).toEqual([
      'General',
      'Continuidad',
    ]);
    expect(partitions[2]?.transcription.map((s) => [s.pagina, s.ejercicio, s.continuityReviewFor])).toEqual([
      [2, '4', undefined],
      [3, '1', '4'],
    ]);
  });

  it('marks families with only DUDOSA or missing steps as non-legible while scoping selective revalidation to a single sub-item', () => {
    const transcription: TranscribedStep[] = [
      { pasoId: 'p1', ejercicioId: 'id-1', ejercicio: '1', pagina: 1, paso: 1, lectura: 'DUDOSA', latex: null },
      { pasoId: 'p2', ejercicioId: 'id-3a', ejercicio: '3a', pagina: 1, paso: 1, lectura: 'LEGIBLE', latex: 'x = 4, y = 1/2' },
      { pasoId: 'p3', ejercicioId: 'id-3b', ejercicio: '3b', pagina: 1, paso: 1, lectura: 'LEGIBLE', latex: 'Consistente' },
    ];

    const fullPartitions = partitionBookletByExerciseFamily({
      referenceEntries: FAMILY_REFERENCE,
      transcription,
    });
    expect(fullPartitions.map((p) => [p.familyKey, p.hasLegibleSteps])).toEqual([
      ['1', false],
      ['3', true],
      ['4', false],
    ]);

    const selectivePartitions = partitionBookletByExerciseFamily({
      referenceEntries: FAMILY_REFERENCE,
      transcription,
      targetExerciseId: 'id-3a',
    });
    expect(selectivePartitions).toHaveLength(1);
    expect(selectivePartitions[0]).toMatchObject({
      familyKey: '3',
      parentPrompt: 'Dado el sistema lineal A x = b con parámetro k:',
      hasLegibleSteps: true,
    });
    expect(selectivePartitions[0]?.scoreableEntries.map((e) => e.ejercicioId)).toEqual([
      'id-3a',
    ]);
    expect(selectivePartitions[0]?.transcription).toEqual([
      { ejercicio: '3a', pagina: 1, paso: 1, lectura: 'LEGIBLE', latex: 'x = 4, y = 1/2' },
    ]);
  });

  it('never broadcasts leading unidentified steps across families nor absorbs them backward into a later exercise', () => {
    const twoExercises: readonly PartitionReferenceEntry[] = [
      FAMILY_REFERENCE[0]!,
      FAMILY_REFERENCE[4]!,
    ];

    const loneUnidentified = planBookletFamilyPartitions({
      referenceEntries: twoExercises,
      transcription: [
        {
          ejercicio: 'Sin identificar',
          pagina: 1,
          paso: 1,
          lectura: 'LEGIBLE',
          latex: 'x = 5',
        },
      ],
    });
    expect(loneUnidentified.unassignedSteps).toHaveLength(1);
    expect(
      loneUnidentified.partitions.map((p) => [
        p.familyKey,
        p.transcription.length,
        p.hasLegibleSteps,
      ]),
    ).toEqual([
      ['1', 0, false],
      ['4', 0, false],
    ]);

    const leadingBeforeSecond = planBookletFamilyPartitions({
      referenceEntries: twoExercises,
      transcription: [
        {
          ejercicio: 'Sin identificar',
          pagina: 1,
          paso: 1,
          lectura: 'LEGIBLE',
          latex: 'borrador = 0',
        },
        {
          ejercicio: '4',
          pagina: 1,
          paso: 1,
          lectura: 'LEGIBLE',
          latex: 'h(20) = 7/2',
        },
        {
          ejercicio: 'Sin identificar',
          pagina: 1,
          paso: 2,
          lectura: 'LEGIBLE',
          latex: 'Continua en x = 20',
        },
      ],
    });
    expect(leadingBeforeSecond.unassignedSteps.map((s) => s.latex)).toEqual([
      'borrador = 0',
    ]);
    expect(leadingBeforeSecond.partitions[0]?.transcription).toHaveLength(0);
    expect(
      leadingBeforeSecond.partitions[1]?.transcription.map((s) => s.latex),
    ).toEqual(['h(20) = 7/2', 'Continua en x = 20']);
  });

  it('never promotes an unmatched specific rubric rule to general and strips external exercise labels', () => {
    const partitions = partitionBookletByExerciseFamily({
      referenceEntries: [FAMILY_REFERENCE[0]!, FAMILY_REFERENCE[4]!],
      transcription: [
        { ejercicio: '1', pagina: 1, paso: 1, lectura: 'LEGIBLE', latex: 'x=1' },
      ],
      rubric: [
        {
          nombre: 'Solo Límites sin destino',
          descripcion: 'No tiene ejercicios asociados.',
          alcance: 'SPECIFIC',
          ejercicios: [],
        },
        {
          nombre: 'Compartido 1 y 99',
          descripcion: 'Aplica a 1.',
          alcance: 'SPECIFIC',
          ejercicios: ['1', '99'],
        },
      ],
    });

    expect(partitions[0]?.rubricCoverage).toBe('COVERED');
    expect(partitions[0]?.rubric).toEqual([
      {
        nombre: 'Compartido 1 y 99',
        descripcion: 'Aplica a 1.',
        alcance: 'SPECIFIC',
        ejercicios: ['1'],
      },
    ]);
    expect(partitions[1]?.rubricCoverage).toBe('UNCOVERED');
    expect(partitions[1]?.rubric).toEqual([]);
  });
});
