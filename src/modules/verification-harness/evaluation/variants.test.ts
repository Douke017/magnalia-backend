import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { relative, resolve, dirname, sep } from 'node:path';
import {
  assertTrialReading,
  argumentsForTrial,
  estimateCost,
  hasSensitiveText,
  ratesForTrial,
  schedule,
  summarizeTrial,
  trialDigest,
} from './protocol.js';
import { loadInstruction } from '../infrastructure/load-instruction.js';
import { GeminiBookletEvaluatorAdapter } from '../infrastructure/gemini-booklet-evaluator.adapter.js';
import { STEP_READINGS } from '../../../common/constants/app.constants.js';
import {
  CONTINUITY_REVIEW,
  STEP_CLOSING_MARKS,
} from '../domain/booklet-evaluation.types.js';
import { rules, variant } from './variants.js';

const artifact = new URL(
  '../../../../dist/modules/verification-harness/',
  import.meta.url,
);

await test('ships only the two approved instructions, without the local trial', async () => {
  const entries = await readdir(artifact, { recursive: true });
  assert.deepEqual(entries.filter((name) => name.endsWith('.md')).sort(), [
    'context/comparacion.md',
    'context/transcripcion.md',
  ]);
  assert.ok(!entries.includes('evaluation') && !entries.includes('skills'));
  // Reviewed baselines for the region-aware reader and the evidence-first comparator. Update after deliberate review.
  for (const [role, expected] of Object.entries({
    comparacion:
      '1fce6d7ffa21508b36186bc88c3fe7326ac87449581e95a18396dee9d1bee1ff',
    transcripcion:
      'f832b459dfe223ed098b0cea51ec58db3df45409bf88466891f6d18a5b7f0f62',
  })) {
    assert.ok(role === 'comparacion' || role === 'transcripcion');
    const file = 'context/' + role + '.md';
    assert.equal(
      await readFile(new URL(file, artifact), 'utf8'),
      await readFile(new URL('../' + file, import.meta.url), 'utf8'),
    );
    assert.equal(
      createHash('sha256').update(loadInstruction(role)).digest('hex'),
      expected,
    );
  }
});

await test('B adds only the three ordered reviews to the real comparison request', () => {
  const request = GeminiBookletEvaluatorAdapter.requestFor(
    {
      completePages: true,
      referenceEntries: [
        {
          ejercicioId: 'item-1',
          ejercicio: '1',
          claveEjercicio: '1',
          clavePadre: null,
          pasos: [],
          criterioResultado: null,
        },
      ],
      rubric: [{ nombre: 'Método', descripcion: 'Mostrar el procedimiento.' }],
      transcription: [
        { ejercicio: '1', pagina: 1, paso: 1, lectura: 'LEGIBLE', latex: 'x' },
      ],
    },
    'offline',
  );
  assert.ok(request);
  const text = request.input[0].text;
  assert.deepEqual(
    Object.keys(JSON.parse(text.slice(text.indexOf('\n') + 1))),
    ['rubrica', 'referencia', 'hojasCompletas', 'transcripcionEstudiante'],
  );
  const original = structuredClone(request);
  assert.equal(original.system_instruction, loadInstruction('comparacion'));
  assert.deepEqual(variant(request, 'A'), original);
  assert.deepEqual(variant(request, 'B'), {
    ...original,
    system_instruction: original.system_instruction + '\n\n' + rules,
  });
  assert.deepEqual(request, original);
  assert.throws(() => variant(request, 'C'));
  assert.deepEqual(rules.match(/^## .+$/gm), [
    '## 1. Continuidad entre hojas',
    '## 2. Fidelidad de la lectura',
    '## 3. Retroalimentación',
  ]);
  const schema = request.response_format.schema.properties;
  const allowed: string[] = [
    ...schema.veredictos.items.properties.estado.enum,
    ...schema.observaciones.items.properties.categoria.enum,
    ...STEP_READINGS,
    ...STEP_CLOSING_MARKS,
    CONTINUITY_REVIEW,
  ];
  for (const token of rules.match(/\b[A-Z_]{4,}\b/g) ?? []) {
    if (token !== 'JSON') assert.ok(allowed.includes(token), token);
  }
});

const guide = 'verification-harness-guide';

