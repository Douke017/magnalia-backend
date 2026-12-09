import type { CodigoIncidenciaProceso } from '../../src/common/constants/app.constants.js';
import type {
  CuadernilloStageExecutorPort,
  EjecutarEtapaCuadernilloInput,
  ResultadoEtapaCuadernillo,
} from '../../src/modules/cuadernillos/application/ports/cuadernillo-stage-executor.port.js';
import type {
  ObservacionFase1,
  PasoTranscrito,
} from '../../src/modules/cuadernillos/application/types/cuadernillos.types.js';

export type ControlledCuadernilloOutcome =
  | {
      readonly kind: 'TRANSCRIPCION_LISTA';
      readonly transcripcion: readonly PasoTranscrito[];
      readonly onCall?: (
        input: EjecutarEtapaCuadernilloInput,
      ) => Promise<void> | void;
    }
  | {
      readonly kind: 'REQUIERE_REVISION';
      readonly codigo: CodigoIncidenciaProceso;
      readonly mensaje: string;
      readonly reintentable?: boolean;
      readonly transcripcion?: readonly PasoTranscrito[];
      readonly observaciones?: readonly ObservacionFase1[];
      readonly onCall?: (
        input: EjecutarEtapaCuadernilloInput,
      ) => Promise<void> | void;
    }
  | {
      readonly kind: 'FALLO_TEMPORAL';
      readonly codigo?: CodigoIncidenciaProceso;
      readonly mensaje: string;
      readonly onCall?: (
        input: EjecutarEtapaCuadernilloInput,
      ) => Promise<void> | void;
    }
  | {
      readonly kind: 'THROW';
      readonly error: Error;
      readonly onCall?: (
        input: EjecutarEtapaCuadernilloInput,
      ) => Promise<void> | void;
    };

export class ControlledCuadernilloExecutor
  implements CuadernilloStageExecutorPort
{
  private readonly queue: ControlledCuadernilloOutcome[] = [];
  public readonly receivedInputs: EjecutarEtapaCuadernilloInput[] = [];

  enqueue(outcome: ControlledCuadernilloOutcome): void {
    this.queue.push(outcome);
  }

  async ejecutarEtapa(
    input: EjecutarEtapaCuadernilloInput,
  ): Promise<ResultadoEtapaCuadernillo> {
    this.receivedInputs.push(input);
    const next = this.queue.shift();
    if (!next) {
      return {
        resultado: 'TRANSCRIPCION_LISTA',
        transcripcion: [
          {
            ejercicio: 'Ejercicio 1',
            pagina: input.paginas[0]?.numero ?? 1,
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
    if (next.kind === 'FALLO_TEMPORAL') {
      return {
        resultado: 'FALLO_TEMPORAL',
        codigo: next.codigo,
        mensaje: next.mensaje,
      };
    }
    if (next.kind === 'REQUIERE_REVISION') {
      return {
        resultado: 'REQUIERE_REVISION',
        codigo: next.codigo,
        mensaje: next.mensaje,
        reintentable: next.reintentable,
        transcripcion: next.transcripcion,
        observaciones: next.observaciones,
      };
    }
    return {
      resultado: 'TRANSCRIPCION_LISTA',
      transcripcion: next.transcripcion,
    };
  }
}
