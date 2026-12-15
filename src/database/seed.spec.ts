import { ACCESS_ROLES } from '../common/constants/app.constants.js';
import {
  createIsolatedPostgresDatabase,
  TEST_POSTGRES_URL,
} from '../../test/helpers/postgres-test-db.js';
import {
  AcademicOfferConflictError,
  loadAcademicOffer,
  SEED_EMAILS,
  SEED_IDS,
  seedDemoData,
} from './seed.js';

describe.runIf(Boolean(TEST_POSTGRES_URL))(
  'Academic offer import idempotency, teacher ownership, and private conflict reporting (PostgreSQL)',
  () => {
    it('replays an identical offer and assigns sections to a new teacher in the same batch', async () => {
      const pgDb = await createIsolatedPostgresDatabase();
      try {
        const first = await seedDemoData(pgDb.sql);
        const second = await seedDemoData(pgDb.sql);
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
              designation: 'Paralelo 4',
            },
          ],
        };

        const afterFirst = await loadAcademicOffer(pgDb.sql, batch);
        expect(afterFirst.people).toBe(5);
        expect(afterFirst.sections).toBe(5);

        const afterRepeat = await loadAcademicOffer(pgDb.sql, batch);
        expect(afterRepeat).toEqual(afterFirst);
      } finally {
        await pgDb.close();
      }
    });

    it('rejects a section owned by a student and rolls back the entire batch', async () => {
      const pgDb = await createIsolatedPostgresDatabase();
      try {
        await seedDemoData(pgDb.sql);

        const validNewTeacherId = '99991111-1111-4111-8111-111111111111';
        const invalidSectionId = '9999aaaa-1111-4111-8111-111111111111';

        let caught: unknown;
        try {
          await loadAcademicOffer(pgDb.sql, {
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
                designation: 'Paralelo 5',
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
          await pgDb.sql.prepare('SELECT id FROM persona WHERE id = ?').get(validNewTeacherId),
        ).toBeUndefined();
        expect(
          await pgDb.sql.prepare('SELECT id FROM paralelo WHERE id = ?').get(invalidSectionId),
        ).toBeUndefined();
      } finally {
        await pgDb.close();
      }
    });

    it('detects person, subject, term, and section conflicts without exposing email or personal data', async () => {
      const pgDb = await createIsolatedPostgresDatabase();
      try {
        await seedDemoData(pgDb.sql);

        const markerIncoming = 'marcador.entrada.701@ucb.edu.bo';
        const markerStored = 'marcador.almacenado.702@ucb.edu.bo';
        await pgDb.sql
          .prepare('UPDATE persona SET correo_universitario = ? WHERE id = ?')
          .run(markerStored, SEED_IDS.people.teacherOne);

        let personError: unknown;
        try {
          await loadAcademicOffer(pgDb.sql, {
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
        expect(conflict.reasonCode).toBe('id_existente_con_datos_distintos');
        expect(conflict.message).not.toContain(markerIncoming);
        expect(conflict.message).not.toContain(markerStored);

        await expect(
          loadAcademicOffer(pgDb.sql, {
            people: [],
            subjects: [],
            terms: [{ id: '88888888-6666-4666-8666-666666666661', period: '1-2026' }],
            sections: [],
          }),
        ).rejects.toThrow(/entidad=semestre, fila=1, motivo=periodo_en_conflicto_con_otro_id/);

        await expect(
          loadAcademicOffer(pgDb.sql, {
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
        ).rejects.toThrow(/entidad=paralelo, fila=1, motivo=designacion_en_conflicto_con_otro_id/);
      } finally {
        await pgDb.close();
      }
    });
  },
);
