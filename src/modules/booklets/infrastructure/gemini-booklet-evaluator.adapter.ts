import { GoogleGenAI } from '@google/genai';
import { GEMINI_REQUEST_TIMEOUT_MS, withProviderDeadline } from '../../../common/async/provider-deadline.js';
import { Inject, Injectable } from '@nestjs/common';
import { SafeLogger } from '../../../common/logging/safe-logger.js';
import { APP_CONFIG_KEY, type AppConfig } from '../../../config/app.config.js';
import { parentExerciseKeys } from '../../exams/application/reference-identity.js';
import {
  InvalidBookletResultError,
  type BookletComparator,
  type ComparisonInput,
  type ComparisonResult,
  type ModelItemVerdict,
} from '../application/ports/booklet-pipeline.port.js';
import type { Phase1Observation } from '../application/types/booklets.types.js';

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
            enum: ['CORRECTO', 'INCORRECTO', 'INCONCLUSO', 'PENDIENTE'],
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
        required: ['ejercicioId', 'estado', 'motivo', 'resultadoLeido', 'evidencia'],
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

const SYSTEM_INSTRUCTION = [
  'Eres un evaluador riguroso de ciencias exactas (Cálculo, Álgebra Lineal, Investigación Operativa, Física u otras materias).',
  'Recibirás exclusivamente: (1) la solución de referencia con el resultadoEsperado de cada ítem calificable y (2) la transcripción paso a paso del cuadernillo de un estudiante con (pagina, paso, ejercicio, latex, lectura).',
  'Reglas obligatorias de calificación por resultado (todo o nada, SIN medios puntos):',
  '1. Evalúa ÚNICAMENTE si el resultado final del estudiante es matemáticamente equivalente al resultadoEsperado del ítem. Acepta cualquier forma matemáticamente equivalente (factorizada, expandida, exponencial equivalente, orden equivalente de vectores/asignaciones, notación equivalente).',
  '2. Usa CORRECTO solo cuando exista un paso LEGIBLE del mismo ítem cuyo resultado final sea equivalente al resultadoEsperado.',
  '3. Usa INCORRECTO para una respuesta final LEGIBLE marcada RESPUESTA que difiere del resultado esperado.',
  '4. Usa INCONCLUSO solo si hojasCompletas es verdadero y el desarrollo legible del mismo ítem no alcanzó el objetivo.',
  '5. Usa PENDIENTE cuando: (a) el ítem no tiene resultadoEsperado, (b) el paso relevante es DUDOSA, (c) el ítem no aparece en la transcripción sin certeza de que quedó en blanco, o (d) exista ambigüedad que requiera revisión docente.',
  '6. En evidencia, cita exactamente (pagina, paso, ejercicio). En resultadoLeido copia solo la expresión matemática o el valor del paso citado, sin explicaciones ni notas de ubicación, página, paso, ejercicio o continuación. Usa null si el paso no contiene un resultado matemático. Nunca inventes páginas, pasos ni fórmulas.',
  '7. En motivo escribe de dos a cuatro frases dirigidas al estudiante. Reconoce un acierto que puedas señalar en su trabajo. Si hay un error comprobado, cita el primer paso donde ocurre, explica por qué la operación falla e indica qué debería hacer para corregirla. Si el resultado es correcto, explica qué conviene conservar. Si falta evidencia, pide una comprobación concreta y explica qué queda por verificar. Si no se puede localizar el origen del error, dilo.',
  '8. En observaciones ancla cada hallazgo al (ejercicio, pagina, paso) exacto de la transcripción. Usa ERROR_SUSTENTADO solo para errores matemáticos claros y PROCEDIMIENTO_POR_REVISAR para pasos dudosos o incompletos. Explica la regla aplicable y da una acción de revisión. Delimita las fórmulas en la prosa con dólares.',
].join(' ');

@Injectable()
export class GeminiBookletEvaluatorAdapter implements BookletComparator {
  private readonly model: string;
  private readonly apiKey?: string;
  private client?: GoogleGenAI;

  constructor(@Inject(APP_CONFIG_KEY) config: AppConfig) {
    this.model = config.referenceSolverModel;
    this.apiKey = config.geminiApiKey;
  }

