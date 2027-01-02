import { computeCompetencySnapshotHash } from '../application/competency-snapshot.js';
import { rubricImpactHash } from '../application/rubric-impact.js';
import { Injectable } from '@nestjs/common';
import {
  DatabaseService,
  isDatabaseTemporarilyUnavailable,
} from '../../../database/database.service.js';
import type { SqlConnection } from '../../../database/sql-connection.js';
import type {
  CommitSubjectRubricInput,
  CommitSubjectRubricOutcome,
  ISubjectRubricRepository,
  SubjectCompetencyElementSnapshot,
  SubjectRubricContext,
} from '../application/ports/subject-rubric.port.js';
import { AcademicDependencyUnavailableError } from '../application/types/academic-setup.types.js';
import type {
  ExamCycleStatus,
  ImpactExamItemView,
  RubricCriterionView,
  RubricImpactPreviewView,
  SubjectRubricView,
} from '../application/types/subject-rubric.types.js';

interface ContextHeaderRow {
  docente_materia_id: string;
  materia_codigo: string;
  materia_nombre: string;
  rubrica_objeto_id: string | null;
  rubrica_clave: string | null;
  rubrica_sha256: string | null;
  rubrica_hash: string | null;
  rubrica_confirmada_en: string | null;
}

interface ActiveTermRow {
  id: string;
  periodo: string;
}

interface SubjectCompetencyRow {
  id: string;
  designacion: string;
  nombre: string;
}

interface CriterionRow {
  id: string;
  grupo_codigo: string;
  orden: number;
  nombre: string;
  descripcion: string;
  activo: boolean;
}

interface ImpactExamRow {
  examen_id: string;
  titulo: string;
  paralelo_id: string;
  designacion: string;
  estado_ciclo: ExamCycleStatus;
  puntaje_total: number | null;
}

function buildRubricIdempotencyOperation(teacherSubjectId: string): string {
  return `CONFIRMAR_RUBRICA:${teacherSubjectId}`;
}

async function runWithRubricDbTranslation<T>(
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isDatabaseTemporarilyUnavailable(error)) {
      throw new AcademicDependencyUnavailableError();
    }
    throw error;
  }
}

async function loadCriteriaTx(
  db: SqlConnection,
  teacherSubjectId: string,
  rubricObjectId: string | null,
): Promise<RubricCriterionView[]> {
  const rows = (await db
    .prepare(
      `SELECT id, grupo_codigo, orden, nombre, descripcion, activo
       FROM criterio_rubrica
       WHERE docente_materia_id = ?
         AND rubrica_objeto_id IS NOT DISTINCT FROM ?
       ORDER BY
         CASE WHEN grupo_codigo = 'GENERAL' THEN 0 ELSE 1 END ASC,
         grupo_codigo ASC,
         orden ASC`,
    )
    .all(teacherSubjectId, rubricObjectId)) as CriterionRow[];

  return rows.map((row) => ({
    id: row.id,
    grupoCodigo: row.grupo_codigo,
    orden: row.orden,
    nombre: row.nombre,
    descripcion: row.descripcion,
    activo: Boolean(row.activo),
  }));
}

async function loadSubjectCompetencyElementsTx(
  db: SqlConnection,
  teacherSubjectId: string,
  termId: string,
): Promise<SubjectCompetencyElementSnapshot[]> {
  const rows = (await db
    .prepare(
      `SELECT
         ec.id,
         p.designacion,
         ec.nombre
       FROM paralelo p
       INNER JOIN elemento_competencia ec ON ec.paralelo_id = p.id
       WHERE p.docente_materia_id = ?
         AND p.semestre_id = ?
       ORDER BY p.designacion ASC, ec.creado_en ASC, ec.nombre_norm ASC, ec.id ASC`,
    )
    .all(teacherSubjectId, termId)) as SubjectCompetencyRow[];

  const orderBySection = new Map<string, number>();
  return rows.map((row) => {
    const nextOrder = (orderBySection.get(row.designacion) ?? 0) + 1;
    orderBySection.set(row.designacion, nextOrder);
    return {
      id: row.id,
      sectionDesignation: row.designacion,
      order: nextOrder,
      name: row.nombre,
    };
  });
}

