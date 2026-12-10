# Backend Academico · Plataforma Docente UCB

API REST modular en NestJS y TypeScript para el ingreso institucional docente mediante Google OpenID Connect, la gestion de sesiones revocables por cookie y la consulta de paralelos asignados.

## Estructura por capas

Cada modulo funcional en `src/modules/` separa responsabilidades en tres capas y conecta puertos e implementaciones en su archivo `*.module.ts`:

- `src/modules/paralelos/`
  - `application/`: tipos de lectura (`ParaleloLectura`), puerto `IParalelosRepository` (desacoplado de Swagger) y servicio `ParalelosService` (retorna `null` ante ausencia).
  - `infrastructure/`: `ParalelosSqliteRepository` con filtro por `docente_id` en lista y detalle.
  - `presentation/`: `ParalelosController` (valida UUID y traduce ausencia al mismo `404`) y DTOs anotados con `@nestjs/swagger`.
- `src/modules/auth/`
  - `application/`: tipos de identidad y resultado de ingreso, puertos `IIdentityProvider` y `IAuthRepository`, y `AuthService` (verifica `state`, `email_verified`, dominio institucional acreditado `hd`, perfil `DOCENTE` y revocacion de sesiones).
  - `infrastructure/`: `GoogleOidcAdapter` (unico adaptador registrado en el producto) y `AuthSqliteRepository`.
  - `presentation/`: `AuthController` (traduce resultados a `302`, `401`, `403`, `204` y cookie `sesion_docente`), `DocenteAuthGuard` y `@DocenteActual()`.
- `test/doubles/`: proveedor de identidad controlado (`ControlledIdentityProvider`), aislado exclusivamente en el montaje de pruebas y fuera de la compilacion desplegable (`dist/`).

## Requisitos de entorno

- Node.js `>=22.22.3 <23.0.0` (verificado con `v22.23.2`, archivo `../.nvmrc`).
- npm `>=10.0.0` (dependencias fijadas en `package-lock.json`).

## Configuracion por entorno

Copiar `.env.example` a `.env` o suministrar las variables por entorno del sistema operativo. Ningun secreto real debe versionarse. Si falta una variable obligatoria, el arranque falla de inmediato indicando el nombre faltante sin exponer secretos.

| Variable | Obligatoria | Descripcion |
| --- | --- | --- |
| `NODE_ENV` | No (defecto `development`) | `development`, `test` o `production` |
| `PORT` | No (defecto `3000`) | Puerto HTTP del servidor |
| `DATABASE_PATH` | No (defecto `./data/plataforma.sqlite`) | Ruta persistente del archivo SQLite fuera de `dist/` |
| `ALLOWED_EMAIL_DOMAIN` | Si | Dominio institucional acreditado por Google (`hd` y correo, ej. `ucb.edu.bo`) |
| `SESSION_SECRET` | Si | Secreto de servidor para HMAC-SHA256 de sesiones |
| `GOOGLE_CLIENT_ID` | Si | Identificador del cliente OAuth2/OIDC registrado en Google |
| `GOOGLE_CLIENT_SECRET` | Si | Secreto del cliente OAuth2/OIDC registrado en Google |
| `GOOGLE_REDIRECT_URI` | Si | URL de callback registrada en Google (`/api/auth/google/callback`) |
| `SESSION_COOKIE_SECURE` | No (`true` en `production` o callback HTTPS) | Atributo `Secure` de `sesion_docente` y `oauth_estado` (se rechaza `false` si `NODE_ENV=production` o `GOOGLE_REDIRECT_URI` usa HTTPS) |
| `SESSION_TTL_HOURS` | No (defecto `12`) | Vigencia de la sesion docente en horas |
| `OAUTH_STATE_TTL_SECONDS` | No (defecto `300`) | Vigencia del parametro `state` de OpenID Connect en segundos |
| `SWAGGER_ENABLED` | No (`true` fuera de `production`) | Publica `/api/docs` y `/api/docs-json` |
| `FRONTEND_DIST_PATH` | No | Carpeta compilada de la PWA Angular para servir mismo origen |

