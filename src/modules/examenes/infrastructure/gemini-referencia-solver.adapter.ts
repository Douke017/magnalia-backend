import { ApiError, GoogleGenAI } from '@google/genai';
import { Inject, Injectable } from '@nestjs/common';
import { SafeLogger } from '../../../common/logging/safe-logger.js';
import { APP_CONFIG_KEY, type AppConfig } from '../../../config/app.config.js';
import {
  ReferenciaProveedorTemporalError,
  ReferenciaResultadoInvalidoError,
  type ReferenciaSolverPort,
  type ResolverEnunciadoInput,
  type ResolverEnunciadoOutput,
} from '../application/ports/referencia-solver.port.js';
import {
  sanitizeIncidenciaMensaje,
  validateEjerciciosReferencia,
} from '../application/referencia-validator.js';

const REFERENCIA_RESPONSE_SCHEMA = {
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
        },
        required: ['ejercicio', 'pasos'],
      },
    },
  },
  required: ['estado'],
} as const;

const CODIGOS_RED_GEMINI = new Set([
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'ETIMEDOUT',
]);

const SYSTEM_INSTRUCTION =
  'Resuelve paso a paso los ejercicios de ciencias exactas presentes en el enunciado adjunto. Devuelve exclusivamente JSON valido segun el esquema. Usa estado "INCOMPLETA" si el documento es ilegible, borroso o carece de enunciados resolubles. Cuando estado sea "COMPLETA", incluye cada ejercicio con pasos numerados desde 1 expresados en LaTeX limpio.';

@Injectable()
export class GeminiReferenciaSolverAdapter implements ReferenciaSolverPort {
  private readonly modelName: string;
  private readonly apiKey?: string;
  private client?: GoogleGenAI;

  constructor(@Inject(APP_CONFIG_KEY) config: AppConfig) {
    this.modelName = config.referenceSolverModel;
    this.apiKey = config.geminiApiKey;
  }

  private getClient(): GoogleGenAI {
    if (!this.apiKey) {
      throw new ReferenciaProveedorTemporalError(
        'No se configuro la credencial del proveedor de referencia.',
      );
    }
    if (!this.client) {
      this.client = new GoogleGenAI({ apiKey: this.apiKey });
    }
    return this.client;
  }

  async resolverEnunciado(
    input: ResolverEnunciadoInput,
  ): Promise<ResolverEnunciadoOutput> {
    const client = this.getClient();
    const base64Data = input.bytes.toString('base64');

    const prompt =
      input.puntajeMaximo !== null
        ? `Analiza el enunciado adjunto (puntaje maximo referencial: ${input.puntajeMaximo}) y genera la solucion de referencia estructurada en LaTeX por ejercicio.`
        : 'Analiza el enunciado adjunto y genera la solucion de referencia estructurada en LaTeX por ejercicio.';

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
          schema: REFERENCIA_RESPONSE_SCHEMA,
        },
      });
      outputText = interaction.output_text;
    } catch (error) {
      const status = error instanceof ApiError ? error.status : undefined;
      const codigo = error instanceof Error && 'code' in error
        ? error.code
        : undefined;
      const modeloValido =
        /^(?:models\/)?gemini-[a-z0-9][a-z0-9.-]{0,78}$/u.test(this.modelName) &&
        this.apiKey !== undefined &&
        !this.modelName.includes(this.apiKey);
      SafeLogger.warn({
        operacion: 'worker.referencia',
        evento: 'proveedor_referencia_no_disponible',
        errorName: error instanceof ApiError ? 'ApiError' : 'Error',
        statusCode:
          typeof status === 'number' && Number.isInteger(status) &&
          status >= 100 && status <= 599
            ? status
            : undefined,
        code:
          typeof codigo === 'string' && CODIGOS_RED_GEMINI.has(codigo)
            ? codigo
            : undefined,
        modelName: modeloValido ? this.modelName : undefined,
      });
      throw new ReferenciaProveedorTemporalError();
    }

    if (!outputText || outputText.trim().length === 0) {
      throw new ReferenciaResultadoInvalidoError(
        'El proveedor devolvio una respuesta vacia para la referencia.',
      );
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(outputText);
    } catch {
      throw new ReferenciaResultadoInvalidoError(
        'La respuesta del proveedor no es JSON valido.',
      );
    }

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new ReferenciaResultadoInvalidoError();
    }

    const record = parsed as Record<string, unknown>;
    if (record['estado'] === 'INCOMPLETA') {
      return {
        estado: 'INCOMPLETA',
        modelo: this.modelName,
        mensaje: sanitizeIncidenciaMensaje(
          typeof record['motivoIncompleta'] === 'string'
            ? record['motivoIncompleta']
            : undefined,
          'El enunciado resulta incompleto o ilegible y requiere revision docente.',
        ),
      };
    }

    if (record['estado'] !== 'COMPLETA') {
      throw new ReferenciaResultadoInvalidoError(
        'El proveedor devolvio un estado no reconocido para la referencia.',
      );
    }

    const ejercicios = validateEjerciciosReferencia(record['ejercicios']);
    return {
      estado: 'COMPLETA',
      modelo: this.modelName,
      ejercicios,
    };
  }
}
