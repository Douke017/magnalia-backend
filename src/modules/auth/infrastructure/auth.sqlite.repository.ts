import { Injectable } from '@nestjs/common';
import {
  ACCESS_ROLES,
  type AccessRole,
} from '../../../common/constants/app.constants.js';
import {
  DatabaseService,
  runImmediateTransaction,
} from '../../../database/database.service.js';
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
  const candidate = error as { code?: unknown; message?: unknown };
  return (
    candidate.code === 'SQLITE_CONSTRAINT_UNIQUE' &&
    typeof candidate.message === 'string' &&
    candidate.message.includes('persona.google_sub')
  );
}

@Injectable()
export class AuthSqliteRepository implements IAuthRepository {
  constructor(private readonly databaseService: DatabaseService) {}

  createOAuthState(status: string, nonce: string, expiresAtIso: string): void {
    const db = this.databaseService.getConnection();
    const nowIso = new Date().toISOString();
    runImmediateTransaction(db, () => {
      db.prepare('DELETE FROM oauth_estado WHERE expira_en <= ?').run(nowIso);
      db.prepare(
        `
        INSERT INTO oauth_estado (estado, nonce, creado_en, expira_en, consumido_en)
        VALUES (?, ?, ?, ?, NULL)
        `,
      ).run(status, nonce, nowIso, expiresAtIso);
    });
  }

  consumeOAuthState(
    status: string,
    nowIso: string,
  ): { nonce: string } | null {
    const db = this.databaseService.getConnection();
    const row = db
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
      .get(nowIso, status, nowIso) as { nonce: string } | undefined;

    return row ? { nonce: row.nonce } : null;
  }

  confirmTeacherSignIn(
    input: ConfirmTeacherSignInInput,
  ): ConfirmTeacherSignInResult {
    const db = this.databaseService.getConnection();

    return runImmediateTransaction(db, (): ConfirmTeacherSignInResult => {
        const person = db
          .prepare(
            `
            SELECT id, correo_universitario, nombre_completo, perfil_acceso, google_sub
            FROM persona
            WHERE correo_universitario = ?
            LIMIT 1
            `,
          )
          .get(input.universityEmail) as PersonRow | undefined;

        if (!person || person.perfil_acceso !== ACCESS_ROLES.DOCENTE) {
          return { ok: false, reason: 'teacher_authorization_missing' };
        }

        if (person.google_sub === null) {
          const existingOwner = db
            .prepare(
              `
              SELECT id
              FROM persona
              WHERE google_sub = ?
              LIMIT 1
              `,
            )
            .get(input.googleSub) as { id: string } | undefined;

          if (existingOwner && existingOwner.id !== person.id) {
            return { ok: false, reason: 'identity_subject_mismatch' };
          }

          try {
            const bindResult = db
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
          db.prepare(
            `
            UPDATE sesion
            SET revocada_en = ?
            WHERE token_hash = ? AND revocada_en IS NULL
            `,
          ).run(input.nowIso, input.existingSessionTokenHash);
        }

        db.prepare(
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

  findActiveSessionByTokenHash(
    tokenHash: string,
    nowIso: string,
  ): ActiveSessionRecord | null {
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
      .get(tokenHash, nowIso, ACCESS_ROLES.DOCENTE) as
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

  revokeSessionByTokenHash(tokenHash: string, nowIso: string): boolean {
    const db = this.databaseService.getConnection();
    const result = db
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
