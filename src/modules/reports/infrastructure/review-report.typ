#let data = json("data.json")

// Palette designed for warm, clear student feedback
#let ink = rgb("#1f2937")
#let muted = rgb("#4b5563")
#let burgundy = rgb("#7a1c2e")
#let burgundy-soft = rgb("#fdf2f4")
#let border-subtle = rgb("#e2e8f0")
#let surface-soft = rgb("#f8fafc")

#let green-bg = rgb("#ecfdf5")
#let green-border = rgb("#34d399")
#let green-ink = rgb("#065f46")

#let red-bg = rgb("#fef2f2")
#let red-border = rgb("#f87171")
#let red-ink = rgb("#b91c1c")

#let amber-bg = rgb("#fffbeb")
#let amber-border = rgb("#f59e0b")
#let amber-ink = rgb("#92400e")

#set page(
  paper: "a4",
  margin: (top: 15mm, bottom: 16mm, left: 16mm, right: 16mm),
  footer: context [
    #set text(size: 8.5pt, fill: muted)
    #line(length: 100%, stroke: 0.5pt + border-subtle)
    #v(3pt)
    #grid(
      columns: (1fr, auto),
      [Retroalimentación académica orientativa · #data.section.subjectCode #data.section.subjectName],
      [Página #counter(page).display("1 de 1", both: true)],
    )
  ],
)
#set text(font: "Libertinus Serif", lang: "es", size: 10pt, fill: ink)
#set par(leading: 0.58em, justify: false)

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
    let idx = part.at("index", default: none)
    if idx != none {
      math.root(formula-parts(idx), formula-parts(part.value))
    } else {
      math.sqrt(formula-parts(part.value))
    }
  } else if part.kind == "accent" {
    let body = formula-parts(part.value)
    if part.accent == "overline" {
      math.overline(body)
    } else if part.accent == "hat" {
      math.hat(body)
    } else if part.accent == "vec" {
      math.arrow(body)
    } else {
      math.macron(body)
    }
  } else if part.kind == "scripts" {
    let sup = part.at("sup", default: none)
    let sub = part.at("sub", default: none)
    math.attach(
      formula-parts((part.base,)),
      t: if sup != none { formula-parts(sup) },
      b: if sub != none { formula-parts(sub) },
    )
  } else if (part.kind == "cases") {
    math.cases(
      ..part.rows.map(row => row.map(formula-parts).join([, #h(0.6em)])),
    )
  } else {
    math.mat(
      delim: part.delimiter,
      ..part.rows.map(row => row.map(formula-parts)),
    )
  }
}).join()

#let render-content(datum, inline: true) = {
  if datum == none {
    text(fill: amber-ink, style: "italic")[Fragmento con lectura dudosa.]
  } else if datum.kind == "literal" {
    text(datum.value)
  } else if datum.kind == "rich" {
    datum.segments.map(seg => {
      if seg.kind == "prose" {
        text(seg.value)
      } else {
        math.equation(block: false, formula-parts(seg.items))
      }
    }).join()
  } else {
    math.equation(block: not inline, formula-parts(datum.items))
  }
}

#let status-meta(status) = {
  if status == "CORRECTO" {
    (label: "Correcto", bg: green-bg, border: green-border, ink: green-ink)
  } else if status == "INCORRECTO" {
    (label: "Incorrecto", bg: red-bg, border: red-border, ink: red-ink)
  } else if status == "INCONCLUSO" {
    (label: "Inconcluso", bg: amber-bg, border: amber-border, ink: amber-ink)
  } else if status == "PENDIENTE" {
    (label: "Por revisar", bg: amber-bg, border: amber-border, ink: amber-ink)
  } else {
    (label: "Sin valorar", bg: surface-soft, border: border-subtle, ink: muted)
  }
}

#let status-pill(status) = {
  let m = status-meta(status)
  box(
    fill: m.bg,
    stroke: 0.75pt + m.border,
    radius: 10pt,
    inset: (x: 7pt, y: 2.5pt),
  )[#text(size: 8.5pt, weight: "bold", fill: m.ink)[#m.label]]
}

#let categories = (
  PROCEDIMIENTO_POR_REVISAR: (label: "Revisar procedimiento", fill: amber-ink),
  ERROR_SUSTENTADO: (label: "Error detectado", fill: red-ink),
  DUDA_DE_LECTURA: (label: "Lectura dudosa", fill: amber-ink),
)

#let exam-scale = if data.assessment == none { data.exam.maximumScore } else { data.assessment.puntajeMaximo }

