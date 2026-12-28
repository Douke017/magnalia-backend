import {
  DEFAULT_CONFIG_VALUES,
  GOOGLE_OAUTH_CALLBACK_PATH,
} from '../common/constants/app.constants.js';

export const APP_CONFIG_KEY = 'appConfig';

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  databaseUrl: string;
  pgSslMode?: string;
  pgPoolMax: number;
  trustProxy: boolean | number;
  allowedEmailDomain: string;
  googleClientId: string;
  googleClientSecret: string;
  googleRedirectUri: string;
  sessionSecret: string;
  sessionCookieSecure: boolean;
  sessionCookieSameSite: 'lax' | 'none';
  sessionTtlHours: number;
  oauthStateTtlSeconds: number;
  swaggerEnabled: boolean;
  corsOrigin?: string;
  frontendDistPath?: string;
  s3Endpoint: string;
  s3Bucket: string;
  s3Region: string;
  s3AccessKeyId: string;
  s3SecretAccessKey: string;
  s3ForcePathStyle: boolean;
  s3PutTimeoutMs: number;
  geminiApiKey?: string;
  referenceSolverModel: string;
  geminiComparatorModel: string;
  geminiComparatorThinkingLevel?: 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';
  geminiTranscriptionModel: string;
  geminiTranscriptionThinkingLevel?: 'minimal' | 'low' | 'medium' | 'high';
  typstBin: string;
  referenceMaxAttempts: number;
  transcriptionConcurrency: number;
  workerLeaseSeconds: number;
  workerPollIntervalMs: number;
  pendingObjectReconcileAgeSeconds: number;
}

const VALID_NODE_ENVS = new Set(['development', 'test', 'production']);
const VALID_PG_SSL_MODES = new Set([
  'disable',
  'allow',
  'prefer',
  'require',
  'verify-ca',
  'verify-full',
  'no-verify',
]);

