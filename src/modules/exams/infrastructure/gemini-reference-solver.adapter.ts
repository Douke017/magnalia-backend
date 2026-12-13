import { ApiError, GoogleGenAI } from '@google/genai';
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
              objetivo: {
                type: 'object',
                properties: {
                  tipo: {
                    type: 'string',
                    enum: [
                      'VALOR',
                      'VARIABLE',
                      'FUNCION',
                      'EXPONENCIAL',
                      'FUNCION_DOMINIO',
                      'ASIGNACIONES',
                      'DEMOSTRACION',
                    ],
                  },
                  nombre: { type: 'string' },
                  argumento: { type: 'string' },
                  expresion: { type: 'string' },
                  variable: { type: 'string' },
                  nombres: { type: 'array', items: { type: 'string' } },
                  valorEnunciado: { type: 'string' },
                },
                required: ['tipo'],
              },
              resultadoEsperado: { type: 'string' },
              puntajeMaximo: { type: ['number', 'null'] },
            },
            required: ['objetivo', 'resultadoEsperado', 'puntajeMaximo'],
          },
        },
        required: ['ejercicio', 'pasos'],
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
  'Resuelve paso a paso los ejercicios de ciencias exactas presentes en el enunciado adjunto. Devuelve exclusivamente JSON valido segun el esquema.',
  'Usa estado "INCOMPLETA" si el documento es ilegible, borroso o carece de enunciados resolubles.',
  'Cuando estado sea "COMPLETA", incluye cada ejercicio o subinciso calificable (por ejemplo "1", "2", "3a", "3b", "3c", "4", "5") con pasos numerados desde 1 en LaTeX limpio.',
  'Para cada ejercicio o subinciso calificable, propone tambien criterioResultado usando exactamente uno de estos objetivos:',
  'VALOR (resultadoEsperado: escalar racional exacto como "1" o "1/2"),',
  'VARIABLE (nombre de variable como "a", resultadoEsperado: escalar racional como "5"),',
  'FUNCION (nombre como "f", argumento escalar como "2", resultadoEsperado: escalar racional),',
  'EXPONENCIAL (resultadoEsperado: exponencial base e como "exp(2/3)" o "e^(2/3)"),',
  'FUNCION_DOMINIO (expresion como "f(g(x))", variable como "x", resultadoEsperado: "formula_racional; R-{exclusiones}" separados por punto y coma),',
  'ASIGNACIONES (nombres: arreglo de 2 a 8 variables como ["a","b"], resultadoEsperado: "a=-5; b=-16" separados por punto y coma),',
  'DEMOSTRACION (valorEnunciado: valor escalar dado en el enunciado como "-2", resultadoEsperado: descripcion breve de la demostracion esperada).',
  'Para puntajeMaximo, usa el puntaje indicado en el enunciado para ese item (o reparte proporcionalmente el puntaje maximo referencial si el enunciado indica porcentajes o pesos iguales; usa null si no se puede determinar).',
  'Usa criterioResultado null si el item es solo un encabezado agrupador sin calificacion propia o no encaja en los siete tipos.',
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

    const prompt =
      input.maximumScore !== null
        ? `Analiza el enunciado adjunto (puntaje maximo referencial del examen: ${input.maximumScore}) y genera la solucion de referencia estructurada en LaTeX por ejercicio o subinciso, proponiendo criterioResultado y puntajeMaximo por item cuando sea determinable.`
        : 'Analiza el enunciado adjunto y genera la solucion de referencia estructurada en LaTeX por ejercicio o subinciso, proponiendo criterioResultado cuando sea determinable.';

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
      const interaction = await client.interactions.create({
        model: this.modelName,
        store: false,
        system_instruction: SYSTEM_INSTRUCTION,
        input: [{ type: 'text', text: prompt }, mediaPart],
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: REFERENCE_RESPONSE_SCHEMA,
        },
      });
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

    const exercises = validateReferenceExercises(record['ejercicios']);
    return {
      status: 'COMPLETA',
      model: this.modelName,
      exercises: exercises,
    };
  }
}
