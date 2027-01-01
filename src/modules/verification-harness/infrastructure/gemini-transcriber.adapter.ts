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
import { STEP_CLOSING_MARKS, type StepRegion } from '../domain/booklet-evaluation.types.js';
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
          box2d: {
            type: ['array', 'null'],
            description:
              'Recuadro [ymin, xmin, ymax, xmax] en escala entera de 0 a 1000 del paso sobre la imagen, o null si no es posible delimitarlo con certeza.',
            items: { type: 'integer', minimum: 0, maximum: 1000 },
            minItems: 4,
            maxItems: 4,
          },
        },
        required: ['ejercicio', 'latex', 'lectura', 'box2d'],
      },
    },
  },
  required: ['pasos'],
} as const;

function parseBox2dRegion(raw: unknown): StepRegion | undefined {
  if (!Array.isArray(raw) || raw.length !== 4) {
    return undefined;
  }
  const [top, left, bottom, right] = raw;
  if (
    !raw.every(Number.isSafeInteger) ||
    top < 0 || left < 0 || bottom > 1000 || right > 1000 ||
    right - left < 10 || bottom - top < 8 ||
    (right - left === 1000 && bottom - top === 1000)
  ) return undefined;
  return { x: left, y: top, ancho: right - left, alto: bottom - top };
}

// Repeated boxes cannot distinguish the steps they are meant to identify.
function pageRegions(steps: readonly unknown[]): (StepRegion | undefined)[] {
  const counts = new Map<string, number>();
  const regions = steps.map((step) => {
    if (!step || typeof step !== 'object' || !('box2d' in step)) return undefined;
    const region = parseBox2dRegion(step.box2d);
    if (!region) return undefined;
    const key = JSON.stringify(region);
    counts.set(key, (counts.get(key) ?? 0) + 1);
    return { key, region };
  });
  return regions.map((item) => item && counts.get(item.key) === 1 ? item.region : undefined);
}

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
      const regions = pageRegions(data.pasos);
      const sanitizedSteps = data.pasos.map((raw, index): unknown => {
        if (raw === null || typeof raw !== 'object') return raw;
        const step = raw as Record<string, unknown>;
        const reading = step['lectura'];
        const rawLatex = typeof step['latex'] === 'string' ? step['latex'].trim() : null;
        const rawEnding = step['marcaCierre'];
        const ending = STEP_CLOSING_MARKS.find(mark => mark === rawEnding);
        const region = regions[index];
        const uncertain = reading === 'DUDOSA' || (reading === 'LEGIBLE' && !rawLatex);
        return {
          ejercicio: typeof step['ejercicio'] === 'string' && step['ejercicio'].trim()
            ? step['ejercicio'].trim()
            : 'Sin identificar',
          latex: uncertain ? null : rawLatex,
          lectura: uncertain ? 'DUDOSA' : reading,
          ...(ending && !(uncertain && ending === 'LIMITE_VISIBLE') ? { marcaCierre: ending } : {}),
          ...(region ? { region } : {}),
        };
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
