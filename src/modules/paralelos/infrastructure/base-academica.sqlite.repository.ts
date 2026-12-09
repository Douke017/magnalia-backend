import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  PERFILES_ACCESO,
  type PerfilAcceso,
} from '../../../common/constants/app.constants.js';
import { normalizeComparisonKey } from '../../../common/validation/academic-normalization.js';
import {
  DatabaseService,
  runImmediateTransaction,
} from '../../../database/database.service.js';
import type {
  CrearParaleloRepoInput,
  IBaseAcademicaRepository,
} from '../application/ports/base-academica.port.js';
import {
  ConflictoAcademicoError,
  NominaInvalidaError,
  RecursoAcademicoNoEncontradoError,
  type ElementoLectura,
  type ErrorFilaNominaItem,
  type FilaNominaValidada,
  type InscripcionLectura,
  type ResultadoImportacionDomain,
  type SemestreLecturaCatalogo,
} from '../application/types/base-academica.types.js';
import type { ParaleloLectura } from '../application/types/paralelo-lectura.js';

interface SemestreRow {
  id: string;
  periodo: string;
  vigente?: number;
}

interface MateriaExistingRow {
  id: string;
  codigo: string;
  nombre: string;
}

interface ParaleloExistingRow {
  id: string;
  docente_id: string;
  designacion: string;
}

interface ElementoRow {
  id: string;
  nombre: string;
}

interface InscripcionRow {
  id: string;
  nombre: string;
  correo: string;
}

interface PersonaByEmailRow {
  id: string;
  nombre_completo: string;
  perfil_acceso: PerfilAcceso;
}

function comparePeriodoDesc(a: string, b: string): number {
  const parse = (periodo: string): { year: number; term: number } | null => {
    const match = /^(\d{1,2})\s*[-/]\s*(\d{4})$/.exec(periodo.trim());
    if (!match) {
      return null;
    }
    return {
      term: Number(match[1]),
      year: Number(match[2]),
    };
  };

  const pa = parse(a);
  const pb = parse(b);
  if (pa && pb) {
    if (pa.year !== pb.year) {
      return pb.year - pa.year;
    }
    if (pa.term !== pb.term) {
      return pb.term - pa.term;
    }
  }
  return b.localeCompare(a, 'es');
}

@Injectable()
export class BaseAcademicaSqliteRepository implements IBaseAcademicaRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  listarSemestres(): SemestreLecturaCatalogo[] {
    const db = this.databaseService.getConnection();
    const rows = db
      .prepare('SELECT id, periodo, vigente FROM semestre')
      .all() as Array<{ id: string; periodo: string; vigente: number }>;

