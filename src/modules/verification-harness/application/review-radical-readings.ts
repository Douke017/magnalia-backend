import {
  matchingRadicalLine,
  needsRadicalReview,
  sameReading,
} from '../domain/radical-reading.js';
import type { PageStep } from './ports/verification.port.js';

function doubtful(step: PageStep): PageStep {
  const { marcaCierre, ...rest } = step;
  return {
    ...rest,
    latex: null,
    lectura: 'DUDOSA',
    ...(marcaCierre && marcaCierre !== 'LIMITE_VISIBLE' ? { marcaCierre } : {}),
  };
}

// Each independent reading sees only the original pixels. Require two
// confirmations of a change and retain the first reading's anchors and order.
export async function reviewRadicalReadings(
  steps: readonly PageStep[],
  reread: (
    targets: readonly PageStep[],
    view: 'contrast' | 'color',
  ) => Promise<readonly PageStep[] | undefined>,
): Promise<readonly PageStep[]> {
  const targets = steps.filter(needsRadicalReview);
  if (!targets.length) return steps;
  const second = await reread(targets, 'contrast');
  if (!second) {
    const affected = new Set(targets);
    return steps.map((step) => (affected.has(step) ? doubtful(step) : step));
  }
  const conflicts = new Map<PageStep, string>();
  for (const step of targets) {
    const candidate = matchingRadicalLine(step, second);
    if (candidate && step.latex && !sameReading(candidate, step.latex)) {
      conflicts.set(step, candidate);
    }
  }
  if (!conflicts.size) return steps;
  const third = await reread(targets, 'color');
  return steps.map((step) => {
    const candidate = conflicts.get(step);
    if (!candidate || !step.latex) return step;
    const confirmation = matchingRadicalLine(step, third ?? []);
    if (confirmation && sameReading(confirmation, candidate)) {
      return { ...step, latex: candidate };
    }
    if (confirmation && sameReading(confirmation, step.latex)) return step;
    return doubtful(step);
  });
}
