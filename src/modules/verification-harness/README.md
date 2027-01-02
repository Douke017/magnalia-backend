# Verification Harness · Magnalia

Módulo hexagonal del backend que ejecuta la transcripción ciega por página y la evaluación matemática particionada por familia de ejercicio. El [worker de cuadernillos](../booklets/application/booklet-pipeline.service.ts) consume sus casos de uso e inyecta sus dos adaptadores en [BookletsModule](../booklets/booklets.module.ts).

## Contexto y habilidades activas en producción

| Etapa | Instrucciones compuestas | Adaptador |
| --- | --- | --- |
| Transcripción por hoja | [transcripcion.md](context/transcripcion.md) (bloques visuales + coordenadas `box2d`) | [GeminiTranscriberAdapter](infrastructure/gemini-transcriber.adapter.ts) |
| Comparación por familia | [comparacion.md](context/comparacion.md) + [01-continuidad.md](skills/01-continuidad.md) + [02-fidelidad.md](skills/02-fidelidad.md) + [03-retroalimentacion.md](skills/03-retroalimentacion.md) | [GeminiBookletEvaluatorAdapter](infrastructure/gemini-booklet-evaluator.adapter.ts) |

El [cargador de instrucciones](infrastructure/load-instruction.ts) preserva la estructura de párrafos Markdown (`\n\n`) y ensambla en orden explícito el contexto base y las tres habilidades modulares. Cada familia recibe el contexto compartido de la asignatura (`asignatura` y `rubrica` verificada por `SHA-256` desde Cloudflare R2) al inicio del prefijo para aprovechar la caché implícita del proveedor, seguido de los `elementosCompetencia`, `enunciadoPadre`, `referencia` (con `enunciado`) y `transcripcionEstudiante` exclusivos de esa familia.

## Responsabilidades de dominio (`domain/`)

1. [Normalizador de pasos](domain/step-normalizer.ts): sanea expresiones LaTeX, marcas de cierre y regiones normalizadas `0..1000`.
2. [Guarda de continuidad](domain/page-continuity-guard.ts): detecta colisiones de numeración al cambiar de página y distingue etapas ordinales consecutivas.
3. [Particionador por familia](domain/exercise-partitioner.ts): fuente única de verdad para aislar familias de ejercicios tanto en la evaluación concurrente como en las tarjetas del informe PDF Typst.
4. [Anclaje de observaciones](domain/pipeline-evidence.ts) y [valoración determinista](domain/result-assessment.ts): verifican integridad de citas, lecturas dudosas posteriores y cálculo exacto `NUMERIC(6,2)` sin delegar aritmética al modelo.
