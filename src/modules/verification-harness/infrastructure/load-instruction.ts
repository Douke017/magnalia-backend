import { readFileSync } from 'node:fs';

// Literal paths keep candidate instructions out of production. Load once at module import.
const sources = {
  transcripcion: new URL('../context/transcripcion.md', import.meta.url),
  comparacion: new URL('../context/comparacion.md', import.meta.url),
};

export function loadInstruction(role: keyof typeof sources): string {
  const text = readFileSync(sources[role], 'utf8').trim();
  if (!text) throw new Error(`Instrucción vacía para ${role}.`);
  return role === 'transcripcion'
    ? text.replace(/\r?\n\r?\n/g, ' ')
    : text.replace(/\r\n/g, '\n');
}
