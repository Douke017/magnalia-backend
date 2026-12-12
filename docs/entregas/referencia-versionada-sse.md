# Propuesta Backend para Frontend y orquestación

Base de revisión `7d44faa`, OpenAPI de 23 operaciones. Este registro fija la propuesta de implementación local. La aceptación del acuerdo y la activación de los proveedores en Angular corresponden al cierre coordinado.

| Operación | Forma propuesta |
| --- | --- |
| `obtenerExamenFase1` | Conserva `referenciaVersion`, `ejercicio` y `pasos`. Añade `ejercicioId` (UUID estable), `claveEjercicio` y `clavePadre` (texto o null) a cada entrada. Una clave de agrupación puede existir sin entrada editable. |
| `confirmarReferenciaFase1` | `POST /api/paralelos/{id}/examenes/{examenId}/referencia/confirmaciones`. Envía `{ejercicioId, referenciaVersionBase, pasos: [{numero, latex}]}` y `Idempotency-Key` UUID. Devuelve `201 DetalleExamenFase1` y `Location` del GET vigente. |
| `seguirExamenFase1` | `GET /api/paralelos/{id}/examenes/{examenId}/eventos`, con cookie docente y `text/event-stream`. Usa el evento por defecto `message` de EventSource. |

La confirmación admite de 1 a 100 pasos, numerados consecutivamente desde 1 en el orden de envío, con 1 a 9000 caracteres Unicode de LaTeX por paso y hasta 32000 caracteres en total. Nest mantiene su límite de 100 KiB para el cuerpo JSON; si se supera, responde 413. Conserva el contenido de cada cadena. Rechaza objetos con campos inesperados. Si un paso es inválido, devuelve `400 SOLICITUD_INVALIDA` con `paso` como posición en el arreglo desde 1 y un mensaje en español.

La clave de idempotencia se aplica por docente y examen, en el espacio de confirmaciones. Repite el mismo UUID, referencia base, ejercicio y contenido tras perder una respuesta. Un reenvío idéntico devuelve la versión creada originalmente, incluso cuando ya existe una posterior. Reutilizar la clave con otro contenido devuelve `409 CLAVE_REUTILIZADA`. Una base obsoleta devuelve `409 REFERENCIA_VERSION_OBSOLETA` con `referenciaVersion` vigente y el mismo GET para consultarla. Una referencia aún indisponible devuelve `409 REFERENCIA_NO_DISPONIBLE`. Sesión ausente, examen ajeno y ejercicio inexistente conservan las convenciones `401` y `404`.

Cada mensaje SSE envía `{tipo: "referencia", examenId, cambio: "estado" | "version"}` o `{tipo: "cuadernillo", examenId, cuadernilloId, cambio: "recepcion" | "avance" | "estado" | "informe"}`. Angular hace GET al abrir, reconectar y recibir un cambio. El stream no usa replay y las respuestas GET conservan el contenido privado. Los comentarios SSE mantienen la conexión viva.


## Implementación y evidencia

La publicación inicial de este incremento fue OpenAPI `0.3.0`, con 25 operaciones y SHA-256 `04CFF1699C62D2352D5745B056ED773E1042CF01617EAF36E526D8FDB8D02B12`. Las definiciones de las 23 operaciones de `7d44faa` coincidían por método y ruta. En esa publicación se amplió el esquema `EjercicioReferencia` con campos obligatorios para cada entrada del GET.

La migración 012 conserva el UUID, contenido y metadatos de cada referencia anterior. Los identificadores para entradas históricas y generadas se derivan del UUID de origen y la posición original, y se conservan en las ediciones. SQLite registra el UUID de referencia y el número de versión del cuadernillo en la transacción de su primer reclamo de comparación. Las reanudaciones y el PDF usan el par fijado. La migración solo atribuye pares históricos donde ya existe `referencia_comparada_id`. Los informes descargables sin ese dato histórico conservan la descarga y quedan sin atribución inferida.

El stream consulta eventos confirmados de SQLite cada segundo y emite un comentario de mantenimiento después de 15 segundos sin mensajes. Conserva aproximadamente los últimos 10000 eventos en SQLite y abre cada conexión desde el estado actual. Ante desconexión o revocación se libera la conexión. Al reconectar, GET reconcilia el estado.

