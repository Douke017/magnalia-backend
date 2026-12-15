import { Injectable } from '@nestjs/common';
import {
  ACCESS_ROLES,
  type AccessRole,
} from '../../../common/constants/app.constants.js';
import { DatabaseService } from '../../../database/database.service.js';
import type {
  ConfirmTeacherSignInInput,
  ConfirmTeacherSignInResult,
  IAuthRepository,
  ActiveSessionRecord,
} from '../application/ports/auth-repository.port.js';

interface PersonRow {
  id: string;
  correo_universitario: string;
  nombre_completo: string;
  perfil_acceso: AccessRole;
  google_sub: string | null;
}

interface ActiveSessionRow {
  sesion_id: string;
  docente_id: string;
  perfil_acceso: AccessRole;
}

function isGoogleSubUniqueConstraintError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const candidate = error as { code?: unknown; constraint?: unknown };
  return (
    candidate.code === '23505' &&
    candidate.constraint === 'persona_google_sub_key'
  );
}

@Injectable()
export class AuthPostgresRepository implements IAuthRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  async createOAuthState(status: string, nonce: string, expiresAtIso: string): Promise<void> {
    const db = this.databaseService.sql;
    const nowIso = new Date().toISOString();
    await db.transaction(async () => {
      await db.prepare('DELETE FROM oauth_estado WHERE expira_en <= ?').run(nowIso);
      await db.prepare(
        `
        INSERT INTO oauth_estado (estado, nonce, creado_en, expira_en, consumido_en)
        VALUES (?, ?, ?, ?, NULL)
        `,
      ).run(status, nonce, nowIso, expiresAtIso);
    });
  }

  async consumeOAuthState(
    status: string,
    nowIso: string,
  ): Promise<{ nonce: string } | null> {
    const db = this.databaseService.sql;
    const row = (await db
      .prepare(
        `
        UPDATE oauth_estado
        SET consumido_en = ?
        WHERE estado = ?
          AND consumido_en IS NULL
          AND expira_en > ?
        RETURNING nonce
        `,
      )
      .get(nowIso, status, nowIso)) as { nonce: string } | undefined;

    return row ? { nonce: row.nonce } : null;
  }

  async confirmTeacherSignIn(
    input: ConfirmTeacherSignInInput,
  ): Promise<ConfirmTeacherSignInResult> {
    const db = this.databaseService.sql;

    return await db.transaction(async (): Promise<ConfirmTeacherSignInResult> => {
        const person = (await db
          .prepare(
            `
            SELECT id, correo_universitario, nombre_completo, perfil_acceso, google_sub
            FROM persona
            WHERE lower(correo_universitario) = lower(?)
            LIMIT 1
            `,
          )
          .get(input.universityEmail)) as PersonRow | undefined;

        if (!person || person.perfil_acceso !== ACCESS_ROLES.DOCENTE) {
          return { ok: false, reason: 'teacher_authorization_missing' };
        }

        if (person.google_sub === null) {
          const existingOwner = (await db
            .prepare(
              `
              SELECT id
              FROM persona
              WHERE google_sub = ?
              LIMIT 1
              `,
            )
            .get(input.googleSub)) as { id: string } | undefined;

          if (existingOwner && existingOwner.id !== person.id) {
            return { ok: false, reason: 'identity_subject_mismatch' };
          }

          try {
            const bindResult = await db
              .prepare(
                `
                UPDATE persona
                SET google_sub = ?
                WHERE id = ? AND google_sub IS NULL
                `,
              )
              .run(input.googleSub, person.id);

            if (bindResult.changes !== 1) {
              return { ok: false, reason: 'identity_subject_mismatch' };
            }
          } catch (error) {
            if (isGoogleSubUniqueConstraintError(error)) {
              return { ok: false, reason: 'identity_subject_mismatch' };
            }
            throw error;
          }
        } else if (person.google_sub !== input.googleSub) {
          return { ok: false, reason: 'identity_subject_mismatch' };
        }

        if (input.existingSessionTokenHash) {
          await db.prepare(
            `
            UPDATE sesion
            SET revocada_en = ?
            WHERE token_hash = ? AND revocada_en IS NULL
            `,
          ).run(input.nowIso, input.existingSessionTokenHash);
        }

        await db.prepare(
          `
          INSERT INTO sesion (id, token_hash, docente_id, creada_en, expira_en, revocada_en)
          VALUES (?, ?, ?, ?, ?, NULL)
          `,
        ).run(
          input.newSessionId,
          input.newSessionTokenHash,
          person.id,
          input.nowIso,
          input.expiresAtIso,
        );

        return { ok: true, teacherId: person.id };
      },
    );
  }

  async findActiveSessionByTokenHash(
    tokenHash: string,
    nowIso: string,
  ): Promise<ActiveSessionRecord | null> {
    const db = this.databaseService.sql;
    const row = (await db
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
      .get(tokenHash, nowIso, ACCESS_ROLES.DOCENTE)) as
      | ActiveSessionRow
      | undefined;

    if (!row) {
      return null;
    }

    return {
      sessionId: row.sesion_id,
      teacherId: row.docente_id,
      accessRole: row.perfil_acceso,
    };
  }

  async revokeSessionByTokenHash(tokenHash: string, nowIso: string): Promise<boolean> {
    const db = this.databaseService.sql;
    const result = await db
      .prepare(
        `
        UPDATE sesion
        SET revocada_en = ?
        WHERE token_hash = ? AND revocada_en IS NULL
        `,
      )
      .run(nowIso, tokenHash);

    return result.changes > 0;
  }
}
