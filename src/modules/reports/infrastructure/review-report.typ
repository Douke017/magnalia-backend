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
    } else if part.accent == "underline" {
      math.underline(body)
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
  } else if part.at("arrayLayout", default: none) != none {
    let layout = part.arrayLayout
    let alignments = (l: left, c: center, r: right)
    box(grid(
      columns: layout.columns.map(_ => auto),
      align: layout.columns.map(col => alignments.at(col)),
      column-gutter: 8pt,
      row-gutter: 3pt,
      ..layout.vertical.map(x => grid.vline(x: x, stroke: 0.5pt)),
      ..layout.horizontal.map(rule => grid.hline(
        y: rule.y, start: rule.start, end: rule.end, stroke: 0.5pt,
      )),
      ..part.rows.map(row => layout.columns.enumerate().map(((i, _)) =>
        math.equation(block: false, formula-parts(row.at(i, default: ()))),
      )).flatten(),
    ))
  } else {
    math.mat(
      delim: part.delimiter,
      ..part.rows.map(row => row.map(formula-parts)),
    )
  }
}).join()

#let fit-math(equation, width) = {
  let size = measure(equation).width
  if size > width {
    let factor = width / size * 100%
    scale(x: factor, y: factor, reflow: true, equation)
  } else {
    equation
  }
}

#let render-content(datum) = {
  if datum == none {
    text(fill: amber-ink, style: "italic")[Fragmento con lectura dudosa.]
  } else if datum.kind == "literal" {
    text(datum.value)
  } else if datum.kind == "rich" {
    layout(area => par(datum.segments.map(seg => {
      if seg.kind == "prose" { text(seg.value) }
      else { fit-math(math.equation(block: false, formula-parts(seg.items)), area.width) }
    }).join()))
  } else {
    layout(area => {
      let equation = math.equation(block: false, formula-parts(datum.items))
      if measure(equation).width <= area.width {
        equation
      } else {
        let lines = ((),)
        for part in datum.items {
          if part.kind == "symbol" and part.value == "=" and lines.last().len() > 0 {
            lines.push(())
          }
          lines.at(-1) += (part,)
        }
        lines.map(parts => fit-math(
          math.equation(block: false, formula-parts(parts)), area.width,
        )).join(linebreak())
      }
    })
  }
}

#let status-meta(status) = {
  if status == "DOCENTE" {
    (label: "Revisado", bg: surface-soft, border: border-subtle, ink: ink)
  } else if status == "CORRECTO" {
    (label: "Correcto", bg: green-bg, border: green-border, ink: green-ink)
  } else if status == "INCORRECTO" {
    (label: "Incorrecto", bg: red-bg, border: red-border, ink: red-ink)
  } else if status == "INCONCLUSO" {
    (label: "Inconcluso", bg: amber-bg, border: amber-border, ink: amber-ink)
  } else if status == "PENDIENTE" {
    (label: "Requiere revisión", bg: amber-bg, border: amber-border, ink: amber-ink)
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
    [#text(size: 9pt, fill: muted)[*Versión del cuadernillo:* ]#data.version],
    [#text(size: 9pt, fill: muted)[*Versión de referencia:* ]#if data.referenceVersion == none [Sin vínculo histórico] else [#data.referenceVersion]],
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
    #let items = if data.assessment == none { () } else { data.assessment.items }
    #let subtotal = if data.assessment == none { none } else { data.assessment.subtotal }
    #let pending(item) = item.estado == "PENDIENTE" and item.puntos == none and item.puntajeMaximo != none
    #let score = if subtotal != none { subtotal.puntos } else if items.len() > 0 and items.all(pending) { 0 }
    #if score != none [
      #text(weight: "bold", fill: amber-ink)[Puntaje provisional · #score#if exam-scale != none and score <= exam-scale [/#exam-scale] puntos]
      #v(2pt)
    ]
    #text(size: 9pt, fill: amber-ink)[Calificación pendiente de revisión docente.]
    #if items.any(pending) [
      #linebreak()
      #text(size: 9pt)[Los ejercicios que requieren revisión aportan cero puntos de forma provisional.]
    ]
    #if exam-scale == none [
      #linebreak()
      #text(size: 9pt)[La escala del examen está pendiente.]
    ] else if subtotal != none and items.all(item => item.puntos != none) and subtotal.puntajeMaximo != exam-scale [
      #linebreak()
      #text(size: 9pt)[La suma de máximos por ítem difiere de la escala del examen.]
    ]
    #if exam-scale != none and data.assessment != none and data.assessment.items.any(item => item.puntajeMaximo == none) [
      #v(2pt)
      #text(size: 9pt)[La estimación total requiere que el docente confirme los máximos de todos los ítems.]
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
    columns: (1.55fr, 1.6fr, 1.05fr, 0.9fr),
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
      text(weight: "bold")[#if item.puntajeMaximo == none [—] else if item.estado == "PENDIENTE" and item.puntos == none [0 provisional] else { fmt-pts(item.puntos) }],
      text(fill: muted)[#if item.puntajeMaximo == none [Sin ponderar] else { fmt-pts(item.puntajeMaximo) }],
    )).flatten(),
  )
]

