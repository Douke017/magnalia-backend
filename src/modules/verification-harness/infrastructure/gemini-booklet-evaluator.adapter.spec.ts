import { ModelProviderError } from '../../../common/processing-failure.js';
import { describe, it, expect, vi } from 'vitest';
import type { AppConfig } from '../../../config/app.config.js';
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
});