function readTrimmedString(
  env: Record<string, unknown>,
  key: string,
): string | undefined {
  const raw = env[key];
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function parsePositiveInteger(
  raw: string | undefined,
  key: string,
  fallback: number,
  max?: number,
): number {
  if (raw === undefined) {
    return fallback;
  }
  if (!/^\d+$/.test(raw)) {
    throw new Error(
      `Configuracion invalida: ${key} debe ser un entero positivo.`,
    );
  }
  const parsed = Number.parseInt(raw, 10);
  if (parsed <= 0 || (max !== undefined && parsed > max)) {
    throw new Error(
      `Configuracion invalida: ${key} esta fuera del rango permitido.`,
    );
  }
  return parsed;
}

function parseBoolean(
  raw: string | undefined,
  key: string,
  fallback: boolean,
): boolean {
  if (raw === undefined) {
    return fallback;
  }
  const normalized = raw.toLowerCase();
  if (normalized === 'true') {
    return true;
  }
  if (normalized === 'false') {
    return false;
  }
  throw new Error(
    `Configuracion invalida: ${key} debe ser "true" o "false".`,
  );
}

export function validateAppEnv(env: Record<string, unknown>): AppConfig {
  const nodeEnvRaw =
    readTrimmedString(env, 'NODE_ENV') ?? DEFAULT_CONFIG_VALUES.NODE_ENV;
  if (!VALID_NODE_ENVS.has(nodeEnvRaw)) {
    throw new Error(
      'Configuracion invalida: NODE_ENV debe ser development, test o production.',
    );
  }
  const nodeEnv = nodeEnvRaw as AppConfig['nodeEnv'];

  const port = parsePositiveInteger(
    readTrimmedString(env, 'PORT'),
    'PORT',
    DEFAULT_CONFIG_VALUES.PORT,
    65535,
  );

  const databaseUrl = readTrimmedString(env, 'DATABASE_URL');
  if (!databaseUrl) {
    throw new Error('Configuracion invalida: DATABASE_URL es obligatoria.');
  }
  try {
    const protocol = new URL(databaseUrl).protocol;
    if (protocol !== 'postgres:' && protocol !== 'postgresql:') throw new Error();
  } catch {
    throw new Error('Configuracion invalida: DATABASE_URL debe ser una URL PostgreSQL.');
  }

  const allowedEmailDomain = readTrimmedString(env, 'ALLOWED_EMAIL_DOMAIN');
  const sessionSecret = readTrimmedString(env, 'SESSION_SECRET');
  const googleClientId = readTrimmedString(env, 'GOOGLE_CLIENT_ID');
  const googleClientSecret = readTrimmedString(env, 'GOOGLE_CLIENT_SECRET');
  const googleRedirectUri = readTrimmedString(env, 'GOOGLE_REDIRECT_URI');

  const missingVars: string[] = [];

  if (!allowedEmailDomain) {
    missingVars.push('ALLOWED_EMAIL_DOMAIN');
  }
  if (!sessionSecret) {
    missingVars.push('SESSION_SECRET');
  }
  if (!googleClientId) {
    missingVars.push('GOOGLE_CLIENT_ID');
  }
  if (!googleClientSecret) {
    missingVars.push('GOOGLE_CLIENT_SECRET');
  }
  if (!googleRedirectUri) {
    missingVars.push('GOOGLE_REDIRECT_URI');
  }

  if (missingVars.length > 0) {
    throw new Error(
      `Configuracion invalida: faltan variables obligatorias para Google OpenID Connect: ${missingVars.join(', ')}.`,
    );
  }

  if (nodeEnv === 'production' && sessionSecret!.length < 32) {
    throw new Error(
      'Configuracion invalida: SESSION_SECRET debe tener al menos 32 caracteres cuando NODE_ENV=production.',
    );
  }

  const pgSslModeRaw = readTrimmedString(env, 'PGSSLMODE')?.toLowerCase();
  if (pgSslModeRaw !== undefined && !VALID_PG_SSL_MODES.has(pgSslModeRaw)) {
    throw new Error(
      'Configuracion invalida: PGSSLMODE tiene un modo TLS no reconocido.',
    );
  }
  if (nodeEnv === 'production' && pgSslModeRaw === 'no-verify') {
    throw new Error(
      'Configuracion invalida: PGSSLMODE=no-verify no esta permitido cuando NODE_ENV=production.',
    );
  }

  const pgPoolMax = parsePositiveInteger(
    readTrimmedString(env, 'PG_POOL_MAX'),
    'PG_POOL_MAX',
    DEFAULT_CONFIG_VALUES.PG_POOL_MAX,
    50,
  );

  const rawTrustProxy = readTrimmedString(env, 'TRUST_PROXY');
  let trustProxy: boolean | number = DEFAULT_CONFIG_VALUES.TRUST_PROXY;
  if (rawTrustProxy !== undefined) {
    const normalizedTrust = rawTrustProxy.toLowerCase();
    if (normalizedTrust === 'true') {
      trustProxy = true;
    } else if (normalizedTrust === 'false') {
      trustProxy = false;
    } else if (/^\d+$/.test(rawTrustProxy)) {
      const hops = Number.parseInt(rawTrustProxy, 10);
      trustProxy = hops === 0 ? false : hops;
    } else {
      throw new Error(
        'Configuracion invalida: TRUST_PROXY debe ser "true", "false" o un entero no negativo.',
      );
    }
  }

  let parsedRedirectUri: URL;
  try {
    parsedRedirectUri = new URL(googleRedirectUri!);
  } catch {
    throw new Error(
      'Configuracion invalida: GOOGLE_REDIRECT_URI debe ser una URL absoluta valida.',
    );
  }

  const isHttpsCallback = parsedRedirectUri.protocol === 'https:';
  const isLoopbackHttp =
    parsedRedirectUri.protocol === 'http:' &&
    (parsedRedirectUri.hostname === 'localhost' ||
      parsedRedirectUri.hostname === '127.0.0.1' ||
      parsedRedirectUri.hostname === '[::1]');

  if (nodeEnv === 'production' && !isHttpsCallback) {
    throw new Error(
      'Configuracion invalida: GOOGLE_REDIRECT_URI debe usar HTTPS cuando NODE_ENV=production.',
    );
  }

  if (!isHttpsCallback && !isLoopbackHttp) {
    throw new Error(
      'Configuracion invalida: GOOGLE_REDIRECT_URI solo admite HTTPS o HTTP en loopback local.',
    );
  }

  if (parsedRedirectUri.pathname !== GOOGLE_OAUTH_CALLBACK_PATH) {
    throw new Error(
      `Configuracion invalida: GOOGLE_REDIRECT_URI debe apuntar a la ruta publica ${GOOGLE_OAUTH_CALLBACK_PATH}.`,
    );
  }

  const requiresSecureCookies = nodeEnv === 'production' || isHttpsCallback;

  const sessionCookieSecure = parseBoolean(
    readTrimmedString(env, 'SESSION_COOKIE_SECURE'),
    'SESSION_COOKIE_SECURE',
    requiresSecureCookies,
  );

  if (requiresSecureCookies && !sessionCookieSecure) {
    throw new Error(
      'Configuracion invalida: SESSION_COOKIE_SECURE no puede ser "false" cuando NODE_ENV=production o GOOGLE_REDIRECT_URI usa HTTPS.',
    );
  }

  const sessionTtlHours = parsePositiveInteger(
    readTrimmedString(env, 'SESSION_TTL_HOURS'),
    'SESSION_TTL_HOURS',
    DEFAULT_CONFIG_VALUES.SESSION_TTL_HOURS,
    720,
  );

  const oauthStateTtlSeconds = parsePositiveInteger(
    readTrimmedString(env, 'OAUTH_STATE_TTL_SECONDS'),
    'OAUTH_STATE_TTL_SECONDS',
    DEFAULT_CONFIG_VALUES.OAUTH_STATE_TTL_SECONDS,
    3600,
  );

  const swaggerEnabled = parseBoolean(
    readTrimmedString(env, 'SWAGGER_ENABLED'),
    'SWAGGER_ENABLED',
    nodeEnv !== 'production',
  );

  const frontendDistPath = readTrimmedString(env, 'FRONTEND_DIST_PATH');

  const rawCorsOrigin = readTrimmedString(env, 'CORS_ORIGIN');
  let corsOrigin: string | undefined;
  if (rawCorsOrigin) {
    let parsedOrigin: URL;
    try {
      parsedOrigin = new URL(rawCorsOrigin);
    } catch {
      throw new Error(
        'Configuracion invalida: CORS_ORIGIN debe ser un origen HTTP/HTTPS valido.',
      );
    }
    if (
      (parsedOrigin.protocol !== 'http:' &&
        parsedOrigin.protocol !== 'https:') ||
      parsedOrigin.pathname !== '/' ||
      parsedOrigin.search.length > 0 ||
      parsedOrigin.hash.length > 0
    ) {
      throw new Error(
        'Configuracion invalida: CORS_ORIGIN debe especificar solo esquema, host y puerto opcional.',
      );
    }
    corsOrigin = parsedOrigin.origin;
  }

  const rawSameSite = (
    readTrimmedString(env, 'SESSION_COOKIE_SAME_SITE') ?? 'lax'
  ).toLowerCase();
  if (rawSameSite !== 'lax' && rawSameSite !== 'none') {
    throw new Error(
      'Configuracion invalida: SESSION_COOKIE_SAME_SITE debe ser lax o none.',
    );
  }
  const sessionCookieSameSite = rawSameSite;
  if (sessionCookieSameSite === 'none' && !sessionCookieSecure) {
    throw new Error(
      'Configuracion invalida: SESSION_COOKIE_SAME_SITE=none requiere SESSION_COOKIE_SECURE=true.',
    );
  }

  const s3Endpoint = readTrimmedString(env, 'S3_ENDPOINT');
  const s3Bucket = readTrimmedString(env, 'S3_BUCKET');
  const s3Region =
    readTrimmedString(env, 'S3_REGION') ?? DEFAULT_CONFIG_VALUES.S3_REGION;
  const s3AccessKeyId = readTrimmedString(env, 'S3_ACCESS_KEY_ID');
  const s3SecretAccessKey = readTrimmedString(env, 'S3_SECRET_ACCESS_KEY');
  const s3ForcePathStyle = parseBoolean(
    readTrimmedString(env, 'S3_FORCE_PATH_STYLE'),
    'S3_FORCE_PATH_STYLE',
    DEFAULT_CONFIG_VALUES.S3_FORCE_PATH_STYLE,
  );
  const s3PutTimeoutMs = parsePositiveInteger(
    readTrimmedString(env, 'S3_PUT_TIMEOUT_MS'),
    'S3_PUT_TIMEOUT_MS',
    DEFAULT_CONFIG_VALUES.S3_PUT_TIMEOUT_MS,
    300_000,
  );

  const missingS3Vars: string[] = [];
  if (!s3Endpoint) {
    missingS3Vars.push('S3_ENDPOINT');
  }
  if (!s3Bucket) {
    missingS3Vars.push('S3_BUCKET');
  }
  if (!s3AccessKeyId) {
    missingS3Vars.push('S3_ACCESS_KEY_ID');
  }
  if (!s3SecretAccessKey) {
    missingS3Vars.push('S3_SECRET_ACCESS_KEY');
  }
  if (missingS3Vars.length > 0) {
    throw new Error(
      `Configuracion invalida: faltan variables obligatorias de almacenamiento S3/MinIO: ${missingS3Vars.join(', ')}.`,
    );
  }

  let parsedEndpoint: URL;
  try {
    parsedEndpoint = new URL(s3Endpoint!);
  } catch {
    throw new Error(
      'Configuracion invalida: S3_ENDPOINT debe ser una URL absoluta valida.',
    );
  }
  if (
    parsedEndpoint.protocol !== 'http:' &&
    parsedEndpoint.protocol !== 'https:'
  ) {
    throw new Error(
      'Configuracion invalida: S3_ENDPOINT solo admite HTTP o HTTPS.',
    );
  }

  const geminiApiKey = readTrimmedString(env, 'GEMINI_API_KEY');
  const referenceSolverModel =
    readTrimmedString(env, 'REFERENCE_SOLVER_MODEL') ??
    DEFAULT_CONFIG_VALUES.REFERENCE_SOLVER_MODEL;
  const geminiComparatorModel =
    readTrimmedString(env, 'GEMINI_COMPARATOR_MODEL') ?? referenceSolverModel;
  const geminiComparatorThinkingLevel =
    readTrimmedString(env, 'GEMINI_COMPARATOR_THINKING_LEVEL')?.toLowerCase() ??
    (geminiComparatorModel === 'gemini-helium' ? 'high' : undefined);
  if (geminiComparatorThinkingLevel !== undefined &&
      geminiComparatorThinkingLevel !== 'minimal' && geminiComparatorThinkingLevel !== 'low' &&
      geminiComparatorThinkingLevel !== 'medium' && geminiComparatorThinkingLevel !== 'high' &&
      geminiComparatorThinkingLevel !== 'xhigh') {
    throw new Error('GEMINI_COMPARATOR_THINKING_LEVEL debe ser minimal, low, medium, high o xhigh.');
  }
  const geminiTranscriptionModel =
    readTrimmedString(env, 'GEMINI_TRANSCRIPTION_MODEL') ??
    referenceSolverModel;
  const geminiTranscriptionThinkingLevel = readTrimmedString(
    env,
    'GEMINI_TRANSCRIPTION_THINKING_LEVEL',
  )?.toLowerCase();
  if (
    geminiTranscriptionThinkingLevel !== undefined &&
    geminiTranscriptionThinkingLevel !== 'minimal' &&
    geminiTranscriptionThinkingLevel !== 'low' &&
    geminiTranscriptionThinkingLevel !== 'medium' &&
    geminiTranscriptionThinkingLevel !== 'high'
  ) {
    throw new Error(
      'GEMINI_TRANSCRIPTION_THINKING_LEVEL debe ser minimal, low, medium o high.',
    );
  }
  const typstBin =
    readTrimmedString(env, 'TYPST_BIN') ?? DEFAULT_CONFIG_VALUES.TYPST_BIN;

  const referenceMaxAttempts = parsePositiveInteger(
    readTrimmedString(env, 'REFERENCE_MAX_ATTEMPTS'),
    'REFERENCE_MAX_ATTEMPTS',
    DEFAULT_CONFIG_VALUES.REFERENCE_MAX_ATTEMPTS,
    10,
  );

  const transcriptionConcurrency = parsePositiveInteger(
    readTrimmedString(env, 'TRANSCRIPTION_CONCURRENCY'),
    'TRANSCRIPTION_CONCURRENCY',
    DEFAULT_CONFIG_VALUES.TRANSCRIPTION_CONCURRENCY,
    3,
  );

  const workerLeaseSeconds = parsePositiveInteger(
    readTrimmedString(env, 'WORKER_LEASE_SECONDS'),
    'WORKER_LEASE_SECONDS',
    DEFAULT_CONFIG_VALUES.WORKER_LEASE_SECONDS,
    3600,
  );

  const workerPollIntervalMs = parsePositiveInteger(
    readTrimmedString(env, 'WORKER_POLL_INTERVAL_MS'),
    'WORKER_POLL_INTERVAL_MS',
    DEFAULT_CONFIG_VALUES.WORKER_POLL_INTERVAL_MS,
    60000,
  );

  const pendingObjectReconcileAgeSeconds = parsePositiveInteger(
    readTrimmedString(env, 'PENDING_OBJECT_RECONCILE_AGE_SECONDS'),
    'PENDING_OBJECT_RECONCILE_AGE_SECONDS',
    DEFAULT_CONFIG_VALUES.PENDING_OBJECT_RECONCILE_AGE_SECONDS,
    86400,
  );

  if (s3PutTimeoutMs > pendingObjectReconcileAgeSeconds * 1000) {
    throw new Error(
      'Configuracion invalida: S3_PUT_TIMEOUT_MS no puede superar PENDING_OBJECT_RECONCILE_AGE_SECONDS * 1000.',
    );
  }

  return {
    nodeEnv,
    port,
    databaseUrl,
    pgSslMode: pgSslModeRaw,
    pgPoolMax,
    trustProxy,
    allowedEmailDomain: allowedEmailDomain!.toLowerCase(),
    googleClientId: googleClientId!,
    googleClientSecret: googleClientSecret!,
    googleRedirectUri: googleRedirectUri!,
    sessionSecret: sessionSecret!,
    sessionCookieSecure,
    sessionCookieSameSite,
    sessionTtlHours,
    oauthStateTtlSeconds,
    swaggerEnabled,
    corsOrigin,
    frontendDistPath,
    s3Endpoint: s3Endpoint!,
    s3Bucket: s3Bucket!,
    s3Region,
    s3AccessKeyId: s3AccessKeyId!,
    s3SecretAccessKey: s3SecretAccessKey!,
    s3ForcePathStyle,
    s3PutTimeoutMs,
    geminiApiKey,
    referenceSolverModel,
    geminiComparatorModel,
    geminiComparatorThinkingLevel,
    geminiTranscriptionModel,
    geminiTranscriptionThinkingLevel,
    typstBin,
    referenceMaxAttempts,
    workerLeaseSeconds,
    transcriptionConcurrency,
    workerPollIntervalMs,
    pendingObjectReconcileAgeSeconds,
  };
}
