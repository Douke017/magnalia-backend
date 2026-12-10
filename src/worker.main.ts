import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { SafeLogger } from './common/logging/safe-logger.js';
import { APP_CONFIG_KEY, type AppConfig } from './config/app.config.js';
import { CuadernillosWorkerService } from './modules/cuadernillos/application/cuadernillos-worker.service.js';
import { ReferenciaWorkerService } from './modules/examenes/application/referencia-worker.service.js';

const RECONCILE_EVERY_MS = 60_000;

function sleepUntilOrAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function runWorker(): Promise<void> {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });

  const config = app.get<AppConfig>(APP_CONFIG_KEY);
  const referencias = app.get(ReferenciaWorkerService);
  const cuadernillos = app.get(CuadernillosWorkerService);

  const stopController = new AbortController();
  const requestStop = () => {
    if (!stopController.signal.aborted) {
      stopController.abort();
    }
  };
  process.on('SIGINT', requestStop);
  process.on('SIGTERM', requestStop);

  SafeLogger.info({
    operacion: 'worker.bootstrap',
    evento: 'trabajador_iniciado',
  });

  let lastReconcileAt = 0;

  try {
    while (!stopController.signal.aborted) {
      const nowMs = Date.now();
      if (
        !stopController.signal.aborted &&
        nowMs - lastReconcileAt >= RECONCILE_EVERY_MS
      ) {
        lastReconcileAt = nowMs;
        const cleaned = await referencias.reconciliarObjetosPendientes();
        if (cleaned > 0) {
          SafeLogger.info({
            operacion: 'worker.reconciliacion',
            evento: 'objetos_pendientes_limpiados',
            motivo: `cleaned=${cleaned}`,
          });
        }
      }

      const referencia = await referencias.procesarSiguienteTrabajo();
      if (referencia.procesado) {
        SafeLogger.info({
          operacion: 'worker.referencia',
          evento: 'trabajo_procesado',
          motivo: referencia.estadoFinal,
        });
      }

      if (stopController.signal.aborted) break;

      const cuadernillo = await cuadernillos.procesarSiguienteTrabajo();
      if (cuadernillo.procesado) {
        SafeLogger.info({
          operacion: 'worker.cuadernillo',
          evento: 'trabajo_procesado',
          motivo: cuadernillo.estadoFinal,
        });
      }

      if (!referencia.procesado && !cuadernillo.procesado) {
        await sleepUntilOrAbort(
          config.workerPollIntervalMs,
          stopController.signal,
        );
      }
    }
  } finally {
    process.off('SIGINT', requestStop);
    process.off('SIGTERM', requestStop);
    await app.close();
  }
}

runWorker().catch((error: unknown) => {
  const diagnostic =
    error instanceof Error
      ? error.message
      : 'Error desconocido en el trabajador de procesamiento.';
  SafeLogger.error({
    operacion: 'worker.bootstrap',
    evento: 'trabajador_fallido',
    motivo: diagnostic,
  });
  process.exit(1);
});
