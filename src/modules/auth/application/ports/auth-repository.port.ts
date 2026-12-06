import type { PerfilAcceso } from '../../../../common/constants/app.constants.js';

export const AUTH_REPOSITORY_PORT = Symbol('AUTH_REPOSITORY_PORT');

export interface SesionActivaRecord {
  readonly sesionId: string;
  readonly docenteId: string;
  readonly perfilAcceso: PerfilAcceso;
}

export interface ConfirmarIngresoDocenteInput {
  readonly correoUniversitario: string;
  readonly googleSub: string;
  readonly existingSessionTokenHash?: string;
  readonly newSessionId: string;
  readonly newSessionTokenHash: string;
  readonly nowIso: string;
  readonly expiresAtIso: string;
}

export type ConfirmarIngresoDocenteResult =
  | { readonly ok: true; readonly docenteId: string }
  | {
      readonly ok: false;
      readonly reason:
        | 'docente_authorization_missing'
        | 'identity_subject_mismatch';
    };

export interface IAuthRepository {
  crearEstadoOauth(estado: string, nonce: string, expiraEnIso: string): void;
  consumirEstadoOauth(estado: string, ahoraIso: string): { nonce: string } | null;
  confirmarIngresoDocente(
    input: ConfirmarIngresoDocenteInput,
  ): ConfirmarIngresoDocenteResult;
  buscarSesionActivaPorTokenHash(
    tokenHash: string,
    ahoraIso: string,
  ): SesionActivaRecord | null;
  revocarSesionPorTokenHash(tokenHash: string, ahoraIso: string): boolean;
}
