import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { migratePostgres } from '../../src/database/postgres-migrator.js';
import { openPostgresPool, SqlConnection } from '../../src/database/sql-connection.js';

export const TEST_POSTGRES_URL = process.env['TEST_POSTGRES_URL']?.trim() || undefined;

export interface IsolatedPostgresDatabase {
  readonly schema: string;
  readonly databaseUrl: string;
  readonly pool: pg.Pool;
  readonly sql: SqlConnection;
  close(): Promise<void>;
}

export async function createIsolatedPostgresDatabase(
  baseUrl = TEST_POSTGRES_URL,
): Promise<IsolatedPostgresDatabase> {
  if (!baseUrl) {
    throw new Error('TEST_POSTGRES_URL es obligatoria para ejecutar pruebas con PostgreSQL.');
  }
  const schema = `test_${randomUUID().replaceAll('-', '')}`;
  const admin = openPostgresPool(baseUrl);
  const url = new URL(baseUrl);
  url.searchParams.set('options', `-c search_path=${schema}`);
  const pool = openPostgresPool(url.href);
  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await migratePostgres(pool);
  } catch (error) {
    await pool.end().catch(() => undefined);
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => undefined);
    await admin.end().catch(() => undefined);
    throw error;
  }

  return {
    schema,
    databaseUrl: url.href,
    pool,
    sql: new SqlConnection(pool),
    async close(): Promise<void> {
      await pool.end();
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await admin.end();
    },
  };
}
