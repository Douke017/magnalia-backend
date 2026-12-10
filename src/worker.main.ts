import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { SafeLogger } from './common/logging/safe-logger.js';
import { APP_CONFIG_KEY, type AppConfig } from './config/app.config.js';
import { BookletsWorkerService } from './modules/booklets/application/booklets-worker.service.js';
import { ReferenceWorkerService } from './modules/exams/application/reference-worker.service.js';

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
  const references = app.get(ReferenceWorkerService);
  const booklets = app.get(BookletsWorkerService);

  const stopController = new AbortController();
  const requestStop = () => {
    if (!stopController.signal.aborted) {
      stopController.abort();
    }
  };
  process.on('SIGINT', requestStop);
  process.on('SIGTERM', requestStop);

  SafeLogger.info({
    operation: 'worker.bootstrap',
    event: 'worker_started',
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
        const cleaned = await references.reconcilePendingObjects();
        if (cleaned > 0) {
          SafeLogger.info({
            operation: 'worker.reconciliation',
            event: 'pending_objects_cleaned',
            reason: `cleaned=${cleaned}`,
          });
        }
      }

      const reference = await references.processNextJob();
      if (reference.processed) {
        SafeLogger.info({
          operation: 'worker.reference',
          event: 'job_processed',
          reason: reference.finalStatus,
        });
      }

      if (stopController.signal.aborted) break;

      const booklet = await booklets.processNextJob();
      if (booklet.processed) {
        SafeLogger.info({
          operation: 'worker.booklet',
          event: 'job_processed',
          reason: booklet.finalStatus,
        });
      }

      if (!reference.processed && !booklet.processed) {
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
    operation: 'worker.bootstrap',
    event: 'worker_failed',
    reason: diagnostic,
  });
  process.exit(1);
});
