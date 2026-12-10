# Magnalia · Backend 5.1 · Integración de cuadernillos e informes

Rama `main` del backend real, base `8a32136`. La integración registra las migraciones 010 y 011, monta Informes en Nest, conecta el generador y el almacenamiento privados, y habilita el consumo de ambas colas. El worker comprueba la reconciliación en cada vuelta y consulta ambas colas antes de decidir si debe esperar.

## Archivos de la entrega

- Registro y pruebas de migración en `src/database/migrator.ts` y `src/database/migrator.spec.ts`.
- Módulos y proceso de trabajo en `src/app.module.ts`, `src/modules/cuadernillos/cuadernillos.module.ts` y `src/worker.main.ts`.
- Empaquetado y arranque en `nest-cli.json`, `README.md` y `.env.example`.
- Pruebas HTTP actualizadas en `test/cuadernillos-pipeline.e2e-spec.ts`, `test/informes.e2e-spec.ts` y `test/procesar-cuadernillos.e2e-spec.ts`.
- Contrato generado en `contracts/openapi.json`. `.gitignore` habilita este documento de entrega.

## Comandos y comprobaciones

| Verificación | Resultado |
| --- | --- |
| `npm run build` | Correcto. La plantilla quedó en `dist/modules/informes/infrastructure/informe.typ`. |
| `npm run lint` | Correcto. |
| `npm test` | 80 pruebas en 21 archivos con `TEST_TYPST_BIN` configurado. |
| `npm run test:e2e` | 46 pruebas en 7 archivos. Las pruebas aíslan identidad y simulan dependencias externas según el escenario. |
| `npm run db:migrate`, SQLite temporal vacía | Aplicó 001–011 en orden. La repetición omitió las 11. |
| `npm run db:migrate`, SQLite temporal poblada en 009 | Aplicó 010 y 011, conservó inscripción, examen, cuadernillo, trabajo y objeto. La repetición omitió las 11. `foreign_key_check` quedó vacío. |
| `npm run openapi:export` y `npm run openapi:check` | Correctos. Publicaron y verificaron el contrato de 23 operaciones. |

## OpenAPI para 5.2

SHA-256 de [contracts/openapi.json](../../contracts/openapi.json) `7E9A272EC116D6F6B81117D9A50AD0F95030B63042E2491F3BFB489AE4AAEAA1`. Comparé los objetos completos de las 22 operaciones previas y sus esquemas y seguridad contra `8a32136`. La operación `descargarInformeFase1` y `ErrorFase1` coinciden con el congelado `0.2.1`.

## Preparación del recorrido real

Se ejecutaron `node dist/main.js` y `node dist/worker.main.js` con una SQLite temporal compartida y un bucket privado de MinIO aislado. Las sesiones docente de prueba se prepararon en la SQLite temporal. El ingreso con Google institucional corresponde a 5.3.

El enunciado de Cálculo I se copió sin metadatos de autor ni adjuntos. Las tres fotos se volvieron a codificar como JPEG. Se cubrieron las identificaciones de las hojas 1 y 3. La variante ilegible añade una máscara sobre el cierre manuscrito de la columna `x=3` de la hoja 3. Se revisaron visualmente las copias antes del envío. Los originales y las copias se conservaron fuera del diff.

## Resultados del recorrido con dependencias reales

- MinIO Chainguard escuchó en loopback y el bucket temporal carecía de una política pública. Se comprobó `409 INFORME_PENDIENTE` para el titular y `404 RECURSO_NO_ENCONTRADO` para el docente ajeno en las dos variantes pendientes.
- El worker compilado reclamó la referencia y los cuadernillos. La reconciliación retiró un objeto pendiente cuando ambas colas tenían trabajo. Se interrumpió el worker durante la transcripción después de guardar la página 1. Al vencer el lease, otro proceso completó las páginas 2 y 3 conservando intacto el checkpoint de la página 1.
- Se indujo `COMPILACION_FALLIDA` en ambas versiones indicando una ruta inexistente en `TYPST_BIN`. El reintento HTTP devolvió `202` desde `GENERANDO_PDF`. La transcripción y la comparación persistidas coincidieron antes del fallo y después del reintento.
- Durante un PUT real de informe se venció deliberadamente la reserva del worker en la SQLite temporal. El intento quedó `DESCARTADO` y su objeto quedó sin vínculo. La primera pasada de reconciliación retiró el PDF del bucket y la segunda marcó su reserva `ELIMINADO`. Las dos descargas confirmadas siguieron disponibles.
- Typst CLI `0.15.1` generó ambos PDFs con la plantilla de `dist/`. El titular descargó `200 application/pdf` con `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` y `attachment; filename="informe-cuadernillo-<id>-v<version>.pdf"`. Los informes tenían 9 páginas y mostraban el encabezado y la leyenda de estimación pendiente. La SQLite final pasó `foreign_key_check`.

## Variantes del examen real

