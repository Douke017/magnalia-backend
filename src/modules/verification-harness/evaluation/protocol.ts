import { createHash } from 'node:crypto';

export const digest = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function argumentsForTrial(argv: readonly string[]) {
  const [mode, ...args] = argv;
  const approved = mode === 'ejecutar' ? args.pop() : undefined;
  const flags = args.filter((arg) => arg.startsWith('--'));
  const ids = args.filter((arg) => !arg.startsWith('--'));
  const match = /^--repeticiones=([1-9]\d*)$/.exec(
    flags[0] ?? '--repeticiones=1',
  );
  const repetitions = Number(match?.[1]);
  if (
    !['preparar', 'revisar', 'ejecutar'].includes(mode) ||
    !ids.length ||
    flags.length > 1 ||
    !Number.isSafeInteger(repetitions) ||
    !Number.isSafeInteger(2 * repetitions * ids.length) ||
    ids.some(
      (id) => !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id),
    ) ||
    new Set(ids.map((id) => id.toLowerCase())).size !== ids.length ||
    (mode === 'ejecutar' && !/^[a-f0-9]{64}$/.test(approved ?? ''))
  ) {
    throw new Error('arguments');
  }
  return { mode, ids, repetitions, approved };
}

// Two passes per round. Reverse the lead arm on every repetition.
// This balances order over even rounds. It does not control provider caching.
export type Arm = 'A' | 'B';
export interface TrialJob {
  name: Arm;
  index: number;
  round: number;
}
export function* schedule(
  size: number,
  repetitions: number,
): Generator<TrialJob> {
  for (let round = 0; round < repetitions; round++) {
    const arms: Arm[] = round % 2 ? ['B', 'A'] : ['A', 'B'];
    for (const name of arms) {
      for (let offset = 0; offset < size; offset++) {
        yield { index: (offset + round) % size, name, round: round + 1 };
      }
    }
  }
}

function words(text: string): string[] {
  return (
    text
      .toLowerCase()
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .match(/\p{L}+/gu) ?? []
  );
}

export function hasSensitiveText(text: string, name: string) {
  // Scan the values, not JSON field names such as puntajeMaximo.
  const payload = JSON.parse(text.slice(text.indexOf('\n') + 1)) as {
    transcripcionEstudiante: { ejercicio: string; latex: string | null }[];
  };
  const fields: string[] = [];
  JSON.stringify(payload, (_, value) => {
    if (typeof value === 'string') fields.push(value);
    return value;
  });
  const contents = fields.join('\n');
  if (
    /@|https?:\/\/|\b(?:c\.?\s*i\.?|matr[ií]cula|c[eé]dula|registro|tel[eé]fono)\s*[:#-]?\s*\d{4,}|\b(?:nombre|estudiante|alumno)\s*:\s*\p{L}/iu.test(
      contents,
    )
  )
    return true;
  const roster = new Set(words(name).filter((word) => word.length >= 3));
  const matches = new Set(words(contents).filter((word) => roster.has(word)));
  if (matches.size >= 2) return true;
  const written = new Set(
    words(
      JSON.stringify(
        payload.transcripcionEstudiante.map((step) => [
          step.ejercicio,
          step.latex,
        ]),
      ),
    ),
  );
  return [...matches].some((word) => word.length >= 4 && written.has(word));
}

export function assertTrialReading(
  completePages: boolean,
  transcription: readonly { corregido?: boolean }[],
) {
  if (!completePages || !transcription.length) throw Error('incomplete');
  if (transcription.some((step) => step.corregido)) throw Error('edited');
}

export function trialDigest(
  requests: readonly unknown[],
  rules: string,
  repetitions: number,
) {
  return digest({
    requests,
    rules,
    repetitions,
    source: 'yaml-original-v1',
    order: 'alternating-passes-v1',
  });
}

