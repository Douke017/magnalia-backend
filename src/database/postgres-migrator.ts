import type { Pool } from 'pg';
import { POSTGRES_SCHEMA } from './postgres-schema.js';
import { POSTGRES_WRITE_LOCK } from './sql-connection.js';

export const POSTGRES_SCHEMA_VERSION = 'postgres-004';

export async function migratePostgres(pool: Pool): Promise<boolean> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [POSTGRES_WRITE_LOCK]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS migraciones_aplicadas (
        version TEXT PRIMARY KEY,
        nombre TEXT NOT NULL,
        aplicada_en TIMESTAMPTZ NOT NULL
      )
    `);
    const version = await client.query(
      'SELECT 1 FROM migraciones_aplicadas WHERE version = $1',
      [POSTGRES_SCHEMA_VERSION],
    );
    if (version.rowCount) {
      await client.query('COMMIT');
      return false;
    }
    await client.query(POSTGRES_SCHEMA);
    await client.query(
      'INSERT INTO migraciones_aplicadas (version, nombre, aplicada_en) VALUES ($1, $2, $3)',
      [
        POSTGRES_SCHEMA_VERSION,
        'Esquema nativo PostgreSQL 16 depurado (3FN)',
        new Date().toISOString(),
      ],
    );
    await client.query('COMMIT');
    return true;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export function readPostgresUrl(): string {
  const url = process.env['DATABASE_URL']?.trim();
  if (!url || !/^postgres(?:ql)?:\/\//iu.test(url)) {
    throw new Error('DATABASE_URL debe contener una URL PostgreSQL.');
  }
  return url;
}
