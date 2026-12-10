import { NotFoundException } from '@nestjs/common';
import { vi } from 'vitest';
import { HTTP_ERROR_MESSAGES } from '../../../common/constants/app.constants.js';
import { SEED_IDS } from '../../../database/seed.js';
import type { SectionsService } from '../application/sections.service.js';
import { SECTION_LIST_EXAMPLE } from './dto/section-summary.dto.js';
import { SectionsController } from './sections.controller.js';

describe('SectionsController presentation', () => {
  it('obtains the teacher identifier exclusively from the validated session', () => {
    const listAssignments = vi.fn().mockReturnValue(SECTION_LIST_EXAMPLE);
    const getDetail = vi.fn().mockReturnValue(SECTION_LIST_EXAMPLE[0]);
    const service = {
      listAssignments,
      getDetail,
    } as unknown as SectionsService;

    const controller = new SectionsController(service);
    const teacher = {
      id: SEED_IDS.people.teacherOne,
      sessionTokenHash: 'hash-ficticio',
    };

    const list = controller.listMySections(teacher);
    expect(listAssignments).toHaveBeenCalledWith(
      SEED_IDS.people.teacherOne,
    );
    expect(list).toEqual(SECTION_LIST_EXAMPLE);

    const detail = controller.getSectionDetail(
      teacher,
      SEED_IDS.sections.calculusA,
    );
    expect(getDetail).toHaveBeenCalledWith(
      SEED_IDS.people.teacherOne,
      SEED_IDS.sections.calculusA,
    );
    expect(detail).toEqual(SECTION_LIST_EXAMPLE[0]);
  });

  it('maps missing and foreign sections to the same 404 response', () => {
    const service = {
      listAssignments: vi.fn(),
      getDetail: vi.fn().mockReturnValue(null),
    } as unknown as SectionsService;

    const controller = new SectionsController(service);
    const teacher = {
      id: SEED_IDS.people.teacherOne,
      sessionTokenHash: 'hash-ficticio',
    };

    let errForeign: unknown;
    try {
      controller.getSectionDetail(teacher, SEED_IDS.sections.calculusC);
    } catch (err) {
      errForeign = err;
    }

    let errNonexistent: unknown;
    try {
      controller.getSectionDetail(
        teacher,
        '99999999-9999-4999-8999-999999999999',
      );
    } catch (err) {
      errNonexistent = err;
    }

    expect(errForeign).toBeInstanceOf(NotFoundException);
    expect(errNonexistent).toBeInstanceOf(NotFoundException);
    expect((errForeign as NotFoundException).getResponse()).toEqual(
      (errNonexistent as NotFoundException).getResponse(),
    );
    expect((errForeign as NotFoundException).message).toBe(
      HTTP_ERROR_MESSAGES.SECTION_NOT_FOUND,
    );
  });
});