// Optional standard text rates in one currency per million tokens. This is
// a comparison estimate, not an invoice or a model-specific pricing table.
export function ratesForTrial(
  env: Readonly<Record<string, string | undefined>>,
) {
  const values = ['INPUT', 'CACHED_INPUT', 'OUTPUT'].map((name) =>
    env['HARNESS_' + name + '_PER_MILLION']?.trim(),
  );
  if (values.every((value) => !value)) return null;
  if (
    !values.every(
      (value) =>
        value && /^\d+(\.\d+)?$/.test(value) && Number.isFinite(Number(value)),
    )
  )
    throw Error('rates');
  const [input, cached, output] = values.map(Number);
  if (input <= 0 || output <= 0 || cached > input) throw Error('rates');
  return { input, cached, output };
}

interface Usage {
  total_input_tokens?: number;
  total_output_tokens?: number;
  total_thought_tokens?: number;
  total_cached_tokens?: number;
  total_tokens?: number;
  total_tool_use_tokens?: number;
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function estimateCost(
  usage: Usage | undefined,
  rates: ReturnType<typeof ratesForTrial>,
) {
  if (!usage || !rates) return null;
  const {
    total_input_tokens: input,
    total_cached_tokens: cached,
    total_output_tokens: output,
    total_thought_tokens: thought,
    total_tokens: total,
    total_tool_use_tokens: tools,
  } = usage;
  if (
    !isCount(input) ||
    !isCount(output) ||
    !isCount(total) ||
    tools ||
    total < input + output
  )
    return null;
  // Some counters include reasoning in output. Reconcile against total first.
  const generated = total - input;
  if (
    generated !== output &&
    !(isCount(thought) && generated === output + thought)
  )
    return null;
  const base = (input * rates.input + generated * rates.output) / 1e6;
  const savings =
    isCount(cached) && cached <= input
      ? (cached * (rates.input - rates.cached)) / 1e6
      : null;
  return {
    sinCache: base,
    ahorroLectura: savings,
    conCache: savings === null ? null : base - savings,
  };
}

type EstimatedCost = NonNullable<ReturnType<typeof estimateCost>>;
export interface TrialRow {
  index: number;
  cachedTokens: number | null;
  cost: EstimatedCost | null;
  items: readonly {
    ejercicioId: string;
    estado: string;
    puntos: number | null;
  }[];
}

export function summarizeTrial(rows: readonly TrialRow[]) {
  const states = new Map<string, Set<string>>();
  for (const { items, index } of rows) {
    for (const item of items) {
      const key = JSON.stringify([index, item.ejercicioId]);
      const values = states.get(key) ?? new Set<string>();
      values.add(JSON.stringify([item.estado, item.puntos]));
      states.set(key, values);
    }
  }
  const withCacheCost = rows.filter(
    ({ cost }) =>
      Number.isFinite(cost?.conCache) && Number.isFinite(cost?.ahorroLectura),
  );
  const average = (key: keyof EstimatedCost, sample = rows) => {
    let sum = 0;
    for (const { cost } of sample) {
      const value = cost?.[key];
      if (typeof value !== 'number' || !Number.isFinite(value)) return null;
      sum += value;
    }
    return sample.length > 0 ? sum / sample.length : null;
  };
  return {
    interacciones: rows.length,
    ejercicios: states.size,
    ejerciciosVariables: [...states.values()].filter((set) => set.size > 1)
      .length,
    costoMedioSinCache: average('sinCache'),
    ahorroMedioLectura: average('ahorroLectura'),
    costoMedioConCache: average('conCache'),
    // Partial estimates are descriptive only. Never impute a missing cache count.
    cacheObservada: {
      interaccionesConDato: rows.filter((row) => isCount(row.cachedTokens))
        .length,
      interaccionesConCosto: withCacheCost.length,
      ahorroMedioLectura: average('ahorroLectura', withCacheCost),
      costoMedioConCache: average('conCache', withCacheCost),
    },
  };
}
