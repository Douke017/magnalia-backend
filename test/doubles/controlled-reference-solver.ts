import {
  ReferenceProviderUnavailableError,
  InvalidReferenceResultError,
  type ReferenceSolverPort,
  type SolveStatementInput,
  type SolveStatementOutput,
} from '../../src/modules/exams/application/ports/reference-solver.port.js';
import type { ReferenceExercise } from '../../src/modules/exams/application/types/exams.types.js';

export type ControlledSolverAction =
  | {
      readonly kind: 'COMPLETA';
      readonly modelo?: string;
      readonly ejercicios: readonly ReferenceExercise[];
      readonly onCall?: (input: SolveStatementInput) => Promise<void> | void;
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

export const DEFAULT_CONTROLLED_EXERCISES: readonly ReferenceExercise[] = [
  {
    ejercicio: 'Ejercicio 1',
    pasos: [
      { numero: 1, latex: '\\int_0^1 x^2\\,dx = \\left.\\frac{x^3}{3}\\right|_0^1' },
      { numero: 2, latex: '= \\frac{1}{3}' },
    ],
  },
];

export class ControlledReferenceSolver implements ReferenceSolverPort {
  private readonly queue: ControlledSolverAction[] = [];
  public calls: SolveStatementInput[] = [];

  enqueue(action: ControlledSolverAction): void {
    this.queue.push(action);
  }

  reset(): void {
    this.queue.length = 0;
    this.calls = [];
  }

  async solveStatement(
    input: SolveStatementInput,
  ): Promise<SolveStatementOutput> {
    this.calls.push(input);
    const action = this.queue.shift() ?? {
      kind: 'COMPLETA',
      modelo: 'gemini-4-hydrogen-controlled',
      ejercicios: DEFAULT_CONTROLLED_EXERCISES,
    };

    if (action.kind === 'DEPENDENCIA_TEMPORAL') {
      throw new ReferenceProviderUnavailableError(
        action.mensaje ??
          'El proveedor de referencia fallo temporalmente en la prueba controlada.',
      );
    }

    if (action.kind === 'RESULTADO_INVALIDO') {
      throw new InvalidReferenceResultError(
        action.mensaje ?? 'Salida estructurada invalida en prueba controlada.',
      );
    }

    if (action.kind === 'INCOMPLETA') {
      return {
        status: 'INCOMPLETA',
        model: action.modelo ?? 'gemini-4-hydrogen-controlled',
        message: action.mensaje,
      };
    }

    if (action.onCall) {
      await action.onCall(input);
    }

    return {
      status: 'COMPLETA',
      model: action.modelo ?? 'gemini-4-hydrogen-controlled',
      exercises: action.ejercicios,
    };
  }
}
