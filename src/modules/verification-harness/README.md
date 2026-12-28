# Verification Harness · Magnalia

Este módulo se ejecuta dentro del backend. El [worker de cuadernillos](../booklets/application/booklet-pipeline.service.ts) le entrega páginas para lectura o datos académicos para comparación. Sus dos adaptadores se registran en [BookletsModule](../booklets/booklets.module.ts). La guía local opcional se conserva en `verification-harness-guide/`, fuera de Git y de la imagen de producción.

## Qué recibe el modelo

| Momento | Fuente | Dónde se usa |
| --- | --- | --- |
| Lectura de una hoja | [Instrucción de transcripción](context/transcripcion.md) | [Lector de visión](infrastructure/gemini-transcriber.adapter.ts), común a las dos variantes |
| Comparación A | [Instrucción de comparación](context/comparacion.md) | [Comparador de texto](infrastructure/gemini-booklet-evaluator.adapter.ts), versión del worker |
| Comparación B | A más el [contexto de revisión](context/revision.md), [continuidad](skills/01-continuidad.md), [fidelidad](skills/02-fidelidad.md) y [retroalimentación](skills/03-retroalimentacion.md) | Solo [prueba local](evaluation/variants.ts), pendiente de evaluación |

Los archivos de contexto y las tres habilidades contienen texto que puede recibir un modelo. Mantén las explicaciones de diseño, planes, diagnósticos, material reservado y conversaciones en sus lugares respectivos. El [cargador](infrastructure/load-instruction.ts) conserva el formato histórico del lector y mantiene los párrafos del comparador. La comparación da prioridad a la incertidumbre decisiva antes de juzgar una respuesta legible. La compilación copia exclusivamente los dos archivos activos.

## Leer el código

1. El [contrato](application/ports/verification.port.ts) separa lectura, comparación y resultado valorado.
2. El [ordenamiento](domain/harness-step-ordering.ts) reúne las hojas y mantiene la identidad de los pasos.
3. La [comparación](application/compare-booklet-results.ts) decide si hay texto legible y valida las observaciones.
4. La [valoración](domain/result-assessment.ts) valida la evidencia y calcula la propuesta de puntos. El modelo sigue interviniendo en el juicio matemático de esta fase.

Desde la raíz del backend, `npm run build` seguido de `npm run harness:instructions` muestra las instrucciones sin datos del estudiante. `npm run harness:check` verifica el artefacto y la diferencia entre A y B. El protocolo con cuadernillos se encuentra en la copia local de `verification-harness-guide/evaluacion.md`. La prueba solo comprueba los enlaces de la guía cuando la carpeta está presente.