    return rows
      .slice()
      .sort((a, b) => {
        if (a.vigente !== b.vigente) {
          return b.vigente - a.vigente;
        }
        return comparePeriodoDesc(a.periodo, b.periodo);
      })
      .map((row) => ({
        id: row.id,
        periodo: row.periodo,
        vigente: row.vigente === 1,
      }));
  }

  crearORecuperarParalelo(input: CrearParaleloRepoInput): ParaleloLectura {
    const db = this.databaseService.getConnection();

    return runImmediateTransaction(db, () => {
      const semestre = db
        .prepare('SELECT id, periodo FROM semestre WHERE id = ? LIMIT 1')
        .get(input.semestreId) as SemestreRow | undefined;

      if (!semestre) {
        throw new RecursoAcademicoNoEncontradoError('Semestre no encontrado.');
      }

      const existingMateria = db
        .prepare(
          'SELECT id, codigo, nombre FROM materia WHERE codigo_norm = ? LIMIT 1',
        )
        .get(input.materiaCodigoNorm) as MateriaExistingRow | undefined;

      let materiaId: string;
      let materiaCodigo: string;
      let materiaNombre: string;

      if (existingMateria) {
        if (
          normalizeComparisonKey(existingMateria.nombre) !==
          input.materiaNombreNorm
        ) {
          throw new ConflictoAcademicoError();
        }
        materiaId = existingMateria.id;
        materiaCodigo = existingMateria.codigo;
        materiaNombre = existingMateria.nombre;
      } else {
        materiaId = randomUUID();
        materiaCodigo = input.materiaCodigoNorm;
        materiaNombre = input.materiaNombreLimpio;
        db.prepare(
          'INSERT INTO materia (id, codigo, nombre, codigo_norm) VALUES (?, ?, ?, ?)',
        ).run(materiaId, materiaCodigo, materiaNombre, input.materiaCodigoNorm);
      }

      const existingParalelo = db
        .prepare(
          `
          SELECT id, docente_id, designacion
          FROM paralelo
          WHERE materia_id = ? AND semestre_id = ? AND designacion_norm = ?
          LIMIT 1
          `,
        )
        .get(materiaId, semestre.id, input.designacionNorm) as
        | ParaleloExistingRow
        | undefined;

      let paraleloId: string;
      let paraleloDesignacion: string;

      if (existingParalelo) {
        if (existingParalelo.docente_id !== input.docenteId) {
          throw new ConflictoAcademicoError();
        }
        paraleloId = existingParalelo.id;
        paraleloDesignacion = existingParalelo.designacion;
      } else {
        paraleloId = randomUUID();
        paraleloDesignacion = input.designacionLimpia;
        db.prepare(
          `
          INSERT INTO paralelo (id, materia_id, semestre_id, docente_id, designacion, designacion_norm)
          VALUES (?, ?, ?, ?, ?, ?)
          `,
        ).run(
          paraleloId,
          materiaId,
          semestre.id,
          input.docenteId,
          paraleloDesignacion,
          input.designacionNorm,
        );
      }

      return {
        id: paraleloId,
        designacion: paraleloDesignacion,
        materia: {
          codigo: materiaCodigo,
          nombre: materiaNombre,
        },
        semestre: {
          periodo: semestre.periodo,
        },
      };
    });
  }

  verificarTitularidadParalelo(docenteId: string, paraleloId: string): boolean {
    const db = this.databaseService.getConnection();
    const found = db
      .prepare('SELECT 1 FROM paralelo WHERE id = ? AND docente_id = ? LIMIT 1')
      .get(paraleloId, docenteId);
    return found !== undefined;
  }

  private assertTitularidadParalelo(
    docenteId: string,
    paraleloId: string,
  ): void {
    if (!this.verificarTitularidadParalelo(docenteId, paraleloId)) {
      throw new RecursoAcademicoNoEncontradoError('Paralelo no encontrado.');
    }
  }

  listarElementos(docenteId: string, paraleloId: string): ElementoLectura[] {
    this.assertTitularidadParalelo(docenteId, paraleloId);

    const db = this.databaseService.getConnection();
    const rows = db
      .prepare(
        `
        SELECT id, nombre
        FROM elemento_competencia
        WHERE paralelo_id = ?
        ORDER BY creado_en ASC, nombre_norm ASC
        `,
      )
      .all(paraleloId) as ElementoRow[];

    return rows.map((row) => ({
      id: row.id,
      nombre: row.nombre,
    }));
  }

  crearORecuperarElemento(
    docenteId: string,
    paraleloId: string,
    nombreLimpio: string,
    nombreNorm: string,
    maxElementos: number,
  ): ElementoLectura {
    const db = this.databaseService.getConnection();

    return runImmediateTransaction(db, () => {
      this.assertTitularidadParalelo(docenteId, paraleloId);

      const existing = db
        .prepare(
          `
          SELECT id, nombre
          FROM elemento_competencia
          WHERE paralelo_id = ? AND nombre_norm = ?
          LIMIT 1
          `,
        )
        .get(paraleloId, nombreNorm) as ElementoRow | undefined;

      if (existing) {
        return {
          id: existing.id,
          nombre: existing.nombre,
        };
      }

      const countRow = db
        .prepare(
          'SELECT COUNT(*) AS total FROM elemento_competencia WHERE paralelo_id = ?',
        )
        .get(paraleloId) as { total: number };
      if (countRow.total >= maxElementos) {
        throw new ConflictoAcademicoError(
          `Un paralelo admite como maximo ${maxElementos} elementos de competencia.`,
        );
      }

      const id = randomUUID();
      db.prepare(
        `
        INSERT INTO elemento_competencia (id, paralelo_id, nombre, nombre_norm, creado_en)
        VALUES (?, ?, ?, ?, ?)
        `,
      ).run(id, paraleloId, nombreLimpio, nombreNorm, new Date().toISOString());

      return {
        id,
        nombre: nombreLimpio,
      };
    });
  }

  eliminarElemento(
    docenteId: string,
    paraleloId: string,
    elementoId: string,
  ): void {
    const db = this.databaseService.getConnection();

    runImmediateTransaction(db, () => {
      const owned = db
        .prepare(
          `
          SELECT e.id
          FROM elemento_competencia e
          INNER JOIN paralelo p ON p.id = e.paralelo_id
          WHERE e.id = ? AND e.paralelo_id = ? AND p.docente_id = ?
          LIMIT 1
          `,
        )
        .get(elementoId, paraleloId, docenteId);

      if (!owned) {
        throw new RecursoAcademicoNoEncontradoError(
          'Elemento de competencia no encontrado.',
        );
      }

      const hasExamen = db
        .prepare('SELECT 1 FROM examen WHERE elemento_id = ? LIMIT 1')
        .get(elementoId);

      if (hasExamen) {
        throw new ConflictoAcademicoError(
          'No se puede eliminar el elemento de competencia porque tiene examenes registrados.',
        );
      }

      db.prepare(
        'DELETE FROM elemento_competencia WHERE id = ? AND paralelo_id = ?',
      ).run(elementoId, paraleloId);
    });
  }

  listarNomina(docenteId: string, paraleloId: string): InscripcionLectura[] {
    this.assertTitularidadParalelo(docenteId, paraleloId);

    const db = this.databaseService.getConnection();
    const rows = db
      .prepare(
        `
        SELECT
          i.id AS id,
          p.nombre_completo AS nombre,
          p.correo_universitario AS correo
        FROM inscripcion i
        INNER JOIN persona p ON p.id = i.persona_id
        WHERE i.paralelo_id = ?
        ORDER BY p.nombre_completo COLLATE NOCASE ASC, p.correo_universitario COLLATE NOCASE ASC
        `,
      )
      .all(paraleloId) as InscripcionRow[];

    return rows.map((row) => ({
      id: row.id,
      nombre: row.nombre,
      correo: row.correo,
    }));
  }

  aplicarImportacionNomina(
    docenteId: string,
    paraleloId: string,
    filasValidas: readonly FilaNominaValidada[],
    erroresPrevios: readonly ErrorFilaNominaItem[],
  ): ResultadoImportacionDomain {
    const db = this.databaseService.getConnection();

    return runImmediateTransaction(db, () => {
      this.assertTitularidadParalelo(docenteId, paraleloId);

      const findPersonaByEmail = db.prepare(
        `
        SELECT id, nombre_completo, perfil_acceso
        FROM persona
        WHERE correo_universitario = ? COLLATE NOCASE
        LIMIT 1
        `,
      );

      const allErrors: ErrorFilaNominaItem[] = [...erroresPrevios];
      const resolvedPersonas = new Map<string, PersonaByEmailRow | null>();

      for (const fila of filasValidas) {
        const persona = findPersonaByEmail.get(fila.correoNorm) as
          | PersonaByEmailRow
          | undefined;
        if (!persona) {
          resolvedPersonas.set(fila.correoNorm, null);
          continue;
        }

        if (
          persona.perfil_acceso === PERFILES_ACCESO.DOCENTE ||
          normalizeComparisonKey(persona.nombre_completo) !== fila.nombreNorm
        ) {
          allErrors.push({
            fila: fila.fila,
            codigo: 'IDENTIDAD_EN_CONFLICTO',
          });
          continue;
        }

        resolvedPersonas.set(fila.correoNorm, persona);
      }

      if (allErrors.length > 0) {
        allErrors.sort((a, b) => a.fila - b.fila);
        throw new NominaInvalidaError(allErrors);
      }

      const insertPersona = db.prepare(
        `
        INSERT INTO persona (id, correo_universitario, nombre_completo, ci, perfil_acceso, google_sub, creado_en)
        VALUES (?, ?, ?, NULL, ?, NULL, ?)
        `,
      );
      const insertInscripcion = db.prepare(
        `
        INSERT INTO inscripcion (id, paralelo_id, persona_id, creado_en)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(paralelo_id, persona_id) DO NOTHING
        `,
      );

      const nowIso = new Date().toISOString();
      let creadas = 0;
      let existentes = 0;

      for (const fila of filasValidas) {
        const existingPersona = resolvedPersonas.get(fila.correoNorm);
        let personaId: string;

        if (existingPersona) {
          personaId = existingPersona.id;
        } else {
          personaId = randomUUID();
          insertPersona.run(
            personaId,
            fila.correoNorm,
            fila.nombreLimpio,
            PERFILES_ACCESO.ESTUDIANTE,
            nowIso,
          );
        }

        const insertResult = insertInscripcion.run(
          randomUUID(),
          paraleloId,
          personaId,
          nowIso,
        );
        if (insertResult.changes === 1) {
          creadas += 1;
        } else {
          existentes += 1;
        }
      }

      return { creadas, existentes };
    });
  }
}
