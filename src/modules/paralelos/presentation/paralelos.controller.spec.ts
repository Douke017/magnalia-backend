import { NotFoundException } from '@nestjs/common';
import { vi } from 'vitest';
import { HTTP_ERROR_MESSAGES } from '../../../common/constants/app.constants.js';
import { SEED_IDS } from '../../../database/seed.js';
import type { ParalelosService } from '../application/paralelos.service.js';
import { PARALELO_LISTA_EJEMPLO } from './dto/paralelo-resumen.dto.js';
import { ParalelosController } from './paralelos.controller.js';

describe('ParalelosController (capa de presentacion)', () => {
  it('obtiene el identificador del docente exclusivamente desde la sesion validada', () => {
    const listarAsignaciones = vi.fn().mockReturnValue(PARALELO_LISTA_EJEMPLO);
    const obtenerDetalle = vi.fn().mockReturnValue(PARALELO_LISTA_EJEMPLO[0]);
    const service = {
      listarAsignaciones,
      obtenerDetalle,
    } as unknown as ParalelosService;

    const controller = new ParalelosController(service);
    const docente = {
      id: SEED_IDS.personas.docenteUno,
      sesionTokenHash: 'hash-ficticio',
    };

    const lista = controller.listarMisParalelos(docente);
    expect(listarAsignaciones).toHaveBeenCalledWith(
      SEED_IDS.personas.docenteUno,
    );
    expect(lista).toEqual(PARALELO_LISTA_EJEMPLO);

    const detalle = controller.obtenerDetalleParalelo(
      docente,
      SEED_IDS.paralelos.calculoA,
    );
    expect(obtenerDetalle).toHaveBeenCalledWith(
      SEED_IDS.personas.docenteUno,
      SEED_IDS.paralelos.calculoA,
    );
    expect(detalle).toEqual(PARALELO_LISTA_EJEMPLO[0]);
  });

  it('traduce la ausencia devuelta por el servicio al mismo 404 para paralelo ajeno e inexistente', () => {
    const service = {
      listarAsignaciones: vi.fn(),
      obtenerDetalle: vi.fn().mockReturnValue(null),
    } as unknown as ParalelosService;

    const controller = new ParalelosController(service);
    const docente = {
      id: SEED_IDS.personas.docenteUno,
      sesionTokenHash: 'hash-ficticio',
    };

    let errAjeno: unknown;
    try {
      controller.obtenerDetalleParalelo(docente, SEED_IDS.paralelos.calculoC);
    } catch (err) {
      errAjeno = err;
    }

    let errInexistente: unknown;
    try {
      controller.obtenerDetalleParalelo(
        docente,
        '99999999-9999-4999-8999-999999999999',
      );
    } catch (err) {
      errInexistente = err;
    }

    expect(errAjeno).toBeInstanceOf(NotFoundException);
    expect(errInexistente).toBeInstanceOf(NotFoundException);
    expect((errAjeno as NotFoundException).getResponse()).toEqual(
      (errInexistente as NotFoundException).getResponse(),
    );
    expect((errAjeno as NotFoundException).message).toBe(
      HTTP_ERROR_MESSAGES.PARALELO_NO_ENCONTRADO,
    );
  });
});
