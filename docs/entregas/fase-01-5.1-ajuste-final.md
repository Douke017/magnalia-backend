# Magnalia 5.1 · Ajuste final de backend

Implementado el 10 de diciembre de 2026 en el repositorio real `aplicacion/backend`, en `main` sobre `8a32136`. El diff queda en el árbol de trabajo para revisión del supervisor. El índice de Git está vacío. Se conservó el cableado local de 5.1 y el OpenAPI byte a byte.

## Cambios

| Alcance | Archivos | Resultado |
| --- | --- | --- |
| Opción A | `comparador-aritmetico.ts`, `gemini-transcriptor.adapter.ts`, `cuadernillos.types.ts`, `cuadernillo-pipeline.port.ts`, `validar-pipeline.ts` | Transcripción del manuscrito en orden, con etiquetas visibles y fragmentos dudosos en `latex: null`. Comparación aritmética exacta con claves independientes para `5`, `5a`, `5.1` y `5.2`. Una igualdad numérica falsa genera `ERROR_SUSTENTADO`. Un paso que requiere contrastar el método o asociar la referencia queda como `PROCEDIMIENTO_POR_REVISAR`. El comparador devuelve `puntajeEstimado: null`. |
| D-07 | `examenes.sqlite.repository.ts`, `despertar-cuadernillos.ts`, `cuadernillos.sqlite.repository.ts` | La referencia que agota intentos, incluido el vencimiento del último lease, cierra en la misma transacción los cuadernillos del examen que ya esperaban. Una transcripción que termina después conserva sus pasos y también queda en `REQUIERE_REVISION` con `REFERENCIA_INCOMPLETA`. Se conserva HTTP `409 REINTENTO_NO_DISPONIBLE` tras agotar los intentos. |
| Diagnóstico técnico | `safe-logger.ts`, `gemini-referencia-solver.adapter.ts`, `typst-cli-compiler.adapter.ts` | Gemini registra el tipo de error, estado HTTP o código de red permitido y modelo validado. Typst registra un código técnico permitido o el código de salida. |
| Regresiones | `comparador-aritmetico.spec.ts`, `cuadernillos-pipeline.e2e-spec.ts`, `gemini-referencia-solver.adapter.spec.ts`, `typst-cli-compiler.adapter.spec.ts` | Se verificaron equivalencia, claves, igualdad falsa, método por revisar, lectura dudosa sin estimación, checkpoint, reintento y pérdida de lease. Las regresiones nuevas comprueban los tres caminos de D-07 y la carga exacta admitida por el logger ante Gemini y Typst. |

## Verificación

| Comando | Resultado |
| --- | --- |
| `npm run build` | Correcto. `dist/` contiene la API, el worker y `informe.typ`. |
| `npm run lint` | Correcto. |
| `npm test` con `TEST_TYPST_BIN` | 83/83 en 21 archivos. Typst real `0.15.1`. |
| `npm run test:e2e` después del build | 49/49 en 7 archivos. SQLite temporal y proveedores controlados. |
| `npm run openapi:check` | Correcto. La publicación coincide con lo generado por Nest. |
| `npm run contract:check` desde el frontend real | Correcto. Verificación con los tipos existentes de Angular. |
| `git diff --check` | Correcto. |

El [OpenAPI publicado](../../contracts/openapi.json) conserva las 23 operaciones conformes al congelado `0.2.1`. Se compararon método, ruta, objeto completo de operación y componentes, equiparando los parámetros ausentes con un arreglo vacío y las referencias directas con `allOf` unitario. Las diferencias de descripción en componentes son documentales. Las 22 operaciones de `HEAD` y sus componentes se conservan. La versión de publicación declarada por Nest es `0.1.0`.

**SHA-256** `7E9A272EC116D6F6B81117D9A50AD0F95030B63042E2491F3BFB489AE4AAEAA1`

La repetición con Gemini, MinIO y el cuadernillo real queda pendiente para la verificación integrada. Esta ronda comprueba la compilación con Typst real y las rutas de fallo y recuperación con pruebas controladas.
