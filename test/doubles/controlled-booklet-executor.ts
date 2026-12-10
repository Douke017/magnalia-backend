import type { ProcessingIssueCode } from '../../src/common/constants/app.constants.js';
import type {
  BookletStageExecutorPort,
  ExecuteBookletStageInput,
  BookletStageResult,
} from '../../src/modules/booklets/application/ports/booklet-stage-executor.port.js';
import type {
  Phase1Observation,
  TranscribedStep,
} from '../../src/modules/booklets/application/types/booklets.types.js';

export type ControlledBookletOutcome =
  | {
      readonly kind: 'transcription_ready';
      readonly transcripcion: readonly TranscribedStep[];
      readonly onCall?: (
        input: ExecuteBookletStageInput,
      ) => Promise<void> | void;
    }
  | {
      readonly kind: 'REQUIERE_REVISION';
      readonly codigo: ProcessingIssueCode;
      readonly mensaje: string;
      readonly reintentable?: boolean;
      readonly transcripcion?: readonly TranscribedStep[];
      readonly observaciones?: readonly Phase1Observation[];
      readonly onCall?: (
        input: ExecuteBookletStageInput,
      ) => Promise<void> | void;
    }
  | {
      readonly kind: 'temporary_failure';
      readonly codigo?: ProcessingIssueCode;
      readonly mensaje: string;
      readonly onCall?: (
        input: ExecuteBookletStageInput,
      ) => Promise<void> | void;
    }
  | {
      readonly kind: 'THROW';
      readonly error: Error;
      readonly onCall?: (
        input: ExecuteBookletStageInput,
      ) => Promise<void> | void;
    };

export class ControlledBookletExecutor
  implements BookletStageExecutorPort
{
  private readonly queue: ControlledBookletOutcome[] = [];
  public readonly receivedInputs: ExecuteBookletStageInput[] = [];

  enqueue(outcome: ControlledBookletOutcome): void {
    this.queue.push(outcome);
  }

  async executeStage(
    input: ExecuteBookletStageInput,
  ): Promise<BookletStageResult> {
    this.receivedInputs.push(input);
    const next = this.queue.shift();
    if (!next) {
      return {
        result: 'transcription_ready',
        transcription: [
          {
            ejercicio: 'Ejercicio 1',
            pagina: input.pages[0]?.number ?? 1,
            paso: 1,
            latex: 'x + 1 = 2',
            lectura: 'LEGIBLE',
          },
        ],
      };
    }

    if (next.onCall) {
      await next.onCall(input);
    }

    if (next.kind === 'THROW') {
      throw next.error;
    }
    if (next.kind === 'temporary_failure') {
      return {
        result: 'temporary_failure',
        code: next.codigo,
        message: next.mensaje,
      };
    }
    if (next.kind === 'REQUIERE_REVISION') {
      return {
        result: 'REQUIERE_REVISION',
        code: next.codigo,
        message: next.mensaje,
        retryable: next.reintentable,
        transcription: next.transcripcion,
        observations: next.observaciones,
      };
    }
    return {
      result: 'transcription_ready',
      transcription: next.transcripcion,
    };
  }
}
