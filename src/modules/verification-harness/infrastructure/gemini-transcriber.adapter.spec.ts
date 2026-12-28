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
