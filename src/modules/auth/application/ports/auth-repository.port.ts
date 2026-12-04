import type { PerfilAcceso } from '../../../../common/constants/app.constants.js';

export const AUTH_REPOSITORY_PORT = Symbol('AUTH_REPOSITORY_PORT');

export interface PersonaRecord {
  readonly id: string;
  readonly correoUniversitario: string;
  readonly nombreCompleto: string;
  readonly perfilAcceso: PerfilAcceso;
  readonly googleSub: string | null;
}

export interface SesionActivaRecord {
  readonly sesionId: string;
  readonly docenteId: string;
  readonly perfilAcceso: PerfilAcceso;
}

export interface IAuthRepository {
  crearEstadoOauth(estado: string, nonce: string, expiraEnIso: string): void;
  consumirEstadoOauth(estado: string, ahoraIso: string): { nonce: string } | null;
  buscarPersonaPorCorreo(correoUniversitario: string): PersonaRecord | null;
  vincularGoogleSub(personaId: string, googleSub: string): void;
  crearSesion(
    id: string,
    tokenHash: string,
    docenteId: string,
    expiraEnIso: string,
  ): void;
  buscarSesionActivaPorTokenHash(
    tokenHash: string,
    ahoraIso: string,
  ): SesionActivaRecord | null;
  revocarSesionPorTokenHash(tokenHash: string, ahoraIso: string): boolean;
}
