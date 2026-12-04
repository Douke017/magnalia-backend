import { Inject, Injectable } from '@nestjs/common';
import {
  PARALELOS_REPOSITORY_PORT,
  type IParalelosRepository,
} from './ports/paralelos-repository.port.js';
import type { ParaleloLectura } from './types/paralelo-lectura.js';

@Injectable()
export class ParalelosService {
  constructor(
    @Inject(PARALELOS_REPOSITORY_PORT)
    private readonly paralelosRepository: IParalelosRepository,
  ) {}

  listarAsignaciones(docenteId: string): ParaleloLectura[] {
    return this.paralelosRepository.listarPorDocente(docenteId);
  }

  obtenerDetalle(
    docenteId: string,
    paraleloId: string,
  ): ParaleloLectura | null {
    return this.paralelosRepository.buscarPorDocenteEId(docenteId, paraleloId);
  }
}
