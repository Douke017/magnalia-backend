export const INFORMES_REPOSITORY_PORT = Symbol('INFORMES_REPOSITORY_PORT');

export interface IdentificarInforme {
  readonly docenteId: string;
  readonly paraleloId: string;
  readonly examenId: string;
  readonly cuadernilloId: string;
}

export interface ReservaInforme {
  readonly id: string;
  readonly clave: string;
  readonly sha256: string;
  readonly tamanoBytes: number;
  readonly ahoraIso: string;
  readonly expiraIso: string;
}

export type EstadoInforme =
  | { estado: 'PENDIENTE' }
  | { estado: 'INCONSISTENTE' }
  | { estado: 'DISPONIBLE'; clave: string; tamanoBytes: number; version: number };

export interface InformesRepositoryPort {
  reservarObjeto(reserva: ReservaInforme): void;
  buscarInforme(ids: IdentificarInforme): EstadoInforme | undefined;
}
