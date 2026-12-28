export function exerciseIdentity(exercise: string): {
  key: string;
  parentKey: string | null;
  ambiguous?: true;
  alternatives?: readonly string[];
} {
  const sanitized = exercise
    .normalize('NFC')
    .replace(/\\text(?:rm|bf|it|normal)?\{([^{}]*)\}/gu, '$1')
    .replace(/\$+/gu, '')
    .trim();
  const label = sanitized
    .toLowerCase()
    .replace(/^(?:ejercicio|problema|inciso)\s+/u, '');
  const inciso = /^(\d+(?:\.\d+)*)(?:\s*\(\s*([a-z])\s*\)|\.([a-z])|\)\s*([a-z]))(?=$|[\s.:)–—-])/u.exec(label);
  if (inciso) {
    const parentKey = inciso[1]!;
    return { key: parentKey + (inciso[2] ?? inciso[3] ?? inciso[4]!), parentKey };
  }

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

export function exerciseKeyInReference(label: string, referenceKeys: readonly string[]): string {
  const { key } = exerciseIdentity(label);
  if (referenceKeys.includes(key)) return key;
  const localSuffix =
    /^([a-z])\.?$/u.exec(key)?.[1] ??
    /^\(?([a-z])\s*\)(?=$|[\s.:–—-])/u.exec(key)?.[1];
  if (!localSuffix) return key;
  if (referenceKeys.includes(localSuffix)) return localSuffix;

  const candidates = referenceKeys.filter(
    (candidate) => /^\d+(?:\.\d+)*[a-z]$/u.test(candidate) && candidate.endsWith(localSuffix),
  );
  return candidates.length === 1 ? candidates[0]! : key;
}
