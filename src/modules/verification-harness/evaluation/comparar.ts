// Opt-in, read-only comparison. No image access, queue operations or database writes.
import {
  type TrialJob,
  type TrialRow,
  type Arm,
  assertTrialReading,
  argumentsForTrial,
  digest,
  estimateCost,
  hasSensitiveText,
  ratesForTrial,
  schedule,
  summarizeTrial,
  trialDigest,
} from './protocol.js';
import { rules, variant } from './variants.js';
import { GoogleGenAI } from '@google/genai';
import { type AppConfig, validateAppEnv } from '../../../config/app.config.js';
import { DatabaseService } from '../../../database/database.service.js';
import { ArtifactCache } from '../../../storage/artifact-cache.js';
import { S3ObjectStorageAdapter } from '../../../storage/s3-object-storage.adapter.js';
import { loadOriginalBookletTranscription } from '../../booklets/infrastructure/booklet-records.helpers.js';
import { BookletPipelinePostgresRepository } from '../../booklets/infrastructure/booklet-pipeline.postgres.repository.js';
import { GeminiBookletEvaluatorAdapter as Evaluator } from '../infrastructure/gemini-booklet-evaluator.adapter.js';
import { prepareComparisonSteps } from '../domain/harness-step-ordering.js';
import { compareBookletResults } from '../application/compare-booklet-results.js';
import { GEMINI_REQUEST_TIMEOUT_MS } from '../../../common/async/provider-deadline.js';

let options: ReturnType<typeof argumentsForTrial>;
try {
  options = argumentsForTrial(process.argv.slice(2));
} catch {
  console.error(
    'Uso: preparar|revisar|ejecutar UUID... [--repeticiones=N] [huella para ejecutar]',
  );
  process.exit(2);
}
const { mode, ids, repetitions, approved } = options;

async function prepare(config: AppConfig) {
  const dbUrl = new URL(config.databaseUrl);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(dbUrl.hostname))
    throw Error('local');
  dbUrl.searchParams.set('options', '-c default_transaction_read_only=on');
  const db = new DatabaseService({ ...config, databaseUrl: dbUrl.href });
  const storage = new S3ObjectStorageAdapter({
    endpoint: config.s3Endpoint,
    bucket: config.s3Bucket,
    region: config.s3Region,
    accessKeyId: config.s3AccessKeyId,
    secretAccessKey: config.s3SecretAccessKey,
    forcePathStyle: config.s3ForcePathStyle,
  });
  try {
    const state = await db.sql
      .prepare<[], { transaction_read_only: string }>(
        'SHOW transaction_read_only',
      )
      .get();
    if (state?.transaction_read_only !== 'on') throw Error('readonly');
    const cache = new ArtifactCache(storage);
    const repo = new BookletPipelinePostgresRepository(db, cache, null);
    const cases = [];
    for (const id of ids) {
      const { referenceEntries, report, rubric, completePages, referenceId } =
        await repo.getInput(id);
      if (!rubric?.length) throw Error('incomplete');
      assertTrialReading(completePages, report.transcription);
      const original = await loadOriginalBookletTranscription(
        db.sql,
        cache,
        id,
        'complete',
      );
      const reference = referenceEntries.map((entry, i) => ({
        ...entry,
        ejercicioId: 'item-' + (i + 1),
      }));
      const transcription = prepareComparisonSteps(original, reference);
      const input = {
        referenceEntries: reference,
        transcription,
        rubric,
        completePages,
        referenceId,
        version: report.version,
        maximumScore: report.exam.maximumScore,
      };
      if (!transcription.some((step) => step.lectura === 'LEGIBLE'))
        throw Error('incomplete');
      const request = Evaluator.requestFor(
        input,
        config.geminiComparatorModel,
        config.geminiComparatorThinkingLevel,
      );
      if (
        !request ||
        request.store !== false ||
        request.input.length !== 1 ||
        request.input[0].type !== 'text'
      )
        throw Error('input');
      if (hasSensitiveText(request.input[0].text, report.student.name))
        throw Error('sensitive');
      cases.push({ request, input });
    }
    const base = cases[0].input;
    if (
      cases.some(
        ({ input }) =>
          input.referenceId !== base.referenceId ||
          input.maximumScore !== base.maximumScore ||
          digest(input.rubric) !== digest(base.rubric) ||
          digest(input.referenceEntries) !== digest(base.referenceEntries),
      )
    )
      throw Error('different context');
    return cases;
  } finally {
    storage.onApplicationShutdown();
    await db.onApplicationShutdown();
  }
}