// Header banner
#block(
  width: 100%,
  fill: burgundy-soft,
  stroke: (left: 4pt + burgundy, rest: 0.6pt + rgb("#f1d5db")),
  radius: 5pt,
  inset: (x: 14pt, y: 11pt),
)[
  #text(size: 13.5pt, weight: "bold", fill: burgundy)[
    Informe de revisión docente (estimación orientativa no oficial)
  ]
  #v(5pt)
  #grid(
    columns: (1fr, 1fr),
    column-gutter: 14pt,
    row-gutter: 3.5pt,
    [#text(size: 9pt, fill: muted)[*Examen:* ]#text(size: 9.5pt, weight: "semibold")[#data.exam.title]],
    [#text(size: 9pt, fill: muted)[*Estudiante:* ]#text(size: 9.5pt, weight: "semibold")[#data.student.name]],
    [#text(size: 9pt, fill: muted)[*Materia:* ]#text(size: 9.5pt)[#data.section.subjectCode · #data.section.subjectName]],
    [#text(size: 9pt, fill: muted)[*Correo:* ]#text(size: 9pt)[#data.student.email]],
    [#text(size: 9pt, fill: muted)[*Paralelo:* ]#text(size: 9.5pt)[#data.section.designation · #data.section.termPeriod]],
    [#text(size: 9pt, fill: muted)[*Escala:* ]#text(size: 9.5pt)[#if exam-scale == none [No definida] else [#exam-scale puntos]]],
  )
]

#v(8pt)

// Score summary banner
#if data.estimatedScore == none or exam-scale == none [
  #block(
    width: 100%,
    fill: amber-bg,
    stroke: (left: 3.5pt + amber-border, rest: 0.6pt + rgb("#fde68a")),
    radius: 5pt,
    inset: (x: 12pt, y: 9pt),
  )[
    #text(weight: "bold", fill: amber-ink)[
      Estimación orientativa: pendiente / no emitida (requiere revisión docente)
    ]
    #if data.assessment != none and data.assessment.subtotal != none [
      #v(2pt)
      #text(size: 9pt, fill: amber-ink)[
        Subtotal parcial de ejercicios valorados: *#data.assessment.subtotal.puntos / #data.assessment.subtotal.puntajeMaximo pts*
      ]
    ]
  ]
] else [
  #let ratio = if exam-scale > 0 { data.estimatedScore / exam-scale } else { 0 }
  #let score-bg = if ratio >= 0.7 { green-bg } else if ratio >= 0.5 { amber-bg } else { red-bg }
  #let score-border = if ratio >= 0.7 { green-border } else if ratio >= 0.5 { amber-border } else { red-border }
  #let score-ink = if ratio >= 0.7 { green-ink } else if ratio >= 0.5 { amber-ink } else { red-ink }
  #block(
    width: 100%,
    fill: score-bg,
    stroke: (left: 4pt + score-border, rest: 0.6pt + score-border),
    radius: 5pt,
    inset: (x: 14pt, y: 10pt),
  )[
    #grid(
      columns: (1fr, auto),
      align: (left + horizon, right + horizon),
      [
        #text(size: 9pt, weight: "bold", fill: score-ink)[CALIFICACIÓN ORIENTATIVA]
        #v(2pt)
        #text(size: 8.5pt, fill: muted)[Estimación basada en los resultados finales de cada ejercicio. Sujeta a confirmación docente.]
      ],
      [
        #text(size: 18pt, weight: "bold", fill: score-ink)[#data.estimatedScore]#text(size: 11pt, fill: score-ink)[ \/ #exam-scale pts]
      ],
    )
  ]
]

// Friendly warnings (never raw technical codes)
#for issue in data.issues [
  #v(6pt)
  #block(
    width: 100%,
    fill: amber-bg,
    stroke: (left: 3.5pt + amber-border, rest: 0.5pt + rgb("#fde68a")),
    radius: 4pt,
    inset: (x: 11pt, y: 7pt),
  )[
    #text(size: 9.5pt, weight: "bold", fill: amber-ink)[#issue.title] \
    #text(size: 9pt, fill: ink)[#issue.message]
  ]
]

