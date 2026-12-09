#let datos = json("datos.json")

#set page(paper: "a4", margin: 19mm, numbering: "1")
#set text(font: "Libertinus Serif", lang: "es", size: 11pt)
#set par(justify: false)

#let formula-partes(partes) = partes.map(parte => {
  if parte.tipo == "simbolo" {
    symbol(parte.valor)
  } else if parte.tipo == "texto" {
    text(parte.valor)
  } else if parte.tipo == "grupo" {
    formula-partes(parte.valor)
  } else if parte.tipo == "delimitado" {
    math.lr(formula-partes(parte.valor))
  } else if parte.tipo == "fraccion" {
    math.frac(formula-partes(parte.numerador), formula-partes(parte.denominador))
  } else if parte.tipo == "raiz" {
    math.sqrt(formula-partes(parte.valor))
  } else if parte.tipo == "scripts" {
    let sup = parte.at("sup", default: none)
    let sub = parte.at("sub", default: none)
    math.attach(
      formula-partes((parte.base,)),
      t: if sup != none { formula-partes(sup) },
      b: if sub != none { formula-partes(sub) },
    )
  } else {
    math.mat(
      delim: parte.delimitador,
      ..parte.filas.map(fila => fila.map(formula-partes)),
    )
  }
}).join()

#let formula(dato) = {
  if dato == none {
    [Fragmento ilegible.]
  } else if dato.tipo == "literal" {
    [LaTeX original: #text(dato.valor)]
  } else {
    math.equation(formula-partes(dato.elementos))
  }
}

#let categorias = (
  PROCEDIMIENTO_POR_REVISAR: "Procedimiento por revisar",
  ERROR_SUSTENTADO: "Error sustentado",
  DUDA_DE_LECTURA: "Duda de lectura",
)

#align(center)[
  #text(size: 16pt, weight: "bold")[Informe de revisión docente (estimación orientativa no oficial)]
]

*Examen:* #datos.examen.titulo \
*Materia:* #datos.paralelo.materiaCodigo #datos.paralelo.materiaNombre \
*Paralelo:* #datos.paralelo.designacion · #datos.paralelo.semestrePeriodo \
*Estudiante:* #datos.estudiante.nombre (#datos.estudiante.correo) \
*Versión del cuadernillo:* #datos.version

#if datos.puntajeEstimado == none or datos.examen.puntajeMaximo == none [
  *Estimación orientativa: pendiente / no emitida (requiere revisión docente)*
] else [
  *Estimación orientativa:* #datos.puntajeEstimado / #datos.examen.puntajeMaximo
]

#for incidencia in datos.incidencia [
  *Incidencia:* #incidencia.mensaje
  #parbreak()
]

= Observaciones académicas
#if datos.observaciones.len() == 0 [Sin observaciones registradas.]
#for obs in datos.observaciones [
  *Ejercicio #obs.ejercicio · página #obs.pagina · paso #obs.paso* \
  #categorias.at(obs.categoria, default: obs.categoria): #obs.detalle
  #parbreak()
]

= Transcripción del cuadernillo
#for paso in datos.transcripcion [
  *Ejercicio #paso.ejercicio · página #paso.pagina · paso #paso.paso*
  #if paso.lectura == "DUDOSA" [ (lectura dudosa)] \
  #formula(paso.formula)
  #parbreak()
]

= Solución de referencia
#for ejercicio in datos.referencia [
  == Ejercicio #ejercicio.ejercicio
  #for paso in ejercicio.pasos [
    *Paso #paso.numero* \
    #formula(paso.formula)
    #parbreak()
  ]
]
