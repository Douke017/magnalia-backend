import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import { Inject, Injectable, OnApplicationShutdown } from '@nestjs/common';
import { APP_CONFIG_KEY } from '../config/app.config.js';
import type { AppConfig } from '../config/app.config.js';

export function openSqliteDatabase(databasePath: string): Database.Database {
  if (databasePath !== ':memory:') {
    const parentDir = dirname(databasePath);
    mkdirSync(parentDir, { recursive: true });
  }

  const db = new Database(databasePath);
  db.pragma('foreign_keys = ON');
  if (databasePath !== ':memory:') {
    db.pragma('journal_mode = WAL');
  }
  return db;
}

export function runImmediateTransaction<T>(
  db: Database.Database,
  work: () => T,
): T {
  const tx = db.transaction(work);
  return tx.immediate();
}

export function isSqliteBusyError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  return (
    typeof code === 'string' &&
    (code === 'SQLITE_BUSY' || code.startsWith('SQLITE_BUSY_'))
  );
}

@Injectable()
export class DatabaseService implements OnApplicationShutdown {
  private readonly connection: Database.Database;

  constructor(@Inject(APP_CONFIG_KEY) config: AppConfig) {
    this.connection = openSqliteDatabase(config.databasePath);
  }

  getConnection(): Database.Database {
    return this.connection;
  }

  onApplicationShutdown(): void {
    if (this.connection.open) {
      this.connection.close();
    }
  }
}