async function checkLinks(file: string, local = false) {
  const text = await readFile(file, 'utf8');
  assert.doesNotMatch(
    text,
    /experiments\/harness|src\/modules\/verification\//,
  );
  for (const [, link] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (/^(?:https?:|mailto:|#)/.test(link)) continue;
    const path = resolve(dirname(file), decodeURIComponent(link.split('#')[0]));
    const name = relative(process.cwd(), path).split(sep).join('/');
    assert.ok(!name.startsWith('..'), file + ' → ' + link);
    if (!local)
      assert.ok(
        name !== guide && !name.startsWith(guide + '/'),
        file + ' → ' + link,
      );
    const entry = await stat(path);
    assert.ok(entry.isFile() || entry.isDirectory(), file + ' → ' + link);
  }
}

await test('module links resolve independently of the private guide', async () => {
  await checkLinks('src/modules/verification-harness/README.md');
});

await test(
  'the optional local guide has a working entry point and links',
  {
    skip: !existsSync(guide),
  },
  async () => {
    const files = await readdir(guide, { recursive: true });
    assert.ok(files.includes('README.md'));
    for (const name of files) {
      if (name.endsWith('.md')) await checkLinks(guide + '/' + name, true);
    }
  },
);

await test('binds repetitions to the approved trial and pairs every case once per arm and round', () => {
  const id = '00000000-0000-4000-8000-000000000001';
  assert.equal(argumentsForTrial(['preparar', id]).repetitions, 1);
  assert.equal(
    argumentsForTrial(['revisar', id, '--repeticiones=3']).repetitions,
    3,
  );
  assert.throws(() => argumentsForTrial(['ejecutar', id]));
  assert.throws(() => argumentsForTrial(['ejecutar', id, id, 'a'.repeat(64)]));
  assert.throws(() => argumentsForTrial(['preparar', id, '--repeticiones=0']));
  assert.notEqual(trialDigest([], rules, 1), trialDigest([], rules, 3));
  assert.notEqual(trialDigest([], rules, 3), trialDigest([], rules + 'x', 3));
  const jobs = [...schedule(3, 4)];
  assert.equal(jobs.length, 24);
  for (const i of [0, 1, 2]) {
    assert.equal(
      jobs
        .filter((job) => job.index === i)
        .map((job) => job.name)
        .join(''),
      'ABBAABBA',
    );
  }
});

await test('checks contact data and labels without confusing mathematical vocabulary in the rubric', () => {
  const blocked = (latex: string, rule = 'Máximo real') =>
    hasSensitiveText(
      'input\n' +
        JSON.stringify({
          rubrica: [{ descripcion: rule }],
          transcripcionEstudiante: [{ ejercicio: '2', latex }],
        }),
      'Máximo García',
    );
  assert.equal(blocked('x=1'), false);
  assert.equal(blocked('García'), true);
  assert.equal(blocked('Nombre: alguien'), true);
  assert.equal(blocked('CI: 1234567'), true);
  assert.equal(blocked('x=1', 'Matrícula 123456'), true);
  assert.equal(blocked('x=1', 'a@b.invalid'), true);
});

await test('separates savings and reasoning without counting the same output twice', () => {
  const rates = ratesForTrial({
    HARNESS_INPUT_PER_MILLION: '2',
    HARNESS_CACHED_INPUT_PER_MILLION: '1',
    HARNESS_OUTPUT_PER_MILLION: '4',
  });
  const usage = {
    total_input_tokens: 1000,
    total_cached_tokens: 500,
    total_output_tokens: 150,
    total_thought_tokens: 50,
    total_tokens: 1200,
  };
  const estimate = estimateCost(usage, rates);
  assert.ok(estimate);
  assert.equal(estimate.sinCache, 0.0028);
  assert.equal(estimate.ahorroLectura, 0.0005);
  assert.equal(estimate.conCache, 0.0023);
  assert.deepEqual(
    estimateCost({ ...usage, total_output_tokens: 200 }, rates),
    estimate,
  );
  assert.equal(estimateCost({ ...usage, total_tokens: 1300 }, rates), null);
  assert.equal(
    estimateCost({ ...usage, total_cached_tokens: undefined }, rates)?.conCache,
    null,
  );
  assert.equal(estimateCost(usage, ratesForTrial({})), null);
  assert.throws(() => ratesForTrial({ HARNESS_INPUT_PER_MILLION: '1' }));
  const row = (index: number, puntos: number) => ({
    index,
    cachedTokens: 500,
    cost: estimate,
    items: [{ ejercicioId: '1', estado: 'CORRECTO', puntos }],
  });
  const summary = summarizeTrial([row(0, 2), row(1, 2), row(0, 1), row(1, 2)]);
  assert.equal(summary.ejercicios, 2);
  assert.equal(summary.ejerciciosVariables, 1);
});

await test('excludes edited and incomplete transcripts before the trial', () => {
  assert.doesNotThrow(() =>
    assertTrialReading(true, [{}, { corregido: false }]),
  );
  assert.throws(
    () => assertTrialReading(true, [{}, { corregido: true }]),
    /edited/,
  );
  assert.throws(() => assertTrialReading(false, [{}]), /incomplete/);
  assert.throws(() => assertTrialReading(true, []), /incomplete/);
});

await test('distinguishes missing cache counters, observed zeros and partial costs', () => {
  const rates = { input: 2, cached: 1, output: 4 };
  const row = (cachedTokens: number | null) => ({
    index: 0,
    items: [],
    cachedTokens,
    cost: estimateCost(
      {
        total_input_tokens: 1000,
        total_output_tokens: 200,
        total_tokens: 1200,
        total_cached_tokens: cachedTokens ?? undefined,
      },
      rates,
    ),
  });
  const partial = summarizeTrial([row(null), row(500)]);
  assert.equal(partial.interacciones, 2);
  assert.equal(partial.costoMedioSinCache, 0.0028);
  assert.equal(partial.ahorroMedioLectura, null);
  assert.equal(partial.costoMedioConCache, null);
  assert.deepEqual(partial.cacheObservada, {
    interaccionesConDato: 1,
    interaccionesConCosto: 1,
    ahorroMedioLectura: 0.0005,
    costoMedioConCache: 0.0023,
  });
  const full = summarizeTrial([row(0), row(500)]);
  assert.equal(full.ahorroMedioLectura, 0.00025);
  assert.equal(full.cacheObservada.interaccionesConDato, 2);
  assert.equal(full.costoMedioConCache, full.cacheObservada.costoMedioConCache);
  const noRates = summarizeTrial([{ ...row(0), cost: null }]);
  assert.deepEqual(noRates.cacheObservada, {
    interaccionesConDato: 1,
    interaccionesConCosto: 0,
    ahorroMedioLectura: null,
    costoMedioConCache: null,
  });
  assert.equal(summarizeTrial([]).costoMedioSinCache, null);
});
