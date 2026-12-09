import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG_KEY, type AppConfig } from '../../../config/app.config.js';
import {
  OBJECT_STORAGE_PORT,
  ObjectNotFoundError,
  type ObjectStoragePort,
  ObjectStorageUnavailableError,
} from '../../../storage/object-storage.port.js';
import {
  EXAMENES_REPOSITORY_PORT,
  type ExamenesRepositoryPort,
} from './ports/examenes-repository.port.js';
import {
  REFERENCIA_SOLVER_PORT,
  ReferenciaProveedorTemporalError,
  ReferenciaResultadoInvalidoError,
  type ReferenciaSolverPort,
} from './ports/referencia-solver.port.js';
import { sanitizeIncidenciaMensaje } from './referencia-validator.js';

export type ProcesarTrabajoReferenciaResultado =
  | { readonly procesado: false }
  | {
      readonly procesado: true;
      readonly trabajoId: string;
      readonly examenId: string;
      readonly estadoFinal: 'LISTA' | 'REQUIERE_REVISION' | 'FALLIDA' | 'DESCARTADO';
    };

@Injectable()
export class ReferenciaWorkerService {
  constructor(
    @Inject(EXAMENES_REPOSITORY_PORT)
    private readonly repository: ExamenesRepositoryPort,
    @Inject(OBJECT_STORAGE_PORT)
    private readonly objectStorage: ObjectStoragePort,
    @Inject(REFERENCIA_SOLVER_PORT)
    private readonly solver: ReferenciaSolverPort,
    @Inject(APP_CONFIG_KEY)
    private readonly config: AppConfig,
  ) {}

  async procesarSiguienteTrabajo(
    now: Date = new Date(),
  ): Promise<ProcesarTrabajoReferenciaResultado> {
    const claimed = this.repository.reclamarSiguienteTrabajoReferencia(
      now.toISOString(),
      this.config.workerLeaseSeconds,
    );
    if (!claimed) {
      return { procesado: false };
    }

    let leaseLost = false;
    const heartbeatIntervalMs = Math.max(
      1000,
      Math.floor((this.config.workerLeaseSeconds * 1000) / 3),
    );
    const heartbeatTimer = setInterval(() => {
      try {
        const renewed = this.repository.renovarLeaseTrabajo(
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
        leaseLost = true;
        clearInterval(heartbeatTimer);
      }
    }, heartbeatIntervalMs);
    heartbeatTimer.unref();

    try {
      const bytes = await this.objectStorage.getObjectBytes(
        claimed.claveAlmacenamiento,
      );

      const solved = await this.solver.resolverEnunciado({
        bytes,
        mimeType: claimed.mimeType,
        puntajeMaximo: claimed.puntajeMaximo,
      });

      if (leaseLost) {
        return {
          procesado: true,
          trabajoId: claimed.trabajoId,
          examenId: claimed.examenId,
          estadoFinal: 'DESCARTADO',
        };
      }

      if (solved.estado === 'INCOMPLETA') {
        const applied = this.repository.marcarTrabajoReferenciaIncompleta({
          trabajoId: claimed.trabajoId,
          leaseToken: claimed.leaseToken,
          examenId: claimed.examenId,
          mensaje: sanitizeIncidenciaMensaje(
            solved.mensaje,
            'El enunciado resulta incompleto o ilegible y requiere revision docente.',
          ),
          ahoraIso: new Date().toISOString(),
        });
        return {
          procesado: true,
          trabajoId: claimed.trabajoId,
          examenId: claimed.examenId,
          estadoFinal: applied ? 'REQUIERE_REVISION' : 'DESCARTADO',
        };
      }

      const applied = this.repository.completarTrabajoReferenciaLista({
        trabajoId: claimed.trabajoId,
        leaseToken: claimed.leaseToken,
        examenId: claimed.examenId,
        referenciaId: randomUUID(),
        objetoEnunciadoId: claimed.objetoEnunciadoId,
        enunciadoSha256: claimed.enunciadoSha256,
        modelo: solved.modelo.trim() || this.config.referenceSolverModel,
        ejercicios: solved.ejercicios,
        ahoraIso: new Date().toISOString(),
      });

      return {
        procesado: true,
        trabajoId: claimed.trabajoId,
        examenId: claimed.examenId,
        estadoFinal: applied ? 'LISTA' : 'DESCARTADO',
      };
    } catch (error) {
      if (leaseLost) {
        return {
          procesado: true,
          trabajoId: claimed.trabajoId,
          examenId: claimed.examenId,
          estadoFinal: 'DESCARTADO',
        };
      }

      if (error instanceof ReferenciaResultadoInvalidoError) {
        const applied = this.repository.marcarTrabajoReferenciaFallida({
          trabajoId: claimed.trabajoId,
          leaseToken: claimed.leaseToken,
          examenId: claimed.examenId,
          codigo: 'RESULTADO_INVALIDO',
          mensaje: sanitizeIncidenciaMensaje(
            error.message,
            'La salida del modelo no cumple la estructura esperada.',
          ),
          intentos: claimed.intentos,
          maxIntentos: claimed.maxIntentos,
          ahoraIso: new Date().toISOString(),
        });
        return {
          procesado: true,
          trabajoId: claimed.trabajoId,
          examenId: claimed.examenId,
          estadoFinal: applied ? 'FALLIDA' : 'DESCARTADO',
        };
      }

      const mensajeTemporal =
        error instanceof ObjectStorageUnavailableError ||
        error instanceof ObjectNotFoundError
          ? 'No fue posible leer el enunciado privado desde almacenamiento.'
          : error instanceof ReferenciaProveedorTemporalError
            ? sanitizeIncidenciaMensaje(
                error.message,
                'El proveedor de referencia no esta disponible temporalmente.',
              )
            : 'Ocurrio un fallo temporal al generar la solucion de referencia.';

      const applied = this.repository.marcarTrabajoReferenciaFallida({
        trabajoId: claimed.trabajoId,
        leaseToken: claimed.leaseToken,
        examenId: claimed.examenId,
        codigo: 'DEPENDENCIA_TEMPORAL',
        mensaje: mensajeTemporal,
        intentos: claimed.intentos,
        maxIntentos: claimed.maxIntentos,
        ahoraIso: new Date().toISOString(),
      });

      return {
        procesado: true,
        trabajoId: claimed.trabajoId,
        examenId: claimed.examenId,
        estadoFinal: applied ? 'FALLIDA' : 'DESCARTADO',
      };
    } finally {
      clearInterval(heartbeatTimer);
    }
  }

  async reconciliarObjetosPendientes(
    now: Date = new Date(),
    maxAgeSeconds: number = this.config.pendingObjectReconcileAgeSeconds,
    limit: number = 50,
  ): Promise<number> {
    const ahoraIso = now.toISOString();
    const cutoffIso = new Date(
      now.getTime() - maxAgeSeconds * 1000,
    ).toISOString();
    const claimed = this.repository.reclamarObjetosPendientesParaLimpieza(
      cutoffIso,
      ahoraIso,
      limit,
    );
    let cleaned = 0;

    for (const candidate of claimed) {
      try {
        await this.objectStorage.deleteObject(candidate.claveAlmacenamiento);
        if (candidate.yaReclamado) {
          this.repository.marcarObjetoEliminado(
            candidate.id,
            candidate.reconciliacionEn,
          );
        }
        cleaned += 1;
      } catch {
        // Permanece reclamado (reconciliacion_en != NULL) bloqueando confirmaciones tardias
        // y se reintentara borrar tras el siguiente intervalo de reconciliacion.
      }
    }

    return cleaned;
  }
}
