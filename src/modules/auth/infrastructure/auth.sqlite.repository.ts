import { Injectable } from '@nestjs/common';
import {
  PERFILES_ACCESO,
  type PerfilAcceso,
} from '../../../common/constants/app.constants.js';
import { DatabaseService } from '../../../database/database.service.js';
import type {
  IAuthRepository,
  PersonaRecord,
  SesionActivaRecord,
} from '../application/ports/auth-repository.port.js';

interface PersonaRow {
  id: string;
  correo_universitario: string;
  nombre_completo: string;
  perfil_acceso: PerfilAcceso;
  google_sub: string | null;
}

interface SesionActivaRow {
  sesion_id: string;
  docente_id: string;
  perfil_acceso: PerfilAcceso;
}

@Injectable()
export class AuthSqliteRepository implements IAuthRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  crearEstadoOauth(estado: string, nonce: string, expiraEnIso: string): void {
    const db = this.databaseService.getConnection();
    db.prepare(
      `
      INSERT INTO oauth_estado (estado, nonce, creado_en, expira_en, consumido_en)
      VALUES (?, ?, ?, ?, NULL)
      `,
    ).run(estado, nonce, new Date().toISOString(), expiraEnIso);
  }

  consumirEstadoOauth(
    estado: string,
    ahoraIso: string,
  ): { nonce: string } | null {
    const db = this.databaseService.getConnection();

    const consume = db.transaction((): { nonce: string } | null => {
      const row = db
        .prepare(
          `
          SELECT nonce
          FROM oauth_estado
          WHERE estado = ?
            AND consumido_en IS NULL
            AND expira_en > ?
          LIMIT 1
          `,
        )
        .get(estado, ahoraIso) as { nonce: string } | undefined;

      if (!row) {
        return null;
      }

      db.prepare(
        `
        UPDATE oauth_estado
        SET consumido_en = ?
        WHERE estado = ?
        `,
      ).run(ahoraIso, estado);

      return { nonce: row.nonce };
    });

    return consume();
  }

  buscarPersonaPorCorreo(correoUniversitario: string): PersonaRecord | null {
    const db = this.databaseService.getConnection();
    const row = db
      .prepare(
        `
        SELECT id, correo_universitario, nombre_completo, perfil_acceso, google_sub
        FROM persona
        WHERE LOWER(correo_universitario) = LOWER(?)
        LIMIT 1
        `,
      )
      .get(correoUniversitario) as PersonaRow | undefined;

    if (!row) {
      return null;
    }

    return {
      id: row.id,
      correoUniversitario: row.correo_universitario,
      nombreCompleto: row.nombre_completo,
      perfilAcceso: row.perfil_acceso,
      googleSub: row.google_sub,
    };
  }

  vincularGoogleSub(personaId: string, googleSub: string): void {
    const db = this.databaseService.getConnection();
    db.prepare(
      `
      UPDATE persona
      SET google_sub = ?
      WHERE id = ? AND google_sub IS NULL
      `,
    ).run(googleSub, personaId);
  }

  crearSesion(
    id: string,
    tokenHash: string,
    docenteId: string,
    expiraEnIso: string,
  ): void {
    const db = this.databaseService.getConnection();
    db.prepare(
      `
      INSERT INTO sesion (id, token_hash, docente_id, creada_en, expira_en, revocada_en)
      VALUES (?, ?, ?, ?, ?, NULL)
      `,
    ).run(id, tokenHash, docenteId, new Date().toISOString(), expiraEnIso);
  }

  buscarSesionActivaPorTokenHash(
    tokenHash: string,
    ahoraIso: string,
  ): SesionActivaRecord | null {
    const db = this.databaseService.getConnection();
    const row = db
      .prepare(
        `
        SELECT
          s.id AS sesion_id,
          s.docente_id AS docente_id,
          p.perfil_acceso AS perfil_acceso
        FROM sesion s
        INNER JOIN persona p ON p.id = s.docente_id
        WHERE s.token_hash = ?
          AND s.revocada_en IS NULL
          AND s.expira_en > ?
          AND p.perfil_acceso = ?
        LIMIT 1
        `,
      )
      .get(tokenHash, ahoraIso, PERFILES_ACCESO.DOCENTE) as
      | SesionActivaRow
      | undefined;

    if (!row) {
      return null;
    }

    return {
      sesionId: row.sesion_id,
      docenteId: row.docente_id,
      perfilAcceso: row.perfil_acceso,
    };
  }

  revocarSesionPorTokenHash(tokenHash: string, ahoraIso: string): boolean {
    const db = this.databaseService.getConnection();
    const result = db
      .prepare(
        `
        UPDATE sesion
        SET revocada_en = ?
        WHERE token_hash = ? AND revocada_en IS NULL
        `,
      )
      .run(ahoraIso, tokenHash);

    return result.changes > 0;
  }
}
