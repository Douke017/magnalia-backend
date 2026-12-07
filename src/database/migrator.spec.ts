import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSqliteDatabase } from './database.service.js';
import {
  LEGACY_002_UPPER_IDS,
  populateLegacy002Fixture,
} from '../../test/fixtures/legacy-002.fixture.js';
import { migration001OfertaAcademicaYSesiones } from './migrations/001_oferta_academica_y_sesiones.js';
import { migration002ClavesNoNulasYFormatoUuid } from './migrations/002_claves_no_nulas_y_formato_uuid.js';
import { migration003NormalizarUuidCanonico } from './migrations/003_normalizar_uuid_canonico.js';
import { REGISTERED_MIGRATIONS, runMigrations } from './migrator.js';
import { loadAcademicOffer, SEED_IDS } from './seed.js';

describe('Migraciones evolutivas SQLite (001 -> 002 -> 003 -> 004)', () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'ucb-migrator-test-'));
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it('actualiza una base 001 con UUIDs en mayusculas mediante 002 y 003, detecta colisiones sin modificar datos y es idempotente', () => {
    const dbPath = join(tempDir, 'upgrade-from-001.sqlite');
    const db = openSqliteDatabase(dbPath);
    try {
      const firstRun = runMigrations(db, [migration001OfertaAcademicaYSesiones]);
      expect(firstRun.applied).toEqual(['001']);

      // Fixture historico minimo en esquema 001 (sin columnas de 004)
      db.prepare(
        `INSERT INTO persona (id, correo_universitario, nombre_completo, ci, perfil_acceso, google_sub, creado_en)
         VALUES (?, ?, ?, NULL, 'DOCENTE', NULL, ?)`,
      ).run(
        SEED_IDS.personas.docenteUno,
        'docente.uno@ucb.edu.bo',
        'Docente Uno',
        '2026-02-01T08:00:00.000Z',
      );
      db.prepare('INSERT INTO materia (id, codigo, nombre) VALUES (?, ?, ?)').run(
        SEED_IDS.materias.calculoI,
        'MAT-101',
        'Cálculo I',
      );
      db.prepare('INSERT INTO semestre (id, periodo) VALUES (?, ?)').run(
        SEED_IDS.semestres.actual,
        '1-2026',
      );

      const upperDocenteId = '11119999-1111-4111-8111-111111111111';
      const upperMateriaId = '55559999-5555-4555-8555-555555555551';
      const upperSemestreId = '66669999-6666-4666-8666-666666666661';
      const upperParaleloId = 'AAAA9999-9999-4999-8999-999999999999';
      const upperSesionId = 'DDDD9999-9999-4999-8999-999999999999';

      db.prepare(
        `INSERT INTO persona (id, correo_universitario, nombre_completo, ci, perfil_acceso, google_sub, creado_en)
         VALUES (?, ?, ?, NULL, 'DOCENTE', NULL, ?)`,
      ).run(
        upperDocenteId,
        'upper.docente@ucb.edu.bo',
        'Docente Mayusculas',
        '2026-02-01T08:00:00.000Z',
      );
      db.prepare('INSERT INTO materia (id, codigo, nombre) VALUES (?, ?, ?)').run(
        upperMateriaId,
        'MAT-205',
        'Cálculo II',
      );
      db.prepare('INSERT INTO semestre (id, periodo) VALUES (?, ?)').run(
        upperSemestreId,
        '2-2026',
      );
      db.prepare(
        `INSERT INTO paralelo (id, materia_id, semestre_id, docente_id, designacion)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        upperParaleloId,
        upperMateriaId,
        upperSemestreId,
        upperDocenteId,
        'Paralelo Z',
      );
      db.prepare(
        `INSERT INTO sesion (id, token_hash, docente_id, creada_en, expira_en, revocada_en)
         VALUES (?, ?, ?, ?, ?, NULL)`,
      ).run(
        upperSesionId,
        'hash-sesion-mayusculas',
        upperDocenteId,
        '2026-02-01T08:00:00.000Z',
        '2026-12-31T23:59:59.000Z',
      );

      // Reproducir id NULL en 001 -> 002 aborta con diagnostico explicito
      db.prepare(
        `INSERT INTO paralelo (materia_id, semestre_id, docente_id, designacion)
         VALUES (?, ?, ?, ?)`,
      ).run(
        SEED_IDS.materias.calculoI,
        SEED_IDS.semestres.actual,
        SEED_IDS.personas.docenteUno,
        'Paralelo Sin ID',
      );

      expect(() => runMigrations(db, REGISTERED_MIGRATIONS)).toThrow(
        /Migracion 002 abortada.*paralelo \(1 fila\(s\) con id nulo o no UUID\)/,
      );

      db.prepare('DELETE FROM paralelo WHERE id IS NULL').run();

      // Reproducir colision de UUID al normalizar (mismo UUID en mayusculas y minusculas)
      db.prepare(
        `INSERT INTO paralelo (id, materia_id, semestre_id, docente_id, designacion)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        upperParaleloId.toLowerCase(),
        upperMateriaId,
        upperSemestreId,
        upperDocenteId,
        'Paralelo Colision',
      );

      expect(() => runMigrations(db, REGISTERED_MIGRATIONS)).toThrow(
        /Migracion 003 abortada.*paralelo \(1 colision\(es\) de UUID al normalizar a minusculas\)/,
      );

      // La colision en 003 no modifico el valor almacenado del paralelo en mayusculas
      const untouchedRow = db
        .prepare('SELECT id FROM paralelo WHERE designacion = ?')
        .get('Paralelo Z') as { id: string };
      expect(untouchedRow.id).toBe(upperParaleloId);

      db.prepare('DELETE FROM paralelo WHERE designacion = ?').run(
        'Paralelo Colision',
      );

      // Aplicar 003 y 004 (001 y 002 ya asentadas tras el intento previo donde 002 paso y 003 aborto)
      const upgradeRun = runMigrations(db, REGISTERED_MIGRATIONS);
      expect(upgradeRun.applied).toEqual(['003', '004']);
      expect(upgradeRun.skipped).toEqual(['001', '002']);

      // Repeticion idempotente
      const repeatRun = runMigrations(db, REGISTERED_MIGRATIONS);
      expect(repeatRun).toEqual({
        applied: [],
        skipped: ['001', '002', '003', '004'],
      });

      const migratedParalelo = db
        .prepare(
          'SELECT id, materia_id, semestre_id, docente_id FROM paralelo WHERE designacion = ?',
        )
        .get('Paralelo Z') as {
        id: string;
        materia_id: string;
        semestre_id: string;
        docente_id: string;
      };
      expect(migratedParalelo).toEqual({
        id: upperParaleloId.toLowerCase(),
        materia_id: upperMateriaId.toLowerCase(),
        semestre_id: upperSemestreId.toLowerCase(),
        docente_id: upperDocenteId.toLowerCase(),
      });
      expect(db.pragma('foreign_key_check')).toEqual([]);

      // Tras 003, se rechazan IDs nulos, no UUID y UUIDs en mayusculas
      expect(() =>
        db
          .prepare(
            `INSERT INTO paralelo (materia_id, semestre_id, docente_id, designacion)
             VALUES (?, ?, ?, ?)`,
          )
          .run(
            SEED_IDS.materias.calculoI,
            SEED_IDS.semestres.actual,
            SEED_IDS.personas.docenteUno,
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
            SEED_IDS.materias.calculoI,
            SEED_IDS.semestres.actual,
            SEED_IDS.personas.docenteUno,
            'Paralelo Mayusculas Nuevo',
            'paralelo mayusculas nuevo',
          ),
      ).toThrow(/CHECK constraint failed/);

      // Tras 004, no existen triggers divergentes: omitir codigo_norm o designacion_norm se rechaza con NOT NULL
      expect(() =>
        db
          .prepare('INSERT INTO materia (id, codigo, nombre) VALUES (?, ?, ?)')
          .run(
            '55558888-5555-4555-8555-555555555551',
            'MAT  301',
            'Ecuaciones',
          ),
      ).toThrow(/NOT NULL constraint failed/);

      // Las vias soportadas (loadAcademicOffer) producen la misma clave canonica ante espacios dobles y Unicode NFD
      loadAcademicOffer(db, {
        personas: [],
        materias: [
          {
            id: '55558888-5555-4555-8555-555555555552',
            codigo: '  mat   302 ',
            nombre: 'Ecuaciones Diferenciales',
          },
        ],
        semestres: [],
        paralelos: [
          {
            id: 'aaaa8888-8888-4888-8888-888888888882',
            materiaId: '55558888-5555-4555-8555-555555555552',
            semestreId: SEED_IDS.semestres.actual,
            docenteId: SEED_IDS.personas.docenteUno,
            designacion: 'Paralelo   U\u0301nico '.normalize('NFD'),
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

      // Intentar registrar otra materia equivalente con espacios simples colisiona por codigo_norm
      expect(() =>
        loadAcademicOffer(db, {
          personas: [],
          materias: [
            {
              id: '55558888-5555-4555-8555-555555555559',
              codigo: 'MAT 302',
              nombre: 'Otra Materia',
            },
          ],
          semestres: [],
          paralelos: [],
        }),
      ).toThrow(/codigo_en_conflicto_con_otro_id/);
    } finally {
      db.close();
    }
  });

  it('actualiza una base con el esquema real de la 002 anterior mediante 003, detecta colisiones antes de cambiar datos y conserva relaciones', () => {
    const dbPath = join(tempDir, 'upgrade-from-legacy-002.sqlite');
    const db = openSqliteDatabase(dbPath);
    try {
      populateLegacy002Fixture(db);

      // Colision antes de normalizar sobre una base 002 real
      db.prepare(
        `INSERT INTO paralelo (id, materia_id, semestre_id, docente_id, designacion)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(
        LEGACY_002_UPPER_IDS.paraleloA.toLowerCase(),
        LEGACY_002_UPPER_IDS.materiaId,
        LEGACY_002_UPPER_IDS.semestreId,
        LEGACY_002_UPPER_IDS.docenteId,
        'Paralelo Colision 002',
      );

      expect(() => runMigrations(db, REGISTERED_MIGRATIONS)).toThrow(
        /Migracion 003 abortada.*paralelo \(1 colision\(es\) de UUID al normalizar a minusculas\)/,
      );

      // Comprobar que no se alteraron los datos existentes al abortar
      const unchanged = db
        .prepare('SELECT id FROM paralelo WHERE designacion = ?')
        .get('Paralelo A') as { id: string };
      expect(unchanged.id).toBe(LEGACY_002_UPPER_IDS.paraleloA);

      db.prepare('DELETE FROM paralelo WHERE designacion = ?').run(
        'Paralelo Colision 002',
      );

      // Aplicar migraciones evolutivas 003 y 004 sobre 001 + 002 previas
      const applied = runMigrations(db, REGISTERED_MIGRATIONS);
      expect(applied).toEqual({
        applied: ['003', '004'],
        skipped: ['001', '002'],
      });

      // Verificar normalizacion de claves y referencias + integridad FK
      const paralelos = db
        .prepare(
          'SELECT id, materia_id, semestre_id, docente_id FROM paralelo ORDER BY designacion ASC',
        )
        .all() as Array<{
        id: string;
        materia_id: string;
        semestre_id: string;
        docente_id: string;
      }>;
      expect(paralelos).toEqual([
        {
          id: LEGACY_002_UPPER_IDS.paraleloA.toLowerCase(),
          materia_id: LEGACY_002_UPPER_IDS.materiaId.toLowerCase(),
          semestre_id: LEGACY_002_UPPER_IDS.semestreId.toLowerCase(),
          docente_id: LEGACY_002_UPPER_IDS.docenteId.toLowerCase(),
        },
        {
          id: LEGACY_002_UPPER_IDS.paraleloB.toLowerCase(),
          materia_id: LEGACY_002_UPPER_IDS.materiaId.toLowerCase(),
          semestre_id: LEGACY_002_UPPER_IDS.semestreId.toLowerCase(),
          docente_id: LEGACY_002_UPPER_IDS.docenteId.toLowerCase(),
        },
      ]);

      const sesion = db
        .prepare('SELECT id, docente_id FROM sesion')
        .get() as { id: string; docente_id: string };
      expect(sesion).toEqual({
        id: LEGACY_002_UPPER_IDS.sesionId.toLowerCase(),
        docente_id: LEGACY_002_UPPER_IDS.docenteId.toLowerCase(),
      });
      expect(db.pragma('foreign_key_check')).toEqual([]);

      // Verificar backfill normalizado de 004 sobre datos heredados y tablas nuevas
      const materiaNorm = db
        .prepare('SELECT codigo_norm FROM materia WHERE id = ?')
        .get(LEGACY_002_UPPER_IDS.materiaId.toLowerCase()) as {
        codigo_norm: string;
      };
      expect(materiaNorm.codigo_norm).toBe('MAT-101');

      const elemTable = db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('elemento_competencia', 'inscripcion') ORDER BY name",
        )
        .all() as Array<{ name: string }>;
      expect(elemTable.map((r) => r.name)).toEqual([
        'elemento_competencia',
        'inscripcion',
      ]);

      // Segundo arranque idempotente
      expect(runMigrations(db, REGISTERED_MIGRATIONS)).toEqual({
        applied: [],
        skipped: ['001', '002', '003', '004'],
      });
    } finally {
      db.close();
    }
  });

  it('aborta migracion 004 antes del DDL con IDs explicitos si una base 003 tiene codigo o designacion vacios al normalizar', () => {
    const dbPath = join(tempDir, 'upgrade-003-blank-key.sqlite');
    const db = openSqliteDatabase(dbPath);
    try {
      runMigrations(db, [
        migration001OfertaAcademicaYSesiones,
        migration002ClavesNoNulasYFormatoUuid,
        migration003NormalizarUuidCanonico,
      ]);

      const blankMateriaId = '55557777-5555-4555-8555-555555555551';
      db.prepare('INSERT INTO materia (id, codigo, nombre) VALUES (?, ?, ?)').run(
        blankMateriaId,
        '   ',
        'Materia En Blanco',
      );

      expect(() => runMigrations(db, REGISTERED_MIGRATIONS)).toThrow(
        new RegExp(`Migracion 004 abortada.*${blankMateriaId}`),
      );

      // Verificar que la tabla original no fue alterada al abortar
      const stillPresent = db
        .prepare('SELECT id, codigo FROM materia WHERE id = ?')
        .get(blankMateriaId) as { id: string; codigo: string };
      expect(stillPresent).toEqual({ id: blankMateriaId, codigo: '   ' });
    } finally {
      db.close();
    }
  });

  it('valida el formato UUID al cargar la oferta academica antes de escribir en SQLite', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db);
      expect(() =>
        loadAcademicOffer(db, {
          personas: [],
          materias: [{ id: 'id-mal-formado', codigo: 'MAT-999', nombre: 'Test' }],
          semestres: [],
          paralelos: [],
        }),
      ).toThrow(/materia\[fila=1\]\.id/);
    } finally {
      db.close();
    }
  });
});