Gemini `gemini-4-hydrogen` resolvió la referencia y transcribió las tres páginas de cada variante. La referencia del inciso 5 produjo `a=-5` y `b=-16`. Al sustituir estos valores se obtiene `-1` para `x=-3` y `-31` para `x=3`. El máximo registrado fue 20.

| Variante | Salida relevante | Resultado |
| --- | --- | --- |
| Legible | Hoja 3, ejercicio `5`. Gemini conservó `-1=-1` en los pasos 13 y 27. El 13 sigue a la expresión de `F(-3)` y el 27 a la de `F(3)`. La secuencia conserva el contexto de ambas columnas. | El comparador emitió `PROCEDIMIENTO_POR_REVISAR` en ambos cierres con el motivo de ejercicio sin asociación. La versión 1 quedó `LISTO` con `puntajeEstimado: null` y un PDF de 103 563 bytes. |
| Ilegible | Hoja 3, ejercicio `5`. Gemini conservó el cierre izquierdo en el paso 13. El paso 25 conserva `F(3)` y después la salida pasa a las conclusiones. Se omitió el cierre cubierto y no apareció un paso `DUDOSA` que correspondiera a ese fragmento. | Se registraron dudas en otros pasos y siguieron apareciendo observaciones de los pasos legibles con sus anclas. La versión 2 quedó `LISTO` con `LECTURA_DUDOSA`, `puntajeEstimado: null` y un PDF de 104 418 bytes. |

### Hallazgos de la aceptación académica

- La referencia se guardó como `Ejercicio 5: Continuidad de función a trozos en todo R` y el manuscrito como `5`. [El comparador](../../src/modules/cuadernillos/application/comparador-aritmetico.ts) deja el sufijo descriptivo en la clave de referencia. Por eso derivó ambos cierres a una revisión genérica y el error de la columna `x=3` quedó sin una observación específica. En las dos variantes hubo observaciones de procedimiento y dudas. El recuento de `ERROR_SUSTENTADO` fue cero.
- Quedó sin acreditar el anclaje de una `DUDA_DE_LECTURA` en el cierre oculto. El PDF y la incidencia de lectura dudosa se sostuvieron con otras dudas de la transcripción.
- En 5.2 queda regenerar los tipos de Angular con el SHA publicado y comprobar la descarga desde el navegador contra Nest. El ingreso institucional queda en 5.3.

## Revalidación de los hallazgos del inciso 5

La comparación asocia el número de ejercicio con su título descriptivo, conserva los subincisos y deriva a revisión las claves de referencia ambiguas. Para una igualdad numérica de cierre usa el punto explícito del mismo paso o del paso anterior de la misma hoja y ejercicio. Si la rama solo consta como contexto del transcriptor, el sistema pide revisar la asociación. La transcripción de Gemini conserva cada columna y representa un renglón cubierto con `DUDOSA` y `latex: null` en la posición donde aparece. El punto de evaluación se conserva de forma interna para redactar la duda. [Comparador y regresiones](../../src/modules/cuadernillos/application/comparador-aritmetico.spec.ts) · [Transcriptor](../../src/modules/cuadernillos/infrastructure/gemini-transcriptor.adapter.ts)

### Recorrido con dependencias reales

Se enviaron nuevamente las dos variantes anonimizadas a `gemini-4-hydrogen`. La API y el worker compilados usaron SQLite temporal, un bucket MinIO privado y Typst CLI `0.15.1`. El modelo redactó la referencia y leyó el manuscrito. De la referencia el backend tomó `a=-5`, `b=-16` y las expresiones `-3a+b` y `3a+b`. La aritmética exacta del backend produjo respectivamente `-1` y `-31`. El máximo de 20 se fijó al dar de alta el examen. La estimación de ambas variantes fue `null`.

| Variante | Transcripción en la hoja 3, inciso 5 | Detalle HTTP y PDF de Typst |
| --- | --- | --- |
| Legible, versión 1 | Gemini conservó `-1=-1` después de `F(-3)` en el paso 16 y después de `F(3)` en el paso 31. | El cierre izquierdo quedó sin observación. El paso 31 registró `ERROR_SUSTENTADO` con «En la rama x=3, el cierre escrito da -1. La evaluación de referencia da f(3) = -31». |
| Ilegible, versión 2 | Gemini conservó la línea de `F(3)` en el paso 30. El cierre cubierto quedó como `DUDOSA` y `latex: null` en el paso 31, antes de las conclusiones. | La observación `DUDA_DE_LECTURA` del paso 31 ubica la duda en la rama `x=3`. El detalle tiene `LECTURA_DUDOSA` y conserva 65 observaciones de procedimiento sobre pasos legibles. |

Las dos lecturas produjeron otra duda en el paso 29 de la misma rama. La comprobación del cierre cubierto usó el paso 31, que sigue a `F(3)` en ambas lecturas y contiene la igualdad solo en la versión legible. Las dos fichas quedaron en `LISTO`. Se cotejaron las anclas de transcripción y observación entre SQLite, el GET de detalle y el texto extraído de ambos PDF con PyMuPDF.

