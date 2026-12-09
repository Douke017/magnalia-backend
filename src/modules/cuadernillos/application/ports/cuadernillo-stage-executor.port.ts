import type { CodigoIncidenciaProceso } from '../../../../common/constants/app.constants.js';
import type { PaginaMimeType } from '../../../../common/validation/file-magic.js';
import type {
  ObservacionFase1,
  PasoTranscrito,
} from '../types/cuadernillos.types.js';

export const CUADERNILLO_STAGE_EXECUTOR_PORT = Symbol(
  'CUADERNILLO_STAGE_EXECUTOR_PORT',
);

export interface PaginaParaEjecutor {
  readonly numero: number;
  readonly mimeType: PaginaMimeType;
  readonly bytes: Buffer;
}

export interface EjecutarEtapaCuadernilloInput {
  readonly version: number;
  readonly paginas: readonly PaginaParaEjecutor[];
}

export type ResultadoEtapaCuadernillo =
  | {
      readonly resultado: 'TRANSCRIPCION_LISTA';
      readonly transcripcion: readonly PasoTranscrito[];
    }
  | {
      readonly resultado: 'REQUIERE_REVISION';
      readonly codigo: CodigoIncidenciaProceso;
      readonly mensaje: string;
      readonly reintentable?: boolean;
      readonly transcripcion?: readonly PasoTranscrito[];
      readonly observaciones?: readonly ObservacionFase1[];
    }
  | {
      readonly resultado: 'FALLO_TEMPORAL';
      readonly codigo?: CodigoIncidenciaProceso;
      readonly mensaje: string;
    };

export interface CuadernilloStageExecutorPort {
  ejecutarEtapa(
    input: EjecutarEtapaCuadernilloInput,
  ): Promise<ResultadoEtapaCuadernillo>;
}
