import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { ACCESS_ROLES } from '../common/constants/app.constants.js';
import { loadAcademicOffer } from './academic-offer.loader.js';
import { openSqliteDatabase } from './database.service.js';
import { runMigrations } from './migrator.js';
import { resolveDatabasePath } from './resolve-database-path.js';

function runBootstrapProdCli(): number {
  const databasePath = resolveDatabasePath();
  let db: Database.Database | undefined;
  try {
    db = openSqliteDatabase(databasePath);
    const migration = runMigrations(db);

    const teacherEmail = process.env['BOOTSTRAP_TEACHER_EMAIL']?.trim().toLowerCase();
    const teacherName =
      process.env['BOOTSTRAP_TEACHER_NAME']?.trim() || 'Docente Titular';
    const termPeriod = process.env['BOOTSTRAP_TERM_PERIOD']?.trim() || '2-2026';

    const existingTerm = db
      .prepare('SELECT id FROM semestre WHERE vigente = 1 LIMIT 1')
      .get() as { id: string } | undefined;

    const terms = existingTerm
      ? []
      : [{ id: randomUUID(), period: termPeriod, current: true }];

    const people = [];
    if (teacherEmail) {
      const existingTeacher = db
        .prepare('SELECT id FROM persona WHERE lower(correo_universitario) = ? LIMIT 1')
        .get(teacherEmail) as { id: string } | undefined;
      if (!existingTeacher) {
        people.push({
          id: randomUUID(),
          universityEmail: teacherEmail,
          fullName: teacherName,
          ci: null,
          accessRole: ACCESS_ROLES.DOCENTE,
          createdAt: new Date().toISOString(),
        });
      }
    }

    if (terms.length > 0 || people.length > 0) {
      loadAcademicOffer(db, {
        people,
        subjects: [],
        terms,
        sections: [],
      });
    }

    process.stdout.write(
      `${JSON.stringify({
        operation: 'db:bootstrap-prod',
        databasePath,
        applied: migration.applied,
        seededTerms: terms.length,
        seededTeachers: people.length,
      })}\n`,
    );
    return 0;
  } catch (error) {
    process.stderr.write(
      `${JSON.stringify({
        operation: 'db:bootstrap-prod',
        event: 'bootstrap_failed',
        reason: error instanceof Error ? error.message : 'unknown_error',
      })}\n`,
    );
    return 1;
  } finally {
    if (db?.open) {
      db.close();
    }
  }
}

process.exitCode = runBootstrapProdCli();
