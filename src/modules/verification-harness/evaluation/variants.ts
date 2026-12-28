import { readFile } from 'node:fs/promises';

// Review order is explicit. Adding a file does not change either request.
const sources = [
  '../context/revision.md',
  '../skills/01-continuidad.md',
  '../skills/02-fidelidad.md',
  '../skills/03-retroalimentacion.md',
];
const parts = await Promise.all(
  sources.map(async (path) => {
    const text = (
      await readFile(new URL(path, import.meta.url), 'utf8')
    ).trim();
    if (!text) throw new Error('Falta una instrucción de la variante B.');
    return text;
  }),
);
export const rules = parts.join('\n\n');

export function variant<T extends { system_instruction: string }>(
  request: T,
  name: string,
): T {
  if (name !== 'A' && name !== 'B') throw new Error('Variante desconocida.');
  return name === 'A'
    ? request
    : {
        ...request,
        system_instruction: request.system_instruction + '\n\n' + rules,
      };
}
