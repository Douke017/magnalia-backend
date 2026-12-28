import { exerciseIdentity } from '../../src/common/validation/exercise-identity.js';
import type {
  BookletComparator,
  ComparisonInput,
  ComparisonResult,
  ModelItemVerdict,
} from '../../src/modules/verification-harness/application/ports/verification.port.js';
import type { Phase1Observation } from '../../src/modules/booklets/application/types/booklets.types.js';

export type ControlledComparisonHandler = (
  input: ComparisonInput,
) => ComparisonResult | Promise<ComparisonResult>;

export class ControlledComparison implements BookletComparator {
  readonly calls: ComparisonInput[] = [];
  nextHandler: ControlledComparisonHandler | null = null;

  async compare(input: ComparisonInput): Promise<ComparisonResult> {
    this.calls.push(input);
    if (this.nextHandler) {
      return this.nextHandler(input);
    }

    const observations: Phase1Observation[] = [];
    for (const step of input.transcription) {
      if (step.lectura === 'DUDOSA' || step.latex === null) continue;
      const identity = exerciseIdentity(step.ejercicio);
      if (identity.ambiguous) {
        observations.push({
          ejercicio: step.ejercicio,
          pagina: step.pagina,
          paso: step.paso,
          categoria: 'PROCEDIMIENTO_POR_REVISAR',
          detalle: 'La etiqueta del inciso es ambigua. Revise la asociación con la referencia.',
        });
        continue;
      }
      if (step.latex.includes('2+2=5') || step.latex.includes('2+3=6')) {
        observations.push({
          ejercicio: step.ejercicio,
          pagina: step.pagina,
          paso: step.paso,
          categoria: 'ERROR_SUSTENTADO',
          detalle: 'La igualdad aritmética no se cumple en el paso revisado.',
        });
      } else if (
        step.latex.includes('\\text{') ||
        step.latex.includes('Método alternativo') ||
        step.latex.includes('sustitucion') ||
        step.latex === 'x=z+1'
      ) {
        observations.push({
          ejercicio: step.ejercicio,
          pagina: step.pagina,
          paso: step.paso,
          categoria: 'PROCEDIMIENTO_POR_REVISAR',
          detalle: 'Procedimiento alternativo por revisar por el docente.',
        });
      }
    }

    const verdicts: ModelItemVerdict[] = input.referenceEntries
      .filter((entry) => entry.criterioResultado !== null)
      .map((entry): ModelItemVerdict => {
        const expected = entry.criterioResultado!.resultadoEsperado.trim();
        const matchingSteps = input.transcription.filter(
          (step) => exerciseIdentity(step.ejercicio).key === entry.claveEjercicio,
        );
        const lastStep =
          matchingSteps.find((s) => s.marcaCierre === 'RESPUESTA') ??
          matchingSteps.at(-1);
        if (!lastStep) {
          return {
            ejercicioId: entry.ejercicioId,
            estado: 'PENDIENTE',
            motivo: 'Sin pasos transcritos para este ítem.',
            resultadoLeido: null,
            evidencia: null,
          };
        }
        if (lastStep.lectura === 'DUDOSA' || lastStep.latex === null) {
          return {
            ejercicioId: entry.ejercicioId,
            estado: 'PENDIENTE',
            motivo: 'Paso con lectura dudosa.',
            resultadoLeido: null,
            evidencia: {
              pagina: lastStep.pagina,
              paso: lastStep.paso,
              ejercicio: lastStep.ejercicio,
            },
          };
        }
        const raw = lastStep.latex.trim();
        const ev = {
          pagina: lastStep.pagina,
          paso: lastStep.paso,
          ejercicio: lastStep.ejercicio,
        };
        if (
          raw === expected ||
          raw.endsWith(`=${expected}`) ||
          (expected === '1/2' && raw === 'x=0.5') ||
          (expected === '2/4' && raw === 'x=0.5')
        ) {
          return {
            ejercicioId: entry.ejercicioId,
            estado: 'CORRECTO',
            motivo: 'El resultado final equivale al esperado.',
            resultadoLeido: raw,
            evidencia: ev,
          };
        }
        if (lastStep.marcaCierre === 'LIMITE_VISIBLE') {
          return {
            ejercicioId: entry.ejercicioId,
            estado: input.completePages ? 'INCONCLUSO' : 'PENDIENTE',
            motivo: input.completePages
              ? 'El desarrollo quedó inconcluso.'
              : 'Falta confirmar todas las hojas.',
            resultadoLeido: raw,
            evidencia: ev,
          };
        }
        return {
          ejercicioId: entry.ejercicioId,
          estado: 'INCORRECTO',
          motivo: 'El resultado final no coincide con el esperado.',
          resultadoLeido: raw,
          evidencia: ev,
        };
      });

    return {
      model: 'controlled-evaluator-test',
      observations,
      verdicts,
    };
  }
}
