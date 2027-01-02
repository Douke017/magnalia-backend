import { describe, expect, it } from 'vitest';
import {
  uncertainReadingIssue,
  validateComparison,
  validatePage,
} from './pipeline-validation.js';
import { InvalidBookletResultError } from './ports/verification.port.js';
import type { Phase1Observation, TranscribedStep } from '../domain/booklet-evaluation.types.js';

describe('booklet pipeline validation', () => {
  it('normalizes readable steps and suppresses text from doubtful steps', () => {
    expect(validatePage({
      model: ' local ',
      steps: [
        { ejercicio: ' 3a ', latex: ' x=1 ', lectura: 'LEGIBLE', marcaCierre: 'LIMITE_VISIBLE' },
        { ejercicio: '3b', latex: 'visible?', lectura: 'DUDOSA' },
      ],
    })).toEqual({
      model: 'local',
      steps: [
        { ejercicio: '3a', latex: 'x=1', lectura: 'LEGIBLE', marcaCierre: 'LIMITE_VISIBLE' },
        { ejercicio: '3b', latex: null, lectura: 'DUDOSA' },
      ],
    });
  });

  it.each([
    { ejercicio: '3a', latex: null, lectura: 'LEGIBLE' },
    { ejercicio: '3a', latex: 'x=1', lectura: 'DUDOSA', marcaCierre: 'LIMITE_VISIBLE' },
  ])('rejects inconsistent reading evidence as a port error', (step) => {
    expect(() => validatePage({ model: 'local', steps: [step] }))
      .toThrow(InvalidBookletResultError);
  });

  it('keeps exact or unambiguous alias anchors, rejects contradictory labels, and derives the doubt from the transcribed step', () => {
    const transcription: TranscribedStep[] = [
      { ejercicio: '3a', pagina: 1, paso: 1, lectura: 'LEGIBLE', latex: 'x=1' },
      { ejercicio: '3b', pagina: 1, paso: 1, lectura: 'LEGIBLE', latex: 'x=2' },
      { ejercicio: '3a', pagina: 2, paso: 2, lectura: 'LEGIBLE', latex: 'x=3' },
      { ejercicio: '3a', pagina: 2, paso: 3, lectura: 'DUDOSA', latex: null },
    ];
    const proposed: Phase1Observation = {
      ejercicio: '3b', pagina: 1, paso: 1, categoria: 'ERROR_SUSTENTADO', detalle: ' revisar ',
    };
    const result = validateComparison({ model: 'local', observations: [
      proposed,
      { ...proposed, ejercicio: 'sin rótulo' },
      { ...proposed, ejercicio: 'otro rótulo', pagina: 2, paso: 2 },
      { ...proposed, ejercicio: '99', pagina: 2, paso: 2 },
      { ...proposed, ejercicio: '3 (a)', pagina: 2, paso: 2 },
      { ...proposed, ejercicio: '3a', pagina: 2, paso: 3 },
    ] }, transcription, ['3a', '3b']);

    expect(result.observations).toMatchObject([
      { ejercicio: '3a', pagina: 2, paso: 3, categoria: 'DUDA_DE_LECTURA' },
      { ejercicio: '3b', pagina: 1, paso: 1, categoria: 'ERROR_SUSTENTADO', detalle: 'revisar' },
      { ejercicio: '3a', pagina: 2, paso: 2, categoria: 'ERROR_SUSTENTADO', detalle: 'revisar' },
    ]);
    expect(uncertainReadingIssue(transcription, result.observations)).toEqual([
      { codigo: 'LECTURA_DUDOSA', mensaje: 'Algunos pasos requieren revisión por lectura dudosa.', reintentable: false },
    ]);
    expect(uncertainReadingIssue([], [])).toEqual([]);
  });
});
