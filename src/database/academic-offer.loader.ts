import type Database from 'better-sqlite3';
import {
  PERFILES_ACCESO,
  type PerfilAcceso,
} from '../common/constants/app.constants.js';
import {
  normalizeComparisonKey,
  normalizeMateriaCodigo,
} from '../common/validation/academic-normalization.js';
import { assertValidUuid } from '../common/validation/uuid.js';

export type AcademicOfferConflictEntity =
  | 'persona'
  | 'materia'
  | 'semestre'
  | 'paralelo';

export type AcademicOfferConflictReason =
  | 'correo_en_conflicto_con_otro_id'
  | 'id_existente_con_datos_distintos'
  | 'multiples_registros_en_conflicto'
  | 'codigo_en_conflicto_con_otro_id'
  | 'periodo_en_conflicto_con_otro_id'
  | 'designacion_en_conflicto_con_otro_id'
  | 'titular_inexistente'
  | 'titular_sin_perfil_docente';

export class AcademicOfferConflictError extends Error {
  readonly entity: AcademicOfferConflictEntity;
  readonly rowNumber: number;
  readonly reasonCode: AcademicOfferConflictReason;

  constructor(
    entity: AcademicOfferConflictEntity,
    rowNumber: number,
    reasonCode: AcademicOfferConflictReason,
  ) {
    super(
      `Conflicto al cargar oferta academica: entidad=${entity}, fila=${rowNumber}, motivo=${reasonCode}.`,
    );
    this.name = 'AcademicOfferConflictError';
    this.entity = entity;
    this.rowNumber = rowNumber;
    this.reasonCode = reasonCode;
  }
}

export interface PersonaOfertaInput {
  readonly id: string;
  readonly correoUniversitario: string;
  readonly nombreCompleto: string;
  readonly ci: string | null;
  readonly perfilAcceso: PerfilAcceso;
  readonly creadoEn: string;
}

export interface MateriaOfertaInput {
  readonly id: string;
  readonly codigo: string;
  readonly nombre: string;
}

export interface SemestreOfertaInput {
  readonly id: string;
  readonly periodo: string;
  readonly vigente?: boolean;
}

export interface ParaleloOfertaInput {
  readonly id: string;
  readonly materiaId: string;
  readonly semestreId: string;
  readonly docenteId: string;
  readonly designacion: string;
}

export interface OfertaAcademicaDataset {
  readonly personas: readonly PersonaOfertaInput[];
  readonly materias: readonly MateriaOfertaInput[];
  readonly semestres: readonly SemestreOfertaInput[];
  readonly paralelos: readonly ParaleloOfertaInput[];
}

export interface SeedSummary {
  personas: number;
  materias: number;
  semestres: number;
  paralelos: number;
}

interface ExistingPersonaRow {
  id: string;
  correo_universitario: string;
  nombre_completo: string;
  ci: string | null;
  perfil_acceso: PerfilAcceso;
}

interface ExistingMateriaRow {
  id: string;
  codigo: string;
  nombre: string;
}

interface ExistingSemestreRow {
  id: string;
  periodo: string;
  vigente: number;
}

interface ExistingParaleloRow {
  id: string;
  materia_id: string;
  semestre_id: string;
  docente_id: string;
  designacion: string;
}

function validateDatasetUuids(dataset: OfertaAcademicaDataset): void {
  dataset.personas.forEach((persona, index) => {
    assertValidUuid(persona.id, `persona[fila=${index + 1}].id`);
  });
  dataset.materias.forEach((materia, index) => {
    assertValidUuid(materia.id, `materia[fila=${index + 1}].id`);
  });
  dataset.semestres.forEach((semestre, index) => {
    assertValidUuid(semestre.id, `semestre[fila=${index + 1}].id`);
  });
  dataset.paralelos.forEach((paralelo, index) => {
    assertValidUuid(paralelo.id, `paralelo[fila=${index + 1}].id`);
    assertValidUuid(paralelo.materiaId, `paralelo[fila=${index + 1}].materiaId`);
    assertValidUuid(
      paralelo.semestreId,
      `paralelo[fila=${index + 1}].semestreId`,
    );
    assertValidUuid(paralelo.docenteId, `paralelo[fila=${index + 1}].docenteId`);
  });
}

