import { Inject, Injectable, Optional } from '@nestjs/common';
import { APP_CONFIG_KEY, type AppConfig } from '../../../config/app.config.js';
import {
  OBJECT_STORAGE_PORT,
  ObjectNotFoundError,
  type ObjectStoragePort,
} from '../../../storage/object-storage.port.js';
import { CompilacionInformeError } from '../../informes/application/ports/informe-pdf-generator.port.js';
import { CuadernilloPipelineService } from './cuadernillo-pipeline.service.js';
import { ResultadoCuadernilloInvalidoError } from './ports/cuadernillo-pipeline.port.js';
import {
  CUADERNILLO_STAGE_EXECUTOR_PORT,
  type CuadernilloStageExecutorPort,
  type PaginaParaEjecutor,
} from './ports/cuadernillo-stage-executor.port.js';
import {
  CUADERNILLOS_REPOSITORY_PORT,
  type CuadernillosRepositoryPort,
} from './ports/cuadernillos-repository.port.js';

export type CuadernilloJobOutcome =
  | { readonly procesado: false }
  | {
      readonly procesado: true;
      readonly trabajoId: string;
      readonly cuadernilloId: string;
      readonly estadoFinal:
        'CONSOLIDADO' | 'REQUIERE_REVISION' | 'FALLIDO' | 'DESCARTADO';
    };

function sanitizeMensaje(raw: string, fallback: string): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  if (!clean) {
    return fallback;
  }
  return clean.slice(0, 240);
}

@Injectable()
export class CuadernillosWorkerService {
  constructor(
    @Inject(CUADERNILLOS_REPOSITORY_PORT)
    private readonly repository: CuadernillosRepositoryPort,
    @Inject(OBJECT_STORAGE_PORT)
    private readonly objectStorage: ObjectStoragePort,
    @Inject(APP_CONFIG_KEY)
    private readonly config: AppConfig,
    @Optional()
    @Inject(CUADERNILLO_STAGE_EXECUTOR_PORT)
    private readonly executor: CuadernilloStageExecutorPort | null = null,
    @Optional() private readonly pipeline?: CuadernilloPipelineService,
  ) {}

