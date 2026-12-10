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

#if data.estimatedScore == none or data.exam.maximumScore == none [
  *Estimación orientativa: pendiente / no emitida (requiere revisión docente)*
] else [
  *Estimación orientativa:* #data.estimatedScore / #data.exam.maximumScore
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