function reconcilePersonas(
  db: Database.Database,
  personas: readonly PersonaOfertaInput[],
): void {
  const findConflict = db.prepare(`
    SELECT id, correo_universitario, nombre_completo, ci, perfil_acceso
    FROM persona
    WHERE id = ? OR correo_universitario = ?
  `);
  const insert = db.prepare(`
    INSERT INTO persona (
      id, correo_universitario, nombre_completo, ci, perfil_acceso, google_sub, creado_en
    ) VALUES (?, ?, ?, ?, ?, NULL, ?)
  `);

  personas.forEach((p, index) => {
    const rowNumber = index + 1;
    const id = p.id.toLowerCase();
    const correo = p.correoUniversitario.trim().toLowerCase();
    const matches = findConflict.all(id, correo) as ExistingPersonaRow[];

    if (matches.length === 0) {
      insert.run(
        id,
        correo,
        p.nombreCompleto,
        p.ci,
        p.perfilAcceso,
        p.creadoEn,
      );
      return;
    }

    if (matches.length > 1) {
      throw new AcademicOfferConflictError(
        'persona',
        rowNumber,
        'multiples_registros_en_conflicto',
      );
    }

    const existing = matches[0]!;
    const isIdentical =
      existing.id === id &&
      existing.correo_universitario.toLowerCase() === correo &&
      existing.nombre_completo === p.nombreCompleto &&
      existing.ci === p.ci &&
      existing.perfil_acceso === p.perfilAcceso;

    if (!isIdentical) {
      const reason: AcademicOfferConflictReason =
        existing.id !== id
          ? 'correo_en_conflicto_con_otro_id'
          : 'id_existente_con_datos_distintos';
      throw new AcademicOfferConflictError('persona', rowNumber, reason);
    }
  });
}

function reconcileMaterias(
  db: Database.Database,
  materias: readonly MateriaOfertaInput[],
): void {
  const findConflict = db.prepare(`
    SELECT id, codigo, nombre
    FROM materia
    WHERE id = ? OR codigo = ? OR codigo_norm = ?
  `);
  const insert = db.prepare(`
    INSERT INTO materia (id, codigo, nombre, codigo_norm) VALUES (?, ?, ?, ?)
  `);

  materias.forEach((m, index) => {
    const rowNumber = index + 1;
    const id = m.id.toLowerCase();
    const codigoNorm = normalizeMateriaCodigo(m.codigo);
    const matches = findConflict.all(
      id,
      m.codigo,
      codigoNorm,
    ) as ExistingMateriaRow[];

    if (matches.length === 0) {
      insert.run(id, m.codigo, m.nombre, codigoNorm);
      return;
    }

    if (matches.length > 1) {
      throw new AcademicOfferConflictError(
        'materia',
        rowNumber,
        'multiples_registros_en_conflicto',
      );
    }

    const existing = matches[0]!;
    const isIdentical =
      existing.id === id &&
      normalizeMateriaCodigo(existing.codigo) === codigoNorm &&
      normalizeComparisonKey(existing.nombre) ===
        normalizeComparisonKey(m.nombre);

    if (!isIdentical) {
      const reason: AcademicOfferConflictReason =
        existing.id !== id
          ? 'codigo_en_conflicto_con_otro_id'
          : 'id_existente_con_datos_distintos';
      throw new AcademicOfferConflictError('materia', rowNumber, reason);
    }
  });
}

