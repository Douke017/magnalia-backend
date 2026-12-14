# Magnalia · Backend API & Worker

API REST y trabajador asíncrono en NestJS + TypeScript + SQLite WAL + S3/MinIO + Typst para la plataforma docente UCB Cochabamba.

## Arquitectura (12-Factor)

- **API HTTP (`dist/main.js`):** autenticación Google OpenID Connect, gestión de paralelos, elementos de competencia, nómina CSV/XLSX, exámenes, referencias versionadas, seguimiento por SSE, recepción de cuadernillos y descarga privada de informes PDF (`GET /api/health` para healthchecks).
- **Trabajador asíncrono (`dist/worker.main.js`):** resolución de referencia, transcripción de páginas manuscritas vía Gemini API, evaluación de resultados por modelo sobre contexto cerrado con validación determinista de integridad y compilación PDF con Typst `0.15.1`.
- **Almacenamiento privado (`S3ObjectStorageAdapter`):** compatible con Amazon S3 y MinIO.
- **Contrato OpenAPI `0.6.0`:** publicado en `contracts/openapi.json` (`25` operaciones).

## Requisitos

- Node.js `>=22.0.0 <23.0.0` y npm `>=10.0.0` (o Docker).
- Typst `0.15.1` (incluido automáticamente en el `Dockerfile`).

## Configuración por entorno

Copia `.env.example` a `.env` para desarrollo local (nunca versiones secretos).

| Variable | Obligatoria | Descripción |
| --- | --- | --- |
| `NODE_ENV` | No (`development`) | `development`, `test` o `production` |
| `PORT` | No (`3000`) | Puerto HTTP |
| `DATABASE_PATH` | No (`./data/plataforma.sqlite`) | Ruta persistente SQLite WAL |
| `ALLOWED_EMAIL_DOMAIN` | Sí | Dominio institucional Google (ej. `ucb.edu.bo`) |
| `SESSION_SECRET` | Sí | Secreto HMAC-SHA256 de sesiones |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` / `GOOGLE_REDIRECT_URI` | Sí | Credenciales OAuth2/OIDC |
| `SESSION_COOKIE_SECURE` | No (`true` en prod/HTTPS) | Atributo `Secure` de cookies |
| `SESSION_COOKIE_SAME_SITE` | No (`lax`) | `lax` (mismo origen/proxy) o `none` (frontend separado HTTPS) |
| `CORS_ORIGIN` | No | Origen HTTPS del frontend separado (ej. AWS Amplify) |
| `FRONTEND_DIST_PATH` | No | Ruta al build de Angular para servir mismo origen |
| `S3_ENDPOINT` / `S3_BUCKET` / `S3_REGION` / `S3_ACCESS_KEY_ID` / `S3_SECRET_ACCESS_KEY` | Sí | Almacenamiento privado S3 o MinIO |
| `S3_FORCE_PATH_STYLE` | No (`true`) | `true` para MinIO, `false` para AWS S3 |
| `GEMINI_API_KEY` | Sí (worker) | Clave de Gemini API |
| `TYPST_BIN` | No (`typst` en PATH) | Ruta al binario Typst |

## Ejecución local y Docker

```bash
# Desarrollo local
npm ci
docker compose up -d minio minio-init
npm run build
npm run db:migrate
npm run start:prod     # terminal 1 (API)
npm run worker:start   # terminal 2 (Worker)

# Stack completo en Docker Compose (MinIO + migrate + API + Worker)
docker compose --profile app up -d --build

# Producción con HTTPS automático (Caddy + Let's Encrypt, ideal para proxy de AWS Amplify)
API_DOMAIN=api.tu-dominio.com docker compose --profile app --profile tls up -d --build

```

Para la PWA y SSE se recomienda un solo origen HTTPS. Configura el proxy del frontend para enviar `/api` al Backend, o sirve el build de Angular con `FRONTEND_DIST_PATH`. El callback de Google debe usar el origen público del navegador y la PWA debe usar rutas relativas a `/api`. La sesión se transporta mediante la cookie `HttpOnly`.

En un frontend separado, la continuidad depende de que el navegador permita la cookie entre sitios y de que el frontend use credenciales en HTTP y SSE. Para la demo se prefiere el mismo origen.

## CI y verificación

```bash
npm run ci         # lint + typecheck + openapi:check + unit tests
npm run test:e2e   # pruebas HTTP E2E
```
