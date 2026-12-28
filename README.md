# Magnalia · Backend API & Worker

API REST y trabajador asíncrono en NestJS, PostgreSQL, S3/MinIO y Typst para la plataforma docente UCB Cochabamba.

## Arquitectura (12-Factor)

- **API HTTP (`dist/main.js`):** autenticación Google OpenID Connect, gestión de paralelos, elementos de competencia, nómina CSV/XLSX, exámenes, referencias versionadas, seguimiento por SSE, recepción de cuadernillos y descarga privada de informes PDF (`GET /api/health` para healthchecks).
- **Trabajador asíncrono (`dist/worker.main.js`):** resolución de referencia, transcripción de páginas manuscritas vía Gemini API, evaluación de resultados por modelo sobre contexto cerrado con validación determinista de integridad y compilación PDF con Typst `0.15.1`.
- **Almacenamiento privado (`S3ObjectStorageAdapter`):** compatible con Amazon S3 y MinIO.
- [Contrato OpenAPI](contracts/openapi.json) generado desde Nest y verificado con `npm run openapi:check`.
- **Acceso institucional.** Los docentes operan la aplicación. Los estudiantes se registran en las nóminas y reciben informes a través del docente.

## Arnés de verificación

El [módulo del backend](src/modules/verification-harness/README.md) contiene los contextos de lectura y comparación, la verificación de evidencia y el cálculo de puntos. La guía de construcción es local y opcional. Si existe `verification-harness-guide/`, `npm run harness:check` también comprueba sus enlaces.

## Requisitos

- Node.js `>=22.0.0 <23.0.0` y npm `>=10.0.0` (o Docker).
- Typst `0.15.1` (incluido automáticamente en el `Dockerfile`).

## Configuración por entorno

Copia `.env.example` a `.env` para desarrollo local (nunca versiones secretos).

| Variable | Obligatoria | Descripción |
| --- | --- | --- |
| `NODE_ENV` | No (`development`) | `development`, `test` o `production` |
| `PORT` | No (`3000`) | Puerto HTTP |
| `DATABASE_URL` | Sí | URL de PostgreSQL. Usar `sslmode=verify-full` en Azure. |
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
| `BOOTSTRAP_TEACHER_EMAIL` / `BOOTSTRAP_TEACHER_NAME` / `BOOTSTRAP_TEACHER_EMAILS` | No | Docentes institucionales iniciales al ejecutar `db:bootstrap`. |
| `BOOTSTRAP_TERM_PERIOD` | No | Periodo inicial al ejecutar `db:bootstrap`, si falta un semestre vigente. |

## Ejecución local y Docker

```bash
# Desarrollo local
npm ci
docker compose up -d postgres minio minio-init
npm run build
npm run db:migrate
npm run db:bootstrap # carga inicial si se configuró docente o periodo
npm run start:prod     # terminal 1 (API)
npm run worker:start   # terminal 2 (Worker)

# Stack completo en Docker Compose (PostgreSQL + MinIO + migrate + API + Worker)
docker compose --profile app up -d --build

# Producción con HTTPS automático (Caddy + Let's Encrypt, ideal para proxy de AWS Amplify)
API_DOMAIN=api.tu-dominio.com docker compose --profile app --profile tls up -d --build

```

Para la PWA y SSE se recomienda un solo origen HTTPS. Configura el proxy del frontend para enviar `/api` al Backend, o sirve el build de Angular con `FRONTEND_DIST_PATH`. El callback de Google debe usar el origen público del navegador y la PWA debe usar rutas relativas a `/api`. La sesión se transporta mediante la cookie `HttpOnly`.

## Alta de docentes

Un operador con acceso a la base puede habilitar una cuenta aprobada por la universidad usando el correo principal que devuelve Google. Con `DATABASE_URL` y `ALLOWED_EMAIL_DOMAIN` apuntando al entorno del Backend y las migraciones aplicadas:

```bash
npm run db:autorizar-docente -- docente@ucb.edu.bo "Nombre Apellido"
```

El comando crea la persona cuando es necesario. Si existe, habilita el rol docente conservando su identificador, nombre y relaciones. Devuelve `ya_autorizado` si la cuenta ya estaba habilitada. El docente inicia sesión con Google para vincular su identidad. La autorización se aplica a ese correo y queda disponible sin reiniciar la API.

## Motor de persistencia (PostgreSQL 16)

El esquema consolidado (`src/database/postgres-schema.ts`) utiliza tipos nativos de PostgreSQL 16 (`UUID`, `TIMESTAMPTZ`, `BOOLEAN`, `JSONB`, `DOUBLE PRECISION`), claves foráneas estrictas, índices parciales de unicidad y triggers transaccionales para inmutabilidad de versiones de referencia y eventos SSE.

La API y el worker serializan transacciones críticas de escritura mediante `pg_advisory_xact_lock`, manteniendo las consultas de solo lectura y las llamadas a Gemini/S3 fuera de la transacción. Para carga inicial de datos de desarrollo se dispone de `npm run db:seed` y para entornos productivos `npm run db:bootstrap`.

## Despliegue en nube (Heroku / Azure / Docker)

- Base de datos administrada PostgreSQL 16 (`DATABASE_URL` con TLS automático en hosts remotos, o `sslmode=verify-full` en Azure Database for PostgreSQL Flexible Server).
- El contenedor ejecuta `node dist/start-combined.js` (o `dist/main.js` + `dist/worker.main.js` como procesos separados), aplicando migraciones antes de aceptar tráfico.
- Mantener el almacenamiento S3 privado que usa `S3ObjectStorageAdapter`. Verificar el acceso HTTPS, el callback Google y el flujo autenticado completo desde el origen público de la PWA antes de habilitar el uso institucional.

## Retención académica

El periodo vigente se cambia de forma explícita con `npm run db:semestre-vigente -- --periodo <PERIODO>`. Ese cambio actualiza el indicador del semestre. Los registros de nómina, exámenes, cuadernillos e informes confirmados se conservan y el Backend carece de un borrado automático por calendario o fin de semestre. Los estados OAuth vencidos, los objetos pendientes de cargas fallidas y el historial transitorio de avisos SSE siguen sus propias reglas de limpieza.

Para cumplir el mínimo institucional de tres años, conservar la base y los objetos confirmados durante ese periodo. Revisar que el bucket carezca de expiración incompatible y probar la restauración conjunta de la base y sus objetos. PostgreSQL Flexible Server ofrece recuperación operativa de hasta 35 días. Si la política también exige conservar copias históricas durante tres años, configurar retención a largo plazo con Azure Backup. [Retención y restauración en Azure](https://learn.microsoft.com/en-us/azure/postgresql/backup-restore/concepts-backup-restore)

## CI y verificación

```bash
npm run ci         # lint + typecheck + openapi:check + unit tests
npm run test:e2e   # pruebas HTTP E2E
```

Con `TEST_POSTGRES_URL` apuntando a un servidor de pruebas, `npm run test:e2e -- test/postgres.e2e-spec.ts` ejecuta el recorrido docente contra PostgreSQL en un esquema aislado.
