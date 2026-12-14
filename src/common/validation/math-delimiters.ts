const MATH_TOKEN = /\\\\|\\\$|\\[()[\]]|\$\$|\$/gu;
const CLOSING = new Map([
  ['$', '$'],
  ['$$', '$$'],
  ['\\(', '\\)'],
  ['\\[', '\\]'],
]);

export function stripUnbalancedMathDelimiters(source: string): string {
  const tokens = [...source.matchAll(MATH_TOKEN)].filter(
    ([token]) => token !== '\\\\' && token !== '\\$',
  );
  const paired = new Set<number>();
  let opening: (typeof tokens)[number] | undefined;
  for (const token of tokens) {
    if (opening && CLOSING.get(opening[0]) === token[0]) {
      paired.add(opening.index);
      paired.add(token.index);
      opening = undefined;
    } else if (CLOSING.has(token[0])) {
      opening = token;
    }
  }

  let result = '';
  let cursor = 0;
  for (const token of tokens) {
    if (paired.has(token.index)) continue;
    result += source.slice(cursor, token.index);
    cursor = token.index + token[0].length;
  }
  return (result + source.slice(cursor)).trim();
}
