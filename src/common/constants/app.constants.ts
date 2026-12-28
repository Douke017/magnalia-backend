export const API_PREFIX = 'api';
export const GOOGLE_OAUTH_CALLBACK_PATH = `/${API_PREFIX}/auth/google/callback`;
export const SWAGGER_UI_PATH = 'api/docs';
export const SWAGGER_JSON_PATH = 'api/docs-json';

export const SESSION_COOKIE_NAME = 'sesion_docente';
export const OAUTH_STATE_COOKIE_NAME = 'oauth_estado';
export const SESSION_SECURITY_SCHEME_NAME = 'sesion_docente';

export const ACCESS_ROLES = {
  DOCENTE: 'DOCENTE',
  ESTUDIANTE: 'ESTUDIANTE',
  SIN_ACCESO: 'SIN_ACCESO',
} as const;

export type AccessRole =
  (typeof ACCESS_ROLES)[keyof typeof ACCESS_ROLES];

export const ROSTER_ROW_ERROR_CODES = [
  'CABECERA_INVALIDA',
  'NOMINA_VACIA',
  'NOMBRE_REQUERIDO',
  'CORREO_INVALIDO',
  'IDENTIDAD_EN_CONFLICTO',
] as const;

export type RosterRowErrorCode = (typeof ROSTER_ROW_ERROR_CODES)[number];

export const REFERENCE_STATUSES = [
  'EN_COLA',
  'PROCESANDO',
  'LISTA',
  'REQUIERE_REVISION',
  'FALLIDA',
] as const;

export type ReferenceStatus = (typeof REFERENCE_STATUSES)[number];

export const BOOKLET_STATUSES = [
  'EN_COLA',
  'TRANSCRIBIENDO',
  'ESPERA_REFERENCIA',
  'ESPERA_RUBRICA',
  'REQUIERE_REVISION',
  'COMPARANDO',
  'GENERANDO_PDF',
  'LISTO',
  'FALLIDO',
] as const;

export type BookletStatus = (typeof BOOKLET_STATUSES)[number];

export const STEP_READINGS = ['LEGIBLE', 'DUDOSA'] as const;
export type StepReading = (typeof STEP_READINGS)[number];

export const OBSERVATION_CATEGORIES = [
  'ERROR_SUSTENTADO',
  'DUDA_DE_LECTURA',
  'PROCEDIMIENTO_POR_REVISAR',
] as const;
export type ObservationCategory = (typeof OBSERVATION_CATEGORIES)[number];

export const PROCESSING_ISSUE_CODES = [
  'DEPENDENCIA_TEMPORAL',
  'SEMESTRE_NO_VIGENTE',
  'PROVEEDOR_NO_DISPONIBLE',
  'ERROR_INTERNO',
  'LECTURA_DUDOSA',
  'REFERENCIA_INCOMPLETA',
  'RESULTADO_INVALIDO',
  'COMPILACION_FALLIDA',
] as const;

export type ProcessingIssueCode =
  (typeof PROCESSING_ISSUE_CODES)[number];

export const HTTP_ERROR_MESSAGES = {
  SESION_REQUERIDA: 'Autenticacion docente requerida.',
  IDENTITY_INVALID: 'La respuesta de identidad no es valida.',
  DOMAIN_NOT_ALLOWED:
    'La cuenta no pertenece al dominio institucional admitido.',
  TEACHER_ACCESS_DENIED: 'La cuenta no cuenta con autorizacion docente.',
  SECTION_NOT_FOUND: 'Paralelo no encontrado.',
  UUID_INVALID: 'El identificador del paralelo debe ser un UUID valido.',
  ITEM_UUID_INVALID:
    'El identificador del elemento debe ser un UUID valido.',
  EXAM_UUID_INVALID: 'El identificador del examen debe ser un UUID valido.',
  BOOKLET_UUID_INVALID:
    'El identificador del cuadernillo debe ser un UUID valido.',
  INVALID_PAGE_NUMBER:
    'El numero de pagina debe ser un entero positivo valido.',
} as const;

export const DEFAULT_CONFIG_VALUES = {
  NODE_ENV: 'development',
  PORT: 3000,
  SESSION_TTL_HOURS: 12,
  OAUTH_STATE_TTL_SECONDS: 300,
  S3_REGION: 'us-east-1',
  S3_FORCE_PATH_STYLE: true,
  S3_PUT_TIMEOUT_MS: 60_000,
  REFERENCE_SOLVER_MODEL: 'gemini-4-hydrogen',
  REFERENCE_MAX_ATTEMPTS: 3,
  TRANSCRIPTION_CONCURRENCY: 2,
  WORKER_LEASE_SECONDS: 120,
  WORKER_POLL_INTERVAL_MS: 1000,
  PENDING_OBJECT_RECONCILE_AGE_SECONDS: 300,
  TYPST_BIN: 'typst',
  PG_POOL_MAX: 5,
  TRUST_PROXY: 1,
} as const;

export const ROUTES_PUBLIC_REDIRECT = {
  SECTIONS_HOME: '/paralelos',
  LOGIN_PAGE: '/login',
} as const;
