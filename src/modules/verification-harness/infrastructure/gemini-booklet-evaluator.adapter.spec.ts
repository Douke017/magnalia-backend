import { ModelProviderError } from '../../../common/processing-failure.js';
import { describe, it, expect, vi } from 'vitest';
import type { AppConfig } from '../../../config/app.config.js';
import { InvalidBookletResultError } from '../application/ports/verification.port.js';
import { MAX_ASSESSMENT_REASON_LENGTH } from '../domain/booklet-evaluation.types.js';
import { GeminiBookletEvaluatorAdapter } from './gemini-booklet-evaluator.adapter.js';

describe('GeminiBookletEvaluatorAdapter', () => {
  it('projects only academic fields and omits an empty criterion list', async () => {
    const adapter = new GeminiBookletEvaluatorAdapter({
      geminiApiKey: 'local-test',
      geminiComparatorModel: 'local', geminiComparatorThinkingLevel: 'high',
    } as AppConfig);
    const create = vi
      .fn()
      .mockResolvedValue({
        status: 'completed',
        output_text: JSON.stringify({ veredictos: [], observaciones: [] }),
      });
    Object.assign(adapter, { client: { interactions: { create } } });
    const input = {
      completePages: true,
      referenceEntries: [
        {
          ejercicioId: 'ex1',
          ejercicio: '1',
          claveEjercicio: '1',
          clavePadre: null,
          pasos: [{ numero: 1, latex: 'x=4' }],
          criterioResultado: { resultadoEsperado: 'x=4', puntajeMaximo: 5 },
        },
      ],
      transcription: [
        {
          ejercicio: '1',
          pagina: 1,
          paso: 1,
          latex: 'x=4',
          lectura: 'LEGIBLE',
        },
      ],
    } as const;
    const rubric = [
      {
        nombre: 'Método',
        descripcion: 'Justificar el despeje.',
        grupoCodigo: 'GENERAL',
        id: 'internal',
      },
    ];
    const candidate = { ...input, rubric, student: { email: 'private@example.invalid' } };
    const current = await adapter.compare(candidate);
    await adapter.compare(input);
    const calls = create.mock.calls as [
      { input: { text: string }[]; system_instruction: string; store: boolean },
    ][];
    const context = calls.map(
      ([call]) =>
        JSON.parse(call.input[0].text.split('\n')[1]) as Record<
          string,
          unknown
        >,
    );
    expect(context[0]['rubrica']).toEqual([
      { nombre: 'Método', descripcion: 'Justificar el despeje.' },
    ]);
    expect(context[1]).not.toHaveProperty('rubrica');
    expect(calls[0][0]).toEqual(GeminiBookletEvaluatorAdapter.requestFor(candidate, 'local', 'high'));
    expect(calls[0][0].input[0].text).not.toContain('private@example.invalid');
    expect(current).toEqual(GeminiBookletEvaluatorAdapter.parse(
      JSON.stringify({ veredictos: [], observaciones: [] }), 'local',
    ));
    expect(calls[0][0].store).toBe(false);
    expect(calls[0][0]).toHaveProperty('generation_config.thinking_level', 'high');
    expect(Object.keys(context[0])).toEqual(['rubrica','referencia','hojasCompletas','transcripcionEstudiante']);
    create.mockResolvedValueOnce({ status: 'incomplete', output_text: '{"veredictos":[],"observaciones":[]}' });
    await expect(adapter.compare(candidate)).rejects.toBeInstanceOf(ModelProviderError);
    expect(calls[0][0].system_instruction).toContain('Nunca calcules puntos');
  });

  it('places shared subject and rubric context at the prefix and includes competency elements and prompts', () => {
    const request = GeminiBookletEvaluatorAdapter.requestFor(
      {
        subject: { codigo: 'MAT-103', nombre: 'Álgebra Lineal' },
        rubric: [{ nombre: 'Métodos admitidos', descripcion: 'Usar reducción por filas.' }],
        competencyElements: ['EC1: Resuelve sistemas lineales.'],
        parentPrompt: 'Considere el sistema paramétrico:',
        completePages: true,
        referenceEntries: [
          {
            ejercicioId: 'ex-1a',
            ejercicio: '1a',
            claveEjercicio: '1a',
            clavePadre: '1',
            enunciado: 'Resolver para k = 2.',
            elementoCompetencia: 'EC1: Resuelve sistemas lineales.',
            pasos: [{ numero: 1, latex: 'x = 4' }],
            criterioResultado: { resultadoEsperado: 'x = 4', puntajeMaximo: 5 },
          },
        ],
        transcription: [
          { ejercicio: '1a', pagina: 1, paso: 1, latex: 'x = 4', lectura: 'LEGIBLE' },
        ],
      },
      'gemini-4-hydrogen',
      'high',
    );

    expect(request).not.toBeNull();
    const payload = JSON.parse(
      request!.input[0].text.split('\n')[1]!,
    ) as Record<string, unknown>;
    expect(Object.keys(payload)).toEqual([
      'asignatura',
      'rubrica',
      'elementosCompetencia',
      'enunciadoPadre',
      'referencia',
      'hojasCompletas',
      'transcripcionEstudiante',
    ]);
    expect(payload['asignatura']).toEqual({
      codigo: 'MAT-103',
      nombre: 'Álgebra Lineal',
    });
    expect(payload['referencia']).toEqual([
      {
        ejercicioId: 'ex-1a',
        ejercicio: '1a',
        enunciado: 'Resolver para k = 2.',
        elementoCompetencia: 'EC1: Resuelve sistemas lineales.',
        resultadoEsperado: 'x = 4',
        puntajeMaximo: 5,
        pasosReferencia: [{ numero: 1, latex: 'x = 4' }],
      },
    ]);
  });

  it('preserves full feedback comments across 499, 500, 501, and long accented LaTeX reasons while explicitly rejecting over-limit outputs', () => {
    const longReason =
      'Reconocemos el planteamiento correcto de la matriz aumentada inicial y las operaciones elementales de reducción por filas aplicadas con precisión sobre los pivotes. ' +
      'En la transformación intermedia $F_1 = F_1 + 2F_2$ mantuviste adecuadamente los signos de las entradas racionales $\\frac{1}{2}$ y verificaste la sustitución en ambas ecuaciones originales del sistema lineal sin omitir pasos algebraicos relevantes. ' +
      'Conviene conservar ese hábito de comprobación explícita en cada ecuación del sistema para detectar cualquier desvío aritmético temprano durante exámenes de Álgebra Lineal. ' +
      'Conclusión verificada: sistema consistente con solución única.';

    expect(Array.from(longReason).length).toBeGreaterThan(600);

    for (const targetLength of [499, 500, 501]) {
      const suffix = ' [FIN-CONTROL]';
      const exactReason =
        'a'.repeat(targetLength - suffix.length) + suffix;
      expect(Array.from(exactReason).length).toBe(targetLength);
      const parsed = GeminiBookletEvaluatorAdapter.parse(
        JSON.stringify({
          veredictos: [
            {
              ejercicioId: 'ex1',
              estado: 'CORRECTO',
              motivo: exactReason,
              resultadoLeido: 'x=4',
              evidencia: { pagina: 1, paso: 1, ejercicio: '1' },
            },
          ],
          observaciones: [],
        }),
        'local',
      );
      expect(parsed.verdicts[0]?.motivo).toBe(exactReason);
      expect(parsed.verdicts[0]?.motivo.endsWith('[FIN-CONTROL]')).toBe(true);
    }

    const parsedLong = GeminiBookletEvaluatorAdapter.parse(
      JSON.stringify({
        veredictos: [
          {
            ejercicioId: 'ex1',
            estado: 'CORRECTO',
            motivo: longReason,
            resultadoLeido: 'x=4, y=1/2',
            evidencia: { pagina: 1, paso: 7, ejercicio: '1' },
          },
        ],
        observaciones: [],
      }),
      'local',
    );
    expect(parsedLong.verdicts[0]?.motivo).toBe(longReason);

    const overLimit = 'x'.repeat(MAX_ASSESSMENT_REASON_LENGTH + 1);
    expect(() =>
      GeminiBookletEvaluatorAdapter.parse(
        JSON.stringify({
          veredictos: [
            {
              ejercicioId: 'ex1',
              estado: 'CORRECTO',
              motivo: overLimit,
              resultadoLeido: 'x=4',
              evidencia: { pagina: 1, paso: 1, ejercicio: '1' },
            },
          ],
          observaciones: [],
        }),
        'local',
      ),
    ).toThrow(InvalidBookletResultError);
  });

  it('logs non-PII token and implicit cache telemetry and aborts immediately when signal is aborted', async () => {
    const infoSpy = vi.spyOn(
      (await import('../../../common/logging/safe-logger.js')).SafeLogger,
      'info',
    );
    const adapter = new GeminiBookletEvaluatorAdapter({
      geminiComparatorModel: 'gemini-3.1-pro-preview',
      geminiComparatorThinkingLevel: 'medium',
      geminiApiKey: 'test-key',
    } as ConstructorParameters<typeof GeminiBookletEvaluatorAdapter>[0]);

    const createMock = vi.fn().mockResolvedValue({
      status: 'completed',
      model: 'gemini-3.1-pro-preview',
      output_text: JSON.stringify({ veredictos: [], observaciones: [] }),
      usage: {
        total_input_tokens: 1840,
        total_cached_tokens: 1210,
        total_output_tokens: 145,
        total_thought_tokens: 320,
        total_tokens: 2305,
      },
    });
    Object.assign(adapter, {
      client: { interactions: { create: createMock } },
    });

    await adapter.compare({
      referenceEntries: [
        {
          ejercicioId: 'ex1',
          ejercicio: '1',
          claveEjercicio: '1',
          clavePadre: null,
          pasos: [{ numero: 1, latex: 'x=4' }],
          criterioResultado: { resultadoEsperado: 'x=4', puntajeMaximo: 5 },
        },
      ],
      transcription: [
        { ejercicio: '1', pagina: 1, paso: 1, lectura: 'LEGIBLE', latex: 'x=4' },
      ],
      completePages: true,
    });

    expect(infoSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'worker.comparison',
        event: 'evaluator_provider_completed',
        inputTokens: 1840,
        cachedTokens: 1210,
        outputTokens: 145,
        thoughtTokens: 320,
        totalTokens: 2305,
      }),
    );

    const abortedController = new AbortController();
    abortedController.abort();
    await expect(
      adapter.compare({
        referenceEntries: [
          {
            ejercicioId: 'ex1',
            ejercicio: '1',
            claveEjercicio: '1',
            clavePadre: null,
            pasos: [{ numero: 1, latex: 'x=4' }],
            criterioResultado: { resultadoEsperado: 'x=4', puntajeMaximo: 5 },
          },
        ],
        transcription: [
          { ejercicio: '1', pagina: 1, paso: 1, lectura: 'LEGIBLE', latex: 'x=4' },
        ],
        completePages: true,
        signal: abortedController.signal,
      }),
    ).rejects.toThrow();
    expect(createMock).toHaveBeenCalledTimes(1);
    infoSpy.mockRestore();
  });
});

it('labels shared context explicitly even when only one child is being revalidated', () => {
  const request = GeminiBookletEvaluatorAdapter.requestFor({
    completePages: true,
    referenceEntries: [{
      ejercicioId: 'id-1a', ejercicio: '1a', claveEjercicio: '1a', clavePadre: '1',
      pasos: [{ numero: 1, latex: 'x=4' }],
      criterioResultado: { resultadoEsperado: 'x=4', puntajeMaximo: 5 },
    }],
    transcription: [
      { ejercicio: '1', pagina: 1, paso: 1, lectura: 'LEGIBLE', latex: 'x=4', ownershipKind: 'FAMILY_SHARED' },
      { ejercicio: '1a', pagina: 1, paso: 1, lectura: 'LEGIBLE', latex: 'x=8' },
    ],
  }, 'local');
  const payload: unknown = JSON.parse(request!.input[0].text.split('\n')[1]!);
  expect(payload).toMatchObject({
    transcripcionEstudiante: [
      { ejercicio: '1', vinculo: 'CONTEXTO_COMPARTIDO' }, { ejercicio: '1a' },
    ],
  });
  expect(request!.system_instruction).toContain('CONTEXTO_COMPARTIDO');
});