Antes de procesar, el titular recibió `409 INFORME_PENDIENTE` y un docente ajeno recibió `404 RECURSO_NO_ENCONTRADO`. Después, el titular descargó ambos informes con `200 application/pdf`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` y el nombre con el ID y la versión correspondiente.

### Comprobación desde Angular para 5.2

Se sirvió el build de Angular desde Nest. Para el cotejo se clonó la SQLite temporal y se restauraron sus nueve objetos en otro bucket privado, comprobando tamaño y SHA-256. Chromium `158.0.8127.108` mostró las dos observaciones del paso 31. En 390 px se abrió la hoja 3 por toque y en 1366 px se abrió con Enter. En las cuatro combinaciones el foco llegó a la hoja 3 y el navegador descargó el PDF de la versión esperada con los mismos bytes generados durante el procesamiento.

El panel Angular aún muestra «Solución de referencia del ejercicio no disponible» para la etiqueta descriptiva de este inciso. La observación localizada sí llega desde Nest y aparece en pantalla. Para el cierre de 5.2 queda alinear la clave del panel con la que usa el backend y repetir el contraste con el desplegable de la referencia. [Panel de observaciones](../../../frontend/src/app/features/examenes/ui/observaciones-revision-panel/observaciones-revision-panel.component.ts)

### Comprobaciones automatizadas

- `npm run build` y `npm run lint` pasaron.
- `npm test` pasó 82 pruebas en 21 archivos. Se repitió también el comparador compilado sobre la primera salida guardada de Gemini. El paso 27 de esa salida señaló `x=3` y el paso 13 conservó el cierre válido de `x=-3`.
- `npm run test:e2e` pasó 46 pruebas en 7 archivos. El doble de transcripción comprueba que se publique una duda localizada y que el detalle conserve el esquema congelado.
- `npm run openapi:check` verificó las 23 operaciones. SHA-256 para 5.2 `7E9A272EC116D6F6B81117D9A50AD0F95030B63042E2491F3BFB489AE4AAEAA1`.

## Corrección de falsos positivos del 10 de diciembre

Se reprodujeron los dos hallazgos sobre `main` con base `8a32136` y se dejaron los cambios del comparador en el árbol de trabajo. [Seguimiento del reviewer](../revisiones/2026-12-10-backend-5-1-seguimiento.md)

| Entrada | Resultado verificado |
| --- | --- |
| `F(3)=3a+b`, seguida del cálculo auxiliar `3×(−5)=−15` y la evaluación explícita `F(3)=−31`. | El cálculo auxiliar queda en `PROCEDIMIENTO_POR_REVISAR` y la evaluación explícita coincide con la referencia. Una afirmación falsa como `3×(−5)=−16` sigue siendo `ERROR_SUSTENTADO` por su propia aritmética. |
| Referencia `f(3)=3a+b=−1`, con `a=−5` y `b=−16`. Evaluación del estudiante `F(3)=−31`. | El comparador calcula `−31` para `3a+b`, encuentra la cifra incompatible `−1` en la misma cadena y deriva ese punto a revisión por falta de una evaluación inequívoca. |

El punto de la columna y la proximidad entre pasos sirven para ubicar el procedimiento. Para marcar un error de cierre, el comparador exige una evaluación explícita o una igualdad de valores que continúe la comprobación manuscrita entre la función y su límite con una conclusión de continuidad. Las igualdades ambiguas quedan para revisión. Los miembros calculables de las evaluaciones de referencia se cotejan entre sí con la aritmética exacta existente. [Comparador](../../src/modules/cuadernillos/application/comparador-aritmetico.ts) · [Pruebas de regresión](../../src/modules/cuadernillos/application/comparador-aritmetico.spec.ts)

Se volvió a ejecutar el comparador compilado y el validador de la aplicación con las salidas reales de Gemini ya guardadas. En la variante legible se aceptó el cierre de `x=−3` y se conservó `ERROR_SUSTENTADO` para `x=3`, hoja 3, paso 31. La captura legible inicial dio el mismo resultado en su paso 27. En la variante ilegible se conservó `DUDA_DE_LECTURA` en la hoja 3, paso 31, y `puntajeEstimado: null`. Esta revalidación reutilizó las salidas guardadas. La llamada a Gemini y la generación de PDF con MinIO y Typst corresponden al recorrido real documentado en la sección anterior.

- `npm test -- comparador-aritmetico` reprodujo los dos fallos antes del cambio y pasó las cinco pruebas después.
- `npm run lint`, `npm test` (84 pruebas), `npm run test:e2e` (46 pruebas) y `git diff --check` pasaron.
- `npm run openapi:check` compiló Nest y validó el contrato de 23 operaciones con el mismo SHA-256. `npm run contract:check` pasó en Angular.
