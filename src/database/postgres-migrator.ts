import type { Pool } from 'pg';
import {
  POSTGRES_SCHEMA,
  POSTGRES_UPGRADE_005_TO_006,
  POSTGRES_UPGRADE_007_TO_008,
} from './postgres-schema.js';
import { POSTGRES_WRITE_LOCK } from './sql-connection.js';

export const POSTGRES_SCHEMA_VERSION = 'postgres-008';
const EXTEND_PROCESSING_ISSUES = ['cuadernillo', 'examen']
  .map(
    (table) => `
  ALTER TABLE ${table} DROP CONSTRAINT ${table}_incidencia_codigo_check,
  ADD CONSTRAINT ${table}_incidencia_codigo_check CHECK (incidencia_codigo IS NULL OR incidencia_codigo IN (
    'DEPENDENCIA_TEMPORAL', 'LECTURA_DUDOSA', 'REFERENCIA_INCOMPLETA',
    'RESULTADO_INVALIDO', 'COMPILACION_FALLIDA', 'SEMESTRE_NO_VIGENTE',
    'PROVEEDOR_NO_DISPONIBLE', 'ERROR_INTERNO'
  ));`,
  )
  .join('\n');

export async function migratePostgres(pool: Pool): Promise<boolean> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [
      POSTGRES_WRITE_LOCK,
    ]);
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

    const previous = await client.query<{ version: string }>(
      "SELECT version FROM migraciones_aplicadas WHERE version IN ('postgres-005', 'postgres-006', 'postgres-007') ORDER BY version DESC LIMIT 1",
    );
    if (!previous.rowCount) {
      await client.query(POSTGRES_SCHEMA);
    } else if (previous.rows[0].version === 'postgres-005') {
      await client.query(POSTGRES_UPGRADE_005_TO_006);
    }
    if (previous.rows[0]?.version !== 'postgres-007') {
      await client.query(EXTEND_PROCESSING_ISSUES);
      await client.query(
        `INSERT INTO migraciones_aplicadas (version, nombre, aplicada_en)
         VALUES ('postgres-007', 'Distinguir semestre, proveedor y fallos internos de procesamiento', NOW())`,
      );
    }
    await client.query(POSTGRES_UPGRADE_007_TO_008);

    await client.query(
      'INSERT INTO migraciones_aplicadas (version, nombre, aplicada_en) VALUES ($1, $2, $3)',
      [
        POSTGRES_SCHEMA_VERSION,
        'Conservar las valoraciones sustituidas al corregir lecturas',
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