  async procesarSiguienteTrabajo(
    now: Date = new Date(),
  ): Promise<CuadernilloJobOutcome> {
    const usarPipeline = !this.executor && this.pipeline?.habilitado === true;
    if (!this.executor && !usarPipeline) {
      return { procesado: false };
    }

    const claimed = this.repository.reclamarSiguienteTrabajoCuadernillo(
      now.toISOString(),
      this.config.workerLeaseSeconds,
      usarPipeline,
    );
    if (!claimed) {
      return { procesado: false };
    }

    const heartbeatIntervalMs = Math.max(
      1_000,
      Math.floor((this.config.workerLeaseSeconds * 1000) / 3),
    );
    let leaseLost = false;
    const heartbeatTimer = setInterval(() => {
      try {
        const renewed = this.repository.renovarLeaseTrabajoCuadernillo(
          claimed.trabajoId,
          claimed.leaseToken,
          this.config.workerLeaseSeconds,
          new Date().toISOString(),
        );
        if (!renewed) {
          leaseLost = true;
          clearInterval(heartbeatTimer);
        }
      } catch {
        // Reintenta en el siguiente pulso si SQLite esta ocupado.
      }
    }, heartbeatIntervalMs);
    heartbeatTimer.unref();

    try {
      if (usarPipeline) {
        const estadoFinal = await this.pipeline!.procesar(
          claimed,
          () => leaseLost,
        );
        return {
          procesado: true,
          trabajoId: claimed.trabajoId,
          cuadernilloId: claimed.cuadernilloId,
          estadoFinal,
        };
      }
      const paginasCargadas: PaginaParaEjecutor[] = [];
      for (const pagina of claimed.paginas) {
        const bytes = await this.objectStorage.getObjectBytes(
          pagina.claveAlmacenamiento,
        );
        paginasCargadas.push({
          numero: pagina.numero,
          mimeType: pagina.mimeType,
          bytes,
        });
      }

      const stageResult = await this.executor!.ejecutarEtapa({
        version: claimed.version,
        paginas: paginasCargadas,
      });

      if (leaseLost) {
        return {
          procesado: true,
          trabajoId: claimed.trabajoId,
          cuadernilloId: claimed.cuadernilloId,
          estadoFinal: 'DESCARTADO',
        };
      }

      const finishIso = new Date().toISOString();

      if (stageResult.resultado === 'TRANSCRIPCION_LISTA') {
        const applied = this.repository.consolidarTranscripcionCuadernillo({
          trabajoId: claimed.trabajoId,
          leaseToken: claimed.leaseToken,
          cuadernilloId: claimed.cuadernilloId,
          examenId: claimed.examenId,
          transcripcion: stageResult.transcripcion,
          ahoraIso: finishIso,
        });
        return {
          procesado: true,
          trabajoId: claimed.trabajoId,
          cuadernilloId: claimed.cuadernilloId,
          estadoFinal: applied ? 'CONSOLIDADO' : 'DESCARTADO',
        };
      }

      if (stageResult.resultado === 'REQUIERE_REVISION') {
        const applied =
          this.repository.marcarTrabajoCuadernilloRequiereRevision({
            trabajoId: claimed.trabajoId,
            leaseToken: claimed.leaseToken,
            cuadernilloId: claimed.cuadernilloId,
            codigo: stageResult.codigo,
            mensaje: sanitizeMensaje(
              stageResult.mensaje,
              'El cuadernillo requiere revision docente.',
            ),
            reintentable: stageResult.reintentable === true,
            transcripcion: stageResult.transcripcion,
            observaciones: stageResult.observaciones,
            ahoraIso: finishIso,
          });
        return {
          procesado: true,
          trabajoId: claimed.trabajoId,
          cuadernilloId: claimed.cuadernilloId,
          estadoFinal: applied ? 'REQUIERE_REVISION' : 'DESCARTADO',
        };
      }

      const applied = this.repository.marcarTrabajoCuadernilloFallido({
        trabajoId: claimed.trabajoId,
        leaseToken: claimed.leaseToken,
        cuadernilloId: claimed.cuadernilloId,
        codigo: stageResult.codigo ?? 'DEPENDENCIA_TEMPORAL',
        mensaje: sanitizeMensaje(
          stageResult.mensaje,
          'Fallo temporal al procesar el cuadernillo.',
        ),
        intentos: claimed.intentos,
        maxIntentos: claimed.maxIntentos,
        ahoraIso: finishIso,
      });

      return {
        procesado: true,
        trabajoId: claimed.trabajoId,
        cuadernilloId: claimed.cuadernilloId,
        estadoFinal: applied ? 'FALLIDO' : 'DESCARTADO',
      };
    } catch (error) {
      if (leaseLost) {
        return {
          procesado: true,
          trabajoId: claimed.trabajoId,
          cuadernilloId: claimed.cuadernilloId,
          estadoFinal: 'DESCARTADO',
        };
      }

      const codigo =
        error instanceof CompilacionInformeError
          ? 'COMPILACION_FALLIDA'
          : error instanceof ResultadoCuadernilloInvalidoError
            ? 'RESULTADO_INVALIDO'
            : 'DEPENDENCIA_TEMPORAL';
      const mensaje =
        codigo === 'COMPILACION_FALLIDA'
          ? 'No se pudo compilar el informe de revisión docente.'
          : codigo === 'RESULTADO_INVALIDO'
            ? 'El resultado de la etapa no tiene un formato válido.'
            : error instanceof ObjectNotFoundError
              ? 'No fue posible leer una pagina original del cuadernillo desde almacenamiento.'
              : 'Ocurrio un fallo temporal al procesar el cuadernillo.';

      const applied = this.repository.marcarTrabajoCuadernilloFallido({
        trabajoId: claimed.trabajoId,
        leaseToken: claimed.leaseToken,
        cuadernilloId: claimed.cuadernilloId,
        codigo,
        mensaje,
        intentos: claimed.intentos,
        maxIntentos: claimed.maxIntentos,
        ahoraIso: new Date().toISOString(),
      });

      return {
        procesado: true,
        trabajoId: claimed.trabajoId,
        cuadernilloId: claimed.cuadernilloId,
        estadoFinal: applied ? 'FALLIDO' : 'DESCARTADO',
      };
    } finally {
      clearInterval(heartbeatTimer);
    }
  }
}
