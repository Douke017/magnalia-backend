import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { configureApplication } from './bootstrap.js';
import { SafeLogger } from './common/logging/safe-logger.js';

async function bootstrap(): Promise<void> {
  try {
    const app = await NestFactory.create(AppModule, {
      logger: ['error', 'warn'],
    });
    const config = configureApplication(app);
    app.enableShutdownHooks();
    await app.listen(config.port);

    SafeLogger.info({
      operation: 'bootstrap',
      event: 'server_started',
      port: config.port,
      provider: 'google',
    });
  } catch (error) {
    const diagnostic =
      error instanceof Error
        ? error.message
        : 'Error desconocido durante el arranque del servidor.';

    SafeLogger.error({
      operation: 'bootstrap',
      event: 'startup_failed',
      reason: diagnostic,
    });
    process.exit(1);
  }
}

void bootstrap();
