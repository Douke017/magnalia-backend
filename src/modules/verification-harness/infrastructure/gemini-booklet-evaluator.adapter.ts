import { loadInstruction } from './load-instruction.js';
import { ModelProviderError } from '../../../common/processing-failure.js';
import { GoogleGenAI } from '@google/genai';
import {
  GEMINI_REQUEST_TIMEOUT_MS,
  withProviderDeadline,
} from '../../../common/async/provider-deadline.js';
import { Inject, Injectable } from '@nestjs/common';
import { SafeLogger } from '../../../common/logging/safe-logger.js';
import { APP_CONFIG_KEY, type AppConfig } from '../../../config/app.config.js';
import { parentExerciseKeys } from '../../exams/domain/reference-exercises.js';
import {
  InvalidBookletResultError,
  type BookletComparator,
  type ComparisonInput,
  type ComparisonResult,
  type ModelItemVerdict,
} from '../application/ports/verification.port.js';
import {
  CONTINUITY_REVIEW,
  SHARED_CONTEXT,
  MAX_ASSESSMENT_REASON_LENGTH,
  RESULT_ASSESSMENT_STATUSES,
  type Phase1Observation,
} from '../domain/booklet-evaluation.types.js';

const EVALUATION_SCHEMA = {
  type: 'object',
  properties: {
    veredictos: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          ejercicioId: { type: 'string' },
          estado: {
            type: 'string',
            enum: [...RESULT_ASSESSMENT_STATUSES],
          },
          motivo: { type: 'string' },
          resultadoLeido: { type: ['string', 'null'] },
          evidencia: {
            type: ['object', 'null'],
            properties: {
              pagina: { type: 'integer', minimum: 1 },
              paso: { type: 'integer', minimum: 1 },
              ejercicio: { type: 'string' },
            },
            required: ['pagina', 'paso'],
          },
        },
        required: [
          'ejercicioId',
          'estado',
          'motivo',
          'resultadoLeido',
          'evidencia',
        ],
      },
    },
    observaciones: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          ejercicio: { type: 'string' },
          pagina: { type: 'integer', minimum: 1 },
          paso: { type: 'integer', minimum: 1 },
          categoria: {
            type: 'string',
            enum: ['ERROR_SUSTENTADO', 'PROCEDIMIENTO_POR_REVISAR'],
          },
          detalle: { type: 'string' },
        },
        required: ['ejercicio', 'pagina', 'paso', 'categoria', 'detalle'],
      },
    },
  },
  required: ['veredictos', 'observaciones'],
} as const;

const SYSTEM_INSTRUCTION = loadInstruction('comparacion');

