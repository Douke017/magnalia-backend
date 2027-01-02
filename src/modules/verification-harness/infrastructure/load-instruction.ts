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

export type InstructionRole = 'transcripcion' | 'comparacion';

export function loadInstruction(role: InstructionRole): string {
  const urls =
    role === 'transcripcion' ? [TRANSCRIPTION_SOURCE] : COMPARISON_SOURCES;
  const sections = urls.map((url) => {
    const content = readFileSync(url, 'utf8').replace(/\r\n?/gu, '\n').trim();
    if (!content) {
      throw new Error(`Instrucción vacía para ${role}.`);
    }
    return content;
  });
  return sections.join('\n\n');
}
