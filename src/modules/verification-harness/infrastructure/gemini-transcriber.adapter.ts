import { loadInstruction } from './load-instruction.js';
import { ModelProviderError } from '../../../common/processing-failure.js';
import { GoogleGenAI } from '@google/genai';
import { GEMINI_REQUEST_TIMEOUT_MS, withProviderDeadline } from '../../../common/async/provider-deadline.js';
import { Inject, Injectable } from '@nestjs/common';
import { SafeLogger } from '../../../common/logging/safe-logger.js';
import { APP_CONFIG_KEY, type AppConfig } from '../../../config/app.config.js';
import {
  InvalidBookletResultError,
  type BookletTranscriber,
} from '../application/ports/verification.port.js';
import { STEP_CLOSING_MARKS } from '../domain/booklet-evaluation.types.js';
import { STEP_READINGS } from '../../../common/constants/app.constants.js';

const schema = {
  type: 'object',
  properties: {
    pasos: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          ejercicio: { type: 'string' },
          latex: { type: ['string', 'null'] },
          lectura: { type: 'string', enum: [...STEP_READINGS] },
          marcaCierre: { type: 'string', enum: [...STEP_CLOSING_MARKS] },
        },
        required: ['ejercicio', 'latex', 'lectura'],
      },
    },
  },
  required: ['pasos'],
} as const;

const INSTRUCTION = loadInstruction('transcripcion');

@Injectable()
export class GeminiTranscriberAdapter implements BookletTranscriber {
  private readonly model: string;
  private readonly apiKey?: string;
  private readonly thinkingLevel: AppConfig['geminiTranscriptionThinkingLevel'];
  private client?: GoogleGenAI;

  constructor(@Inject(APP_CONFIG_KEY) config: AppConfig) {
    this.model = config.geminiTranscriptionModel;
    this.thinkingLevel = config.geminiTranscriptionThinkingLevel;
    this.apiKey = config.geminiApiKey;
  }

  async transcribe({
    bytes,
    mimeType,
  }: Parameters<BookletTranscriber['transcribe']>[0]) {
    if (!this.apiKey)
      throw new ModelProviderError();
    this.client ??= new GoogleGenAI({
      apiKey: this.apiKey,
      // Flash Preview is available through Interactions v1beta only.
      ...(this.model === 'gemini-3-flash-preview' ? { apiVersion: 'v1beta' } : {}),
    });
    let response;
    try {
      response = await withProviderDeadline(
        GEMINI_REQUEST_TIMEOUT_MS,
        (signal) =>
          this.client!.interactions.create(
            {
              model: this.model,
              store: false,
              ...(this.thinkingLevel
                ? { generation_config: { thinking_level: this.thinkingLevel } }
                : {}),
              system_instruction: INSTRUCTION,
              input: [
                {
                  type: 'image',
                  data: bytes.toString('base64'),
                  mime_type: mimeType,
                },
              ],
              response_format: {
                type: 'text',
                mime_type: 'application/json',
                schema,
              },
            },
            { timeout_ms: GEMINI_REQUEST_TIMEOUT_MS, fetchOptions: { signal } },
          ),
      );
    } catch (error) {
      SafeLogger.warn({
        operation: 'worker.transcription',
        event: 'transcriber_provider_failed',
        reason: error instanceof Error ? error.name : 'unknown_error',
      });
      throw new ModelProviderError(error);
    }

    if (response.status !== 'completed') throw new ModelProviderError();
    try {
      const data = JSON.parse(response.output_text ?? '') as {
        pasos?: unknown;
      } | null;
      if (!Array.isArray(data?.pasos))
        throw new InvalidBookletResultError();
      const sanitizedSteps = data.pasos.flatMap((raw): unknown[] => {
        if (raw === null || typeof raw !== 'object') return [raw];
        const step = raw as Record<string, unknown>;
        const reading = step['lectura'];
        const rawLatex = typeof step['latex'] === 'string' ? step['latex'].trim() : null;
        const rawEnding = step['marcaCierre'];
        const ending = STEP_CLOSING_MARKS.find(mark => mark === rawEnding);
        if (reading === 'DUDOSA') {
          return [
            {
              ejercicio: typeof step['ejercicio'] === 'string' && step['ejercicio'].trim()
                ? step['ejercicio'].trim()
                : 'Sin identificar',
              latex: null,
              lectura: 'DUDOSA',
              ...(ending && ending !== 'LIMITE_VISIBLE' ? { marcaCierre: ending } : {}),
            },
          ];
        }
        if (reading === 'LEGIBLE' && (!rawLatex || rawLatex.length === 0)) {
          return [];
        }
        return [
          {
            ejercicio: typeof step['ejercicio'] === 'string' && step['ejercicio'].trim()
              ? step['ejercicio'].trim()
              : 'Sin identificar',
            latex: rawLatex,
            lectura: reading,
            ...(ending ? { marcaCierre: ending } : {}),
          },
        ];
      });
      return {
        model: response.model?.trim() || this.model,
        steps: sanitizedSteps,
      };
    } catch {
      throw new InvalidBookletResultError(
        'Respuesta de transcripción inválida.',
      );
    }
  }
}
