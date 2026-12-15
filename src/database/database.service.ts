import { Inject, Injectable, OnApplicationShutdown } from '@nestjs/common';
import { APP_CONFIG_KEY } from '../config/app.config.js';
import type { AppConfig } from '../config/app.config.js';
import { openPostgresPool, SqlConnection } from './sql-connection.js';

export function isDatabaseTemporarilyUnavailable(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  return (
    typeof code === 'string' &&
    (code.startsWith('08') ||
      [
        '40001',
        '40P01',
        '53300',
        '55P03',
        '57014',
        '57P01',
        '57P02',
        '57P03',
        'ECONNRESET',
        'ECONNREFUSED',
        'ETIMEDOUT',
      ].includes(code))
  );
}

@Injectable()
export class DatabaseService implements OnApplicationShutdown {
  private readonly pool: ReturnType<typeof openPostgresPool>;
  readonly sql: SqlConnection;

  constructor(@Inject(APP_CONFIG_KEY) config: AppConfig) {
    this.pool = openPostgresPool(config.databaseUrl);
    this.pool.on('error', () => {
      process.stderr.write('PostgreSQL: se cerró una conexión inactiva del pool.\n');
    });
    this.sql = new SqlConnection(this.pool);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}
