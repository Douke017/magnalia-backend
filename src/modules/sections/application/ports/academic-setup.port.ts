import type { SectionView } from '../types/section-view.js';
import type {
  RosterFileInput,
  CompetencyItemView,
  RosterRowError,
  RawRosterRow,
  ValidatedRosterRow,
  EnrollmentView,
  RosterImportOutcome,
  CatalogTerm,
} from '../types/academic-setup.types.js';

export const ACADEMIC_SETUP_REPOSITORY_PORT = Symbol(
  'ACADEMIC_SETUP_REPOSITORY_PORT',
);

export const ROSTER_PARSER_PORT = Symbol('ROSTER_PARSER_PORT');

export interface CreateSectionRepoInput {
  readonly teacherId: string;
  readonly termId: string;
  readonly subjectCodeNorm: string;
  readonly cleanSubjectName: string;
  readonly subjectNameNorm: string;
  readonly cleanDesignation: string;
  readonly designationNorm: string;
}

export interface IAcademicSetupRepository {
  listTerms(): CatalogTerm[];
  getOrCreateSection(input: CreateSectionRepoInput): SectionView;
  verifySectionOwnership(teacherId: string, sectionId: string): boolean;
  listItems(teacherId: string, sectionId: string): CompetencyItemView[];
  getOrCreateCompetencyItem(
    teacherId: string,
    sectionId: string,
    cleanName: string,
    nameNorm: string,
    maxItems: number,
  ): CompetencyItemView;
  deleteItem(
    teacherId: string,
    sectionId: string,
    itemId: string,
  ): void;
  listRoster(teacherId: string, sectionId: string): EnrollmentView[];
  applyImportRoster(
    teacherId: string,
    sectionId: string,
    validRows: readonly ValidatedRosterRow[],
    previousErrors: readonly RosterRowError[],
  ): RosterImportOutcome;
}

export interface IRosterFileParser {
  parse(input: RosterFileInput): Promise<readonly RawRosterRow[]>;
}
