import { ApiError, GoogleGenAI } from '@google/genai';
import { GEMINI_REQUEST_TIMEOUT_MS, withProviderDeadline } from '../../../common/async/provider-deadline.js';
import { Inject, Injectable } from '@nestjs/common';
import { SafeLogger } from '../../../common/logging/safe-logger.js';
import { APP_CONFIG_KEY, type AppConfig } from '../../../config/app.config.js';
import {
  ReferenceProviderUnavailableError,
  InvalidReferenceResultError,
  type ReferenceSolverPort,
  type SolveStatementInput,
  type SolveStatementOutput,
} from '../application/ports/reference-solver.port.js';
import {
  sanitizeIssueMessage,
  validateReferenceExercises,
} from '../application/reference-validation.js';

const REFERENCE_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    estado: {
      type: 'string',
      enum: ['COMPLETA', 'INCOMPLETA'],
    },
    motivoIncompleta: {
      type: 'string',
    },
    ejercicios: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          ejercicio: { type: 'string' },
          enunciado: { type: ['string', 'null'] },
          pasos: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                numero: { type: 'integer', minimum: 1 },
                latex: { type: 'string' },
              },
              required: ['numero', 'latex'],
            },
          },
          criterioResultado: {
            type: ['object', 'null'],
            properties: {
              resultadoEsperado: { type: 'string' },
              puntajeMaximo: { type: ['number', 'null'] },
            },
            required: ['resultadoEsperado', 'puntajeMaximo'],
          },
        },
        required: ['ejercicio', 'enunciado', 'pasos'],
      },
    },
  },
  required: ['estado'],
} as const;

const GEMINI_NETWORK_CODES = new Set([
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'ETIMEDOUT',
]);

const SYSTEM_INSTRUCTION = [
  'Resuelve paso a paso los ejercicios de ciencias exactas presentes en el enunciado adjunto (Cálculo, Álgebra Lineal, Investigación Operativa, Física u otra materia). Devuelve exclusivamente JSON válido según el esquema.',
  'Usa estado "INCOMPLETA" si el documento es ilegible, borroso o carece de enunciados resolubles.',
  'Cuando estado sea "COMPLETA", incluye cada ejercicio o subinciso calificable (por ejemplo "1", "2", "3a", "3b", "3c", "4", "5") con pasos numerados desde 1 en LaTeX limpio.',
  'En enunciado transcribe solo la consigna visible de ese ejercicio o inciso con sus datos y condiciones comunes, en LaTeX con texto en \\text{...}. Excluye la solución, las respuestas, nombres y datos personales. Conserva la numeración solo en ejercicio. Si la consigna no se distingue, devuelve null. No reconstruyas texto faltante ni copies el primer paso como enunciado.',
  'Para cada ejercicio calificable, incluye criterioResultado con: (a) resultadoEsperado: la respuesta final exacta y concisa (máximo 300 caracteres) en LaTeX o texto matemático (número, función y dominio, matriz, vector, valor óptimo, demostración esperada, etc.), y (b) puntajeMaximo: únicamente si el enunciado indica explícitamente puntos o porcentajes para ese ejercicio; si el enunciado NO indica el puntaje por ejercicio, devuelve puntajeMaximo en null sin inventarlo.',
  'Usa criterioResultado en null si la entrada es únicamente un encabezado agrupador sin calificación propia.',
].join(' ');

@Injectable()
export class GeminiReferenceSolverAdapter implements ReferenceSolverPort {
  private readonly modelName: string;
  private readonly apiKey?: string;
  private client?: GoogleGenAI;

  constructor(@Inject(APP_CONFIG_KEY) config: AppConfig) {
    this.modelName = config.referenceSolverModel;
    this.apiKey = config.geminiApiKey;
  }

  private getClient(): GoogleGenAI {
    if (!this.apiKey) {
      throw new ReferenceProviderUnavailableError(
        'No se configuro la credencial del proveedor de referencia.',
      );
    }
    if (!this.client) {
      this.client = new GoogleGenAI({ apiKey: this.apiKey });
    }
    return this.client;
  }

