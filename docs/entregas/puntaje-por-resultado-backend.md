# Entrega Backend de puntaje por resultado

El incremento está listo para revisión en el diff local de `main`, sobre `00d788ea02e22cc5e47be1ad038c86cecaf4b985`. El usuario autorizó implementar en paralelo a la aceptación integrada de 5.3. La raíz Git es `E:/Portafolio/arquitectura_proyecto_grado/documento_proyecto_de_grado/aplicacion/backend`. Al iniciar, el índice y el árbol estaban limpios y `main` iba un commit por delante de `origin/main` local. La entrega se conserva sin commit.

La primera entrega se registró con OpenAPI `0.4.0`. El contrato vigente de esta ronda es `0.4.1`. [Correcciones de la revisión](#correcciones-de-la-revisión)

## Cambios y decisiones

- **Referencia.** El editor confirma objetivo, resultado racional esperado y máximo de cada ítem. La configuración se incluye en la nueva versión inmutable de referencia. La omisión conserva la configuración y la huella de las solicitudes históricas. Un `null` explícito retira el criterio de la nueva versión. Los reenvíos idénticos mantienen la respuesta y los cambios de solicitud con la misma clave generan conflicto. [Confirmación de referencia](../../src/modules/exams/presentation/dto/reference-confirmation.dto.ts)
- **Captura.** `hojasCompletas=true` queda vinculada a la versión del cuadernillo y entra en la huella de la solicitud y en la deduplicación. El campo omitido y `false` conservan la huella histórica. Las mismas fotos con una marca cambiada pueden crear otra versión con una clave nueva. La migración incremental `013` conserva los registros anteriores y sus descargas. [Migración 013](../../src/database/migrations/013_booklet_result_assessment.ts)
- **Worker.** El cierre explícito debe responder al objetivo configurado. El evaluador compara racionales exactos y distingue `CORRECTO`, `INCORRECTO`, `INCONCLUSO` y `PENDIENTE`. Exige confirmación de hojas y un indicio literal legible de inconclusión para asignar cero por desarrollo inconcluso. Mantiene las observaciones por paso. Sin máximo por ítem el estado puede verificarse y los puntos quedan pendientes. El subtotal acumula solo ítems valorados, incluidos ceros. El total requiere valoración de todos los ítems y coincidencia exacta con la escala global. [Verificador](../../src/modules/booklets/application/result-assessment.ts)
- **Detalle e informe privado.** El worker guarda el desglose junto a las observaciones en la transición transaccional de comparación a PDF. El detalle y Typst leen la misma valoración. Se muestran las versiones, los puntos, motivos y anclas. El reintento conserva esa valoración si el docente publica una nueva referencia. El histórico sin valoración devuelve `null` y conserva su PDF. [Persistencia](../../src/modules/booklets/infrastructure/booklet-pipeline.sqlite.repository.ts) · [Typst](../../src/modules/reports/infrastructure/report.typ)

## Contrato inicial para Angular

OpenAPI generado desde Nest **`0.4.0`**, con las mismas **25 operaciones** por método, ruta e identificador. El objeto de la operación SSE coincide con el de `00d788e`. Responde `200 text/event-stream` y `400/401/404 application/json`. SHA-256 **`C6EC82F0ED8FC62E0266544C80F6136DE332E423A25CA878AFFCCCAE47787CE9`**. [Contrato publicado](../../contracts/openapi.json)

| Operación | Campos ampliados |
| --- | --- |
| `confirmarReferenciaFase1` | `criterioResultado` opcional y anulable. Cuando es objeto, exige `objetivo`, `resultadoEsperado` y `puntajeMaximo` anulable. El objetivo `VALOR` solo lleva `tipo`. `VARIABLE` exige `nombre` y `FUNCION` exige `nombre` y `argumento` racional. |
| `obtenerExamenFase1` | `criterioResultado` obligatorio y anulable por entrada de referencia. El mismo campo aparece en las entradas de `referenciaComparada`. |
| `recibirCuadernilloFase1` | `hojasCompletas` opcional en el formulario, con valor de texto `true` o `false`. |
| `obtenerCuadernilloFase1` | `hojasCompletas` booleano y `valoracionPorResultado` obligatoria y anulable. Dentro del desglose, `puntajeMaximo`, `subtotal` y los valores por ítem `resultadoEsperado`, `resultadoLeido`, `puntajeMaximo`, `puntos` y `evidencia` son anulables. `puntajeEstimado` conserva el total anulable. |

Fragmento de un detalle sin datos personales. Un único ítem legible e incorrecto con escala completa da total cero.

```json
{
  "hojasCompletas": true,
  "puntajeEstimado": 0,
  "valoracionPorResultado": {
    "referenciaVersion": "82e97ac5-d109-4490-9ec2-b5e008d95b2a",
    "cuadernilloVersion": 2,
    "puntajeMaximo": 2,
    "items": [
      {
        "ejercicioId": "081d4685-a280-4bc7-a9a4-73dd12229322",
        "ejercicio": "3b",
        "estado": "INCORRECTO",
        "motivo": "El resultado difiere del esperado.",
        "resultadoEsperado": "1/2",
        "resultadoLeido": "x=1",
        "puntajeMaximo": 2,
        "puntos": 0,
        "evidencia": { "pagina": 1, "paso": 2 }
      }
    ],
    "subtotal": { "puntos": 0, "puntajeMaximo": 2 }
  }
}
```

## Verificación

| Comando | Resultado |
| --- | --- |
| `npm test` con Typst `0.15.1` | 86/86 en 22 archivos. |
| `npm run test:e2e -- --no-file-parallelism --silent` con Typst `0.15.1` | 53/53 en siete archivos. Incluye migraciones, idempotencia, revisión de referencia, parcial, PDF, SSE y control de acceso. |
| `npm run lint` | Salida 0 y un aviso preexistente en el validador de pruebas OpenAPI. |
| `npm run openapi:export` y `npm run openapi:check` | Correctos. Ambos incluyen `npm run build`. |
| `npm run contract:check` en Angular | El generador procesó `0.4.0`. La comprobación comparó los tipos generados con el archivo actual y lo encontró desactualizado. Regenerar en el checkout de Frontend antes de integrarlo. |

La prueba HTTP usó Nest, SQLite, el worker de comparación, Typst y el flujo de descarga reales. Identidad, transcripción, solución de referencia y almacenamiento de objetos usaron dobles locales. Los cuatro ítems produjeron correcto, incorrecto, pendiente por duda e inconcluso. El subtotal cambió de `3/5` a `3/6` en la versión confirmada con todas las hojas. El PDF descargado coincidió con HTTP en valores, versión y anclas. También se verificó una compilación local de 75 filas en 11 páginas A4 numeradas. La tabla continuó durante tres páginas con encabezados repetidos. Se revisaron visualmente el detalle y la continuación.

Para reproducir desde el diff, instalar dependencias, aplicar migraciones a una SQLite de prueba y ejecutar `npm run openapi:check`. Para los recorridos PDF de las suites, establecer `TEST_TYPST_BIN` con la ruta a Typst antes de lanzar las pruebas.

## Pendientes de integración y aceptación

La aceptación académica con el cuadernillo real requiere identificar la copia anonimizada validada y conseguir la referencia y valoración docente independientes por ítem cuando existan. En `real-test/` se encontraron tres fotos y el enunciado, sin un juego de copias identificable como anonimizado. La valoración global registrada de `15,7/21` no identifica máximos ni decisiones por ítem. La evidencia anterior del ejercicio 5 documenta dos ramas, pero la continuidad global queda fuera del evaluador racional actual. Esta implementación se verificó con material sintético y no realizó llamadas externas con el examen real. [Evidencia de 5.1](fase-01-5.1.md)

Quedan la integración Angular sobre el contrato generado y la aceptación integrada de 5.3 por el orquestador.

## Correcciones de la revisión

- Una línea posterior atribuible al mismo objetivo con valor diferente o indeterminado deja pendiente el ítem con el ancla de esa línea. Las igualdades simples reconocen la variable o la llamada de función en cualquiera de sus dos lados. La comprobación recorre el orden de página y el orden de lectura del checkpoint dentro de cada página. Una duda sin etiqueta se asocia tentativamente con el ítem activo en esa secuencia. Su evidencia incluye `ejercicio: "Sin identificar"` para que el consumidor pueda localizar la línea original.
- Toda entrada usada como `clavePadre` funciona como agrupador. La confirmación de un criterio para esa entrada devuelve `400 SOLICITUD_INVALIDA`. Sus pasos y observaciones siguen visibles. El cálculo excluye el agrupador aunque una versión provisional anterior ya contenga un criterio para él.
- El checkpoint admite `LIMITE_VISIBLE` en el último paso legible si el manuscrito muestra un límite físico del desarrollo. Con todas las hojas confirmadas y el objetivo aún sin resolver, permite valorar como inconcluso un desarrollo que se detuvo en `2x=6` sin declaración escrita de abandono. Un cierre ambiguo sigue pendiente. Los casos con declaración literal conservan su comportamiento.
- El comparador por pasos devuelve únicamente `model` y `observations`. El worker añade por separado el resultado del evaluador determinista antes de la transición transaccional a PDF. El fixture de `.env` escribe la ruta entre comillas y conserva un comentario al final de la línea, incluso cuando la ruta contiene `#`.

### Contrato de esta ronda

OpenAPI **`0.4.1`**. SHA-256 **`F2FB4F928133CD01D9498724B970C9B332D08AC4081084F7B9BA420F5C961025`**. `objetivo` usa un `oneOf` con tres objetos cerrados. `VALOR` lleva su discriminante, `VARIABLE` exige además `nombre`, y `FUNCION` exige `nombre` y `argumento`. Se usa el mismo esquema en la confirmación y las salidas de referencia, incluida la referencia comparada del cuadernillo. [Contrato generado](../../contracts/openapi.json)

Angular ya tenía tipos locales de `0.4.0`. Al probar el nuevo contrato, su editor produjo dos errores por acceder a `nombre` y `argumento` sin comprobar el discriminante, y uno por construir la unión con campos opcionales. Con la lectura y la construcción de cada variante según `tipo`, pasaron la generación y la comprobación TypeScript en memoria. El repositorio de Frontend se dejó a cargo de su equipo para aplicar esos cambios y regenerar los tipos. En el editor, detectar agrupadores con las `clavePadre` de la versión para presentar la confirmación en sus incisos.

La extracción del PDF sintético confirma estimación y subtotal `2/2` cuando solo puntúa `3a`, con la observación del agrupador `3` conservada. La prueba HTTP comprueba el rechazo del criterio del padre, el puntaje del inciso y los mismos datos en el compilador del informe. Pasaron 94/94 unitarias y 54/54 E2E con Typst. Build, `openapi:export`, `openapi:check` y lint pasaron con el aviso preexistente del validador de pruebas. La prueba del fixture pasó también bajo un directorio temporal que contiene `#`. Esta ronda mantiene pendientes 5.3 y la prueba con el material real anonimizado.

## Corrección de la ronda 3

El cambio está aplicado en el árbol real de `aplicacion/backend` sobre `00d788e`. El parche incremental contiene el evaluador y sus regresiones. Parte del blob `a0c72fa44196e0c6ee1756ffae13c18e8a2f68fb` observado por el reviewer y lo actualiza a `f65f9e54431d2c1d5ab3efef46a2679859e7f7c1`. [Parche de la ronda 3](puntaje-por-resultado-ronda-3.patch)

El evaluador ignora el espaciado de LaTeX al reconocer el objetivo y conserva la línea original en la evidencia. Los cierres posteriores `x\,=2` y `x\,=\sqrt{2}` dejan pendiente la valoración de `x=1`. Una llamada a la misma función con argumento indeterminado también deja pendiente el ítem. Una llamada con argumento comprobado distinto permite conservar la valoración original.

Una respuesta posterior «Sin identificar» puede motivar revisión del objetivo activo. El ancla conserva la etiqueta original. La asociación tentativa por sí sola no basta para emitir puntos. El comentario sin marca `\text{Fin}` permite conservar el `2/2` de la respuesta escalar anterior. Una respuesta posterior marcada que el evaluador no pueda comprobar deja el ítem pendiente.

Las regresiones pasan después de reproducir los fallos en el árbol anterior. También se verificaron las cinco filas de la ronda 3 y dos controles sobre el evaluador compilado. El OpenAPI sigue en `0.4.1` con el mismo SHA-256. La aceptación integrada 5.3 sigue abierta.

Pasaron 101/101 unitarias, 54/54 E2E con Typst 0.15.1, build y `openapi:check`. Lint conservó el aviso previo del validador de pruebas. El enlace de WinGet a Typst devolvió `EPERM` al ejecutar el compilador desde Node. Las suites pasaron al usar el binario directo. El parche se verificó en ambos sentidos contra las copias anterior y actual.

## Seguimiento de la ronda 3

La corrección está en el árbol real de `aplicacion/backend` sobre `00d788e`. El parche incremental parte del blob `f65f9e54431d2c1d5ab3efef46a2679859e7f7c1` confirmado por el reviewer. El evaluador corregido tiene el blob `af6ff8bf16429e18da123d9135cc787cd10a64eb`. Se comprobó el parche contra ambos árboles. [Parche de seguimiento](puntaje-por-resultado-ronda-3-seguimiento.patch)

Las formas `≠`, `\neq` y `\ne` se comparan como exclusiones. Si la línea posterior excluye el valor verificado del mismo objetivo, la valoración queda pendiente con el ancla original de esa línea. Una exclusión compatible como `x≠2`, o una línea sobre otra variable, conserva el `2/2` de `x=1`. El comentario sin marca `Fin` se trata igual que `\text{Fin}`. Una marca de respuesta o un valor fuera del dominio racional lleva la línea a revisión.

Se reprodujeron cinco fallos antes del cambio. Las ocho regresiones nuevas pasan e incluyen la validación de la transcripción. El evaluador compilado se contrastó con ocho entradas controladas. El OpenAPI `0.4.1` conserva el SHA-256 `F2FB4F928133CD01D9498724B970C9B332D08AC4081084F7B9BA420F5C961025` y Angular pasó `contract:check` con esa publicación. Siguen pendientes 5.3 y la aceptación con el cuadernillo real anonimizado.

Pasaron `npm test` (109/109), `npm run test:e2e -- --no-file-parallelism --silent` (54/54) con Typst 0.15.1, build y `openapi:check`. Lint conserva el aviso preexistente del validador de pruebas.

## Escala global en el PDF

Entrega para el orquestador desde `E:/Portafolio/arquitectura_proyecto_grado/documento_proyecto_de_grado/aplicacion/backend`, rama `main`, SHA `00d788ea02e22cc5e47be1ad038c86cecaf4b985`. Al inicio, `main` estaba un commit por delante de `origin/main`, el índice estaba vacío y el árbol contenía el diff local del incremento con OpenAPI `0.4.1`. El parche se aplica sobre ese árbol de revisión. [Parche incremental](escala-global-pdf.patch)

El PDF muestra «Escala del examen» en una línea propia. Cuando se dispone del desglose, esta línea toma su máximo global persistido, incluido `null`. Para informes sin desglose utiliza la escala de los datos del examen. La estimación conserva el formato `0 / 10` para un cero válido y la leyenda de revisión cuando está pendiente. Windows denegó la edición de `report.typ`. Nest empaqueta `review-report.typ` y el adaptador compila esa plantilla. El archivo previo quedó en el árbol por esa restricción y ya no forma parte del build. Las descargas existentes siguen sirviendo los PDF almacenados. [Plantilla de compilación](../../src/modules/reports/infrastructure/review-report.typ) · [Prueba HTTP](../../test/booklets-pipeline.e2e-spec.ts)

### Comparación del mismo cuadernillo

El fixture sintético recorrió Nest, SQLite, el worker de Backend, Typst CLI 0.15.1 y la descarga HTTP. Usó dobles de identidad, transcripción, proveedor de referencia y almacenamiento de objetos. La compilación de evidencia usó una identidad de prueba ficticia. Se extrajo el texto del PDF descargado y se inspeccionó visualmente la primera página A4.

| Dato | GET `obtenerCuadernilloFase1` | PDF descargado |
| --- | --- | --- |
| Escala global | `puntajeMaximo: 10` y `valoracionPorResultado.puntajeMaximo: 10` | Escala del examen de 10 puntos en una línea propia |
| Total | `puntajeEstimado: null` | Estimación orientativa pendiente |
| Subtotal | `3/6` | Subtotal de ítems valorados `3 / 6` |
| Puntos por ítem | `1` correcto, `3/3`. `2` incorrecto, `0/2`. `3a` pendiente con máximo `4`. `3b` inconcluso, `0/1`. | Las cuatro filas coinciden, con cero y pendiente diferenciados |
| Versiones y anclas | Versión de cuadernillo `2`, UUID de la referencia comparada y evidencia en página `1`, paso `1` para los cuatro ítems | Mismo número, UUID y cuatro anclas |

El titular obtuvo `200 application/pdf` y `Cache-Control: no-store`. Una sesión ajena obtuvo `404`. Los controles sintéticos compilados con Typst mostraron `0 / 10` con escala persistida de 10 frente a un dato de examen de 100, «No definida» con escala persistida nula frente a ese mismo dato de 100 y escala de 100 al omitir el desglose. La prueba de historial confirmó que el PDF ya almacenado conserva sus bytes y se sigue descargando.

`npm run openapi:check` incluyó un build y verificó que el contrato conserva la versión `0.4.1`, las 25 operaciones y el SHA-256 `F2FB4F928133CD01D9498724B970C9B332D08AC4081084F7B9BA420F5C961025`. Pasaron `npm test` (110/110), `npm run test:e2e -- --no-file-parallelism --silent` (54/54) y `tsc --noEmit`. Las suites usaron el binario directo de Typst 0.15.1. Lint conserva el aviso preexistente del validador de pruebas. Se verificó el parche en ambos sentidos. La aceptación de 5.3 y el cotejo con el cuadernillo real anonimizado y la valoración docente independiente siguen pendientes.

## Correcciones de la revisión preventiva

Se aplicaron en el Backend real sobre `main`, base `00d788e`, con el resto del incremento en el árbol local. El evaluador de esta ronda tiene blob `d5f62c4253fc773c27fd77046bf556f40b62ba4c`. El parche incremental y su reverso pasaron `git apply --check` contra las copias respectivas. [Parche incremental](puntaje-por-resultado-revision-preventiva.patch) · [Revisión](../revisiones/2026-12-12-puntaje-por-resultado-revision-preventiva.md)

- La lectura de la referencia y la asociación de pasos para el puntaje usan la misma normalización. `3b`, `3 (b)` y `3.b` identifican el mismo inciso. Se conserva el identificador ya guardado al leer la referencia. Una corrección posterior bajo «Sin identificar» o un rótulo ambiguo puede dejar pendientes los ítems plausibles. El ancla conserva página, paso y rótulo de origen. La asociación tentativa por sí sola no emite puntos.
- El evaluador clasifica cada línea una vez antes de buscar correcciones o declarar un ítem inconcluso. `Fin` y su variante LaTeX se reconocen como comentarios inequívocos. `\text{Respuesta final: 2}` y una expresión como `\sqrt{2}` requieren revisión cuando pueden cambiar el resultado. Un límite visible con hojas confirmadas puede producir cero si no hay otra respuesta plausible.
- Un reenvío con las mismas hojas y una nueva clave devuelve el cuadernillo anterior después de publicar otra versión de referencia. El reintento de un informe emitido devuelve `409 REINTENTO_NO_DISPONIBLE`. La prueba HTTP verifica ambos resultados y que el informe previo conserva sus bytes. Para el piloto, confirmar los criterios antes de empezar el lote. Una reevaluación eventual necesita una acción explícita sobre las mismas hojas y la referencia elegida que conserve el informe anterior.
- Windows denegó retirar `report.typ`. `review-report.typ` es la única plantilla empaquetada en `dist/`. Compilé con Typst real desde ese artefacto y cotejé en un PDF sintético el inciso pendiente, su etiqueta original y ancla, los puntos independientes y el subtotal. El retiro físico de la plantilla anterior queda pendiente.

El OpenAPI conserva `0.4.1` y el SHA-256 `F2FB4F928133CD01D9498724B970C9B332D08AC4081084F7B9BA420F5C961025`. Las regresiones emplean entradas controladas. Sigue pendiente cotejar un cuadernillo real anonimizado con su lectura y valoración docente independiente por ítem, y cerrar 5.3.

Pasaron `npm test` (118/118), `npm run test:e2e -- --no-file-parallelism --silent` (54/54) con Typst real, `tsc --noEmit`, el build incluido en `openapi:check` y `contract:check` de Angular. Lint conserva el aviso previo del validador de pruebas.

## Identidad de incisos en las observaciones

La corrección está en el Backend real sobre `main`, base `00d788e`. El parche incremental pasó `git apply --check` en ambos sentidos. Windows denegó la edición directa de `arithmetic-comparator.ts` y de `booklet-pipeline.sqlite.repository.ts`. El worker aplica `exerciseIdentity` al consolidar la numeración de los pasos y al preparar las referencias y pasos que recibe el comparador. Antes de guardar una observación recupera el rótulo, la página y el paso originales. El cálculo aritmético del comparador se sigue usando. Los cuadernillos ya consolidados conservan los anclajes persistidos. [Parche incremental](puntaje-por-resultado-observaciones-incisos.patch) · [Adaptación del worker](../../src/modules/booklets/application/booklet-step-identity.ts) · [Revisión](../revisiones/2026-12-13-puntaje-por-resultado-seguimiento-preventivo.md)

En el caso sintético, `3a`, `3 (a)` y `3.a` con `x=3` obtuvieron `2/2` sin observación sobre el paso equivalente. El error numérico real del inciso siguió anclado al paso 2, aun al cambiar de rótulo dentro de la hoja. `3 (a/b)` recibió revisión explícita por rótulo ambiguo con su ancla original. La sección de observaciones extraída de los tres PDF descargados con Typst real coincidió con los GET. Se usaron datos de prueba, Nest y SQLite reales y dobles de identidad, referencia, transcripción y almacenamiento.

El OpenAPI `0.4.1` conserva el SHA-256 `F2FB4F928133CD01D9498724B970C9B332D08AC4081084F7B9BA420F5C961025`. Siguen pendientes 5.3, el cotejo con el cuadernillo real anonimizado y el acuerdo sobre la reevaluación de informes emitidos.

Pasaron `npm test` (118/118), `npm run test:e2e -- --no-file-parallelism --silent` (54/54) con Typst real, `tsc --noEmit`, build, `openapi:check` y `contract:check` de Angular. Lint conserva el aviso preexistente del validador de pruebas.
