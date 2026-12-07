import {
  DEFAULT_CONFIG_VALUES,
  GOOGLE_OAUTH_CALLBACK_PATH,
} from '../common/constants/app.constants.js';
import { resolveDatabasePathFromEnv } from '../database/resolve-database-path.js';

export const APP_CONFIG_KEY = 'appConfig';

export interface AppConfig {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  databasePath: string;
  allowedEmailDomain: string;
  googleClientId: string;
  googleClientSecret: string;
  googleRedirectUri: string;
  sessionSecret: string;
  sessionCookieSecure: boolean;
  sessionTtlHours: number;
  oauthStateTtlSeconds: number;
  swaggerEnabled: boolean;
  frontendDistPath?: string;
}

const VALID_NODE_ENVS = new Set(['development', 'test', 'production']);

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

  const databasePath = resolveDatabasePathFromEnv(env);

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

  return {
    nodeEnv,
    port,
    databasePath,
    allowedEmailDomain: allowedEmailDomain!.toLowerCase(),
    googleClientId: googleClientId!,
    googleClientSecret: googleClientSecret!,
    googleRedirectUri: googleRedirectUri!,
    sessionSecret: sessionSecret!,
    sessionCookieSecure,
    sessionTtlHours,
    oauthStateTtlSeconds,
    swaggerEnabled,
    frontendDistPath,
  };
}
