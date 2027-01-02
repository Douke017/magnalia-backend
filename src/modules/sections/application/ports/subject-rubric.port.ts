import type {
  RubricCriterionView,
  RubricImpactPreviewView,
  SubjectRubricView,
} from '../types/subject-rubric.types.js';

export const SUBJECT_RUBRIC_REPOSITORY_PORT = Symbol(
  'SUBJECT_RUBRIC_REPOSITORY_PORT',
);

export interface SubjectCompetencyElementSnapshot {
  readonly id: string;
  readonly sectionDesignation: string;
  readonly order: number;
  readonly name: string;
}

export interface SubjectRubricContext {
  readonly teacherSubjectId: string;
  readonly subjectCode: string;
  readonly subjectName: string;
  readonly termId?: string | null;
  readonly termPeriod?: string | null;
  readonly competencyElements?: readonly SubjectCompetencyElementSnapshot[];
  readonly rubricObjectId: string | null;
  readonly rubricStorageKey: string | null;
  readonly rubricSha256: string | null;
  readonly rubricHash: string | null;
  readonly confirmedAt: string | null;
  readonly criteria: readonly RubricCriterionView[];
}

export interface CommitSubjectRubricInput {
  readonly teacherId: string;
  readonly teacherSubjectId: string;
  readonly idempotencyKey: string;
  readonly requestFingerprint: string;
  readonly sectionId: string;
  readonly expectedTermId?: string | null;
  readonly expectedCompetencySnapshotHash?: string;
  readonly expectedImpactHash?: string;
  readonly expectedBaseHash: string | null;
  readonly objectId: string;
  readonly rubricHash: string;
  readonly criteria: readonly RubricCriterionView[];
  readonly nowIso: string;
}

export type CommitSubjectRubricOutcome =
  | { readonly kind: 'saved'; readonly rubric: SubjectRubricView }
  | { readonly kind: 'replay'; readonly rubric: SubjectRubricView }
  | { readonly kind: 'key_reused' }
  | { readonly kind: 'stale'; readonly currentHash: string | null }
  | { readonly kind: 'impact_changed' }
  | { readonly kind: 'missing' };

export interface ISubjectRubricRepository {
  listPreviousVersions(teacherId: string, sectionId: string): Promise<SubjectRubricView[]>;
  findContextBySection(
    teacherId: string,
    sectionId: string,
  ): Promise<SubjectRubricContext | null>;
  previewImpactBySection(
    teacherId: string,
    sectionId: string,
  ): Promise<RubricImpactPreviewView | null>;
  findIdempotencyHit(
    teacherId: string,
    teacherSubjectId: string,
    idempotencyKey: string,
  ): Promise<{
    readonly fingerprint: string;
    readonly superseded: boolean;
    readonly rubric: SubjectRubricView;
  } | null>;
  registerPendingRubricObject(input: {
    readonly id: string;
    readonly storageKey: string;
    readonly sizeBytes: number;
    readonly sha256: string;
    readonly nowIso: string;
  }): Promise<void>;
  scheduleUnconfirmedRubricObjectCleanup(
    objectId: string,
    nowIso: string,
  ): Promise<void>;
  commitSubjectRubric(
    input: CommitSubjectRubricInput,
  ): Promise<CommitSubjectRubricOutcome>;
}
