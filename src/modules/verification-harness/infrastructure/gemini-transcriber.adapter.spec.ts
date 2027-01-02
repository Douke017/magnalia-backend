import sharp from 'sharp';
import { ModelProviderError } from '../../../common/processing-failure.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../../../config/app.config.js';
import { GeminiTranscriberAdapter } from './gemini-transcriber.adapter.js';

const { init, create } = vi.hoisted(() => ({ init: vi.fn(), create: vi.fn() }));
vi.mock('@google/genai', () => ({
  GoogleGenAI: class {
    readonly interactions = { create };
    constructor(settings: unknown) {
      init(settings);
    }
  },
}));

describe('GeminiTranscriberAdapter', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    create.mockResolvedValue({ status: 'completed', output_text: '{"pasos":[]}' });
  });

  it('rejects incomplete interactions before parsing even a valid payload', async () => {
    create.mockResolvedValueOnce({ status: 'failed', output_text: '{"pasos":[]}' });
    const reader = new GeminiTranscriberAdapter({
      geminiApiKey: 'local', geminiTranscriptionModel: 'local',
    } as AppConfig);
    await expect(reader.transcribe({ bytes: Buffer.alloc(0), mimeType: 'image/png' }))
      .rejects.toBeInstanceOf(ModelProviderError);
  });

  it('uses Interactions v1beta for Flash Preview and forwards the configured thinking level', async () => {
    const transcriber = new GeminiTranscriberAdapter({
      geminiApiKey: 'test-only',
      geminiTranscriptionModel: 'gemini-3-flash-preview',
      geminiTranscriptionThinkingLevel: 'minimal',
    } as AppConfig);

    await transcriber.transcribe({
      bytes: Buffer.alloc(0),
      mimeType: 'image/png',
    });

    expect(init).toHaveBeenCalledWith(
      expect.objectContaining({ apiVersion: 'v1beta' }),
    );
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      model: 'gemini-3-flash-preview',
      store: false,
      system_instruction: expect.stringContaining('no resuelvas el examen'),
      input: [{ type: 'image', mime_type: 'image/png' }],
      generation_config: { thinking_level: 'minimal' },
    });
  });

  it('sends only the page and fixed transcription instructions to the reader', async () => {
    const reader = new GeminiTranscriberAdapter({
      geminiApiKey: 'test-only', geminiTranscriptionModel: 'local',
    } as AppConfig);
    await reader.transcribe({ bytes: Buffer.from('fixture'), mimeType: 'image/png' });
    const request = create.mock.calls[0]![0];
    expect(Object.keys(request).sort()).toEqual([
      'input', 'model', 'response_format', 'store', 'system_instruction',
    ]);
    expect(request.input).toEqual([{
      type: 'image', data: Buffer.from('fixture').toString('base64'), mime_type: 'image/png',
    }]);
    expect(Object.keys(request.response_format.schema.properties.pasos.items.properties).sort())
      .toEqual(['box2d', 'ejercicio', 'latex', 'lectura', 'marcaCierre']);
    expect(request.response_format.schema.properties.pasos.items.required).toContain('box2d');
    expect(request.system_instruction).toContain('[arriba, izquierda, abajo, derecha]');
    expect(request.system_instruction).toContain('box2d null');
  });

  it('converts valid 0..1000 box2d coordinates into step regions and drops unreliable boxes without failing', async () => {
    create.mockResolvedValueOnce({
      status: 'completed',
      output_text: JSON.stringify({
        pasos: [
          {
            ejercicio: '1',
            latex: '\\left\\{\\begin{matrix}x-2y=3\\\\-2x+6y=-5\\end{matrix}\\right.',
            lectura: 'LEGIBLE',
            box2d: [110, 75, 250, 785],
          },
          {
            ejercicio: '1',
            latex: null,
            lectura: 'DUDOSA',
            box2d: [420, 90, 540, 760],
          },
          {
            ejercicio: '1',
            latex: 'x = 4',
            lectura: 'LEGIBLE',
            marcaCierre: 'RESPUESTA',
            box2d: [600, 500, 580, 490],
          },
        ],
      }),
    });
    const reader = new GeminiTranscriberAdapter({
      geminiApiKey: 'test-only',
      geminiTranscriptionModel: 'local',
    } as AppConfig);

    const parsed = await reader.transcribe({
      bytes: Buffer.from('fixture'),
      mimeType: 'image/png',
    });

    expect(parsed.steps).toEqual([
      {
        ejercicio: '1',
        latex: '\\left\\{\\begin{matrix}x-2y=3\\\\-2x+6y=-5\\end{matrix}\\right.',
        lectura: 'LEGIBLE',
        region: { x: 75, y: 110, ancho: 710, alto: 140 },
      },
      {
        ejercicio: '1',
        latex: null,
        lectura: 'DUDOSA',
        region: { x: 90, y: 420, ancho: 670, alto: 120 },
      },
      {
        ejercicio: '1',
        latex: 'x = 4',
        lectura: 'LEGIBLE',
        marcaCierre: 'RESPUESTA',
      },
    ]);
  });

  it('keeps step positions and text when localization is missing, repeated or unreliable', async () => {
    const boxes = [
      undefined, null, [0, 0, 1000, 1000], [-0.1, 50, 120, 500], [1, 2, 20, 32.5],
      [80, 10, 140, 110], [80, 10, 140, 110], [40, 40, 70, 1002], [95, 10, 110, 40],
    ];
    create.mockResolvedValueOnce({
      status: 'completed',
      output_text: JSON.stringify({
        pasos: boxes.map((box2d, i) => ({
          ejercicio: '1', latex: i === 8 ? ' ' : 'x=' + i, lectura: 'LEGIBLE', box2d,
        })),
      }),
    });
    const reader = new GeminiTranscriberAdapter({
      geminiApiKey: 'test-only', geminiTranscriptionModel: 'local',
    } as AppConfig);
    const { steps } = await reader.transcribe({ bytes: Buffer.from('fixture'), mimeType: 'image/png' });
    expect(steps).toEqual([
      ...boxes.slice(0, 8).map((_, i) => ({ ejercicio: '1', latex: 'x=' + i, lectura: 'LEGIBLE' })),
      { ejercicio: '1', latex: null, lectura: 'DUDOSA', region: { x: 10, y: 95, ancho: 30, alto: 15 } },
    ]);
  });

  it('keeps the SDK defaults for the standard model without a thinking override', async () => {
    const transcriber = new GeminiTranscriberAdapter({
      geminiApiKey: 'test-only',
      geminiTranscriptionModel: 'gemini-helium',
    } as AppConfig);

    await transcriber.transcribe({
      bytes: Buffer.alloc(0),
      mimeType: 'image/png',
    });

    expect(init.mock.calls[0]?.[0]).not.toHaveProperty('apiVersion');
    expect(create.mock.calls[0]?.[0]).not.toHaveProperty('generation_config');
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      model: 'gemini-helium',
      store: false,
    });
  });
});

