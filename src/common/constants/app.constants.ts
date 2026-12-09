export const API_PREFIX = 'api';
export const GOOGLE_OAUTH_CALLBACK_PATH = `/${API_PREFIX}/auth/google/callback`;
export const SWAGGER_UI_PATH = 'api/docs';
export const SWAGGER_JSON_PATH = 'api/docs-json';

export const SESSION_COOKIE_NAME = 'sesion_docente';
export const OAUTH_STATE_COOKIE_NAME = 'oauth_estado';
export const SESSION_SECURITY_SCHEME_NAME = 'sesion_docente';

export const PERFILES_ACCESO = {
  DOCENTE: 'DOCENTE',
  ESTUDIANTE: 'ESTUDIANTE',
  SIN_ACCESO: 'SIN_ACCESO',
} as const;

export type PerfilAcceso =
  (typeof PERFILES_ACCESO)[keyof typeof PERFILES_ACCESO];

export const ERROR_FILA_NOMINA_CODIGOS = [
  'CABECERA_INVALIDA',
  'NOMINA_VACIA',
  'NOMBRE_REQUERIDO',
  'CORREO_INVALIDO',
  'IDENTIDAD_EN_CONFLICTO',
] as const;

export type ErrorFilaNominaCodigo = (typeof ERROR_FILA_NOMINA_CODIGOS)[number];

export const ESTADOS_REFERENCIA = [
  'EN_COLA',
  'PROCESANDO',
  'LISTA',
  'REQUIERE_REVISION',
  'FALLIDA',
] as const;

export type EstadoReferencia = (typeof ESTADOS_REFERENCIA)[number];

export const ESTADOS_CUADERNILLO = [
  'EN_COLA',
  'TRANSCRIBIENDO',
  'ESPERA_REFERENCIA',
  'REQUIERE_REVISION',
  'COMPARANDO',
  'GENERANDO_PDF',
  'LISTO',
  'FALLIDO',
] as const;

export type EstadoCuadernillo = (typeof ESTADOS_CUADERNILLO)[number];

export const LECTURAS_PASO = ['LEGIBLE', 'DUDOSA'] as const;
export type LecturaPaso = (typeof LECTURAS_PASO)[number];

export const CATEGORIAS_OBSERVACION = [
  'ERROR_SUSTENTADO',
  'DUDA_DE_LECTURA',
  'PROCEDIMIENTO_POR_REVISAR',
] as const;
export type CategoriaObservacion = (typeof CATEGORIAS_OBSERVACION)[number];

export const CODIGOS_INCIDENCIA_PROCESO = [
  'DEPENDENCIA_TEMPORAL',
  'LECTURA_DUDOSA',
  'REFERENCIA_INCOMPLETA',
  'RESULTADO_INVALIDO',
  'COMPILACION_FALLIDA',
] as const;

export type CodigoIncidenciaProceso =
  (typeof CODIGOS_INCIDENCIA_PROCESO)[number];

export const HTTP_ERROR_MESSAGES = {
  SESION_REQUERIDA: 'Autenticacion docente requerida.',
  IDENTIDAD_INVALIDA: 'La respuesta de identidad no es valida.',
  DOMINIO_NO_ADMITIDO:
    'La cuenta no pertenece al dominio institucional admitido.',
  ACCESO_DOCENTE_DENEGADO: 'La cuenta no cuenta con autorizacion docente.',
  PARALELO_NO_ENCONTRADO: 'Paralelo no encontrado.',
  UUID_INVALIDO: 'El identificador del paralelo debe ser un UUID valido.',
  ELEMENTO_UUID_INVALIDO:
    'El identificador del elemento debe ser un UUID valido.',
  EXAMEN_UUID_INVALIDO: 'El identificador del examen debe ser un UUID valido.',
  CUADERNILLO_UUID_INVALIDO:
    'El identificador del cuadernillo debe ser un UUID valido.',
  NUMERO_PAGINA_INVALIDO:
    'El numero de pagina debe ser un entero positivo valido.',
} as const;

export const DEFAULT_CONFIG_VALUES = {
  NODE_ENV: 'development',
  PORT: 3000,
  DATABASE_PATH: './data/plataforma.sqlite',
  SESSION_TTL_HOURS: 12,
  OAUTH_STATE_TTL_SECONDS: 300,
  S3_REGION: 'us-east-1',
  S3_FORCE_PATH_STYLE: true,
  S3_PUT_TIMEOUT_MS: 60_000,
  REFERENCE_SOLVER_MODEL: 'gemini-4-hydrogen',
  REFERENCE_MAX_ATTEMPTS: 3,
  WORKER_LEASE_SECONDS: 120,
  WORKER_POLL_INTERVAL_MS: 1000,
  PENDING_OBJECT_RECONCILE_AGE_SECONDS: 300,
} as const;

export const ROUTES_PUBLIC_REDIRECT = {
  PARALELOS_HOME: '/paralelos',
  LOGIN_PAGE: '/login',
} as const;