function parseEvidenceRecord(raw: unknown): ModelItemVerdict['evidencia'] {
  if (raw === null || typeof raw !== 'object') {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const page = Number(record['pagina']);
  const step = Number(record['paso']);
  if (
    !Number.isInteger(page) ||
    page < 1 ||
    !Number.isInteger(step) ||
    step < 1
  ) {
    return null;
  }
  const exercise =
    typeof record['ejercicio'] === 'string' && record['ejercicio'].trim()
      ? record['ejercicio'].trim()
      : undefined;
  return {
    pagina: page,
    paso: step,
    ...(exercise ? { ejercicio: exercise } : {}),
  };
}

function parseVerdictRecord(item: Record<string, unknown>): ModelItemVerdict {
  const rawStatus =
    typeof item['estado'] === 'string'
      ? item['estado'].trim().toUpperCase()
      : 'PENDIENTE';
  const status: ModelItemVerdict['estado'] =
    rawStatus === 'CORRECTO' ||
    rawStatus === 'INCORRECTO' ||
    rawStatus === 'INCONCLUSO' ||
    rawStatus === 'PENDIENTE'
      ? rawStatus
      : 'PENDIENTE';

  const rawReason =
    typeof item['motivo'] === 'string' ? item['motivo'].trim() : '';
  if (Array.from(rawReason).length > MAX_ASSESSMENT_REASON_LENGTH) {
    throw new InvalidBookletResultError(
      'El comentario de valoración supera la longitud máxima permitida.',
    );
  }

  const rawReadResult = item['resultadoLeido'];
  const readResult =
    typeof rawReadResult === 'string' && rawReadResult.trim().length > 0
      ? rawReadResult.trim()
      : null;

  return {
    ejercicioId:
      typeof item['ejercicioId'] === 'string'
        ? item['ejercicioId'].trim()
        : '',
    estado: status,
    motivo: rawReason,
    resultadoLeido: readResult,
    evidencia: parseEvidenceRecord(item['evidencia']),
  };
}

function isObservationRecord(item: unknown): item is Record<string, unknown> {
  if (item === null || typeof item !== 'object') {
    return false;
  }
  const record = item as Record<string, unknown>;
  return (
    typeof record['ejercicio'] === 'string' &&
    typeof record['pagina'] === 'number' &&
    typeof record['paso'] === 'number' &&
    typeof record['categoria'] === 'string' &&
    typeof record['detalle'] === 'string'
  );
}

function parseObservationRecord(
  item: Record<string, unknown>,
): Phase1Observation {
  return {
    ejercicio: (item['ejercicio'] as string).trim(),
    pagina: item['pagina'] as number,
    paso: item['paso'] as number,
    categoria: item['categoria'] as Phase1Observation['categoria'],
    detalle: (item['detalle'] as string).trim(),
  };
}

@Injectable()
export class GeminiBookletEvaluatorAdapter implements BookletComparator {
  private readonly model: string;
  private readonly apiKey?: string;
  private readonly thinkingLevel: AppConfig['geminiComparatorThinkingLevel'];
  private client?: GoogleGenAI;

  constructor(@Inject(APP_CONFIG_KEY) config: AppConfig) {
    this.model = config.geminiComparatorModel;
    this.thinkingLevel = config.geminiComparatorThinkingLevel;
    this.apiKey = config.geminiApiKey;
  }

  static requestFor(
    input: ComparisonInput,
    model: string,
    thinkingLevel?: AppConfig['geminiComparatorThinkingLevel'],
  ) {
    const parentKeys = parentExerciseKeys(input.referenceEntries);
    const scoreableReference = input.referenceEntries.filter(
      (entry) => !parentKeys.has(entry.claveEjercicio),
    );

    if (scoreableReference.length === 0 || input.transcription.length === 0) {
      return null;
    }

    const contextPayload = {
      ...(input.subject
        ? {
            asignatura: {
              codigo: input.subject.codigo,
              nombre: input.subject.nombre,
            },
          }
        : {}),
      ...(input.rubric?.length
        ? {
            rubrica: input.rubric.map(
              ({ nombre, descripcion, ejercicios }) => ({
                nombre,
                descripcion,
                ...(ejercicios?.length ? { ejercicios } : {}),
              }),
            ),
          }
        : {}),
      ...(input.competencyElements?.length
        ? { elementosCompetencia: [...input.competencyElements] }
        : {}),
      ...(input.parentPrompt ? { enunciadoPadre: input.parentPrompt } : {}),
      referencia: scoreableReference.map((entry) => ({
        ejercicioId: entry.ejercicioId,
        ejercicio: entry.ejercicio,
        ...(entry.enunciado ? { enunciado: entry.enunciado } : {}),
        ...(entry.elementoCompetencia
          ? { elementoCompetencia: entry.elementoCompetencia }
          : {}),
        resultadoEsperado: entry.criterioResultado?.resultadoEsperado ?? null,
        puntajeMaximo: entry.criterioResultado?.puntajeMaximo ?? null,
        pasosReferencia: entry.pasos,
      })),
      hojasCompletas: input.completePages,
      transcripcionEstudiante: input.transcription.map((step) => ({
        ejercicio: step.ejercicio,
        pagina: step.pagina,
        paso: step.paso,
        lectura: step.lectura,
        ...(step.ownershipKind === 'FAMILY_SHARED' ? { vinculo: SHARED_CONTEXT } : {}),
        ...(step.continuityReviewFor ? { vinculo: CONTINUITY_REVIEW } : {}),
        marcaCierre: step.marcaCierre,
        latex: step.latex,
      })),
    };

    return {
      model,
      store: false as const,
      ...(thinkingLevel
        ? { generation_config: { thinking_level: thinkingLevel } }
        : {}),
      system_instruction: SYSTEM_INSTRUCTION,
      input: [
        {
          type: 'text' as const,
          text: `Evalúa el siguiente cuadernillo usando únicamente este contexto JSON:\n${JSON.stringify(contextPayload)}`,
        },
      ],
      response_format: {
        type: 'text' as const,
        mime_type: 'application/json',
        schema: EVALUATION_SCHEMA,
      },
    };
  }

  async compare(input: ComparisonInput): Promise<ComparisonResult> {
    const request = GeminiBookletEvaluatorAdapter.requestFor(
      input,
      this.model,
      this.thinkingLevel,
    );
    if (!request) {
      return {
        model: this.model,
        observations: [],
        verdicts: [],
      };
    }

    if (!this.apiKey) {
      throw new ModelProviderError();
    }

    this.client ??= new GoogleGenAI({
      apiKey: this.apiKey,
      ...(this.model === 'gemini-3-flash-preview'
        ? { apiVersion: 'v1beta' }
        : {}),
    });

    let outputText: string | null | undefined;
    let responseModel = this.model;
    const startedAt = performance.now();
    try {
      const response = await withProviderDeadline(
        GEMINI_REQUEST_TIMEOUT_MS,
        (signal) =>
          this.client!.interactions.create(request, {
            timeout_ms: GEMINI_REQUEST_TIMEOUT_MS,
            fetchOptions: { signal },
          }),
        input.signal,
      );
      if (response.status !== 'completed') {
        throw new ModelProviderError();
      }
      outputText = response.output_text;
      responseModel = response.model?.trim() || this.model;
      const durationMs = Math.round(performance.now() - startedAt);
      SafeLogger.info({
        operation: 'worker.comparison',
        event: 'evaluator_provider_completed',
        modelName: responseModel,
        durationMs,
        inputTokens: response.usage?.total_input_tokens ?? null,
        cachedTokens: response.usage?.total_cached_tokens ?? null,
        outputTokens: response.usage?.total_output_tokens ?? null,
        thoughtTokens: response.usage?.total_thought_tokens ?? null,
        totalTokens: response.usage?.total_tokens ?? null,
      });
    } catch (error) {
      SafeLogger.warn({
        operation: 'worker.comparison',
        event: 'evaluator_provider_failed',
        durationMs: Math.round(performance.now() - startedAt),
        aborted: Boolean(input.signal?.aborted),
        reason: error instanceof Error ? error.name : 'unknown_error',
      });
      throw error instanceof ModelProviderError
        ? error
        : new ModelProviderError(error);
    }

    return GeminiBookletEvaluatorAdapter.parse(outputText, responseModel);
  }

  static parse(
    outputText: string | null | undefined,
    responseModel: string,
  ): ComparisonResult {
    try {
      const parsed = JSON.parse(outputText ?? '') as {
        veredictos?: unknown;
        observaciones?: unknown;
      } | null;
      if (
        !parsed ||
        !Array.isArray(parsed.veredictos) ||
        !Array.isArray(parsed.observaciones)
      ) {
        throw new InvalidBookletResultError(
          'Respuesta de evaluación inválida.',
        );
      }

      const verdicts = parsed.veredictos
        .filter(
          (item): item is Record<string, unknown> =>
            item !== null && typeof item === 'object',
        )
        .map(parseVerdictRecord);

      const observations = parsed.observaciones
        .filter(isObservationRecord)
        .map(parseObservationRecord);

      return {
        model: responseModel,
        observations,
        verdicts,
      };
    } catch (error) {
      if (error instanceof InvalidBookletResultError) {
        throw error;
      }
      throw new InvalidBookletResultError('Respuesta de evaluación inválida.');
    }
  }
}
