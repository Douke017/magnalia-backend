import { PERFILES_ACCESO } from '../common/constants/app.constants.js';
import { openSqliteDatabase } from './database.service.js';
import { runMigrations } from './migrator.js';
import {
  AcademicOfferConflictError,
  loadAcademicOffer,
  SEED_EMAILS,
  SEED_IDS,
  seedDemoData,
} from './seed.js';

describe('Carga de oferta academica (idempotencia, titular docente y conflictos sin PII con rollback)', () => {
  it('permite repetir una carga identica de forma idempotente y asignar paralelos a un docente nuevo del mismo lote', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db);
      const first = seedDemoData(db);
      const second = seedDemoData(db);
      expect(first).toEqual({
        personas: 4,
        materias: 2,
        semestres: 1,
        paralelos: 4,
      });
      expect(second).toEqual(first);

      const newDocenteId = '77771111-1111-4111-8111-111111111111';
      const newParaleloId = '7777aaaa-1111-4111-8111-111111111111';
      const batch = {
        personas: [
          {
            id: newDocenteId,
            correoUniversitario: 'docente.nuevo@ucb.edu.bo',
            nombreCompleto: 'Docente Nuevo',
            ci: null,
            perfilAcceso: PERFILES_ACCESO.DOCENTE,
            creadoEn: '2026-02-01T08:00:00.000Z',
          },
        ],
        materias: [],
        semestres: [],
        paralelos: [
          {
            id: newParaleloId,
            materiaId: SEED_IDS.materias.calculoI,
            semestreId: SEED_IDS.semestres.actual,
            docenteId: newDocenteId,
            designacion: 'Paralelo D',
          },
        ],
      };

      const afterFirst = loadAcademicOffer(db, batch);
      expect(afterFirst.personas).toBe(5);
      expect(afterFirst.paralelos).toBe(5);

      const afterRepeat = loadAcademicOffer(db, batch);
      expect(afterRepeat).toEqual(afterFirst);
    } finally {
      db.close();
    }
  });

  it('rechaza un paralelo cuyo titular tiene perfil ESTUDIANTE y revierte todo el lote', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db);
      seedDemoData(db);

      const validNewDocenteId = '99991111-1111-4111-8111-111111111111';
      const invalidParaleloId = '9999aaaa-1111-4111-8111-111111111111';

      let caught: unknown;
      try {
        loadAcademicOffer(db, {
          personas: [
            {
              id: validNewDocenteId,
              correoUniversitario: 'docente.lote.est@ucb.edu.bo',
              nombreCompleto: 'Docente En Lote',
              ci: null,
              perfilAcceso: PERFILES_ACCESO.DOCENTE,
              creadoEn: '2026-02-01T08:00:00.000Z',
            },
          ],
          materias: [],
          semestres: [],
          paralelos: [
            {
              id: invalidParaleloId,
              materiaId: SEED_IDS.materias.calculoI,
              semestreId: SEED_IDS.semestres.actual,
              docenteId: SEED_IDS.personas.estudianteSinAcceso,
              designacion: 'Paralelo E',
            },
          ],
        });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(AcademicOfferConflictError);
      const conflict = caught as AcademicOfferConflictError;
      expect(conflict.entity).toBe('paralelo');
      expect(conflict.rowNumber).toBe(1);
      expect(conflict.reasonCode).toBe('titular_sin_perfil_docente');
      expect(conflict.message).not.toContain(SEED_EMAILS.estudianteSinAcceso);

      expect(
        db.prepare('SELECT id FROM persona WHERE id = ?').get(validNewDocenteId),
      ).toBeUndefined();
      expect(
        db
          .prepare('SELECT id FROM paralelo WHERE id = ?')
          .get(invalidParaleloId),
      ).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it('rechaza un paralelo cuyo titular tiene perfil SIN_ACCESO y revierte todo el lote', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db);
      seedDemoData(db);

      const sinAccesoId = '44445555-4444-4444-8444-444444444444';
      const validNewMateriaId = '99995555-5555-4555-8555-555555555559';
      const invalidParaleloId = '9999bbbb-1111-4111-8111-111111111111';

      db.prepare(
        `INSERT INTO persona (id, correo_universitario, nombre_completo, ci, perfil_acceso, google_sub, creado_en)
         VALUES (?, ?, ?, NULL, 'SIN_ACCESO', NULL, ?)`,
      ).run(
        sinAccesoId,
        'sin.acceso@ucb.edu.bo',
        'Usuario Sin Acceso',
        '2026-02-01T08:00:00.000Z',
      );

      let caught: unknown;
      try {
        loadAcademicOffer(db, {
          personas: [],
          materias: [
            {
              id: validNewMateriaId,
              codigo: 'MAT-309',
              nombre: 'Ecuaciones Diferenciales',
            },
          ],
          semestres: [],
          paralelos: [
            {
              id: invalidParaleloId,
              materiaId: validNewMateriaId,
              semestreId: SEED_IDS.semestres.actual,
              docenteId: sinAccesoId,
              designacion: 'Paralelo F',
            },
          ],
        });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(AcademicOfferConflictError);
      const conflict = caught as AcademicOfferConflictError;
      expect(conflict.entity).toBe('paralelo');
      expect(conflict.rowNumber).toBe(1);
      expect(conflict.reasonCode).toBe('titular_sin_perfil_docente');
      expect(conflict.message).not.toContain('sin.acceso@ucb.edu.bo');

      expect(
        db.prepare('SELECT id FROM materia WHERE id = ?').get(validNewMateriaId),
      ).toBeUndefined();
      expect(
        db
          .prepare('SELECT id FROM paralelo WHERE id = ?')
          .get(invalidParaleloId),
      ).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it('rechaza un paralelo cuyo titular no existe y revierte todo el lote', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db);
      seedDemoData(db);

      const validNewDocenteId = '99992222-1111-4111-8111-111111111111';
      const nonexistentTitularId = '99999999-9999-4999-8999-999999999999';
      const invalidParaleloId = '9999cccc-1111-4111-8111-111111111111';

      let caught: unknown;
      try {
        loadAcademicOffer(db, {
          personas: [
            {
              id: validNewDocenteId,
              correoUniversitario: 'docente.lote.inex@ucb.edu.bo',
              nombreCompleto: 'Docente Valido Prev',
              ci: null,
              perfilAcceso: PERFILES_ACCESO.DOCENTE,
              creadoEn: '2026-02-01T08:00:00.000Z',
            },
          ],
          materias: [],
          semestres: [],
          paralelos: [
            {
              id: invalidParaleloId,
              materiaId: SEED_IDS.materias.calculoI,
              semestreId: SEED_IDS.semestres.actual,
              docenteId: nonexistentTitularId,
              designacion: 'Paralelo G',
            },
          ],
        });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(AcademicOfferConflictError);
      const conflict = caught as AcademicOfferConflictError;
      expect(conflict.entity).toBe('paralelo');
      expect(conflict.rowNumber).toBe(1);
      expect(conflict.reasonCode).toBe('titular_inexistente');

      expect(
        db.prepare('SELECT id FROM persona WHERE id = ?').get(validNewDocenteId),
      ).toBeUndefined();
      expect(
        db
          .prepare('SELECT id FROM paralelo WHERE id = ?')
          .get(invalidParaleloId),
      ).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it('rechaza una materia con UUID nuevo y codigo existente con entidad, fila y motivo, y revierte todo el lote', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db);
      seedDemoData(db);

      const newPersonaId = '99999999-1111-4111-8111-111111111111';
      const conflictMateriaId = '99999999-5555-4555-8555-555555555551';

      let caught: unknown;
      try {
        loadAcademicOffer(db, {
          personas: [
            {
              id: newPersonaId,
              correoUniversitario: 'nuevo.docente@ucb.edu.bo',
              nombreCompleto: 'Nuevo Docente',
              ci: null,
              perfilAcceso: PERFILES_ACCESO.DOCENTE,
              creadoEn: '2026-02-01T08:00:00.000Z',
            },
          ],
          materias: [
            {
              id: conflictMateriaId,
              codigo: 'MAT-101',
              nombre: 'Cálculo I',
            },
          ],
          semestres: [],
          paralelos: [],
        });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(AcademicOfferConflictError);
      const conflict = caught as AcademicOfferConflictError;
      expect(conflict.entity).toBe('materia');
      expect(conflict.rowNumber).toBe(1);
      expect(conflict.reasonCode).toBe('codigo_en_conflicto_con_otro_id');

      const personaPersistida = db
        .prepare('SELECT id FROM persona WHERE id = ?')
        .get(newPersonaId);
      expect(personaPersistida).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it('detecta conflictos en persona sin exponer correos ni datos personales, y tambien en semestre y paralelo', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db);
      seedDemoData(db);

      const markerIncoming = 'marcador.entrada.701@ucb.edu.bo';
      const markerStored = 'marcador.almacenado.702@ucb.edu.bo';
      db.prepare('UPDATE persona SET correo_universitario = ? WHERE id = ?').run(
        markerStored,
        SEED_IDS.personas.docenteUno,
      );

      let personaError: unknown;
      try {
        loadAcademicOffer(db, {
          personas: [
            {
              id: SEED_IDS.personas.docenteUno,
              correoUniversitario: markerIncoming,
              nombreCompleto: 'Ana Martínez',
              ci: null,
              perfilAcceso: PERFILES_ACCESO.DOCENTE,
              creadoEn: '2026-02-01T08:00:00.000Z',
            },
          ],
          materias: [],
          semestres: [],
          paralelos: [],
        });
      } catch (error) {
        personaError = error;
      }

      expect(personaError).toBeInstanceOf(AcademicOfferConflictError);
      const conflict = personaError as AcademicOfferConflictError;
      expect(conflict.entity).toBe('persona');
      expect(conflict.rowNumber).toBe(1);
      expect(conflict.reasonCode).toBe('id_existente_con_datos_distintos');
      expect(conflict.message).not.toContain(markerIncoming);
      expect(conflict.message).not.toContain(markerStored);

      let duplicateEmailErr: unknown;
      try {
        loadAcademicOffer(db, {
          personas: [
            {
              id: '88888888-1111-4111-8111-111111111111',
              correoUniversitario: SEED_EMAILS.docenteDos,
              nombreCompleto: 'Carlos Rojas',
              ci: null,
              perfilAcceso: PERFILES_ACCESO.DOCENTE,
              creadoEn: '2026-02-01T08:00:00.000Z',
            },
          ],
          materias: [],
          semestres: [],
          paralelos: [],
        });
      } catch (error) {
        duplicateEmailErr = error;
      }
      expect(duplicateEmailErr).toBeInstanceOf(AcademicOfferConflictError);
      expect((duplicateEmailErr as AcademicOfferConflictError).reasonCode).toBe(
        'correo_en_conflicto_con_otro_id',
      );
      expect((duplicateEmailErr as Error).message).not.toContain(
        SEED_EMAILS.docenteDos,
      );

      expect(() =>
        loadAcademicOffer(db, {
          personas: [],
          materias: [],
          semestres: [
            {
              id: '88888888-6666-4666-8666-666666666661',
              periodo: '1-2026',
            },
          ],
          paralelos: [],
        }),
      ).toThrow(/entidad=semestre, fila=1, motivo=periodo_en_conflicto_con_otro_id/);

      expect(() =>
        loadAcademicOffer(db, {
          personas: [],
          materias: [],
          semestres: [],
          paralelos: [
            {
              id: '88888888-aaaa-4111-8111-111111111111',
              materiaId: SEED_IDS.materias.calculoI,
              semestreId: SEED_IDS.semestres.actual,
              docenteId: SEED_IDS.personas.docenteUno,
              designacion: 'Paralelo 1',
            },
          ],
        }),
      ).toThrow(
        /entidad=paralelo, fila=1, motivo=designacion_en_conflicto_con_otro_id/,
      );
    } finally {
      db.close();
    }
  });

  it('transiciona una base demo previa (Paralelo A/B/C) a Paralelo 1/2/3 preservando UUIDs y vinculos al reejecutar seedDemoData', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db);
      seedDemoData(db);

      // Simular estado historico con Paralelo A/B/C y un elemento vinculado
      db.prepare(
        "UPDATE paralelo SET designacion = 'Paralelo A', designacion_norm = 'paralelo a' WHERE id = ?",
      ).run(SEED_IDS.paralelos.calculoA);
      db.prepare(
        "UPDATE paralelo SET designacion = 'Paralelo B', designacion_norm = 'paralelo b' WHERE id = ?",
      ).run(SEED_IDS.paralelos.calculoB);
      db.prepare(
        "UPDATE paralelo SET designacion = 'Paralelo A', designacion_norm = 'paralelo a' WHERE id = ?",
      ).run(SEED_IDS.paralelos.algebraA);
      db.prepare(
        "UPDATE paralelo SET designacion = 'Paralelo C', designacion_norm = 'paralelo c' WHERE id = ?",
      ).run(SEED_IDS.paralelos.calculoC);

      const elemId = '99991111-1111-4111-8111-111111111111';
      db.prepare(
        `INSERT INTO elemento_competencia (id, paralelo_id, nombre, nombre_norm, creado_en)
         VALUES (?, ?, 'Derivadas', 'derivadas', '2026-02-01T08:00:00.000Z')`,
      ).run(elemId, SEED_IDS.paralelos.calculoA);

      // Reejecutar seedDemoData debe transicionar limpiamente sin fallar
      seedDemoData(db);
      seedDemoData(db);

      const rows = db
        .prepare('SELECT id, designacion, designacion_norm FROM paralelo ORDER BY id')
        .all() as Array<{ id: string; designacion: string; designacion_norm: string }>;
      expect(rows).toEqual([
        {
          id: SEED_IDS.paralelos.calculoA,
          designacion: 'Paralelo 1',
          designacion_norm: 'paralelo 1',
        },
        {
          id: SEED_IDS.paralelos.calculoB,
          designacion: 'Paralelo 2',
          designacion_norm: 'paralelo 2',
        },
        {
          id: SEED_IDS.paralelos.calculoC,
          designacion: 'Paralelo 3',
          designacion_norm: 'paralelo 3',
        },
        {
          id: SEED_IDS.paralelos.algebraA,
          designacion: 'Paralelo 1',
          designacion_norm: 'paralelo 1',
        },
      ]);

      const elemStillLinked = db
        .prepare('SELECT paralelo_id FROM elemento_competencia WHERE id = ?')
        .get(elemId) as { paralelo_id: string };
      expect(elemStillLinked.paralelo_id).toBe(SEED_IDS.paralelos.calculoA);
    } finally {
      db.close();
    }
  });

  it('revierte todos los renombres demo si loadAcademicOffer detecta una colision en otro paralelo (atomicidad total)', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db);
      seedDemoData(db);

      // Restaurar nombres historicos A/B/C en los UUIDs demo
      db.prepare(
        "UPDATE paralelo SET designacion = 'Paralelo A', designacion_norm = 'paralelo a' WHERE id = ?",
      ).run(SEED_IDS.paralelos.calculoA);
      db.prepare(
        "UPDATE paralelo SET designacion = 'Paralelo B', designacion_norm = 'paralelo b' WHERE id = ?",
      ).run(SEED_IDS.paralelos.calculoB);

      // Insertar un paralelo ajeno ocupando Paralelo 2 en MAT-101 / 1-2026 para provocar colision
      db.prepare(
        `INSERT INTO paralelo (id, materia_id, semestre_id, docente_id, designacion, designacion_norm)
         VALUES (?, ?, ?, ?, 'Paralelo 2', 'paralelo 2')`,
      ).run(
        'dddd9999-9999-4999-8999-999999999999',
        SEED_IDS.materias.calculoI,
        SEED_IDS.semestres.actual,
        SEED_IDS.personas.docenteDos,
      );

      expect(() => seedDemoData(db)).toThrow(AcademicOfferConflictError);

      // Verificar que NO quedo ningun renombre parcial (calculoA sigue siendo 'Paralelo A')
      const calculoA = db
        .prepare('SELECT designacion, designacion_norm FROM paralelo WHERE id = ?')
        .get(SEED_IDS.paralelos.calculoA) as {
        designacion: string;
        designacion_norm: string;
      };
      expect(calculoA).toEqual({
        designacion: 'Paralelo A',
        designacion_norm: 'paralelo a',
      });
    } finally {
      db.close();
    }
  });
});
