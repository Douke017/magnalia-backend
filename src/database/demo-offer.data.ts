import type Database from 'better-sqlite3';
import { PERFILES_ACCESO } from '../common/constants/app.constants.js';
import {
  loadAcademicOffer,
  type OfertaAcademicaDataset,
  type SeedSummary,
} from './academic-offer.loader.js';

export const SEED_IDS = {
  personas: {
    docenteUno: '11111111-1111-4111-8111-111111111111',
    docenteDos: '22222222-2222-4222-8222-222222222222',
    docenteSinAsignaciones: '33333333-3333-4333-8333-333333333333',
    estudianteSinAcceso: '44444444-4444-4444-8444-444444444444',
  },
  materias: {
    calculoI: '55555555-5555-4555-8555-555555555551',
    algebraLineal: '55555555-5555-4555-8555-555555555552',
  },
  semestres: {
    actual: '66666666-6666-4666-8666-666666666661',
  },
  paralelos: {
    calculoA: 'aaaa1111-1111-4111-8111-111111111111',
    calculoB: 'aaaa2222-2222-4222-8222-222222222222',
    algebraA: 'bbbb1111-1111-4111-8111-111111111111',
    calculoC: 'aaaa3333-3333-4333-8333-333333333333',
  },
} as const;

export const SEED_EMAILS = {
  docenteUno: 'ana.martinez@ucb.edu.bo',
  docenteDos: 'carlos.rojas@ucb.edu.bo',
  docenteSinAsignaciones: 'lucia.vargas@ucb.edu.bo',
  estudianteSinAcceso: 'diego.paredes@ucb.edu.bo',
} as const;

export const DEMO_ACADEMIC_OFFER: OfertaAcademicaDataset = {
  personas: [
    {
      id: SEED_IDS.personas.docenteUno,
      correoUniversitario: SEED_EMAILS.docenteUno,
      nombreCompleto: 'Ana Martínez',
      ci: null,
      perfilAcceso: PERFILES_ACCESO.DOCENTE,
      creadoEn: '2026-02-01T08:00:00.000Z',
    },
    {
      id: SEED_IDS.personas.docenteDos,
      correoUniversitario: SEED_EMAILS.docenteDos,
      nombreCompleto: 'Carlos Rojas',
      ci: null,
      perfilAcceso: PERFILES_ACCESO.DOCENTE,
      creadoEn: '2026-02-01T08:00:00.000Z',
    },
    {
      id: SEED_IDS.personas.docenteSinAsignaciones,
      correoUniversitario: SEED_EMAILS.docenteSinAsignaciones,
      nombreCompleto: 'Lucía Vargas',
      ci: null,
      perfilAcceso: PERFILES_ACCESO.DOCENTE,
      creadoEn: '2026-02-01T08:00:00.000Z',
    },
    {
      id: SEED_IDS.personas.estudianteSinAcceso,
      correoUniversitario: SEED_EMAILS.estudianteSinAcceso,
      nombreCompleto: 'Diego Paredes',
      ci: '8234510',
      perfilAcceso: PERFILES_ACCESO.ESTUDIANTE,
      creadoEn: '2026-02-01T08:00:00.000Z',
    },
  ],
  materias: [
    { id: SEED_IDS.materias.calculoI, codigo: 'MAT-101', nombre: 'Cálculo I' },
    {
      id: SEED_IDS.materias.algebraLineal,
      codigo: 'MAT-102',
      nombre: 'Álgebra Lineal',
    },
  ],
  semestres: [{ id: SEED_IDS.semestres.actual, periodo: '1-2026' }],
  paralelos: [
    {
      id: SEED_IDS.paralelos.calculoA,
      materiaId: SEED_IDS.materias.calculoI,
      semestreId: SEED_IDS.semestres.actual,
      docenteId: SEED_IDS.personas.docenteUno,
      designacion: 'Paralelo A',
    },
    {
      id: SEED_IDS.paralelos.calculoB,
      materiaId: SEED_IDS.materias.calculoI,
      semestreId: SEED_IDS.semestres.actual,
      docenteId: SEED_IDS.personas.docenteUno,
      designacion: 'Paralelo B',
    },
    {
      id: SEED_IDS.paralelos.algebraA,
      materiaId: SEED_IDS.materias.algebraLineal,
      semestreId: SEED_IDS.semestres.actual,
      docenteId: SEED_IDS.personas.docenteUno,
      designacion: 'Paralelo A',
    },
    {
      id: SEED_IDS.paralelos.calculoC,
      materiaId: SEED_IDS.materias.calculoI,
      semestreId: SEED_IDS.semestres.actual,
      docenteId: SEED_IDS.personas.docenteDos,
      designacion: 'Paralelo C',
    },
  ],
};

export function seedDemoData(db: Database.Database): SeedSummary {
  return loadAcademicOffer(db, DEMO_ACADEMIC_OFFER);
}
