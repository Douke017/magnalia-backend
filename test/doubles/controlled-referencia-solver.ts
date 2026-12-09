import {
  ReferenciaProveedorTemporalError,
  ReferenciaResultadoInvalidoError,
  type ReferenciaSolverPort,
  type ResolverEnunciadoInput,
  type ResolverEnunciadoOutput,
} from '../../src/modules/examenes/application/ports/referencia-solver.port.js';
import type { EjercicioReferencia } from '../../src/modules/examenes/application/types/examenes.types.js';

export type ControlledSolverAction =
  | {
      readonly kind: 'COMPLETA';
      readonly modelo?: string;
      readonly ejercicios: readonly EjercicioReferencia[];
      readonly onCall?: (input: ResolverEnunciadoInput) => Promise<void> | void;
    }
  | {
      readonly kind: 'INCOMPLETA';
      readonly modelo?: string;
      readonly mensaje: string;
    }
  | {
      readonly kind: 'DEPENDENCIA_TEMPORAL';
      readonly mensaje?: string;
    }
  | {
      readonly kind: 'RESULTADO_INVALIDO';
      readonly mensaje?: string;
    };

export const DEFAULT_CONTROLLED_EJERCICIOS: readonly EjercicioReferencia[] = [
  {
    ejercicio: 'Ejercicio 1',
    pasos: [
      { numero: 1, latex: '\\int_0^1 x^2\\,dx = \\left.\\frac{x^3}{3}\\right|_0^1' },
      { numero: 2, latex: '= \\frac{1}{3}' },
    ],
  },
];

export class ControlledReferenciaSolver implements ReferenciaSolverPort {
  private readonly queue: ControlledSolverAction[] = [];
  public calls: ResolverEnunciadoInput[] = [];

  enqueue(action: ControlledSolverAction): void {
    this.queue.push(action);
  }

  reset(): void {
    this.queue.length = 0;
    this.calls = [];
  }

  async resolverEnunciado(
    input: ResolverEnunciadoInput,
  ): Promise<ResolverEnunciadoOutput> {
    this.calls.push(input);
    const action = this.queue.shift() ?? {
      kind: 'COMPLETA',
      modelo: 'gemini-4-hydrogen-controlled',
      ejercicios: DEFAULT_CONTROLLED_EJERCICIOS,
    };

    if (action.kind === 'DEPENDENCIA_TEMPORAL') {
      throw new ReferenciaProveedorTemporalError(
        action.mensaje ??
          'El proveedor de referencia fallo temporalmente en la prueba controlada.',
      );
    }

    if (action.kind === 'RESULTADO_INVALIDO') {
      throw new ReferenciaResultadoInvalidoError(
        action.mensaje ?? 'Salida estructurada invalida en prueba controlada.',
      );
    }

    if (action.kind === 'INCOMPLETA') {
      return {
        estado: 'INCOMPLETA',
        modelo: action.modelo ?? 'gemini-4-hydrogen-controlled',
        mensaje: action.mensaje,
      };
    }

    if (action.onCall) {
      await action.onCall(input);
    }

    return {
      estado: 'COMPLETA',
      modelo: action.modelo ?? 'gemini-4-hydrogen-controlled',
      ejercicios: action.ejercicios,
    };
  }
}