it('keeps an explicit continuation open without suppressing a real boundary', async () => {
  const row = { ejercicio: '4', lectura: 'LEGIBLE', marcaCierre: 'LIMITE_VISIBLE' };
  create.mockResolvedValueOnce({ status: 'completed', output_text: JSON.stringify({ pasos: [
    { ...row, latex: '\\text{La función es continua}' },
    { ...row, latex: 'z=3\\quad\\text{Continúa}\\rightarrow' },
  ] }) });
  const reader = new GeminiTranscriberAdapter({
    geminiApiKey: 'test-only', geminiTranscriptionModel: 'local',
  } as AppConfig);
  const result = await reader.transcribe({ bytes: Buffer.from('fixture'), mimeType: 'image/png' });
  expect(result.steps).toEqual([
    expect.objectContaining({ marcaCierre: 'LIMITE_VISIBLE' }),
    expect.not.objectContaining({ marcaCierre: 'LIMITE_VISIBLE' }),
  ]);
});

it('independently checks repeated powered radicals without sending the initial transcription or the reference', async () => {
  create.mockClear();
  const page = (power: string) => ({
    status: 'completed',
    output_text: JSON.stringify({ pasos: (power ? [100, 220] : [111, 556]).map((y, index) => ({
      ejercicio: 'a', lectura: 'LEGIBLE', box2d: [y,50,y+(power ? 90 : 333),920],
      latex: (index ? '=' : '') + '\\sqrt{1+x' + power + '}-\\sqrt{1-x' + power + '}',
    })) }),
  });
  create.mockResolvedValueOnce(page('^2')).mockResolvedValueOnce(page('')).mockResolvedValueOnce(page(''));
  const reader = new GeminiTranscriberAdapter({
    geminiApiKey: 'local', geminiTranscriptionModel: 'local',
  } as AppConfig);
  const bytes = await sharp({create: {width: 600, height: 1000, channels: 3, background: 'white'}}).jpeg().toBuffer();
  const result = await reader.transcribe({bytes, mimeType:'image/jpeg'});
  expect(create).toHaveBeenCalledTimes(3);
  for (const [index, width] of [[1,1800],[2,1450]] as const) {
    const input = create.mock.calls[index]![0].input;
    expect(input).toHaveLength(1);
    expect(input[0].mime_type).toBe('image/png');
    const metadata = await sharp(Buffer.from(input[0].data, 'base64')).metadata();
    expect(metadata.width).toBe(width);
    expect(metadata.height).toBeCloseTo(Math.round(width * 270 / 600), 0);
  }
  expect(result.steps).toMatchObject([{region:{y:100,alto:90}},{region:{y:220,alto:90}}]);
  expect(create.mock.calls[1]![0].store).toBe(false);
  expect(JSON.stringify(result.steps)).not.toContain('^2');
  expect(JSON.stringify(result.steps)).toContain('sqrt');
});

it('isolates a failed radical check and never closes the page on doubtful ink', async () => {
  create.mockClear();
  create.mockResolvedValueOnce({
    status:'completed',
    output_text:JSON.stringify({pasos:[
      {ejercicio:'a', latex:'z=1', lectura:'LEGIBLE',box2d:[10,50,120,800]},
      {ejercicio:'a', latex:'\\sqrt{x^2}',lectura:'LEGIBLE',marcaCierre:'LIMITE_VISIBLE',box2d:[820,50,990,820]},
    ]}),
  }).mockRejectedValueOnce(new Error('rate limit'));
  const reader = new GeminiTranscriberAdapter({geminiApiKey:'local',geminiTranscriptionModel:'local'} as AppConfig);
  const bytes = await sharp({create: {width: 600, height: 1000, channels: 3, background: 'white'}}).png().toBuffer();
  const result = await reader.transcribe({bytes, mimeType:'image/png'});
  expect(create).toHaveBeenCalledTimes(2);
  expect(result.steps).toMatchObject([{latex:'z=1',lectura:'LEGIBLE'}, {latex:null,lectura:'DUDOSA',region:{y:820}}]);
  expect(result.steps).toEqual([expect.anything(), expect.not.objectContaining({marcaCierre:'LIMITE_VISIBLE'})]);
});
