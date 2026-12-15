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

  async listAssignments(teacherId: string): Promise<SectionView[]> {
    return await this.sectionsRepository.listByTeacher(teacherId);
  }

  async getDetail(
    teacherId: string,
    sectionId: string,
  ): Promise<SectionView | null> {
    return await this.sectionsRepository.findByTeacherAndId(teacherId, sectionId);
  }
}
