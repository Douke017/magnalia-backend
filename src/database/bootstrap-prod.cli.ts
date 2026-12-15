import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { migratePostgres, readPostgresUrl } from './postgres-migrator.js';
import { openPostgresPool, SqlConnection } from './sql-connection.js';

async function bootstrap(): Promise<void> {
  const pool = openPostgresPool(readPostgresUrl());
  try {
    await migratePostgres(pool);
    const db = new SqlConnection(pool);
    const teacherEmail = process.env['BOOTSTRAP_TEACHER_EMAIL']?.trim().toLowerCase();
    const teacherName = process.env['BOOTSTRAP_TEACHER_NAME']?.trim() || 'Docente Titular';
    const extraTeacherEmails = (process.env['BOOTSTRAP_TEACHER_EMAILS'] ?? '')
      .split(',')
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => entry.length > 0 && entry !== teacherEmail);
    const term = process.env['BOOTSTRAP_TERM_PERIOD']?.trim();
    await db.transaction(async () => {
      if (term && !await db.prepare('SELECT 1 FROM semestre WHERE vigente = TRUE').get()) {
        await db.prepare(
          'INSERT INTO semestre (id, periodo, vigente) VALUES (?, ?, TRUE) ON CONFLICT (periodo) DO UPDATE SET vigente = TRUE',
        ).run(randomUUID(), term);
      }
      const nowIso = new Date().toISOString();
      if (teacherEmail) {
        await db.prepare(
          `INSERT INTO persona (id, correo_universitario, nombre_completo, perfil_acceso, creado_en)
           VALUES (?, ?, ?, 'DOCENTE', ?)
           ON CONFLICT (lower(correo_universitario)) DO UPDATE
             SET perfil_acceso = 'DOCENTE'
           WHERE persona.perfil_acceso <> 'DOCENTE'`,
        ).run(randomUUID(), teacherEmail, teacherName, nowIso);
      }
      for (const extraEmail of extraTeacherEmails) {
        const displayName = extraEmail.split('@')[0]?.replace(/[._-]+/g, ' ') || 'Docente Autorizado';
        await db.prepare(
          `INSERT INTO persona (id, correo_universitario, nombre_completo, perfil_acceso, creado_en)
           VALUES (?, ?, ?, 'DOCENTE', ?)
           ON CONFLICT (lower(correo_universitario)) DO UPDATE
             SET perfil_acceso = 'DOCENTE'
           WHERE persona.perfil_acceso <> 'DOCENTE'`,
        ).run(randomUUID(), extraEmail, displayName, nowIso);
      }
    });
    process.stdout.write('PostgreSQL listo.\n');
  } finally {
    await pool.end();
  }
}

bootstrap().catch((error: unknown) => {
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : 'unexpected_error';
  process.stderr.write(`No se pudo inicializar PostgreSQL (${code}).\n`);
  process.exitCode = 1;
});
