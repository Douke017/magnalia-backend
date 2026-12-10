import { ACCESS_ROLES } from '../common/constants/app.constants.js';
import { openSqliteDatabase } from './database.service.js';
import { runMigrations } from './migrator.js';
import {
  AcademicOfferConflictError,
  loadAcademicOffer,
  SEED_EMAILS,
  SEED_IDS,
  seedDemoData,
} from './seed.js';

describe('Academic offer import idempotency, teacher ownership, and private conflict reporting', () => {
  it('replays an identical offer and assigns sections to a new teacher in the same batch', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db);
      const first = seedDemoData(db);
      const second = seedDemoData(db);
      expect(first).toEqual({
        people: 4,
        subjects: 2,
        terms: 1,
        sections: 4,
      });
      expect(second).toEqual(first);

      const newTeacherId = '77771111-1111-4111-8111-111111111111';
      const newSectionId = '7777aaaa-1111-4111-8111-111111111111';
      const batch = {
        people: [
          {
            id: newTeacherId,
            universityEmail: 'docente.nuevo@ucb.edu.bo',
            fullName: 'Docente Nuevo',
            ci: null,
            accessRole: ACCESS_ROLES.DOCENTE,
            createdAt: '2026-02-01T08:00:00.000Z',
          },
        ],
        subjects: [],
        terms: [],
        sections: [
          {
            id: newSectionId,
            subjectId: SEED_IDS.subjects.calculusI,
            termId: SEED_IDS.terms.current,
            teacherId: newTeacherId,
            designation: 'Paralelo D',
          },
        ],
      };

      const afterFirst = loadAcademicOffer(db, batch);
      expect(afterFirst.people).toBe(5);
      expect(afterFirst.sections).toBe(5);

      const afterRepeat = loadAcademicOffer(db, batch);
      expect(afterRepeat).toEqual(afterFirst);
    } finally {
      db.close();
    }
  });

  it('rejects a section owned by a student and rolls back the entire batch', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db);
      seedDemoData(db);

      const validNewTeacherId = '99991111-1111-4111-8111-111111111111';
      const invalidSectionId = '9999aaaa-1111-4111-8111-111111111111';

      let caught: unknown;
      try {
        loadAcademicOffer(db, {
          people: [
            {
              id: validNewTeacherId,
              universityEmail: 'docente.lote.est@ucb.edu.bo',
              fullName: 'Docente En Lote',
              ci: null,
              accessRole: ACCESS_ROLES.DOCENTE,
              createdAt: '2026-02-01T08:00:00.000Z',
            },
          ],
          subjects: [],
          terms: [],
          sections: [
            {
              id: invalidSectionId,
              subjectId: SEED_IDS.subjects.calculusI,
              termId: SEED_IDS.terms.current,
              teacherId: SEED_IDS.people.studentWithoutAccess,
              designation: 'Paralelo E',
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
      expect(conflict.message).not.toContain(SEED_EMAILS.studentWithoutAccess);

      expect(
        db.prepare('SELECT id FROM persona WHERE id = ?').get(validNewTeacherId),
      ).toBeUndefined();
      expect(
        db
          .prepare('SELECT id FROM paralelo WHERE id = ?')
          .get(invalidSectionId),
      ).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it('rejects a section owned by a person without access and rolls back the entire batch', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db);
      seedDemoData(db);

      const withoutAccessId = '44445555-4444-4444-8444-444444444444';
      const validNewSubjectId = '99995555-5555-4555-8555-555555555559';
      const invalidSectionId = '9999bbbb-1111-4111-8111-111111111111';

      db.prepare(
        `INSERT INTO persona (id, correo_universitario, nombre_completo, ci, perfil_acceso, google_sub, creado_en)
         VALUES (?, ?, ?, NULL, 'SIN_ACCESO', NULL, ?)`,
      ).run(
        withoutAccessId,
        'sin.acceso@ucb.edu.bo',
        'Usuario Sin Acceso',
        '2026-02-01T08:00:00.000Z',
      );

      let caught: unknown;
      try {
        loadAcademicOffer(db, {
          people: [],
          subjects: [
            {
              id: validNewSubjectId,
              code: 'MAT-309',
              name: 'Ecuaciones Diferenciales',
            },
          ],
          terms: [],
          sections: [
            {
              id: invalidSectionId,
              subjectId: validNewSubjectId,
              termId: SEED_IDS.terms.current,
              teacherId: withoutAccessId,
              designation: 'Paralelo F',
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
        db.prepare('SELECT id FROM materia WHERE id = ?').get(validNewSubjectId),
      ).toBeUndefined();
      expect(
        db
          .prepare('SELECT id FROM paralelo WHERE id = ?')
          .get(invalidSectionId),
      ).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it('rejects a section with a missing owner and rolls back the entire batch', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db);
      seedDemoData(db);

      const validNewTeacherId = '99992222-1111-4111-8111-111111111111';
      const nonexistentOwnerId = '99999999-9999-4999-8999-999999999999';
      const invalidSectionId = '9999cccc-1111-4111-8111-111111111111';

      let caught: unknown;
      try {
        loadAcademicOffer(db, {
          people: [
            {
              id: validNewTeacherId,
              universityEmail: 'docente.lote.inex@ucb.edu.bo',
              fullName: 'Docente Valido Prev',
              ci: null,
              accessRole: ACCESS_ROLES.DOCENTE,
              createdAt: '2026-02-01T08:00:00.000Z',
            },
          ],
          subjects: [],
          terms: [],
          sections: [
            {
              id: invalidSectionId,
              subjectId: SEED_IDS.subjects.calculusI,
              termId: SEED_IDS.terms.current,
              teacherId: nonexistentOwnerId,
              designation: 'Paralelo G',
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
        db.prepare('SELECT id FROM persona WHERE id = ?').get(validNewTeacherId),
      ).toBeUndefined();
      expect(
        db
          .prepare('SELECT id FROM paralelo WHERE id = ?')
          .get(invalidSectionId),
      ).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it('reports entity, row, and reason for a new subject UUID with an existing code and rolls back the batch', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db);
      seedDemoData(db);

      const newPersonId = '99999999-1111-4111-8111-111111111111';
      const conflictSubjectId = '99999999-5555-4555-8555-555555555551';

      let caught: unknown;
      try {
        loadAcademicOffer(db, {
          people: [
            {
              id: newPersonId,
              universityEmail: 'nuevo.docente@ucb.edu.bo',
              fullName: 'Nuevo Docente',
              ci: null,
              accessRole: ACCESS_ROLES.DOCENTE,
              createdAt: '2026-02-01T08:00:00.000Z',
            },
          ],
          subjects: [
            {
              id: conflictSubjectId,
              code: 'MAT-101',
              name: 'Cálculo I',
            },
          ],
          terms: [],
          sections: [],
        });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(AcademicOfferConflictError);
      const conflict = caught as AcademicOfferConflictError;
      expect(conflict.entity).toBe('materia');
      expect(conflict.rowNumber).toBe(1);
      expect(conflict.reasonCode).toBe('codigo_en_conflicto_con_otro_id');

      const personPersisted = db
        .prepare('SELECT id FROM persona WHERE id = ?')
        .get(newPersonId);
      expect(personPersisted).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it('detects person, term, and section conflicts without exposing email or personal data', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db);
      seedDemoData(db);

      const markerIncoming = 'marcador.entrada.701@ucb.edu.bo';
      const markerStored = 'marcador.almacenado.702@ucb.edu.bo';
      db.prepare('UPDATE persona SET correo_universitario = ? WHERE id = ?').run(
        markerStored,
        SEED_IDS.people.teacherOne,
      );

      let personError: unknown;
      try {
        loadAcademicOffer(db, {
          people: [
            {
              id: SEED_IDS.people.teacherOne,
              universityEmail: markerIncoming,
              fullName: 'Ana Martínez',
              ci: null,
              accessRole: ACCESS_ROLES.DOCENTE,
              createdAt: '2026-02-01T08:00:00.000Z',
            },
          ],
          subjects: [],
          terms: [],
          sections: [],
        });
      } catch (error) {
        personError = error;
      }

      expect(personError).toBeInstanceOf(AcademicOfferConflictError);
      const conflict = personError as AcademicOfferConflictError;
      expect(conflict.entity).toBe('persona');
      expect(conflict.rowNumber).toBe(1);
      expect(conflict.reasonCode).toBe('id_existente_con_datos_distintos');
      expect(conflict.message).not.toContain(markerIncoming);
      expect(conflict.message).not.toContain(markerStored);

      let duplicateEmailErr: unknown;
      try {
        loadAcademicOffer(db, {
          people: [
            {
              id: '88888888-1111-4111-8111-111111111111',
              universityEmail: SEED_EMAILS.teacherTwo,
              fullName: 'Carlos Rojas',
              ci: null,
              accessRole: ACCESS_ROLES.DOCENTE,
              createdAt: '2026-02-01T08:00:00.000Z',
            },
          ],
          subjects: [],
          terms: [],
          sections: [],
        });
      } catch (error) {
        duplicateEmailErr = error;
      }
      expect(duplicateEmailErr).toBeInstanceOf(AcademicOfferConflictError);
      expect((duplicateEmailErr as AcademicOfferConflictError).reasonCode).toBe(
        'correo_en_conflicto_con_otro_id',
      );
      expect((duplicateEmailErr as Error).message).not.toContain(
        SEED_EMAILS.teacherTwo,
      );

      expect(() =>
        loadAcademicOffer(db, {
          people: [],
          subjects: [],
          terms: [
            {
              id: '88888888-6666-4666-8666-666666666661',
              period: '1-2026',
            },
          ],
          sections: [],
        }),
      ).toThrow(/entidad=semestre, fila=1, motivo=periodo_en_conflicto_con_otro_id/);

      expect(() =>
        loadAcademicOffer(db, {
          people: [],
          subjects: [],
          terms: [],
          sections: [
            {
              id: '88888888-aaaa-4111-8111-111111111111',
              subjectId: SEED_IDS.subjects.calculusI,
              termId: SEED_IDS.terms.current,
              teacherId: SEED_IDS.people.teacherOne,
              designation: 'Paralelo 1',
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

  it('upgrades previous demo section names A/B/C to 1/2/3 while preserving UUIDs and links when seeded again', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db);
      seedDemoData(db);

      // Simulate the historical A/B/C section designations and a linked item.
      db.prepare(
        "UPDATE paralelo SET designacion = 'Paralelo A', designacion_norm = 'paralelo a' WHERE id = ?",
      ).run(SEED_IDS.sections.calculusA);
      db.prepare(
        "UPDATE paralelo SET designacion = 'Paralelo B', designacion_norm = 'paralelo b' WHERE id = ?",
      ).run(SEED_IDS.sections.calculusB);
      db.prepare(
        "UPDATE paralelo SET designacion = 'Paralelo A', designacion_norm = 'paralelo a' WHERE id = ?",
      ).run(SEED_IDS.sections.algebraA);
      db.prepare(
        "UPDATE paralelo SET designacion = 'Paralelo C', designacion_norm = 'paralelo c' WHERE id = ?",
      ).run(SEED_IDS.sections.calculusC);

      const elemId = '99991111-1111-4111-8111-111111111111';
      db.prepare(
        `INSERT INTO elemento_competencia (id, paralelo_id, nombre, nombre_norm, creado_en)
         VALUES (?, ?, 'Derivadas', 'derivadas', '2026-02-01T08:00:00.000Z')`,
      ).run(elemId, SEED_IDS.sections.calculusA);

      // Running seedDemoData again completes the transition.
      seedDemoData(db);
      seedDemoData(db);

      const rows = db
        .prepare('SELECT id, designacion, designacion_norm FROM paralelo ORDER BY id')
        .all() as Array<{ id: string; designacion: string; designacion_norm: string }>;
      expect(rows).toEqual([
        {
          id: SEED_IDS.sections.calculusA,
          designacion: 'Paralelo 1',
          designacion_norm: 'paralelo 1',
        },
        {
          id: SEED_IDS.sections.calculusB,
          designacion: 'Paralelo 2',
          designacion_norm: 'paralelo 2',
        },
        {
          id: SEED_IDS.sections.calculusC,
          designacion: 'Paralelo 3',
          designacion_norm: 'paralelo 3',
        },
        {
          id: SEED_IDS.sections.algebraA,
          designacion: 'Paralelo 1',
          designacion_norm: 'paralelo 1',
        },
      ]);

      const elemStillLinked = db
        .prepare('SELECT paralelo_id FROM elemento_competencia WHERE id = ?')
        .get(elemId) as { paralelo_id: string };
      expect(elemStillLinked.paralelo_id).toBe(SEED_IDS.sections.calculusA);
    } finally {
      db.close();
    }
  });

  it('rolls back all demo renames if an offer import detects a collision in another section', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db);
      seedDemoData(db);

      // Restore the historical A/B/C designations for the demo UUIDs.
      db.prepare(
        "UPDATE paralelo SET designacion = 'Paralelo A', designacion_norm = 'paralelo a' WHERE id = ?",
      ).run(SEED_IDS.sections.calculusA);
      db.prepare(
        "UPDATE paralelo SET designacion = 'Paralelo B', designacion_norm = 'paralelo b' WHERE id = ?",
      ).run(SEED_IDS.sections.calculusB);

      // Create a section owned by another teacher at Paralelo 2 in MAT-101 / 1-2026 to force a collision.
      db.prepare(
        `INSERT INTO paralelo (id, materia_id, semestre_id, docente_id, designacion, designacion_norm)
         VALUES (?, ?, ?, ?, 'Paralelo 2', 'paralelo 2')`,
      ).run(
        'dddd9999-9999-4999-8999-999999999999',
        SEED_IDS.subjects.calculusI,
        SEED_IDS.terms.current,
        SEED_IDS.people.teacherTwo,
      );

      expect(() => seedDemoData(db)).toThrow(AcademicOfferConflictError);

      // Verify atomic rollback by checking that calculusA still uses 'Paralelo A'.
      const calculusA = db
        .prepare('SELECT designacion, designacion_norm FROM paralelo WHERE id = ?')
        .get(SEED_IDS.sections.calculusA) as {
        designacion: string;
        designacion_norm: string;
      };
      expect(calculusA).toEqual({
        designacion: 'Paralelo A',
        designacion_norm: 'paralelo a',
      });
    } finally {
      db.close();
    }
  });
});
