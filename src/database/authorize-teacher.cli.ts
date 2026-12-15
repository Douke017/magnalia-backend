import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { isEmail } from 'class-validator';
import { ACCESS_ROLES } from '../common/constants/app.constants.js';
import { readPostgresUrl } from './postgres-migrator.js';
import { openPostgresPool, SqlConnection } from './sql-connection.js';

async function authorizeTeacher(): Promise<void> {
  const [emailInput, nameInput, ...rest] = process.argv.slice(2);
  const email = emailInput?.trim().toLowerCase();
  const fullName = nameInput?.trim();
  if (!email || !fullName || rest.length) {
    throw new Error('Uso: npm run db:autorizar-docente -- <correo institucional> "<nombre completo>"');
  }
  const domain = process.env['ALLOWED_EMAIL_DOMAIN']?.trim().toLowerCase();
  if (!domain) throw new Error('ALLOWED_EMAIL_DOMAIN es obligatorio.');
  if (!isEmail(email) || email.slice(email.lastIndexOf('@') + 1) !== domain) {
    throw new Error('El correo debe pertenecer al dominio institucional configurado.');
  }

  const pool = openPostgresPool(readPostgresUrl());
  try {
    const db = new SqlConnection(pool);
    const result = await db.prepare(`
      INSERT INTO persona (id, correo_universitario, nombre_completo, perfil_acceso, creado_en)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (lower(correo_universitario)) DO UPDATE
        SET perfil_acceso = EXCLUDED.perfil_acceso,
            correo_universitario = EXCLUDED.correo_universitario
      WHERE persona.perfil_acceso <> EXCLUDED.perfil_acceso
         OR persona.correo_universitario <> EXCLUDED.correo_universitario
    `).run(randomUUID(), email, fullName, ACCESS_ROLES.DOCENTE, new Date().toISOString());
    const status = result.changes === 1 ? 'autorizado' : 'ya_autorizado';
    process.stdout.write(`${JSON.stringify({ operation: 'db:autorizar-docente', status })}\n`);
  } finally {
    await pool.end();
  }
}

authorizeTeacher().catch((error: unknown) => {
  const reason = typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : error instanceof Error ? error.message : 'unexpected_error';
  process.stderr.write(`${JSON.stringify({ operation: 'db:autorizar-docente', reason })}\n`);
  process.exitCode = 1;
});
