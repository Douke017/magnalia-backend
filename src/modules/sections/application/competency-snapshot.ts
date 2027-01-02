import { createHash } from 'node:crypto';
import type { SubjectCompetencyElementSnapshot } from './ports/subject-rubric.port.js';

export function computeCompetencySnapshotHash(
  termId: string | null,
  elements: readonly SubjectCompetencyElementSnapshot[],
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        termId,
        elements.map((item) => [
          item.id,
          item.sectionDesignation,
          item.order,
          item.name,
        ]),
      ]),
    )
    .digest('hex');
}