## Comandos reproducibles

```bash
# 1. Instalacion fijada
npm ci

# 2. Compilacion estricta
npm run build

# 3. Migracion versionada (separada de compilacion y arranque)
npm run db:migrate

# 4. Arranque del artefacto compilado con Google OIDC
npm run start:prod

# Arranque en desarrollo con recarga
npm run start:dev
```

## Worker de referencias y cuadernillos

Arranca la API con `npm run start:prod` y, en otra terminal, el worker con `npm run worker:start`. Usa la misma `DATABASE_PATH` y los mismos parámetros de almacenamiento privado S3/MinIO en ambos procesos. Ejecuta `npm run db:migrate` antes de arrancarlos. Para el desarrollo local, inicia el almacenamiento con `docker compose up -d`.

El worker usa `GEMINI_API_KEY` para resolver la referencia y transcribir las fotos. `REFERENCE_SOLVER_MODEL` configura el modelo de referencia y `GEMINI_TRANSCRIPTION_MODEL` permite elegir uno para visión. El worker necesita Typst en el `PATH` o la ruta absoluta a su ejecutable en `TYPST_BIN`. El build de Nest empaqueta la plantilla de informes.

## Preparacion de base de pruebas vs. piloto

- **Base de pruebas local:** ejecutar `npm run db:seed` de forma explicita apuntando `DATABASE_PATH` a una base de pruebas migrada. Carga identidades sinteticas (`ana.martinez@ucb.edu.bo`, `carlos.rojas@ucb.edu.bo`, `lucia.vargas@ucb.edu.bo` y `diego.paredes@ucb.edu.bo`) para los escenarios de asignaciones multiples, ajenas, vacias y sin acceso docente.
- **Base del piloto:** ejecutar unicamente `npm run db:migrate` sobre una ruta SQLite persistente y cargar la nomina real de docentes autorizados (`persona` con `perfil_acceso = 'DOCENTE'` y correo institucional real), `materia`, `semestre` y `paralelo`. No ejecutar `npm run db:seed` ni reutilizar identidades ficticias en la base del piloto.
- **Designacion explicita de semestre vigente (incluye bases que ya aplicaron la migracion `006` anterior):**
  ```bash
  # Designar explicitamente el periodo vigente
  npm run db:semestre-vigente -- --periodo 1-2026

  # Desactivar cualquier semestre marcado como vigente (deja la seleccion sin prellenar)
  npm run db:semestre-vigente -- --ninguno
  ```

## Contrato OpenAPI

El producto publica Swagger UI en `GET /api/docs` y el documento en `GET /api/docs-json` en desarrollo (`SWAGGER_ENABLED=true`), y mantiene el archivo versionado `contracts/openapi.json` (version `0.1.0`) para consumo del frontend.

```bash
# Regenerar contracts/openapi.json desde controladores y DTO compilados
npm run openapi:export

# Detectar diferencias entre el codigo compilado y contracts/openapi.json (sale con codigo 1 si difiere)
npm run openapi:check
```

Operaciones publicadas:

1. `GET /api/auth/google`
2. `GET /api/auth/google/callback`
3. `POST /api/auth/logout` (cookie `sesion_docente`)
4. `GET /api/paralelos` (cookie `sesion_docente`)
5. `GET /api/paralelos/{id}` (cookie `sesion_docente`)

## Verificacion y pruebas

```bash
# Analisis estatico con tipos (0 errores, 0 advertencias)
npm run lint

# Pruebas unitarias, fronteras de capas y repositorio sobre SQLite real
npm test

# Pruebas HTTP E2E (con doble de identidad aislado en test/doubles/), contraste OpenAPI y escenarios de operacion
npm run test:e2e
```