| Escenario | Evidencia |
| --- | --- |
| Migración y escritura | Upgrade 011 a 012 sobre SQLite temporal poblada y conservación de UUID/JSON original. Se mantuvieron identidades de `3a`, `3b`, `3c`, `5`, `5a`, `5.1`, `5.2`. Dos sesiones obtuvieron `201` y `409`. El reenvío reprodujo el resultado aun con una edición posterior. Se comprobaron `401`, `404`, validación por paso y conflicto de clave. |
| Comparación y PDF | Una edición durante una comparación interrumpida conservó su par al reintentar. La comparación siguiente eligió la referencia posterior. El PDF anterior siguió descargable con los mismos bytes. Prueba Nest y SQLite con compilador controlado. |
| SSE y proxy | Dos sesiones sobre el mismo examen con lista inicial vacía recibieron alta, avance y disponibilidad del PDF. El stream atravesó Vite con las opciones del proxy Angular y destino efímero. Nest compartió SQLite con `dist/worker.main.js` en otro proceso y el PDF se compiló con Typst 0.15.1. La identidad, el servicio Gemini y el endpoint S3 se controlaron con dobles locales. Se verificaron reconexión por GET, aislamiento entre exámenes y titulares y cierre por revocación. |

| Verificación | Resultado |
| --- | --- |
| `npm run lint` | Salida 0. Aviso preexistente en `test/helpers/openapi-validator.ts:139`. |
| `node node_modules/typescript/bin/tsc --noEmit --incremental false` | Correcto. |
| `npm test` con `TEST_TYPST_BIN` | 83/83 en 21 archivos. |
| `npm run test:e2e` con `TEST_TYPST_BIN` | 51/51 en 7 archivos, incluido el worker compilado en otro proceso. |
| `npm run build`, `npm run openapi:export`, `npm run openapi:check` | Correctos. |

## Arranque local

1. Configura `DATABASE_PATH` apuntando a una SQLite de prueba, almacenamiento privado y el acceso institucional según `.env.example`. Arranca MinIO cuando corresponda.
2. Desde Backend, ejecuta `npm run build` y `npm run db:migrate`.
3. Abre `npm run start:prod` y `npm run worker:start` en terminales distintas con la misma SQLite y configuración del bucket. El worker necesita Typst y las credenciales del proveedor localmente.
4. Con el proxy de Angular, usa `/api/paralelos/{id}/examenes/{examenId}/eventos` en la misma sesión y consulta GET al abrir o reconectar. Para repetir la prueba automatizada, define `TEST_TYPST_BIN` con la ruta al binario real antes de lanzar E2E tras el build.

Pendientes del cierre coordinado. Validar la propuesta con Frontend y el orquestador, regenerar tipos y comprobar editor y seguimiento en Angular. El recorrido con Gemini y MinIO reales y el material anonimizado queda sin ejecutar. El acceso a Docker fue denegado y esta sesión carece de autorización para enviar ese material al proveedor.

## Referencia comparada en el detalle del cuadernillo

El OpenAPI `0.3.1` añade al `200` de `obtenerCuadernilloFase1` el campo obligatorio y anulable `referenciaComparada`. Si el cuadernillo tiene un par vinculable al mismo examen, devuelve `{ referenciaVersion, cuadernilloVersion, ejercicios }` con la referencia inmutable y la versión del cuadernillo registradas durante la comparación. Si falta el vínculo, devuelve `null`. La titularidad del detalle y de la descarga se comprueba con la sesión docente. [OpenAPI generado](../../contracts/openapi.json)

El contrato conserva las 25 operaciones de `0.3.0`. La única ampliación de esquema es `DetalleCuadernilloFase1`. SHA-256 `A4D2FF7599B970F7FDDFA9FE47EF41F88D0A5FBC4B761F3F9778D354587ECBE3`.

La regresión HTTP procesa dos cuadernillos con referencias distintas, confirma V2 entre ambas cargas y verifica UUID, ejercicios, versión de cuadernillo y descarga del PDF anterior. Para representar el histórico, la prueba borra el par de una fila ya procesada en la SQLite temporal y comprueba `null`, las observaciones y los mismos bytes del PDF. Un segundo docente recibe `404` para el detalle y la descarga. Esta prueba usa Nest, SQLite y el almacenamiento del informe del backend con proveedor de objetos y compilador controlados. [Prueba E2E](../../test/booklets-pipeline.e2e-spec.ts)

- `npm test` con `TEST_TYPST_BIN` pasó 83/83 al repetirlo tras un timeout en la prueba de resolución de `DATABASE_PATH`.
- `npm run test:e2e -- --no-file-parallelism --silent` con `TEST_TYPST_BIN` pasó 52/52. La primera ejecución en paralelo obtuvo 51/52 por un timeout al arrancar el servidor piloto.
- `npm run lint` terminó con salida 0 y el aviso previo en `test/helpers/openapi-validator.ts:139`. El build incorporado a `npm run openapi:export` y `npm run openapi:check` pasó.

El generador de Angular acepta el contrato y emite la propiedad con `| null`. Los tipos versionados de Frontend requieren regeneración antes de repetir el flujo V1/V2 en navegador.