// Summary table
#if data.assessment != none and data.assessment.items.len() > 0 [
  #v(10pt)
  #text(size: 11.5pt, weight: "bold", fill: burgundy)[Resumen por ejercicio]
  #v(4pt)
  #let fmt-pts(value) = if value == none [Pendiente] else [#value]
  #table(
    columns: (2fr, 1.2fr, 0.9fr, 0.9fr),
    align: (left + horizon, center + horizon, right + horizon, right + horizon),
    inset: (x: 8pt, y: 6pt),
    stroke: 0.5pt + border-subtle,
    fill: (x, y) => if y == 0 { rgb("#f1f5f9") } else if calc.odd(y) { white } else { surface-soft },
    table.header(
      repeat: true,
      [*Ejercicio*],
      [*Resultado*],
      [*Obtenido*],
      [*Máximo*],
    ),
    ..data.assessment.items.map(item => (
      text(weight: "semibold")[#item.ejercicio],
      status-pill(item.estado),
      text(weight: "bold")[#fmt-pts(item.puntos)],
      text(fill: muted)[#fmt-pts(item.puntajeMaximo)],
    )).flatten(),
  )
]

// Detailed feedback cards grouped cleanly per exercise (NO Paso 1 / Página 1 bloat)
#if data.exercises.len() > 0 [
  #v(10pt)
  #text(size: 11.5pt, weight: "bold", fill: burgundy)[Retroalimentación por ejercicio]
  #v(4pt)

  #for ex in data.exercises [
    #let m = status-meta(ex.status)
    #block(
      width: 100%,
      breakable: ex.procedure.len() > 8,
      fill: white,
      stroke: (left: 3.5pt + m.border, rest: 0.6pt + border-subtle),
      radius: 5pt,
      inset: (x: 11pt, y: 9pt),
    )[
      #grid(
        columns: (1fr, auto, auto),
        column-gutter: 8pt,
        align: (left + horizon, right + horizon, right + horizon),
        [#text(size: 10.5pt, weight: "bold", fill: ink)[#ex.label]],
        [#if ex.status != none { status-pill(ex.status) }],
        [
          #if ex.points != none and ex.maximum != none [
            #text(weight: "bold", fill: m.ink)[#ex.points / #ex.maximum pts]
          ] else if ex.maximum != none [
            #text(size: 9pt, fill: muted)[Máx. #ex.maximum pts]
          ]
        ],
      )

      #if ex.reason != none [
        #v(4pt)
        #text(size: 9.5pt, fill: ink)[#render-content(ex.reason, inline: true)]
      ]

      #if ex.readFormula != none or ex.expectedFormula != none [
        #v(5pt)
        #block(
          width: 100%,
          fill: m.bg,
          radius: 4pt,
          inset: (x: 9pt, y: 6pt),
        )[
          #grid(
            columns: (1fr, 1fr),
            column-gutter: 10pt,
            [
              #text(size: 8pt, weight: "bold", fill: muted)[TU RESULTADO] \
              #if ex.readFormula != none { render-content(ex.readFormula, inline: true) } else [—]
            ],
            [
              #text(size: 8pt, weight: "bold", fill: muted)[RESULTADO ESPERADO] \
              #if ex.expectedFormula != none { render-content(ex.expectedFormula, inline: true) } else [—]
            ],
          )
        ]
      ]

      #if ex.observations.len() > 0 [
        #v(5pt)
        #for obs in ex.observations [
          #let cat = categories.at(obs.category, default: (label: "Observación", fill: muted))
          #text(size: 9pt)[
            • #text(weight: "bold", fill: cat.fill)[#cat.label:] #render-content(obs.detail, inline: true)
          ] \
        ]
      ]

      #if ex.procedure.len() > 0 [
        #v(5pt)
        #block(
          width: 100%,
          fill: surface-soft,
          stroke: 0.5pt + border-subtle,
          radius: 4pt,
          inset: (x: 9pt, y: 6pt),
        )[
          #text(size: 8pt, weight: "bold", fill: muted)[PROCEDIMIENTO DESARROLLADO]
          #v(3pt)
          #for line in ex.procedure [
            #if line.uncertain [
              #text(size: 9pt, fill: amber-ink, style: "italic")[Fragmento con lectura dudosa.]
            ] else [
              #render-content(line.content, inline: true)
            ]
            #v(2.5pt)
          ]
        ]
      ]
    ]
    #v(7pt)
  ]
]

// Compact reference solution section at the end
#if data.reference.len() > 0 [
  #v(6pt)
  #text(size: 11.5pt, weight: "bold", fill: burgundy)[Solución de referencia]
  #v(4pt)
  #for exercise in data.reference [
    #block(
      width: 100%,
      breakable: true,
      fill: surface-soft,
      stroke: 0.5pt + border-subtle,
      radius: 4pt,
      inset: (x: 10pt, y: 7pt),
    )[
      #text(size: 9.5pt, weight: "bold", fill: burgundy)[#exercise.label]
      #v(3pt)
      #for line in exercise.lines [
        #render-content(line, inline: true)
        #v(2pt)
      ]
    ]
    #v(5pt)
  ]
]
