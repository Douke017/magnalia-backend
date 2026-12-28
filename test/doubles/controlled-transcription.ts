import type {
  PageStep,
  PageTranscription,
  BookletTranscriber,
} from '../../src/modules/verification-harness/application/ports/verification.port.js';

export class ControlledTranscription implements BookletTranscriber {
  readonly calls: Parameters<BookletTranscriber['transcribe']>[0][] =
    [];
  readonly pages = new Map<number, readonly PageStep[]>();
  beforeResponding?: (marker: number) => Promise<void>;

  async transcribe(
    input: Parameters<BookletTranscriber['transcribe']>[0],
  ): Promise<PageTranscription> {
    this.calls.push(input);
    const marker = input.bytes.at(-1)!;
    await this.beforeResponding?.(marker);
    return {
      model: 'vision-controlada-v1',
      steps: this.pages.get(marker) ?? [],
    };
  }
}
