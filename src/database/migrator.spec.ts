import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSqliteDatabase } from './database.service.js';
import {
  LEGACY_002_UPPER_IDS,
  populateLegacy002Fixture,
} from '../../test/fixtures/legacy-002.fixture.js';
import { migration001OfertaAcademicaYSesiones } from './migrations/001_oferta_academica_y_sesiones.js';
import { REGISTERED_MIGRATIONS, runMigrations } from './migrator.js';
import { loadAcademicOffer, SEED_IDS, seedDemoData } from './seed.js';

describe('Migraciones evolutivas SQLite (001 -> 002 -> 003)', () => {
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

      seedDemoData(db);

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

      // Aplicar 003 (001 y 002 ya asentadas tras el intento previo donde 002 paso y 003 aborto)
      const upgradeRun = runMigrations(db, REGISTERED_MIGRATIONS);
      expect(upgradeRun.applied).toEqual(['003']);
      expect(upgradeRun.skipped).toEqual(['001', '002']);

      // Repeticion idempotente
      const repeatRun = runMigrations(db, REGISTERED_MIGRATIONS);
      expect(repeatRun).toEqual({
        applied: [],
        skipped: ['001', '002', '003'],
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
            `INSERT INTO paralelo (id, materia_id, semestre_id, docente_id, designacion)
             VALUES (?, ?, ?, ?, ?)`,
          )
          .run(
            'BBBB9999-9999-4999-8999-999999999999',
            SEED_IDS.materias.calculoI,
            SEED_IDS.semestres.actual,
            SEED_IDS.personas.docenteUno,
            'Paralelo Mayusculas Nuevo',
          ),
      ).toThrow(/CHECK constraint failed/);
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

      // Aplicar migracion evolutiva 003 sobre 001 + 002 previas
      const applied = runMigrations(db, REGISTERED_MIGRATIONS);
      expect(applied).toEqual({
        applied: ['003'],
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

      // Segundo arranque idempotente
      expect(runMigrations(db, REGISTERED_MIGRATIONS)).toEqual({
        applied: [],
        skipped: ['001', '002', '003'],
      });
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
