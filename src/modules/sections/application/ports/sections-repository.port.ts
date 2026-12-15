import type { SectionView } from '../types/section-view.js';

export const SECTIONS_REPOSITORY_PORT = Symbol('SECTIONS_REPOSITORY_PORT');

export interface ISectionsRepository {
  listByTeacher(teacherId: string): Promise<SectionView[]>;
  findByTeacherAndId(
    teacherId: string,
    sectionId: string,
  ): Promise<SectionView | null>;
}
