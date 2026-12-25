import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { isEmail } from 'class-validator';
import { ACCESS_ROLES } from '../common/constants/app.constants.js';
import { readPostgresUrl } from './postgres-migrator.js';
import { openPostgresPool, SqlConnection } from './sql-connection.js';

interface ExistingPersonRoleRow {
  perfil_acceso: string;
  tiene_inscripcion: boolean;
}

export async function authorizeTeacher(
  argv: readonly string[] = process.argv.slice(2),
): Promise<void> {
  const [emailInput, nameInput, ...rest] = argv;
  const email = emailInput?.trim().toLowerCase();
  const fullName = nameInput?.trim();
  if (!email || !fullName || rest.length) {
    throw new Error(
      'Uso: npm run db:autorizar-docente -- <correo institucional> "<nombre completo>"',
    );
  }
  const domain = process.env['ALLOWED_EMAIL_DOMAIN']?.trim().toLowerCase();
  if (!domain) throw new Error('ALLOWED_EMAIL_DOMAIN es obligatorio.');
  if (!isEmail(email) || email.slice(email.lastIndexOf('@') + 1) !== domain) {
    throw new Error(
      'El correo debe pertenecer al dominio institucional configurado.',
    );
  }

  const pool = openPostgresPool(readPostgresUrl());
  try {
    const db = new SqlConnection(pool);
    const status = await db.transaction(async () => {
      const existing = (await db
        .prepare(
          `SELECT
             p.perfil_acceso,
             EXISTS (SELECT 1 FROM inscripcion i WHERE i.persona_id = p.id) AS tiene_inscripcion
           FROM persona p
           WHERE lower(p.correo_universitario) = lower(?)
           LIMIT 1`,
        )
        .get(email)) as ExistingPersonRoleRow | undefined;

      if (
        existing &&
        (existing.perfil_acceso === ACCESS_ROLES.ESTUDIANTE ||
          existing.tiene_inscripcion)
      ) {
        throw new Error(
          'El correo ya figura registrado como estudiante inscrito y no puede promoverse a docente.',
        );
      }

      const result = await db
        .prepare(
          `INSERT INTO persona (id, correo_universitario, nombre_completo, perfil_acceso, creado_en)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (lower(correo_universitario)) DO UPDATE
             SET perfil_acceso = EXCLUDED.perfil_acceso,
                 correo_universitario = EXCLUDED.correo_universitario
           WHERE persona.perfil_acceso <> 'ESTUDIANTE'
             AND NOT EXISTS (SELECT 1 FROM inscripcion i WHERE i.persona_id = persona.id)
             AND (
               persona.perfil_acceso <> EXCLUDED.perfil_acceso
               OR persona.correo_universitario <> EXCLUDED.correo_universitario
             )`,
        )
        .run(
          randomUUID(),
          email,
          fullName,
          ACCESS_ROLES.DOCENTE,
          new Date().toISOString(),
        );
      return result.changes === 1 ? 'autorizado' : 'ya_autorizado';
    });
    process.stdout.write(
      `${JSON.stringify({ operation: 'db:autorizar-docente', status })}\n`,
    );
  } finally {
    await pool.end();
  }
}

const isDirectCliExecution =
  process.argv[1] !== undefined &&
  /authorize-teacher\.cli\.[jt]s$/u.test(process.argv[1]);

if (isDirectCliExecution) {
  authorizeTeacher().catch((error: unknown) => {
    const reason =
      typeof error === 'object' && error !== null && 'code' in error
        ? String(error.code)
        : error instanceof Error
          ? error.message
          : 'unexpected_error';
    process.stderr.write(
      `${JSON.stringify({ operation: 'db:autorizar-docente', reason })}\n`,
    );
    process.exitCode = 1;
  });
}
