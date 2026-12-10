import { Inject, Injectable } from '@nestjs/common';
import {
  SECTIONS_REPOSITORY_PORT,
  type ISectionsRepository,
} from './ports/sections-repository.port.js';
import type { SectionView } from './types/section-view.js';

@Injectable()
export class SectionsService {
  constructor(
    @Inject(SECTIONS_REPOSITORY_PORT)
    private readonly sectionsRepository: ISectionsRepository,
  ) {}

  listAssignments(teacherId: string): SectionView[] {
    return this.sectionsRepository.listByTeacher(teacherId);
  }

  getDetail(
    teacherId: string,
    sectionId: string,
  ): SectionView | null {
    return this.sectionsRepository.findByTeacherAndId(teacherId, sectionId);
  }
}
