import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSqliteDatabase } from './database.service.js';
import {
  LEGACY_002_UPPER_IDS,
  populateLegacy002Fixture,
} from '../../test/fixtures/legacy-002.fixture.js';
import { migration001AcademicOfferAndSessions } from './migrations/001_academic_offer_and_sessions.js';
import { migration002NonNullKeysAndUuidFormat } from './migrations/002_non_null_keys_and_uuid_format.js';
import { migration003CanonicalUuids } from './migrations/003_canonical_uuids.js';
import { migration004AcademicSetupAndRoster } from './migrations/004_academic_setup_and_roster.js';
import { migration005StatementsAndReferences } from './migrations/005_statements_and_references.js';
import { migration006CurrentTerm } from './migrations/006_current_term.js';
import { migration007AtomicReconciliation } from './migrations/007_atomic_reconciliation.js';
import { migration008BookletsAndPages } from './migrations/008_booklets_and_pages.js';
import { REGISTERED_MIGRATIONS, runMigrations } from './migrator.js';
import { loadAcademicOffer, SEED_IDS, seedDemoData } from './seed.js';

describe('Incremental SQLite migrations from 001 through 013', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'ucb-migrator-test-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('upgrades an 001 database with uppercase UUIDs through 002 and 003, detects collisions without changing data, and runs idempotently', () => {
    const dbPath = join(tempDir, 'upgrade-from-001.sqlite');
    const db = openSqliteDatabase(dbPath);
    try {
      const firstRun = runMigrations(db, [migration001AcademicOfferAndSessions]);
      expect(firstRun.applied).toEqual(['001']);

      // Minimal legacy fixture for schema 001 before the 004 columns.
      db.prepare(
        `INSERT INTO persona (id, correo_universitario, nombre_completo, ci, perfil_acceso, google_sub, creado_en)
         VALUES (?, ?, ?, NULL, 'DOCENTE', NULL, ?)`,
      ).run(
        SEED_IDS.people.teacherOne,
        'docente.uno@ucb.edu.bo',
        'Docente Uno',
        '2026-02-01T08:00:00.000Z',
      );
      db.prepare('INSERT INTO materia (id, codigo, nombre) VALUES (?, ?, ?)').run(
        SEED_IDS.subjects.calculusI,
        'MAT-101',
        'Cálculo I',
      );
      db.prepare('INSERT INTO semestre (id, periodo) VALUES (?, ?)').run(
        SEED_IDS.terms.current,
        '1-2026',
      );

      const upperTeacherId = '11119999-1111-4111-8111-111111111111';
      const upperSubjectId = '55559999-5555-4555-8555-555555555551';
      const upperTermId = '66669999-6666-4666-8666-666666666661';
      const upperSectionId = 'AAAA9999-9999-4999-8999-999999999999';
      const upperSessionId = 'DDDD9999-9999-4999-8999-999999999999';

      db.prepare(
        `INSERT INTO persona (id, correo_universitario, nombre_completo, ci, perfil_acceso, google_sub, creado_en)
         VALUES (?, ?, ?, NULL, 'DOCENTE', NULL, ?)`,
      ).run(
        upperTeacherId,
        'upper.docente@ucb.edu.bo',
        'Docente Mayusculas',
        '2026-02-01T08:00:00.000Z',
      );
      db.prepare('INSERT INTO materia (id, codigo, nombre) VALUES (?, ?, ?)').run(
        upperSubjectId,
        'MAT-205',
        'Cálculo II',
      );
      db.prepare('INSERT INTO semestre (id, periodo) VALUES (?, ?)').run(
        upperTermId,
        '2-2026',
      );
      db.prepare(
        `INSERT INTO paralelo (id, materia_id, semestre_id, docente_id, designacion)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        upperSectionId,
        upperSubjectId,
        upperTermId,
        upperTeacherId,
        'Paralelo Z',
      );
      db.prepare(
        `INSERT INTO sesion (id, token_hash, docente_id, creada_en, expira_en, revocada_en)
         VALUES (?, ?, ?, ?, ?, NULL)`,
      ).run(
        upperSessionId,
        'hash-sesion-mayusculas',
        upperTeacherId,
        '2026-02-01T08:00:00.000Z',
        '2026-12-31T23:59:59.000Z',
      );

      // Reproduce a null ID in 001 and expect migration 002 to abort with a diagnostic.
      db.prepare(
        `INSERT INTO paralelo (materia_id, semestre_id, docente_id, designacion)
         VALUES (?, ?, ?, ?)`,
      ).run(
        SEED_IDS.subjects.calculusI,
        SEED_IDS.terms.current,
        SEED_IDS.people.teacherOne,
        'Paralelo Sin ID',
      );

      expect(() => runMigrations(db, REGISTERED_MIGRATIONS)).toThrow(
        /Migracion 002 abortada.*paralelo \(1 fila\(s\) con id nulo o no UUID\)/,
      );

      db.prepare('DELETE FROM paralelo WHERE id IS NULL').run();

      // Create a canonical UUID collision using uppercase and lowercase variants.
      db.prepare(
        `INSERT INTO paralelo (id, materia_id, semestre_id, docente_id, designacion)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        upperSectionId.toLowerCase(),
        upperSubjectId,
        upperTermId,
        upperTeacherId,
        'Paralelo Colision',
      );

      expect(() => runMigrations(db, REGISTERED_MIGRATIONS)).toThrow(
        /Migracion 003 abortada.*paralelo \(1 colision\(es\) de UUID al normalizar a minusculas\)/,
      );

      // The collision in 003 leaves the stored uppercase section ID intact.
      const untouchedRow = db
        .prepare('SELECT id FROM paralelo WHERE designacion = ?')
        .get('Paralelo Z') as { id: string };
      expect(untouchedRow.id).toBe(upperSectionId);

      db.prepare('DELETE FROM paralelo WHERE designacion = ?').run(
        'Paralelo Colision',
      );

      // Resume at 003 after the previous run applied 001 and 002 and aborted at 003.
      const upgradeRun = runMigrations(db, REGISTERED_MIGRATIONS);
      expect(upgradeRun.applied).toEqual([
        '003',
        '004',
        '005',
        '006',
        '007',
        '008',
        '009',
        '010',
        '011',
        '012',
        '013',
      ]);
      expect(upgradeRun.skipped).toEqual(['001', '002']);

      // Verify idempotent replay.
      const repeatRun = runMigrations(db, REGISTERED_MIGRATIONS);
      expect(repeatRun).toEqual({
        applied: [],
        skipped: [
          '001',
          '002',
          '003',
          '004',
          '005',
          '006',
          '007',
          '008',
          '009',
          '010',
          '011',
        '012',
        '013',
        ],
      });

      const migratedSection = db
        .prepare(
          'SELECT id, materia_id, semestre_id, docente_id FROM paralelo WHERE designacion = ?',
        )
        .get('Paralelo Z') as {
        id: string;
        materia_id: string;
        semestre_id: string;
        docente_id: string;
      };
      expect(migratedSection).toEqual({
        id: upperSectionId.toLowerCase(),
        materia_id: upperSubjectId.toLowerCase(),
        semestre_id: upperTermId.toLowerCase(),
        docente_id: upperTeacherId.toLowerCase(),
      });
      expect(db.pragma('foreign_key_check')).toEqual([]);

      // After 003, reject null, invalid, and uppercase UUIDs.
      expect(() =>
        db
          .prepare(
            `INSERT INTO paralelo (materia_id, semestre_id, docente_id, designacion)
             VALUES (?, ?, ?, ?)`,
          )
          .run(
            SEED_IDS.subjects.calculusI,
            SEED_IDS.terms.current,
            SEED_IDS.people.teacherOne,
            'Paralelo Nulo',
          ),
      ).toThrow(/NOT NULL constraint failed/);

      expect(() =>
        db
          .prepare(
            `INSERT INTO paralelo (id, materia_id, semestre_id, docente_id, designacion, designacion_norm)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            'BBBB9999-9999-4999-8999-999999999999',
            SEED_IDS.subjects.calculusI,
            SEED_IDS.terms.current,
            SEED_IDS.people.teacherOne,
            'Paralelo Mayusculas Nuevo',
            'paralelo mayusculas nuevo',
          ),
      ).toThrow(/CHECK constraint failed/);

      // After 004, NOT NULL rejects missing codigo_norm or designacion_norm without divergent triggers.
      expect(() =>
        db
          .prepare('INSERT INTO materia (id, codigo, nombre) VALUES (?, ?, ?)')
          .run(
            '55558888-5555-4555-8555-555555555551',
            'MAT  301',
            'Ecuaciones',
          ),
      ).toThrow(/NOT NULL constraint failed/);

      // The supported loader generates the same canonical key for double spaces and Unicode NFD.
      loadAcademicOffer(db, {
        people: [],
        subjects: [
          {
            id: '55558888-5555-4555-8555-555555555552',
            code: '  mat   302 ',
            name: 'Ecuaciones Diferenciales',
          },
        ],
        terms: [],
        sections: [
          {
            id: 'aaaa8888-8888-4888-8888-888888888882',
            subjectId: '55558888-5555-4555-8555-555555555552',
            termId: SEED_IDS.terms.current,
            teacherId: SEED_IDS.people.teacherOne,
            designation: 'Paralelo   U\u0301nico '.normalize('NFD'),
          },
        ],
      });

      const canonicalMat = db
        .prepare('SELECT codigo_norm FROM materia WHERE id = ?')
        .get('55558888-5555-4555-8555-555555555552') as {
        codigo_norm: string;
      };
      expect(canonicalMat.codigo_norm).toBe('MAT 302');

      const canonicalPar = db
        .prepare('SELECT designacion_norm FROM paralelo WHERE id = ?')
        .get('aaaa8888-8888-4888-8888-888888888882') as {
        designacion_norm: string;
      };
      expect(canonicalPar.designacion_norm).toBe('paralelo único');

      // Registering an equivalent subject with single spaces collides on codigo_norm.
      expect(() =>
        loadAcademicOffer(db, {
          people: [],
          subjects: [
            {
              id: '55558888-5555-4555-8555-555555555559',
              code: 'MAT 302',
              name: 'Otra Materia',
            },
          ],
          terms: [],
          sections: [],
        }),
      ).toThrow(/codigo_en_conflicto_con_otro_id/);
    } finally {
      db.close();
    }
  });

  it('upgrades the original 002 schema through 003, detects collisions before writes, and retains relationships', () => {
    const dbPath = join(tempDir, 'upgrade-from-legacy-002.sqlite');
    const db = openSqliteDatabase(dbPath);
    try {
      populateLegacy002Fixture(db);

      // Detect the collision before normalizing the original 002 database.
      db.prepare(
        `INSERT INTO paralelo (id, materia_id, semestre_id, docente_id, designacion)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        LEGACY_002_UPPER_IDS.sectionA.toLowerCase(),
        LEGACY_002_UPPER_IDS.subjectId,
        LEGACY_002_UPPER_IDS.semestreId,
        LEGACY_002_UPPER_IDS.teacherId,
        'Paralelo Colision 002',
      );

      expect(() => runMigrations(db, REGISTERED_MIGRATIONS)).toThrow(
        /Migracion 003 abortada.*paralelo \(1 colision\(es\) de UUID al normalizar a minusculas\)/,
      );

      // Verify that aborting leaves existing data intact.
      const unchanged = db
        .prepare('SELECT id FROM paralelo WHERE designacion = ?')
        .get('Paralelo A') as { id: string };
      expect(unchanged.id).toBe(LEGACY_002_UPPER_IDS.sectionA);

      db.prepare('DELETE FROM paralelo WHERE designacion = ?').run(
        'Paralelo Colision 002',
      );

      // Apply migrations from 003 to a database with 001 and 002 applied.
      const applied = runMigrations(db, REGISTERED_MIGRATIONS);
      expect(applied).toEqual({
        applied: ['003', '004', '005', '006', '007', '008', '009', '010', '011', '012', '013'],
        skipped: ['001', '002'],
      });

      // Verify canonical keys, references, and foreign key integrity.
      const sections = db
        .prepare(
          'SELECT id, materia_id, semestre_id, docente_id FROM paralelo ORDER BY designacion ASC',
        )
        .all() as Array<{
        id: string;
        materia_id: string;
        semestre_id: string;
        docente_id: string;
      }>;
      expect(sections).toEqual([
        {
          id: LEGACY_002_UPPER_IDS.sectionA.toLowerCase(),
          materia_id: LEGACY_002_UPPER_IDS.subjectId.toLowerCase(),
          semestre_id: LEGACY_002_UPPER_IDS.semestreId.toLowerCase(),
          docente_id: LEGACY_002_UPPER_IDS.teacherId.toLowerCase(),
        },
        {
          id: LEGACY_002_UPPER_IDS.sectionB.toLowerCase(),
          materia_id: LEGACY_002_UPPER_IDS.subjectId.toLowerCase(),
          semestre_id: LEGACY_002_UPPER_IDS.semestreId.toLowerCase(),
          docente_id: LEGACY_002_UPPER_IDS.teacherId.toLowerCase(),
        },
      ]);

      const session = db
        .prepare('SELECT id, docente_id FROM sesion')
        .get() as { id: string; docente_id: string };
      expect(session).toEqual({
        id: LEGACY_002_UPPER_IDS.sessionId.toLowerCase(),
        docente_id: LEGACY_002_UPPER_IDS.teacherId.toLowerCase(),
      });
      expect(db.pragma('foreign_key_check')).toEqual([]);

      // Verify the normalized 004 backfill on legacy data and the new tables.
      const subjectNorm = db
        .prepare('SELECT codigo_norm FROM materia WHERE id = ?')
        .get(LEGACY_002_UPPER_IDS.subjectId.toLowerCase()) as {
        codigo_norm: string;
      };
      expect(subjectNorm.codigo_norm).toBe('MAT-101');

      const elemTable = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('elemento_competencia', 'inscripcion') ORDER BY name",
        )
        .all() as Array<{ name: string }>;
      expect(elemTable.map((r) => r.name)).toEqual([
        'elemento_competencia',
        'inscripcion',
      ]);

      // Verify idempotency on the second run.
      expect(runMigrations(db, REGISTERED_MIGRATIONS)).toEqual({
        applied: [],
        skipped: [
          '001',
          '002',
          '003',
          '004',
          '005',
          '006',
          '007',
          '008',
          '009',
          '010',
          '011',
        '012',
        '013',
        ],
      });

      // Migration 006 leaves historical and future terms unselected.
      // The partial index prevents selecting two current terms at once.
      const currentTerms = db
        .prepare('SELECT id, periodo, vigente FROM semestre')
        .all() as Array<{ id: string; periodo: string; vigente: number }>;
      expect(currentTerms.every((s) => s.vigente === 0)).toBe(true);

      db.prepare(
        'INSERT INTO semestre (id, periodo, vigente) VALUES (?, ?, 1)',
      ).run('66666666-6666-4666-8666-666666666698', '1-2027');
      expect(() =>
        db
          .prepare(
            'INSERT INTO semestre (id, periodo, vigente) VALUES (?, ?, 1)',
          )
          .run('66666666-6666-4666-8666-666666666699', '2-2027'),
      ).toThrow(/UNIQUE constraint failed/);

      // Check the reconciliacion_en column added by migration 007.
      const objCols = db
        .prepare('PRAGMA table_info(objeto_privado)')
        .all() as Array<{ name: string }>;
      expect(objCols.map((c) => c.name)).toContain('reconciliacion_en');

      // Check the tables and indexes in 005, including idx_oauth_estado_expira_en.
      const phase31Tables = db
        .prepare(
          `SELECT name FROM sqlite_master
           WHERE type = 'table'
             AND name IN ('objeto_privado', 'clave_idempotencia', 'examen', 'referencia_examen', 'trabajo_cola')
           ORDER BY name`,
        )
        .all() as Array<{ name: string }>;
      expect(phase31Tables.map((r) => r.name)).toEqual([
        'clave_idempotencia',
        'examen',
        'objeto_privado',
        'referencia_examen',
        'trabajo_cola',
      ]);

      const oauthIndex = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_oauth_estado_expira_en'",
        )
        .get() as { name: string } | undefined;
      expect(oauthIndex?.name).toBe('idx_oauth_estado_expira_en');
    } finally {
      db.close();
    }
  });

  it('aborts migration 004 before DDL with explicit IDs if normalized subject codes or section designations are blank', () => {
    const dbPath = join(tempDir, 'upgrade-003-blank-key.sqlite');
    const db = openSqliteDatabase(dbPath);
    try {
      runMigrations(db, [
        migration001AcademicOfferAndSessions,
        migration002NonNullKeysAndUuidFormat,
        migration003CanonicalUuids,
      ]);

      const blankSubjectId = '55557777-5555-4555-8555-555555555551';
      db.prepare('INSERT INTO materia (id, codigo, nombre) VALUES (?, ?, ?)').run(
        blankSubjectId,
        '   ',
        'Materia En Blanco',
      );

      expect(() => runMigrations(db, REGISTERED_MIGRATIONS)).toThrow(
        new RegExp(`Migracion 004 abortada.*${blankSubjectId}`),
      );

      // An abort leaves the original table intact.
      const stillPresent = db
        .prepare('SELECT id, codigo FROM materia WHERE id = ?')
        .get(blankSubjectId) as { id: string; codigo: string };
      expect(stillPresent).toEqual({ id: blankSubjectId, codigo: '   ' });
    } finally {
      db.close();
    }
  });

  it('validates offer UUIDs before writing to SQLite', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db);
      expect(() =>
        loadAcademicOffer(db, {
          people: [],
          subjects: [{ id: 'id-mal-formado', code: 'MAT-999', name: 'Test' }],
          terms: [],
          sections: [],
        }),
      ).toThrow(/materia\[fila=1\]\.id/);
    } finally {
      db.close();
    }
  });

  it('applies 008 and 009 to an empty database, a populated 007 database, and both 008 variants while preserving jobs and invariants', () => {
    // 1. Apply the full chain to an empty database.
    const emptyDbPath = join(tempDir, 'fresh-011.sqlite');
    const emptyDb = openSqliteDatabase(emptyDbPath);
    try {
      const freshRun = runMigrations(emptyDb, REGISTERED_MIGRATIONS);
      expect(freshRun.applied).toEqual([
        '001',
        '002',
        '003',
        '004',
        '005',
        '006',
        '007',
        '008',
        '009',
        '010',
        '011',
        '012',
        '013',
      ]);
      const tables = emptyDb
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('cuadernillo', 'cuadernillo_pagina') ORDER BY name",
        )
        .all() as Array<{ name: string }>;
      expect(tables.map((t) => t.name)).toEqual([
        'cuadernillo',
        'cuadernillo_pagina',
      ]);
      const objCols008 = emptyDb
        .prepare('PRAGMA table_info(objeto_privado)')
        .all() as Array<{ name: string }>;
      expect(objCols008.map((c) => c.name)).toContain('reserva_expira_en');
      expect(emptyDb.pragma('foreign_key_check')).toEqual([]);
    } finally {
      emptyDb.close();
    }

    // 2. Upgrade a populated 007 database with milestone 3.1 jobs.
    const upgradeDbPath = join(tempDir, 'upgrade-from-007.sqlite');
    const db = openSqliteDatabase(upgradeDbPath);
    try {
      const upTo007 = runMigrations(db, [
        migration001AcademicOfferAndSessions,
        migration002NonNullKeysAndUuidFormat,
        migration003CanonicalUuids,
        migration004AcademicSetupAndRoster,
        migration005StatementsAndReferences,
        migration006CurrentTerm,
        migration007AtomicReconciliation,
      ]);
      expect(upTo007.applied).toEqual([
        '001',
        '002',
        '003',
        '004',
        '005',
        '006',
        '007',
      ]);
      seedDemoData(db);

      const nowIso = '2026-03-01T10:00:00.000Z';
      const elemId = 'eeee1111-1111-4111-8111-111111111111';
      const enrId = 'cccc1111-1111-4111-8111-111111111111';
      const objId = 'dddd1111-1111-4111-8111-111111111111';
      const examId = 'ffff1111-1111-4111-8111-111111111111';
      const refId = '99991111-1111-4111-8111-111111111111';
      const jobId = '88881111-1111-4111-8111-111111111111';

      db.prepare(
        `INSERT INTO elemento_competencia (id, paralelo_id, nombre, nombre_norm, creado_en)
         VALUES (?, ?, 'Derivadas', 'derivadas', ?)`,
      ).run(elemId, SEED_IDS.sections.calculusA, nowIso);
      db.prepare(
        `INSERT INTO inscripcion (id, paralelo_id, persona_id, creado_en)
         VALUES (?, ?, ?, ?)`,
      ).run(
        enrId,
        SEED_IDS.sections.calculusA,
        SEED_IDS.people.studentWithoutAccess,
        nowIso,
      );
      db.prepare(
        `INSERT INTO objeto_privado (id, clave_almacenamiento, mime_type, tamano_bytes, sha256, estado, creado_en, confirmado_en, reconciliacion_en)
         VALUES (?, 'enunciados/demo/enunciado.pdf', 'application/pdf', 120, ?, 'CONFIRMADO', ?, ?, NULL)`,
      ).run(objId, 'a'.repeat(64), nowIso, nowIso);
      db.prepare(
        `INSERT INTO examen (id, paralelo_id, elemento_id, objeto_enunciado_id, titulo, puntaje_maximo, estado_referencia, creado_en, actualizado_en)
         VALUES (?, ?, ?, ?, 'Parcial 1', 100, 'LISTA', ?, ?)`,
      ).run(examId, SEED_IDS.sections.calculusA, elemId, objId, nowIso, nowIso);
      db.prepare(
        `INSERT INTO referencia_examen (id, examen_id, objeto_enunciado_id, enunciado_sha256, modelo, ejercicios_json, creado_en)
         VALUES (?, ?, ?, ?, 'gemini-4-hydrogen', '[{"ejercicio":"1","pasos":[{"numero":1,"latex":"1=1"}]}]', ?)`,
      ).run(refId, examId, objId, 'a'.repeat(64), nowIso);
      db.prepare(
        `INSERT INTO trabajo_cola (id, tipo, recurso_id, estado, intentos, max_intentos, disponible_en, creado_en, actualizado_en)
         VALUES (?, 'REFERENCIA_EXAMEN', ?, 'COMPLETADO', 1, 3, ?, ?, ?)`,
      ).run(jobId, examId, nowIso, nowIso, nowIso);

      // Apply the current chain to the populated 007 database.
      const apply008And009 = runMigrations(db, REGISTERED_MIGRATIONS);
      expect(apply008And009).toEqual({
        applied: ['008', '009', '010', '011', '012', '013'],
        skipped: ['001', '002', '003', '004', '005', '006', '007'],
      });

      // Verify idempotent replay.
      expect(runMigrations(db, REGISTERED_MIGRATIONS)).toEqual({
        applied: [],
        skipped: [
          '001',
          '002',
          '003',
          '004',
          '005',
          '006',
          '007',
          '008',
          '009',
          '010',
          '011',
        '012',
        '013',
        ],
      });

      // Retain all data and jobs from milestone 3.1.
      const examAfter = db
        .prepare('SELECT id, estado_referencia FROM examen WHERE id = ?')
        .get(examId) as { id: string; estado_referencia: string };
      expect(examAfter).toEqual({ id: examId, estado_referencia: 'LISTA' });
      const jobAfter = db
        .prepare('SELECT id, tipo, estado FROM trabajo_cola WHERE id = ?')
        .get(jobId) as { id: string; tipo: string; estado: string };
      expect(jobAfter).toEqual({
        id: jobId,
        tipo: 'REFERENCIA_EXAMEN',
        estado: 'COMPLETADO',
      });
      expect(db.pragma('foreign_key_check')).toEqual([]);

      // Verify CHECK(informe_disponible = 0 OR estado = 'LISTO').
      expect(() =>
        db
          .prepare(
            `INSERT INTO cuadernillo (
               id, examen_id, inscripcion_id, version, huella_paginas,
               estado, puntaje_estimado, transcripcion_json, observaciones_json,
               incidencia_reintentable, informe_disponible, creado_en, actualizado_en
             ) VALUES (?, ?, ?, 1, ?, 'EN_COLA', NULL, '[]', '[]', 0, 1, ?, ?)`,
          )
          .run(
            '77771111-1111-4111-8111-111111111111',
            examId,
            enrId,
            'b'.repeat(64),
            nowIso,
            nowIso,
          ),
      ).toThrow(/CHECK constraint failed/);
    } finally {
      db.close();
    }

    // 3. Upgrade the original 008 without reserva_expira_en through 009 while retaining its data.
    const first008DbPath = join(tempDir, 'upgrade-from-first-008.sqlite');
    const first008Db = openSqliteDatabase(first008DbPath);
    try {
      const upTo008 = runMigrations(first008Db, [
        migration001AcademicOfferAndSessions,
        migration002NonNullKeysAndUuidFormat,
        migration003CanonicalUuids,
        migration004AcademicSetupAndRoster,
        migration005StatementsAndReferences,
        migration006CurrentTerm,
        migration007AtomicReconciliation,
        migration008BookletsAndPages,
      ]);
      expect(upTo008.applied).toEqual([
        '001',
        '002',
        '003',
        '004',
        '005',
        '006',
        '007',
        '008',
      ]);
      const colsBefore009 = first008Db
        .prepare('PRAGMA table_info(objeto_privado)')
        .all() as Array<{ name: string }>;
      expect(colsBefore009.map((c) => c.name)).not.toContain(
        'reserva_expira_en',
      );

      const apply009 = runMigrations(first008Db, REGISTERED_MIGRATIONS);
      expect(apply009).toEqual({
        applied: ['009', '010', '011', '012', '013'],
        skipped: ['001', '002', '003', '004', '005', '006', '007', '008'],
      });
      const colsAfter009 = first008Db
        .prepare('PRAGMA table_info(objeto_privado)')
        .all() as Array<{ name: string }>;
      expect(colsAfter009.map((c) => c.name)).toContain('reserva_expira_en');
      expect(first008Db.pragma('foreign_key_check')).toEqual([]);
    } finally {
      first008Db.close();
    }

    // 4. Migration 009 is also safe and idempotent if the second 008 already added reserva_expira_en.
    const second008DbPath = join(tempDir, 'upgrade-from-second-008.sqlite');
    const second008Db = openSqliteDatabase(second008DbPath);
    try {
      runMigrations(second008Db, [
        migration001AcademicOfferAndSessions,
        migration002NonNullKeysAndUuidFormat,
        migration003CanonicalUuids,
        migration004AcademicSetupAndRoster,
        migration005StatementsAndReferences,
        migration006CurrentTerm,
        migration007AtomicReconciliation,
        migration008BookletsAndPages,
      ]);
      second008Db.exec(
        'ALTER TABLE objeto_privado ADD COLUMN reserva_expira_en TEXT NULL;',
      );
      const apply009Compat = runMigrations(second008Db, REGISTERED_MIGRATIONS);
      expect(apply009Compat).toEqual({
        applied: ['009', '010', '011', '012', '013'],
        skipped: ['001', '002', '003', '004', '005', '006', '007', '008'],
      });
      expect(second008Db.pragma('foreign_key_check')).toEqual([]);
    } finally {
      second008Db.close();
    }
  });
});