// Detailed feedback cards grouped by exercise
#if data.exercises.len() > 0 [
  #v(10pt)
  #block(sticky: true, below: 4pt)[
    #text(size: 11.5pt, weight: "bold", fill: burgundy)[Retroalimentación por ejercicio]
  ]

  #for ex in data.exercises [
    #let m = status-meta(ex.status)
    #block(
      width: 100%,
      breakable: true,
      fill: white,
      stroke: (left: 3.5pt + m.border, rest: 0.6pt + border-subtle),
      radius: 5pt,
      inset: (x: 11pt, y: 9pt),
    )[
      #block(sticky: true, below: 0pt, grid(
        columns: (1fr, auto, auto),
        column-gutter: 8pt,
        align: (left + horizon, right + horizon, right + horizon),
        [#text(size: 10.5pt, weight: "bold", fill: ink)[#ex.label]],
        [#if ex.status != none { status-pill(ex.status) }],
        [
          #if ex.points != none and ex.maximum != none [
            #text(weight: "bold", fill: m.ink)[#ex.points / #ex.maximum pts]
          ] else if ex.status == "PENDIENTE" and ex.maximum != none [
            #text(size: 9pt, weight: "bold", fill: m.ink)[0/#ex.maximum pts · Provisional]
          ] else if ex.maximum != none [
            #text(size: 9pt, fill: muted)[Máx. #ex.maximum pts]
          ]
        ],
      ))

      #if ex.reason != none [
        #v(4pt)
        #text(size: 9.5pt, fill: ink)[#render-content(ex.reason)]
      ]
      #if ex.evidence != none [
        #v(3pt)
        #text(size: 8pt, fill: muted)[Evidencia · Página #ex.evidence.pagina, paso #ex.evidence.paso]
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
            block(width: 100%)[
              #block(sticky: true, below: 3pt, text(size: 8pt, weight: "bold", fill: muted)[TU RESULTADO])
              #if ex.readFormula != none { render-content(ex.readFormula) } else [—]
            ],
            block(width: 100%)[
              #block(sticky: true, below: 3pt, text(size: 8pt, weight: "bold", fill: muted)[RESULTADO ESPERADO])
              #if ex.expectedFormula != none { render-content(ex.expectedFormula) } else [—]
            ],
          )
        ]
      ]

      #if ex.observations.len() > 0 [
        #v(5pt)
        #for obs in ex.observations [
          #let cat = categories.at(obs.category, default: (label: "Observación", fill: muted))
          #block(width: 100%, below: 4pt)[
            #block(sticky: true, below: 2pt)[
              #text(size: 9pt, weight: "bold", fill: cat.fill)[#cat.label]
              #text(size: 8pt, fill: muted)[(Página #obs.pagina, paso #obs.paso)]
            ]
            #text(size: 9pt)[#render-content(obs.detail)]
          ]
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
          #block(sticky: true, below: 7pt, text(size: 8pt, weight: "bold", fill: muted)[PROCEDIMIENTO DESARROLLADO])
          #for line in ex.procedure [
            #block(width: 100%, breakable: false, inset: (y: 3pt), below: 6pt, above: 0pt, grid(
              columns: (77pt, 1fr),
              align: (left + horizon, left + horizon),
              column-gutter: 5pt,
              [#text(size: 8.5pt, fill: muted)[Página #line.pagina, paso #line.paso]],
              if line.uncertain {
                text(size: 9pt, fill: amber-ink, style: "italic")[Fragmento con lectura dudosa.]
              } else {
                render-content(line.content)
              },
            ))
          ]
        ]
      ]
    ]
    #v(13pt)
  ]
]

// reference solution section at the end
#if data.reference.len() > 0 [
  #pagebreak(weak: true)
  #block(sticky: true, below: 10pt)[
    #text(size: 11.5pt, weight: "bold", fill: burgundy)[Solución de referencia]
  ]
  #for exercise in data.reference [
    #block(
      width: 100%,
      breakable: exercise.lines.len() > 8,
      fill: surface-soft,
      stroke: 0.5pt + border-subtle,
      radius: 4pt,
      inset: (x: 10pt, y: 7pt),
    )[
      #block(sticky: true, below: 8pt)[
        #text(size: 10.5pt, weight: "bold", fill: burgundy)[#exercise.label]
      ]
      #for (number, line) in exercise.lines.enumerate() [
        #block(width: 100%, above: 0pt, below: 6pt, inset: (y: 3pt), breakable: false, grid(
          columns: (40pt, 1fr),
          column-gutter: 6pt,
          align: (left + horizon, left + horizon),
          [#text(size: 8pt, fill: muted)[Paso #(number + 1)]],
          render-content(line),
        ))
      ]
    ]
    #v(13pt)
  ]
]
