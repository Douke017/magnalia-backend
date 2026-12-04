import type { ParaleloLectura } from '../types/paralelo-lectura.js';

export const PARALELOS_REPOSITORY_PORT = Symbol('PARALELOS_REPOSITORY_PORT');

export interface IParalelosRepository {
  listarPorDocente(docenteId: string): ParaleloLectura[];
  buscarPorDocenteEId(
    docenteId: string,
    paraleloId: string,
  ): ParaleloLectura | null;
}
