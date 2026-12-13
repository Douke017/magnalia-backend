#let data = json("data.json")

#set page(paper: "a4", margin: 19mm, numbering: "1")
#set text(font: "Libertinus Serif", lang: "es", size: 11pt)
#set par(justify: false)

#let formula-parts(parts) = parts.map(part => {
  if part.kind == "symbol" {
    symbol(part.value)
  } else if part.kind == "text" {
    text(part.value)
  } else if part.kind == "group" {
    formula-parts(part.value)
  } else if part.kind == "delimited" {
    math.lr(formula-parts(part.value))
  } else if part.kind == "fraction" {
    math.frac(formula-parts(part.numerator), formula-parts(part.denominator))
  } else if part.kind == "root" {
    math.sqrt(formula-parts(part.value))
  } else if part.kind == "scripts" {
    let sup = part.at("sup", default: none)
    let sub = part.at("sub", default: none)
    math.attach(
      formula-parts((part.base,)),
      t: if sup != none { formula-parts(sup) },
      b: if sub != none { formula-parts(sub) },
    )
  } else {
    math.mat(
      delim: part.delimiter,
      ..part.rows.map(row => row.map(formula-parts)),
    )
  }
}).join()

#let formula(datum) = {
  if datum == none {
    [Fragmento ilegible.]
  } else if datum.kind == "literal" {
    [LaTeX original: #text(datum.value)]
  } else {
    math.equation(formula-parts(datum.items))
  }
}

#let categories = (
  PROCEDIMIENTO_POR_REVISAR: "Procedimiento por revisar",
  ERROR_SUSTENTADO: "Error sustentado",
  DUDA_DE_LECTURA: "Duda de lectura",
)

#align(center)[
  #text(size: 16pt, weight: "bold")[Informe de revisión docente (estimación orientativa no oficial)]
]

*Examen:* #data.exam.title \
*Materia:* #data.section.subjectCode #data.section.subjectName \
*Paralelo:* #data.section.designation · #data.section.termPeriod \
*Estudiante:* #data.student.name (#data.student.email) \
*Versión del cuadernillo:* #data.version

#if data.at("referenceVersion", default: none) != none [
  *Versión de referencia:* #data.referenceVersion
]

#let exam-scale = if data.assessment == none { data.exam.maximumScore } else { data.assessment.puntajeMaximo }
*Escala del examen:* #if exam-scale == none [No definida] else [#exam-scale puntos]

#if data.estimatedScore == none or exam-scale == none [
  *Estimación orientativa: pendiente / no emitida (requiere revisión docente)*
] else [
  *Estimación orientativa:* #data.estimatedScore / #exam-scale
]

#if data.assessment != none [
  #let score = data.assessment
  #let statuses = (
    CORRECTO: "Correcto",
    INCORRECTO: "Incorrecto",
    INCONCLUSO: "Inconcluso",
    PENDIENTE: "Pendiente",
  )
  #let points(value) = if value == none [Pendiente] else [#value]

  = Valoración por resultado
  #if score.subtotal == none [
    *Subtotal de ítems valorados:* Pendiente
  ] else [
    *Subtotal de ítems valorados:* #score.subtotal.puntos / #score.subtotal.puntajeMaximo
  ]

  #if score.items.len() == 0 [Sin ítems calificables registrados.] else {
    table(
      columns: (2fr, 1.2fr, 0.8fr, 0.8fr),
      align: (left, left, right, right),
      table.header(repeat: true, [*Ejercicio o inciso*], [*Estado*], [*Puntos*], [*Máximo*]),
      ..score.items.map(item => (
        [#item.ejercicio],
        [#statuses.at(item.estado)],
        points(item.puntos),
        points(item.puntajeMaximo),
      )).flatten(),
    )
  }

  #for item in score.items [
    *#item.ejercicio · #statuses.at(item.estado)*
    #linebreak()
    #item.motivo
    #if item.evidencia != none [ · Página #item.evidencia.pagina, paso #item.evidencia.paso.]
    #if item.evidencia != none and item.evidencia.at("ejercicio", default: none) != none [
      Etiqueta transcrita: #item.evidencia.ejercicio.
    ]
    #parbreak()
    #if item.readFormula != none [
      *Resultado leído:* #formula(item.readFormula)
      #parbreak()
    ]
    #if item.expectedFormula != none [
      *Resultado esperado:* #formula(item.expectedFormula)
      #parbreak()
    ]
  ]
]

#for issue in data.issues [
  *Incidencia:* #issue.mensaje
  #parbreak()
]

= Observaciones académicas
#if data.observations.len() == 0 [Sin observaciones registradas.]
#for obs in data.observations [
  *Ejercicio #obs.ejercicio · página #obs.pagina · paso #obs.paso* \
  #categories.at(obs.categoria, default: obs.categoria): #obs.detalle
  #parbreak()
]

= Transcripción del cuadernillo
#for step in data.transcription [
  *Ejercicio #step.ejercicio · página #step.pagina · paso #step.paso*
  #if step.lectura == "DUDOSA" [ (lectura dudosa)] \
  #formula(step.formula)
  #parbreak()
]

= Solución de referencia
#for exercise in data.reference [
  == Ejercicio #exercise.ejercicio
  #for step in exercise.pasos [
    *Paso #step.numero* \
    #formula(step.formula)
    #parbreak()
  ]
]
