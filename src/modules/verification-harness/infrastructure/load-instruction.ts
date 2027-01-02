import { readFileSync } from 'node:fs';

const TRANSCRIPTION_SOURCE = new URL(
  '../context/transcripcion.md',
  import.meta.url,
);

const COMPARISON_SOURCES = [
  new URL('../context/comparacion.md', import.meta.url),
  new URL('../skills/01-continuidad.md', import.meta.url),
  new URL('../skills/02-fidelidad.md', import.meta.url),
  new URL('../skills/03-retroalimentacion.md', import.meta.url),
] as const;

const sources = {
  transcripcion: [TRANSCRIPTION_SOURCE],
  'relectura-radicales': [
    TRANSCRIPTION_SOURCE,
    new URL('../context/relectura-radicales.md', import.meta.url),
  ],
  comparacion: COMPARISON_SOURCES,
} as const;

export type InstructionRole = keyof typeof sources;

export function loadInstruction(role: InstructionRole): string {
  const sections = sources[role].map((url) => {
    const content = readFileSync(url, 'utf8').replace(/\r\n?/gu, '\n').trim();
    if (!content) {
      throw new Error(`Instrucción vacía para ${role}.`);
    }
    return content;
  });
  return sections.join('\n\n');
}
