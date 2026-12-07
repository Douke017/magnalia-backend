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

export const HTTP_ERROR_MESSAGES = {
  SESION_REQUERIDA: 'Autenticacion docente requerida.',
  IDENTIDAD_INVALIDA: 'La respuesta de identidad no es valida.',
  DOMINIO_NO_ADMITIDO:
    'La cuenta no pertenece al dominio institucional admitido.',
  ACCESO_DOCENTE_DENEGADO: 'La cuenta no cuenta con autorizacion docente.',
  PARALELO_NO_ENCONTRADO: 'Paralelo no encontrado.',
  UUID_INVALIDO: 'El identificador del paralelo debe ser un UUID valido.',
} as const;

export const DEFAULT_CONFIG_VALUES = {
  NODE_ENV: 'development',
  PORT: 3000,
  DATABASE_PATH: './data/plataforma.sqlite',
  SESSION_TTL_HOURS: 12,
  OAUTH_STATE_TTL_SECONDS: 300,
} as const;

export const ROUTES_PUBLIC_REDIRECT = {
  PARALELOS_HOME: '/paralelos',
  LOGIN_PAGE: '/login',
} as const;
