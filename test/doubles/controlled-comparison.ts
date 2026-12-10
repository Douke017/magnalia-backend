import { ArithmeticComparator } from '../../src/modules/booklets/application/arithmetic-comparator.js';
import type {
  BookletComparator,
  ComparisonInput,
  ComparisonResult,
} from '../../src/modules/booklets/application/ports/booklet-pipeline.port.js';

export class ControlledComparison implements BookletComparator {
  readonly calls: ComparisonInput[] = [];
  private readonly arithmetic = new ArithmeticComparator();
  proposedScore: number | null = null;

  async compare(input: ComparisonInput): Promise<ComparisonResult> {
    this.calls.push(input);
    return {
      ...(await this.arithmetic.compare(input)),
      estimatedScore: this.proposedScore,
    };
  }
}