  async compare(input: ComparisonInput): Promise<ComparisonResult> {
    const parentKeys = parentExerciseKeys(input.referenceEntries);
    const scoreableReference = input.referenceEntries.filter(
      (entry) => !parentKeys.has(entry.claveEjercicio),
    );

    if (scoreableReference.length === 0 || input.transcription.length === 0) {
      return {
        model: this.model,
        observations: [],
        verdicts: [],
      };
    }

    if (!this.apiKey) {
      throw new Error('Proveedor de evaluación sin credencial.');
    }

    this.client ??= new GoogleGenAI({ apiKey: this.apiKey });

    const contextPayload = {
      hojasCompletas: input.completePages,
      referencia: scoreableReference.map((entry) => ({
        ejercicioId: entry.ejercicioId,
        ejercicio: entry.ejercicio,
        resultadoEsperado: entry.criterioResultado?.resultadoEsperado ?? null,
        puntajeMaximo: entry.criterioResultado?.puntajeMaximo ?? null,
        pasosReferencia: entry.pasos,
      })),
      transcripcionEstudiante: input.transcription.map((step) => ({
        ejercicio: step.ejercicio,
        pagina: step.pagina,
        paso: step.paso,
        lectura: step.lectura,
        marcaCierre: step.marcaCierre,
        latex: step.latex,
      })),
    };

    let outputText: string | null | undefined;
    let responseModel = this.model;
    try {
      const response = await withProviderDeadline(GEMINI_REQUEST_TIMEOUT_MS, (signal) => this.client!.interactions.create({
        model: this.model,
        store: false,
        system_instruction: SYSTEM_INSTRUCTION,
        input: [
          {
            type: 'text',
            text: `Evalúa el siguiente cuadernillo usando únicamente este contexto JSON:\n${JSON.stringify(contextPayload)}`,
          },
        ],
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: EVALUATION_SCHEMA,
        },
      }, { timeout_ms: GEMINI_REQUEST_TIMEOUT_MS, fetchOptions: { signal } }));
      outputText = response.output_text;
      responseModel = response.model?.trim() || this.model;
    } catch (error) {
      SafeLogger.warn({
        operation: 'worker.comparison',
        event: 'evaluator_provider_failed',
        reason: error instanceof Error ? error.name : 'unknown_error',
      });
      throw error;
    }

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

      const verdicts: ModelItemVerdict[] = parsed.veredictos
        .filter(
          (item): item is Record<string, unknown> =>
            item !== null && typeof item === 'object',
        )
        .map((item) => {
          const rawStatus =
            typeof item.estado === 'string' ? item.estado.trim().toUpperCase() : 'PENDIENTE';
          const status =
            rawStatus === 'CORRECTO' ||
            rawStatus === 'INCORRECTO' ||
            rawStatus === 'INCONCLUSO' ||
            rawStatus === 'PENDIENTE'
              ? rawStatus
              : 'PENDIENTE';
          const rawEv =
            item.evidencia !== null && typeof item.evidencia === 'object'
              ? (item.evidencia as Record<string, unknown>)
              : null;
          const evPage = rawEv ? Number(rawEv.pagina) : NaN;
          const evStep = rawEv ? Number(rawEv.paso) : NaN;
          const ev =
            rawEv && Number.isInteger(evPage) && evPage >= 1 && Number.isInteger(evStep) && evStep >= 1
              ? {
                  pagina: evPage,
                  paso: evStep,
                  ...(typeof rawEv.ejercicio === 'string' && rawEv.ejercicio.trim()
                    ? { ejercicio: rawEv.ejercicio.trim() }
                    : {}),
                }
              : null;
          return {
            ejercicioId:
              typeof item.ejercicioId === 'string' ? item.ejercicioId.trim() : '',
            estado: status,
            motivo: typeof item.motivo === 'string' ? item.motivo.trim() : '',
            resultadoLeido:
              typeof item.resultadoLeido === 'string' &&
              item.resultadoLeido.trim().length > 0
                ? item.resultadoLeido.trim()
                : null,
            evidencia: ev,
          };
        });

      const observations: Phase1Observation[] = parsed.observaciones
        .filter(
          (item): item is Record<string, unknown> =>
            item !== null &&
            typeof item === 'object' &&
            typeof (item as Record<string, unknown>).ejercicio === 'string' &&
            typeof (item as Record<string, unknown>).pagina === 'number' &&
            typeof (item as Record<string, unknown>).paso === 'number' &&
            typeof (item as Record<string, unknown>).categoria === 'string' &&
            typeof (item as Record<string, unknown>).detalle === 'string',
        )
        .map((item) => ({
          ejercicio: (item.ejercicio as string).trim(),
          pagina: item.pagina as number,
          paso: item.paso as number,
          categoria: item.categoria as Phase1Observation['categoria'],
          detalle: (item.detalle as string).trim(),
        }));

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