async function loadSubjectRubricViewTx(
  db: SqlConnection,
  teacherSubjectId: string,
): Promise<{ view: SubjectRubricView; objectId: string | null } | null> {
  const header = (await db
    .prepare(
      `SELECT
         dm.id AS docente_materia_id,
         m.codigo AS materia_codigo,
         m.nombre AS materia_nombre,
         dm.rubrica_objeto_id,
         dm.rubrica_hash,
         dm.rubrica_confirmada_en
       FROM docente_materia dm
       INNER JOIN materia m ON m.id = dm.materia_id
       WHERE dm.id = ?
       LIMIT 1`,
    )
    .get(teacherSubjectId)) as
    | {
        docente_materia_id: string;
        materia_codigo: string;
        materia_nombre: string;
        rubrica_objeto_id: string | null;
        rubrica_hash: string | null;
        rubrica_confirmada_en: string | null;
      }
    | undefined;

  if (!header) {
    return null;
  }

  const criteria = await loadCriteriaTx(
    db,
    teacherSubjectId,
    header.rubrica_objeto_id,
  );
  const view: SubjectRubricView = {
    docenteMateriaId: header.docente_materia_id,
    materia: {
      codigo: header.materia_codigo,
      nombre: header.materia_nombre,
    },
    confirmada:
      header.rubrica_confirmada_en !== null &&
      header.rubrica_objeto_id !== null,
    confirmadaEn: header.rubrica_confirmada_en,
    rubricaHash: header.rubrica_hash,
    criterios: criteria,
  };
  return { view, objectId: header.rubrica_objeto_id };
}

