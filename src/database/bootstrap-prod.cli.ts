import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { isEmail } from 'class-validator';
import { ACCESS_ROLES } from '../common/constants/app.constants.js';
import { migratePostgres, readPostgresUrl } from './postgres-migrator.js';
import { openPostgresPool, SqlConnection } from './sql-connection.js';

interface ExistingBootstrapPersonRow {
  id: string;
  perfil_acceso: string;
  tiene_inscripcion: boolean;
}

function assertInstitutionalEmail(email: string, domain: string | undefined): void {
  if (!domain) {
    throw new Error(
      'ALLOWED_EMAIL_DOMAIN es obligatorio cuando se configuran correos docentes iniciales.',
    );
  }
  const emailDomain = email.slice(email.lastIndexOf('@') + 1);
  if (!isEmail(email) || emailDomain !== domain) {
    throw new Error(
      'Los correos de bootstrap docente deben pertenecer al dominio institucional configurado.',
    );
  }
}

async function authorizeBootstrapTeacherTx(
  db: SqlConnection,
  email: string,
  displayName: string,
  nowIso: string,
): Promise<void> {
  const existing = (await db
    .prepare(
      `SELECT
         p.id,
         p.perfil_acceso,
         EXISTS (SELECT 1 FROM inscripcion i WHERE i.persona_id = p.id) AS tiene_inscripcion
       FROM persona p
       WHERE lower(p.correo_universitario) = lower(?)
       LIMIT 1`,
    )
    .get(email)) as ExistingBootstrapPersonRow | undefined;

  if (
    existing &&
    (existing.perfil_acceso === ACCESS_ROLES.ESTUDIANTE ||
      existing.tiene_inscripcion)
  ) {
    const err = Object.assign(
      new Error('bootstrap_student_role_conflict'),
      { code: 'bootstrap_student_role_conflict' },
    );
    throw err;
  }

  await db
    .prepare(
      `INSERT INTO persona (id, correo_universitario, nombre_completo, perfil_acceso, creado_en)
       VALUES (?, ?, ?, 'DOCENTE', ?)
       ON CONFLICT (lower(correo_universitario)) DO UPDATE
         SET perfil_acceso = 'DOCENTE'
       WHERE persona.perfil_acceso = 'SIN_ACCESO'
         AND NOT EXISTS (SELECT 1 FROM inscripcion i WHERE i.persona_id = persona.id)`,
    )
    .run(randomUUID(), email, displayName, nowIso);
}

export async function runBootstrapProd(): Promise<void> {
  const allowedDomain = process.env['ALLOWED_EMAIL_DOMAIN']
    ?.trim()
    .toLowerCase();
  const teacherEmail = process.env['BOOTSTRAP_TEACHER_EMAIL']
    ?.trim()
    .toLowerCase();
  const teacherName =
    process.env['BOOTSTRAP_TEACHER_NAME']?.trim() || 'Docente Titular';
  const extraTeacherEmails = (process.env['BOOTSTRAP_TEACHER_EMAILS'] ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0 && entry !== teacherEmail);

  if (teacherEmail) {
    assertInstitutionalEmail(teacherEmail, allowedDomain);
  }
  for (const extraEmail of extraTeacherEmails) {
    assertInstitutionalEmail(extraEmail, allowedDomain);
  }

  const pool = openPostgresPool(readPostgresUrl());
  try {
    await migratePostgres(pool);
    const db = new SqlConnection(pool);
    const term = process.env['BOOTSTRAP_TERM_PERIOD']?.trim();
    await db.transaction(async () => {
      if (
        term &&
        !(await db.prepare('SELECT 1 FROM semestre WHERE vigente = TRUE').get())
      ) {
        await db
          .prepare(
            'INSERT INTO semestre (id, periodo, vigente) VALUES (?, ?, TRUE) ON CONFLICT (periodo) DO UPDATE SET vigente = TRUE',
          )
          .run(randomUUID(), term);
      }
      const nowIso = new Date().toISOString();
      if (teacherEmail) {
        await authorizeBootstrapTeacherTx(db, teacherEmail, teacherName, nowIso);
      }
      for (const extraEmail of extraTeacherEmails) {
        const displayName =
          extraEmail.split('@')[0]?.replace(/[._-]+/g, ' ') ||
          'Docente Autorizado';
        await authorizeBootstrapTeacherTx(db, extraEmail, displayName, nowIso);
      }
    });
    process.stdout.write('PostgreSQL listo.\n');
  } finally {
    await pool.end();
  }
}

const isDirectCliExecution =
  process.argv[1] !== undefined &&
  /bootstrap-prod\.cli\.[jt]s$/u.test(process.argv[1]);

if (isDirectCliExecution) {
  runBootstrapProd().catch((error: unknown) => {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? String(error.code)
        : error instanceof Error
          ? 'invalid_bootstrap_config'
          : 'unexpected_error';
    process.stderr.write(`No se pudo inicializar PostgreSQL (${code}).\n`);
    process.exitCode = 1;
  });
}