function reconcileSemestres(
  db: Database.Database,
  semestres: readonly SemestreOfertaInput[],
): void {
  const findConflict = db.prepare(`
    SELECT id, periodo, vigente
    FROM semestre
    WHERE id = ? OR periodo = ?
  `);
  const insert = db.prepare(`
    INSERT INTO semestre (id, periodo, vigente) VALUES (?, ?, ?)
  `);
  const hasAnyVigente = db.prepare(
    'SELECT 1 FROM semestre WHERE vigente = 1 LIMIT 1',
  );

  semestres.forEach((s, index) => {
    const rowNumber = index + 1;
    const id = s.id.toLowerCase();
    const matches = findConflict.all(id, s.periodo) as ExistingSemestreRow[];

    if (matches.length === 0) {
      const wantsVigente =
        s.vigente === true ||
        (s.vigente === undefined &&
          semestres.length === 1 &&
          hasAnyVigente.get() === undefined);
      if (wantsVigente) {
        db.prepare('UPDATE semestre SET vigente = 0 WHERE vigente = 1').run();
      }
      insert.run(id, s.periodo, wantsVigente ? 1 : 0);
      return;
    }

    if (matches.length > 1) {
      throw new AcademicOfferConflictError(
        'semestre',
        rowNumber,
        'multiples_registros_en_conflicto',
      );
    }

    const existing = matches[0]!;
    const isIdentical = existing.id === id && existing.periodo === s.periodo;

    if (!isIdentical) {
      const reason: AcademicOfferConflictReason =
        existing.id !== id
          ? 'periodo_en_conflicto_con_otro_id'
          : 'id_existente_con_datos_distintos';
      throw new AcademicOfferConflictError('semestre', rowNumber, reason);
    }

    if (s.vigente === true && existing.vigente !== 1) {
      db.prepare('UPDATE semestre SET vigente = 0 WHERE vigente = 1').run();
      db.prepare('UPDATE semestre SET vigente = 1 WHERE id = ?').run(id);
    }
  });
}

function reconcileParalelos(
  db: Database.Database,
  paralelos: readonly ParaleloOfertaInput[],
): void {
  const findTitular = db.prepare(`
    SELECT perfil_acceso
    FROM persona
    WHERE id = ?
    LIMIT 1
  `);
  const findConflict = db.prepare(`
    SELECT id, materia_id, semestre_id, docente_id, designacion
    FROM paralelo
    WHERE id = ? OR (materia_id = ? AND semestre_id = ? AND (designacion = ? OR designacion_norm = ?))
  `);
  const insert = db.prepare(`
    INSERT INTO paralelo (id, materia_id, semestre_id, docente_id, designacion, designacion_norm)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  paralelos.forEach((par, index) => {
    const rowNumber = index + 1;
    const id = par.id.toLowerCase();
    const materiaId = par.materiaId.toLowerCase();
    const semestreId = par.semestreId.toLowerCase();
    const docenteId = par.docenteId.toLowerCase();

    const titular = findTitular.get(docenteId) as
      | { perfil_acceso: PerfilAcceso }
      | undefined;
    if (!titular) {
      throw new AcademicOfferConflictError(
        'paralelo',
        rowNumber,
        'titular_inexistente',
      );
    }
    if (titular.perfil_acceso !== PERFILES_ACCESO.DOCENTE) {
      throw new AcademicOfferConflictError(
        'paralelo',
        rowNumber,
        'titular_sin_perfil_docente',
      );
    }

    const designacionNorm = normalizeComparisonKey(par.designacion);
    const matches = findConflict.all(
      id,
      materiaId,
      semestreId,
      par.designacion,
      designacionNorm,
    ) as ExistingParaleloRow[];

    if (matches.length === 0) {
      insert.run(
        id,
        materiaId,
        semestreId,
        docenteId,
        par.designacion,
        designacionNorm,
      );
      return;
    }

    if (matches.length > 1) {
      throw new AcademicOfferConflictError(
        'paralelo',
        rowNumber,
        'multiples_registros_en_conflicto',
      );
    }

    const existing = matches[0]!;
    const isIdentical =
      existing.id === id &&
      existing.materia_id === materiaId &&
      existing.semestre_id === semestreId &&
      existing.docente_id === docenteId &&
      normalizeComparisonKey(existing.designacion) === designacionNorm;

    if (!isIdentical) {
      const reason: AcademicOfferConflictReason =
        existing.id !== id
          ? 'designacion_en_conflicto_con_otro_id'
          : 'id_existente_con_datos_distintos';
      throw new AcademicOfferConflictError('paralelo', rowNumber, reason);
    }
  });
}

export function loadAcademicOffer(
  db: Database.Database,
  dataset: OfertaAcademicaDataset,
): SeedSummary {
  validateDatasetUuids(dataset);

  const transaction = db.transaction(() => {
    reconcilePersonas(db, dataset.personas);
    reconcileMaterias(db, dataset.materias);
    reconcileSemestres(db, dataset.semestres);
    reconcileParalelos(db, dataset.paralelos);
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