@Injectable()
export class SubjectRubricPostgresRepository
  implements ISubjectRubricRepository
{
  constructor(private readonly databaseService: DatabaseService) {}

  async findContextBySection(
    teacherId: string,
    sectionId: string,
  ): Promise<SubjectRubricContext | null> {
    return await runWithRubricDbTranslation(async () => {
      const db = this.databaseService.sql;
      const header = (await db
        .prepare(
          `SELECT
             dm.id AS docente_materia_id,
             m.codigo AS materia_codigo,
             m.nombre AS materia_nombre,
             dm.rubrica_objeto_id,
             op.clave_almacenamiento AS rubrica_clave,
             op.sha256 AS rubrica_sha256,
             dm.rubrica_hash,
             dm.rubrica_confirmada_en
           FROM paralelo p
           INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
           INNER JOIN materia m ON m.id = dm.materia_id
           LEFT JOIN objeto_privado op
             ON op.id = dm.rubrica_objeto_id AND op.estado = 'CONFIRMADO'
           WHERE p.id = ? AND dm.docente_id = ?
           LIMIT 1`,
        )
        .get(sectionId, teacherId)) as ContextHeaderRow | undefined;

      if (!header) {
        return null;
      }

      const activeTerm = (await db
        .prepare(
          'SELECT id, periodo FROM semestre WHERE vigente = TRUE LIMIT 1',
        )
        .get()) as ActiveTermRow | undefined;

      const [criteria, competencyElements] = await Promise.all([
        loadCriteriaTx(
          db,
          header.docente_materia_id,
          header.rubrica_objeto_id,
        ),
        activeTerm
          ? loadSubjectCompetencyElementsTx(
              db,
              header.docente_materia_id,
              activeTerm.id,
            )
          : Promise.resolve([]),
      ]);
      return {
        teacherSubjectId: header.docente_materia_id,
        subjectCode: header.materia_codigo,
        subjectName: header.materia_nombre,
        termId: activeTerm?.id ?? null,
        termPeriod: activeTerm?.periodo ?? null,
        competencyElements,
        rubricObjectId: header.rubrica_objeto_id,
        rubricStorageKey: header.rubrica_clave,
        rubricSha256: header.rubrica_sha256,
        rubricHash: header.rubrica_hash,
        confirmedAt: header.rubrica_confirmada_en,
        criteria,
      };
    });
  }

  async listPreviousVersions(teacherId: string, sectionId: string): Promise<SubjectRubricView[]> {
    return runWithRubricDbTranslation(async () => {
      const rows = (await this.databaseService.sql.prepare(
        `SELECT dm.id AS docente_materia_id, m.codigo, m.nombre AS materia,
                op.sha256, op.confirmado_en, cr.id, cr.grupo_codigo, cr.orden,
                cr.nombre, cr.descripcion, cr.activo
         FROM paralelo p
         JOIN docente_materia dm ON dm.id = p.docente_materia_id
         JOIN materia m ON m.id = dm.materia_id
         JOIN criterio_rubrica cr ON cr.docente_materia_id = dm.id
         JOIN objeto_privado op ON op.id = cr.rubrica_objeto_id
         WHERE p.id = ? AND dm.docente_id = ? AND op.id <> dm.rubrica_objeto_id
           AND op.proposito = 'RUBRICA_DOC' AND op.estado = 'CONFIRMADO'
           AND op.confirmado_en IS NOT NULL
         ORDER BY op.confirmado_en DESC, op.id, CASE WHEN cr.grupo_codigo = 'GENERAL'
            THEN 0 ELSE 1 END, cr.grupo_codigo, cr.orden`,
      ).all(sectionId, teacherId)) as (CriterionRow & {
        docente_materia_id: string; codigo: string; materia: string; sha256: string; confirmado_en: string;
      })[];
      const versions = new Map<string, SubjectRubricView>();
      for (const row of rows) {
        const current = versions.get(row.sha256);
        versions.set(row.sha256, {
          docenteMateriaId: row.docente_materia_id,
          materia: { codigo: row.codigo, nombre: row.materia },
          confirmada: true, confirmadaEn: row.confirmado_en, rubricaHash: row.sha256,
          criterios: [...(current?.criterios ?? []), {
            id: row.id, grupoCodigo: row.grupo_codigo, orden: row.orden, nombre: row.nombre,
            descripcion: row.descripcion, activo: Boolean(row.activo),
          }],
        });
      }
      return Array.from(versions.values());
    });
  }

  async previewImpactBySection(
    teacherId: string,
    sectionId: string,
  ): Promise<RubricImpactPreviewView | null> {
    return await runWithRubricDbTranslation(async () => {
      const db = this.databaseService.sql;
      const header = (await db
        .prepare(
          `SELECT
             dm.id AS docente_materia_id,
             m.codigo AS materia_codigo,
             m.nombre AS materia_nombre
           FROM paralelo p
           INNER JOIN docente_materia dm ON dm.id = p.docente_materia_id
           INNER JOIN materia m ON m.id = dm.materia_id
           WHERE p.id = ? AND dm.docente_id = ?
           LIMIT 1`,
        )
        .get(sectionId, teacherId)) as
        | {
            docente_materia_id: string;
            materia_codigo: string;
            materia_nombre: string;
          }
        | undefined;

      if (!header) {
        return null;
      }

      const currentTerm = (await db
        .prepare(
          'SELECT id, periodo FROM semestre WHERE vigente = TRUE LIMIT 1',
        )
        .get()) as { id: string; periodo: string } | undefined;

      if (!currentTerm) {
        return {
          tipoCambio: 'RUBRICA_ASIGNATURA',
          docenteMateriaId: header.docente_materia_id,
          materia: {
            codigo: header.materia_codigo,
            nombre: header.materia_nombre,
          },
          semestreVigente: null,
          afectados: [],
          excluidosCerrados: [],
        };
      }

      const examRows = (await db
        .prepare(
          `SELECT
             ex.id AS examen_id,
             ex.titulo,
             p.id AS paralelo_id,
             p.designacion,
             ex.estado_ciclo,
             ex.puntaje_total
           FROM examen ex
           INNER JOIN paralelo p ON p.id = ex.paralelo_id
           WHERE p.docente_materia_id = ?
             AND p.semestre_id = ?
           ORDER BY p.designacion ASC, ex.creado_en ASC, ex.id ASC`,
        )
        .all(header.docente_materia_id, currentTerm.id)) as ImpactExamRow[];

      const affected: ImpactExamItemView[] = [];
      const excludedClosed: ImpactExamItemView[] = [];

      for (const row of examRows) {
        const view: ImpactExamItemView = {
          examenId: row.examen_id,
          titulo: row.titulo,
          paraleloId: row.paralelo_id,
          designacion: row.designacion,
          estadoCiclo: row.estado_ciclo,
          puntajeTotal: row.puntaje_total,
        };
        if (row.estado_ciclo === 'CERRADO') {
          excludedClosed.push(view);
        } else {
          affected.push(view);
        }
      }

      return {
        tipoCambio: 'RUBRICA_ASIGNATURA',
        docenteMateriaId: header.docente_materia_id,
        materia: {
          codigo: header.materia_codigo,
          nombre: header.materia_nombre,
        },
        semestreVigente: {
          id: currentTerm.id,
          periodo: currentTerm.periodo,
        },
        afectados: affected,
        excluidosCerrados: excludedClosed,
      };
    });
  }

  async findIdempotencyHit(
    teacherId: string,
    teacherSubjectId: string,
    idempotencyKey: string,
  ): Promise<{
    readonly fingerprint: string;
    readonly superseded: boolean;
    readonly rubric: SubjectRubricView;
  } | null> {
    return await runWithRubricDbTranslation(async () => {
      const db = this.databaseService.sql;
      const hit = (await db
        .prepare(
          `SELECT huella_solicitud, recurso_id
           FROM clave_idempotencia
           WHERE docente_id = ?
             AND tipo_operacion = ?
             AND clave = ?
             AND expira_en > NOW()
           LIMIT 1`,
        )
        .get(
          teacherId,
          buildRubricIdempotencyOperation(teacherSubjectId),
          idempotencyKey,
        )) as { huella_solicitud: string; recurso_id: string | null } | undefined;

      if (!hit) {
        return null;
      }

      const rubric = await loadSubjectRubricViewTx(db, teacherSubjectId);
      if (!rubric) {
        return null;
      }

      return {
        fingerprint: hit.huella_solicitud,
        superseded: hit.recurso_id !== rubric.objectId,
        rubric: rubric.view,
      };
    });
  }

  async registerPendingRubricObject(input: {
    readonly id: string;
    readonly storageKey: string;
    readonly sizeBytes: number;
    readonly sha256: string;
    readonly nowIso: string;
  }): Promise<void> {
    await runWithRubricDbTranslation(async () => {
      const db = this.databaseService.sql;
      await db
        .prepare(
          `INSERT INTO objeto_privado (
             id, proposito, clave_almacenamiento, mime_type, tamano_bytes, sha256, estado, creado_en
           ) VALUES (?, 'RUBRICA_DOC', ?, 'application/yaml', ?, ?, 'PENDIENTE', ?)`,
        )
        .run(
          input.id,
          input.storageKey,
          input.sizeBytes,
          input.sha256,
          input.nowIso,
        );
    });
  }

  async scheduleUnconfirmedRubricObjectCleanup(
    objectId: string,
    nowIso: string,
  ): Promise<void> {
    await runWithRubricDbTranslation(async () => {
      const db = this.databaseService.sql;
      await db
        .prepare(
          `UPDATE objeto_privado
           SET estado = 'PENDIENTE', reconciliacion_en = ?
           WHERE id = ? AND estado <> 'CONFIRMADO'`,
        )
        .run(nowIso, objectId);
    });
  }

  async commitSubjectRubric(
    input: CommitSubjectRubricInput,
  ): Promise<CommitSubjectRubricOutcome> {
    return await runWithRubricDbTranslation(async () => {
      const db = this.databaseService.sql;
      const operationType = buildRubricIdempotencyOperation(
        input.teacherSubjectId,
      );

      return await db.transaction(async (): Promise<CommitSubjectRubricOutcome> => {
        const locked = (await db
          .prepare(
            `SELECT id, rubrica_hash
             FROM docente_materia
             WHERE id = ? AND docente_id = ?
             FOR UPDATE`,
          )
          .get(input.teacherSubjectId, input.teacherId)) as
          | { id: string; rubrica_hash: string | null }
          | undefined;

        if (!locked) {
          return { kind: 'missing' };
        }

        const existingKey = (await db
          .prepare(
            `SELECT huella_solicitud, recurso_id
             FROM clave_idempotencia
             WHERE docente_id = ?
               AND tipo_operacion = ?
               AND clave = ?
               AND expira_en > NOW()
             LIMIT 1`,
          )
          .get(input.teacherId, operationType, input.idempotencyKey)) as
          | { huella_solicitud: string; recurso_id: string | null }
          | undefined;

        if (existingKey) {
          if (existingKey.huella_solicitud !== input.requestFingerprint) {
            return { kind: 'key_reused' };
          }
          const currentView = await loadSubjectRubricViewTx(
            db,
            input.teacherSubjectId,
          );
          if (!currentView) return { kind: 'missing' };
          if (currentView.objectId !== existingKey.recurso_id) {
            return { kind: 'stale', currentHash: currentView.view.rubricaHash };
          }
          return { kind: 'replay', rubric: currentView.view };
        }

        if (locked.rubrica_hash !== input.expectedBaseHash) {
          return { kind: 'stale', currentHash: locked.rubrica_hash };
        }

        if (input.expectedImpactHash) {
          const latest = await this.previewImpactBySection(input.teacherId, input.sectionId);
          if (!latest || rubricImpactHash(latest) !== input.expectedImpactHash) {
            return { kind: 'impact_changed' };
          }
        }

        if (input.expectedCompetencySnapshotHash !== undefined) {
          const latestTerm = (await db
            .prepare(
              'SELECT id, periodo FROM semestre WHERE vigente = TRUE LIMIT 1',
            )
            .get()) as ActiveTermRow | undefined;
          const latestTermId = latestTerm?.id ?? null;
          if (
            input.expectedTermId !== undefined &&
            latestTermId !== input.expectedTermId
          ) {
            return { kind: 'impact_changed' };
          }
          const latestElements = latestTerm
            ? await loadSubjectCompetencyElementsTx(
                db,
                input.teacherSubjectId,
                latestTerm.id,
              )
            : [];
          if (
            computeCompetencySnapshotHash(latestTermId, latestElements) !==
            input.expectedCompetencySnapshotHash
          ) {
            return { kind: 'impact_changed' };
          }
        }

        const confirmedObj = await db
          .prepare(
            `UPDATE objeto_privado
             SET estado = 'CONFIRMADO', confirmado_en = ?
             WHERE id = ? AND estado = 'PENDIENTE' AND reconciliacion_en IS NULL`,
          )
          .run(input.nowIso, input.objectId);

        if (confirmedObj.changes !== 1) {
          throw new AcademicDependencyUnavailableError(
            'La confirmacion del archivo de rubrica expiro; intente nuevamente.',
          );
        }

        await db
          .prepare(
            `DELETE FROM criterio_rubrica
             WHERE docente_materia_id = ? AND rubrica_objeto_id IS NULL`,
          )
          .run(input.teacherSubjectId);

        const insertCriterion = db.prepare(
          `INSERT INTO criterio_rubrica (
             id, docente_materia_id, rubrica_objeto_id, grupo_codigo, orden, nombre, descripcion, activo
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        );

        for (const item of input.criteria) {
          await insertCriterion.run(
            item.id,
            input.teacherSubjectId,
            input.objectId,
            item.grupoCodigo,
            item.orden,
            item.nombre,
            item.descripcion,
            item.activo,
          );
        }

        await db
          .prepare(
            `UPDATE docente_materia
             SET rubrica_objeto_id = ?,
                 rubrica_hash = ?,
                 rubrica_confirmada_en = ?,
                 actualizado_en = ?
             WHERE id = ?`,
          )
          .run(
            input.objectId,
            input.rubricHash,
            input.nowIso,
            input.nowIso,
            input.teacherSubjectId,
          );

        await db
          .prepare(
            `INSERT INTO clave_idempotencia (
               docente_id, tipo_operacion, clave, huella_solicitud, recurso_id, creado_en
             ) VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            input.teacherId,
            operationType,
            input.idempotencyKey,
            input.requestFingerprint,
            input.objectId,
            input.nowIso,
          );

        const savedView = await loadSubjectRubricViewTx(
          db,
          input.teacherSubjectId,
        );
        if (!savedView) {
          return { kind: 'missing' };
        }
        return { kind: 'saved', rubric: savedView.view };
      });
    });
  }
}
