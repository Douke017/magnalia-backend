import type { Pool } from 'pg';
import {
  POSTGRES_SCHEMA,
  POSTGRES_UPGRADE_005_TO_006,
} from './postgres-schema.js';
import { POSTGRES_WRITE_LOCK } from './sql-connection.js';

export const POSTGRES_SCHEMA_VERSION = 'postgres-006';
const PREVIOUS_SCHEMA_VERSION = 'postgres-005';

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

    const previous = await client.query(
      'SELECT 1 FROM migraciones_aplicadas WHERE version = $1',
      [PREVIOUS_SCHEMA_VERSION],
    );
    if (previous.rowCount) {
      await client.query(POSTGRES_UPGRADE_005_TO_006);
    } else {
      await client.query(POSTGRES_SCHEMA);
    }

    await client.query(
      'INSERT INTO migraciones_aplicadas (version, nombre, aplicada_en) VALUES ($1, $2, $3)',
      [
        POSTGRES_SCHEMA_VERSION,
        'Esquema físico PostgreSQL 16 cerrado (25 tablas, 47 FKs, dominio puntaje y versiones de rúbrica)',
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
