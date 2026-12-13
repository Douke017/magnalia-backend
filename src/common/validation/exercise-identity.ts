export function exerciseIdentity(exercise: string): {
  key: string;
  parentKey: string | null;
  ambiguous?: true;
  alternatives?: readonly string[];
} {
  const label = exercise.normalize('NFC').trim().toLowerCase()
    .replace(/^(?:ejercicio|problema|inciso)\s+/u, '');
  const inciso = /^(\d+(?:\.\d+)*)(?:\s*\(\s*([a-z])\s*\)|\.([a-z]))(?=$|[\s.:)–—-])/u.exec(label);
  if (inciso) return { key: inciso[1]! + (inciso[2] ?? inciso[3]!), parentKey: inciso[1]! };

  const uncertain = /^(\d+(?:\.\d+)*)\s*\(\s*(\?|[a-z]\s*\?|[a-z](?:\s*[/,]\s*[a-z])+)\s*\)/u.exec(label);
  if (uncertain) {
    const parentKey = uncertain[1]!;
    const alternatives = uncertain[2]!.includes('?') ? undefined
      : uncertain[2]!.match(/[a-z]/gu)?.map((suffix) => parentKey + suffix);
    return { key: label, parentKey, ambiguous: true, alternatives };
  }

  const numbered = /^(\d+[a-z]?(?:\.\d+[a-z]?)*)(?=$|[\s.:)–—-])/u.exec(label)?.[1];
  if (!numbered) return { key: label, parentKey: null };
  const parentKey = /[a-z]$/u.test(numbered) ? numbered.slice(0, -1)
    : numbered.includes('.') ? numbered.slice(0, numbered.lastIndexOf('.')) : null;
  return { key: numbered, parentKey };
}
