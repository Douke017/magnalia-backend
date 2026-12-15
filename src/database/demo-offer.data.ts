import { ACCESS_ROLES } from '../common/constants/app.constants.js';
import {
  loadAcademicOffer,
  type AcademicOfferDataset,
  type SeedSummary,
} from './academic-offer.loader.js';
import type { SqlConnection } from './sql-connection.js';

export const SEED_IDS = {
  people: {
    teacherOne: '11111111-1111-4111-8111-111111111111',
    teacherTwo: '22222222-2222-4222-8222-222222222222',
    teacherWithoutAssignments: '33333333-3333-4333-8333-333333333333',
    studentWithoutAccess: '44444444-4444-4444-8444-444444444444',
  },
  subjects: {
    calculusI: '55555555-5555-4555-8555-555555555551',
    linearAlgebra: '55555555-5555-4555-8555-555555555552',
  },
  terms: {
    current: '66666666-6666-4666-8666-666666666661',
  },
  sections: {
    calculusA: 'aaaa1111-1111-4111-8111-111111111111',
    calculusB: 'aaaa2222-2222-4222-8222-222222222222',
    algebraA: 'bbbb1111-1111-4111-8111-111111111111',
    calculusC: 'aaaa3333-3333-4333-8333-333333333333',
  },
} as const;

export const SEED_EMAILS = {
  teacherOne: 'ana.martinez@ucb.edu.bo',
  teacherTwo: 'carlos.rojas@ucb.edu.bo',
  teacherWithoutAssignments: 'lucia.vargas@ucb.edu.bo',
  studentWithoutAccess: 'diego.paredes@ucb.edu.bo',
} as const;

export const DEMO_ACADEMIC_OFFER: AcademicOfferDataset = {
  people: [
    {
      id: SEED_IDS.people.teacherOne,
      universityEmail: SEED_EMAILS.teacherOne,
      fullName: 'Ana Martínez',
      ci: null,
      accessRole: ACCESS_ROLES.DOCENTE,
      createdAt: '2026-02-01T08:00:00.000Z',
    },
    {
      id: SEED_IDS.people.teacherTwo,
      universityEmail: SEED_EMAILS.teacherTwo,
      fullName: 'Carlos Rojas',
      ci: null,
      accessRole: ACCESS_ROLES.DOCENTE,
      createdAt: '2026-02-01T08:00:00.000Z',
    },
    {
      id: SEED_IDS.people.teacherWithoutAssignments,
      universityEmail: SEED_EMAILS.teacherWithoutAssignments,
      fullName: 'Lucía Vargas',
      ci: null,
      accessRole: ACCESS_ROLES.DOCENTE,
      createdAt: '2026-02-01T08:00:00.000Z',
    },
    {
      id: SEED_IDS.people.studentWithoutAccess,
      universityEmail: SEED_EMAILS.studentWithoutAccess,
      fullName: 'Diego Paredes',
      ci: '8234510',
      accessRole: ACCESS_ROLES.ESTUDIANTE,
      createdAt: '2026-02-01T08:00:00.000Z',
    },
  ],
  subjects: [
    { id: SEED_IDS.subjects.calculusI, code: 'MAT-101', name: 'Cálculo I' },
    {
      id: SEED_IDS.subjects.linearAlgebra,
      code: 'MAT-102',
      name: 'Álgebra Lineal',
    },
  ],
  terms: [
    { id: SEED_IDS.terms.current, period: '1-2026', current: true },
  ],
  sections: [
    {
      id: SEED_IDS.sections.calculusA,
      subjectId: SEED_IDS.subjects.calculusI,
      termId: SEED_IDS.terms.current,
      teacherId: SEED_IDS.people.teacherOne,
      designation: 'Paralelo 1',
    },
    {
      id: SEED_IDS.sections.calculusB,
      subjectId: SEED_IDS.subjects.calculusI,
      termId: SEED_IDS.terms.current,
      teacherId: SEED_IDS.people.teacherOne,
      designation: 'Paralelo 2',
    },
    {
      id: SEED_IDS.sections.algebraA,
      subjectId: SEED_IDS.subjects.linearAlgebra,
      termId: SEED_IDS.terms.current,
      teacherId: SEED_IDS.people.teacherOne,
      designation: 'Paralelo 1',
    },
    {
      id: SEED_IDS.sections.calculusC,
      subjectId: SEED_IDS.subjects.calculusI,
      termId: SEED_IDS.terms.current,
      teacherId: SEED_IDS.people.teacherTwo,
      designation: 'Paralelo 3',
    },
  ],
};

export async function seedDemoData(db: SqlConnection): Promise<SeedSummary> {
  return loadAcademicOffer(db, DEMO_ACADEMIC_OFFER);
}