  async solveStatement(
    input: SolveStatementInput,
  ): Promise<SolveStatementOutput> {
    const client = this.getClient();
    const base64Data = input.bytes.toString('base64');

    const academicContextLines: string[] = [];
    if (input.subject) {
      academicContextLines.push(
        `Asignatura: ${input.subject.code} · ${input.subject.name}.`,
      );
    }
    if (input.competencyElement) {
      academicContextLines.push(
        `Elemento de competencia evaluado: ${input.competencyElement}.`,
      );
    }
    const basePrompt =
      input.maximumScore !== null
        ? `Analiza el enunciado adjunto (escala global referencial del examen: ${input.maximumScore} puntos). Genera la solución de referencia paso a paso en LaTeX por ejercicio o subinciso e incluye resultadoEsperado. Extrae puntajeMaximo solo si el enunciado especifica puntos o porcentajes por pregunta; en caso contrario usa null.`
        : 'Analiza el enunciado adjunto y genera la solución de referencia paso a paso en LaTeX por ejercicio o subinciso, incluyendo resultadoEsperado y puntajeMaximo (solo si consta explícitamente en el enunciado; de lo contrario null).';
    const prompt =
      academicContextLines.length > 0
        ? `${academicContextLines.join(' ')}\n${basePrompt}`
        : basePrompt;

    const mediaPart =
      input.mimeType === 'application/pdf'
        ? {
            type: 'document' as const,
            data: base64Data,
            mime_type: 'application/pdf' as const,
          }
        : {
            type: 'image' as const,
            data: base64Data,
            mime_type: input.mimeType,
          };

    let outputText: string | null | undefined;
    try {
      const interaction = await withProviderDeadline(GEMINI_REQUEST_TIMEOUT_MS, (signal) => client.interactions.create({
        model: this.modelName,
        store: false,
        system_instruction: SYSTEM_INSTRUCTION,
        input: [{ type: 'text', text: prompt }, mediaPart],
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: REFERENCE_RESPONSE_SCHEMA,
        },
      }, { timeout_ms: GEMINI_REQUEST_TIMEOUT_MS, fetchOptions: { signal } }));
      outputText = interaction.output_text;
    } catch (error) {
      const status = error instanceof ApiError ? error.status : undefined;
      const code = error instanceof Error && 'code' in error
        ? error.code
        : undefined;
      const validModel =
        /^(?:models\/)?gemini-[a-z0-9][a-z0-9.-]{0,78}$/u.test(this.modelName) &&
        this.apiKey !== undefined &&
        !this.modelName.includes(this.apiKey);
      SafeLogger.warn({
        operation: 'worker.reference',
        event: 'reference_provider_unavailable',
        errorName: error instanceof ApiError ? 'ApiError' : 'Error',
        statusCode:
          typeof status === 'number' && Number.isInteger(status) &&
          status >= 100 && status <= 599
            ? status
            : undefined,
        code:
          typeof code === 'string' && GEMINI_NETWORK_CODES.has(code)
            ? code
            : undefined,
        modelName: validModel ? this.modelName : undefined,
      });
      throw new ReferenceProviderUnavailableError();
    }

    if (!outputText || outputText.trim().length === 0) {
      throw new InvalidReferenceResultError(
        'El proveedor devolvio una respuesta vacia para la referencia.',
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(outputText);
    } catch {
      throw new InvalidReferenceResultError(
        'La respuesta del proveedor no es JSON valido.',
      );
    }

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new InvalidReferenceResultError();
    }

    const record = parsed as Record<string, unknown>;
    if (record['estado'] === 'INCOMPLETA') {
      return {
        status: 'INCOMPLETA',
        model: this.modelName,
        message: sanitizeIssueMessage(
          typeof record['motivoIncompleta'] === 'string'
            ? record['motivoIncompleta']
            : undefined,
          'El enunciado resulta incompleto o ilegible y requiere revision docente.',
        ),
      };
    }

    if (record['estado'] !== 'COMPLETA') {
      throw new InvalidReferenceResultError(
        'El proveedor devolvio un estado no reconocido para la referencia.',
      );
    }

    const rawExercises = Array.isArray(record['ejercicios'])
      ? record['ejercicios'].map((entry) => {
          if (entry === null || typeof entry !== 'object') return entry;
          const item = entry as Record<string, unknown>;
          const rawCriterion = item['criterioResultado'];
          if (rawCriterion === null || rawCriterion === undefined || typeof rawCriterion !== 'object') {
            return item;
          }
          const criterion = rawCriterion as Record<string, unknown>;
          const expected =
            typeof criterion['resultadoEsperado'] === 'string'
              ? criterion['resultadoEsperado'].trim().slice(0, 512)
              : '';
          const rawMax = criterion['puntajeMaximo'];
          const maxScore =
            typeof rawMax === 'number' && Number.isFinite(rawMax) && rawMax > 0 && rawMax <= 1000
              ? rawMax
              : null;
          return {
            ...item,
            criterioResultado: expected
              ? { resultadoEsperado: expected, puntajeMaximo: maxScore }
              : null,
          };
        })
      : record['ejercicios'];

    const exercises = validateReferenceExercises(rawExercises);
    return {
      status: 'COMPLETA',
      model: this.modelName,
      exercises: exercises,
    };
  }
}