async function run(
  client: GoogleGenAI,
  sample: Awaited<ReturnType<typeof prepare>>[number],
  { name, index, round }: TrialJob,
  rates: ReturnType<typeof ratesForTrial>,
): Promise<TrialRow> {
  const request = variant(sample.request, name);
  const response = await client.interactions.create(request, {
    maxRetries: 0,
    timeout_ms: GEMINI_REQUEST_TIMEOUT_MS,
  });
  const usage = response.usage;
  const cost = estimateCost(usage, rates);
  const cachedTokens = usage?.total_cached_tokens ?? null;
  console.log(
    JSON.stringify({
      caso: index + 1,
      variante: name,
      repeticion: round,
      modelo: response.model,
      entrada: usage?.total_input_tokens,
      salida: usage?.total_output_tokens,
      razonamiento: usage?.total_thought_tokens,
      cache: cachedTokens,
      total: usage?.total_tokens,
      costoEstimado: cost,
    }),
  );
  if (response.status !== 'completed') throw Error('incomplete');
  const parsed = Evaluator.parse(
    response.output_text,
    response.model || request.model,
  );
  const result = await compareBookletResults(
    { compare: async () => parsed },
    sample.input,
  );
  // Output for local human review only. No writes back to the application.
  console.log(
    JSON.stringify({
      caso: index + 1,
      variante: name,
      repeticion: round,
      propuesta: result.estimatedScore,
      veredictos: parsed.verdicts,
      ejercicios: result.assessment.items,
      observaciones: result.observations,
    }),
  );
  return {
    index,
    cachedTokens,
    cost,
    items: result.assessment.items.map(({ ejercicioId, estado, puntos }) => ({
      ejercicioId,
      estado,
      puntos,
    })),
  };
}

async function main() {
  const rates = ratesForTrial(process.env);
  const config = validateAppEnv(process.env);
  const cases = await prepare(config);
  const requests = cases.map((s) => s.request);
  const hash = trialDigest(requests, rules, repetitions);
  console.log(
    JSON.stringify({
      modo: mode,
      fuenteLectura: 'yaml_original',
      tarifasPorMillon: rates,
      modelo: config.geminiComparatorModel,
      razonamiento: config.geminiComparatorThinkingLevel ?? 'proveedor',
      repeticiones: repetitions,
      solicitudesMaximas: cases.length * repetitions * 2,
      huella: hash,
      casos: cases.map(({ input }) => ({
        pasos: input.transcription.length,
        sinVinculoPorContinuidad: input.transcription.filter(
          (step) => step.continuityReviewFor,
        ).length,
        criterios: input.rubric.length,
        escala: input.maximumScore,
      })),
    }),
  );
  if (mode === 'preparar') return;
  if (mode === 'revisar') {
    console.log('A\n' + requests[0].system_instruction);
    console.log('\nB · añadido al mismo mensaje\n' + rules);
    for (const request of requests) console.log(request.input[0].text);
    return;
  }
  if (hash !== approved || !config.geminiApiKey) throw Error('approval');
  const client = new GoogleGenAI({
    apiKey: config.geminiApiKey,
    ...(config.geminiComparatorModel === 'gemini-3-flash-preview'
      ? { apiVersion: 'v1beta' }
      : {}),
  });
  const results: Record<Arm, TrialRow[]> = { A: [], B: [] };
  for (const job of schedule(cases.length, repetitions)) {
    results[job.name].push(await run(client, cases[job.index], job, rates));
  }
  console.log(
    JSON.stringify({
      resumen: {
        A: summarizeTrial(results.A),
        B: summarizeTrial(results.B),
        estabilidadMedible: repetitions > 1,
      },
    }),
  );
}
main().catch((cause: unknown) => {
  const error = cause instanceof Error ? cause : new Error();
  const allowed = [
    'local',
    'readonly',
    'incomplete',
    'edited',
    'input',
    'sensitive',
    'different context',
    'approval',
    'rates',
  ];
  console.error(
    'Prueba interrumpida',
    allowed.includes(error.message) ? error.message : error.name,
  );
  process.exitCode = 1;
});
