import type Database from 'better-sqlite3';
import { PERFILES_ACCESO } from '../common/constants/app.constants.js';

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

export interface SeedSummary {
  personas: number;
  materias: number;
  semestres: number;
  paralelos: number;
}

export function seedDemoData(db: Database.Database): SeedSummary {
  const now = '2026-02-01T08:00:00.000Z';

  const insertPersona = db.prepare(`
    INSERT OR IGNORE INTO persona (
      id, correo_universitario, nombre_completo, ci, perfil_acceso, google_sub, creado_en
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const insertMateria = db.prepare(`
    INSERT OR IGNORE INTO materia (id, codigo, nombre) VALUES (?, ?, ?)
  `);

  const insertSemestre = db.prepare(`
    INSERT OR IGNORE INTO semestre (id, periodo) VALUES (?, ?)
  `);

  const insertParalelo = db.prepare(`
    INSERT OR IGNORE INTO paralelo (id, materia_id, semestre_id, docente_id, designacion)
    VALUES (?, ?, ?, ?, ?)
  `);

  const transaction = db.transaction(() => {
    insertPersona.run(
      SEED_IDS.personas.docenteUno,
      SEED_EMAILS.docenteUno,
      'Ana Martínez',
      null,
      PERFILES_ACCESO.DOCENTE,
      null,
      now,
    );
    insertPersona.run(
      SEED_IDS.personas.docenteDos,
      SEED_EMAILS.docenteDos,
      'Carlos Rojas',
      null,
      PERFILES_ACCESO.DOCENTE,
      null,
      now,
    );
    insertPersona.run(
      SEED_IDS.personas.docenteSinAsignaciones,
      SEED_EMAILS.docenteSinAsignaciones,
      'Lucía Vargas',
      null,
      PERFILES_ACCESO.DOCENTE,
      null,
      now,
    );
    insertPersona.run(
      SEED_IDS.personas.estudianteSinAcceso,
      SEED_EMAILS.estudianteSinAcceso,
      'Diego Paredes',
      '8234510',
      PERFILES_ACCESO.ESTUDIANTE,
      null,
      now,
    );

    insertMateria.run(SEED_IDS.materias.calculoI, 'MAT-101', 'Cálculo I');
    insertMateria.run(
      SEED_IDS.materias.algebraLineal,
      'MAT-102',
      'Álgebra Lineal',
    );

    insertSemestre.run(SEED_IDS.semestres.actual, '1-2026');

    insertParalelo.run(
      SEED_IDS.paralelos.calculoA,
      SEED_IDS.materias.calculoI,
      SEED_IDS.semestres.actual,
      SEED_IDS.personas.docenteUno,
      'Paralelo A',
    );
    insertParalelo.run(
      SEED_IDS.paralelos.calculoB,
      SEED_IDS.materias.calculoI,
      SEED_IDS.semestres.actual,
      SEED_IDS.personas.docenteUno,
      'Paralelo B',
    );
    insertParalelo.run(
      SEED_IDS.paralelos.algebraA,
      SEED_IDS.materias.algebraLineal,
      SEED_IDS.semestres.actual,
      SEED_IDS.personas.docenteUno,
      'Paralelo A',
    );
    insertParalelo.run(
      SEED_IDS.paralelos.calculoC,
      SEED_IDS.materias.calculoI,
      SEED_IDS.semestres.actual,
      SEED_IDS.personas.docenteDos,
      'Paralelo C',
    );
  });

  transaction();

  const count = (table: string): number =>
    (db.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get() as { total: number })
      .total;

  return {
    personas: count('persona'),
    materias: count('materia'),
    semestres: count('semestre'),
    paralelos: count('paralelo'),
  };
}
