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
#let red-soft = rgb("#fecaca")
#let red-ink = rgb("#b91c1c")

#let amber-bg = rgb("#fffbeb")
#let amber-border = rgb("#f59e0b")
#let amber-soft = rgb("#fde68a")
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
#set text(font: ("Libertinus Serif", "New Computer Modern"), lang: "es", size: 10pt, fill: ink)
#set par(leading: 0.82em, justify: false)

#let formula-parts(parts) = parts.map(part => {
  if part.kind == "symbol" {
    if part.value.clusters().len() == 1 {
      symbol(part.value)
    } else {
      text(part.value)
    }
  } else if part.kind == "text" {
    text(part.value)
  } else if part.kind == "group" {
    formula-parts(part.value)
  } else if part.kind == "delimited" {
    math.lr(size: 100%, formula-parts(part.value))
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
    } else if part.accent == "tilde" {
      math.tilde(body)
    } else if part.accent == "dot" {
      math.dot(body)
    } else if part.accent == "ddot" {
      math.dot.double(body)
    } else if part.accent == "cancel" {
      math.cancel(body)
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
  } else if part.kind == "cases" {
    math.cases(
      ..part.rows.map(row => row.map(formula-parts).join([, #h(0.75em)])),
    )
  } else if part.at("arrayLayout", default: none) != none {
    let layout = part.arrayLayout
    let alignments = (l: left, c: center, r: right)
    box(
      baseline: 50% - 0.28em,
      inset: (x: 2pt, y: 2pt),
      grid(
        columns: layout.columns.map(_ => auto),
        align: layout.columns.map(col => alignments.at(col) + horizon),
        // Grid rules sit on cell edges. Keep ink away from both sides of each rule.
        inset: (x: 4.5pt, y: 2.5pt),
        ..layout.vertical.map(x => grid.vline(x: x, stroke: 0.55pt)),
        ..layout.horizontal.map(rule => grid.hline(
          y: rule.y, start: rule.start, end: rule.end, stroke: 0.55pt,
        )),
        ..part.rows.map(row => layout.columns.enumerate().map(((i, _)) =>
          math.equation(block: false, math.display(formula-parts(row.at(i, default: ())))),
        )).flatten(),
      ),
    )
  } else {
    math.mat(
      delim: part.delimiter,
      gap: 0.65em,
      ..part.rows.map(row => row.map(formula-parts)),
    )
  }
}).join()

#let fit-math(equation, width) = {
  let size = measure(equation).width
  if size > width and width > 0pt {
    let factor = width / size * 100%
    scale(x: factor, y: factor, reflow: true, equation)
  } else {
    equation
  }
}

#let inline-math-box(items, width) = {
  let eq = math.equation(block: false, formula-parts(items))
  box(inset: (x: 1pt, y: 1.5pt), fit-math(eq, width))
}

#let display-math-equation(items) = {
  math.equation(block: false, math.display(formula-parts(items)))
}

#let render-prose-content(datum) = {
  if datum == none {
    text(fill: amber-ink, style: "italic")[Fragmento con lectura dudosa.]
  } else if datum.kind == "literal" {
    set par(leading: 0.88em)
    text(datum.value)
  } else if datum.kind == "rich" {
    layout(area => {
      set par(leading: 1.02em)
      par(datum.segments.map(seg => {
        if seg.kind == "prose" { text(seg.value) }
        else { inline-math-box(seg.items, area.width) }
      }).join())
    })
  } else {
    layout(area => fit-math(display-math-equation(datum.items), area.width))
  }
}

#let render-step-content(datum) = {
  if datum == none {
    text(fill: amber-ink, style: "italic")[Fragmento con lectura dudosa.]
  } else if datum.kind == "literal" {
    set par(leading: 0.88em)
    text(datum.value)
  } else if datum.kind == "rich" {
    layout(area => {
      set par(leading: 1.05em)
      par(datum.segments.map(seg => {
        if seg.kind == "prose" { text(seg.value) }
        else {
          box(inset: (x: 1.5pt, y: 2pt), fit-math(display-math-equation(seg.items), area.width))
        }
      }).join())
    })
  } else {
    layout(area => {
      let equation = display-math-equation(datum.items)
      if measure(equation).width <= area.width {
        box(inset: (y: 1.5pt), equation)
      } else {
        let lines = ((),)
        for part in datum.items {
          if part.kind == "symbol" and part.value == "=" and lines.last().len() > 0 {
            lines.push(())
          }
          lines.at(-1) += (part,)
        }
        stack(
          dir: ttb,
          spacing: 6pt,
          ..lines.map(parts => fit-math(display-math-equation(parts), area.width)),
        )
      }
    })
  }
}

#let estimate-datum-width(datum) = {
  if datum == none {
    24pt
  } else if datum.kind == "literal" {
    measure(text(datum.value)).width
  } else if datum.kind == "rich" {
    measure(datum.segments.map(seg => {
      if seg.kind == "prose" { text(seg.value) }
      else { display-math-equation(seg.items) }
    }).join()).width
  } else {
    measure(display-math-equation(datum.items)).width
  }
}

#let status-meta(status) = {
  if status == "DOCENTE" {
    (label: "Corregido por docente", bg: rgb("#eff6ff"), border: rgb("#93c5fd"), ink: rgb("#1e40af"))
  } else if status == "CORRECTO" {
    (label: "Correcto", bg: green-bg, border: green-border, ink: green-ink)
  } else if status == "INCORRECTO" {
    (label: "Incorrecto", bg: red-bg, border: red-border, ink: red-ink)
  } else if status == "INCONCLUSO" {
    (label: "Inconcluso", bg: amber-bg, border: amber-border, ink: amber-ink)
  } else if status == "PENDIENTE" {
    (label: "Requiere revisión", bg: amber-bg, border: amber-border, ink: amber-ink)
  } else {
    (label: "Desarrollo por confirmar", bg: amber-bg, border: amber-border, ink: amber-ink)
  }
}

#let status-pill(status) = {
  let m = status-meta(status)
  box(
    fill: m.bg,
    stroke: 0.75pt + m.border,
    radius: 10pt,
    inset: (x: 8pt, y: 3pt),
  )[#text(size: 8.5pt, weight: "bold", fill: m.ink)[#m.label]]
}

#let categories = (
  ERROR_SUSTENTADO: (
    label: "Error detectado",
    ink: red-ink,
    bg: red-bg,
    border: red-border,
    soft: red-soft,
  ),
  PROCEDIMIENTO_POR_REVISAR: (
    label: "Revisar procedimiento",
    ink: amber-ink,
    bg: amber-bg,
    border: amber-border,
    soft: amber-soft,
  ),
  DUDA_DE_LECTURA: (
    label: "Lectura dudosa",
    ink: amber-ink,
    bg: amber-bg,
    border: amber-border,
    soft: amber-soft,
  ),
)

#let exam-scale = if data.assessment == none { data.exam.maximumScore } else { data.assessment.puntajeMaximo }

// Header banner (clean student & teacher context without internal versions or UUIDs)
#block(
  width: 100%,
  fill: burgundy-soft,
  stroke: (left: 4pt + burgundy, rest: 0.6pt + rgb("#f1d5db")),
  radius: 5pt,
  inset: (x: 14pt, y: 11pt),
)[
  #text(size: 13.5pt, weight: "bold", fill: burgundy)[
    Informe de retroalimentación del enunciado (estimación orientativa no oficial)
  ]
  #v(6pt)
  #grid(
    columns: (1fr, 1fr),
    column-gutter: 16pt,
    row-gutter: 4.5pt,
    [#text(size: 9pt, fill: muted)[*Enunciado:* ]#text(size: 9.5pt, weight: "semibold")[#data.exam.title]],
    [#text(size: 9pt, fill: muted)[*Estudiante:* ]#text(size: 9.5pt, weight: "semibold")[#data.student.name]],
    [#text(size: 9pt, fill: muted)[*Materia:* ]#text(size: 9.5pt)[#data.section.subjectCode · #data.section.subjectName]],
    [#text(size: 9pt, fill: muted)[*Correo:* ]#text(size: 9pt)[#data.student.email]],
    [#text(size: 9pt, fill: muted)[*Paralelo:* ]#text(size: 9.5pt)[#data.section.designation · #data.section.termPeriod]],
    [#text(size: 9pt, fill: muted)[*Escala:* ]#text(size: 9.5pt)[#if exam-scale == none [No definida] else [#exam-scale puntos]]],
  )
]

#v(9pt)

// Score summary banner
#if data.estimatedScore == none or exam-scale == none [
  #block(
    width: 100%,
    fill: amber-bg,
    stroke: (left: 3.5pt + amber-border, rest: 0.6pt + amber-soft),
    radius: 5pt,
    inset: (x: 13pt, y: 9.5pt),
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
      #text(size: 9pt)[La escala del enunciado está pendiente.]
    ] else if subtotal != none and items.all(item => item.puntos != none) and subtotal.puntajeMaximo != exam-scale [
      #linebreak()
      #text(size: 9pt)[La suma de máximos por ítem difiere de la escala del enunciado.]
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
        #text(size: 8.5pt, fill: muted)[Estimación basada en el desarrollo y los resultados de cada ejercicio. Sujeta a confirmación docente.]
      ],
      [
        #text(size: 18pt, weight: "bold", fill: score-ink)[#data.estimatedScore]#text(size: 11pt, fill: score-ink)[ \/ #exam-scale pts]
      ],
    )
  ]
]

// Friendly warnings
#for issue in data.issues [
  #v(6pt)
  #block(
    width: 100%,
    fill: amber-bg,
    stroke: (left: 3.5pt + amber-border, rest: 0.5pt + amber-soft),
    radius: 4pt,
    inset: (x: 12pt, y: 8pt),
  )[
    #text(size: 9.5pt, weight: "bold", fill: amber-ink)[#issue.title] \
    #text(size: 9pt, fill: ink)[#issue.message]
  ]
]

// Summary table
#if data.assessment != none and data.assessment.items.len() > 0 [
  #v(11pt)
  #text(size: 11.5pt, weight: "bold", fill: burgundy)[Resumen por ejercicio]
  #v(5pt)
  #let fmt-pts(value) = if value == none [Pendiente] else [#value]
  #table(
    columns: (1.55fr, 1.6fr, 1.05fr, 0.9fr),
    align: (left + horizon, center + horizon, right + horizon, right + horizon),
    inset: (x: 9pt, y: 6.5pt),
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
  #v(12pt)
  #block(sticky: true, below: 6pt)[
    #text(size: 11.5pt, weight: "bold", fill: burgundy)[Retroalimentación detallada por ejercicio]
  ]

  #for ex in data.exercises [
    #let m = status-meta(ex.status)
    #block(
      width: 100%,
      breakable: true,
      fill: white,
      stroke: (left: 3.5pt + m.border, rest: 0.65pt + border-subtle),
      radius: 5pt,
      inset: (x: 12pt, y: 10pt),
    )[
      #block(sticky: true, below: 0pt, grid(
        columns: (1fr, auto, auto),
        column-gutter: 8pt,
        align: (left + horizon, right + horizon, right + horizon),
        [#text(size: 11pt, weight: "bold", fill: ink)[#ex.label]],
        [#if ex.status != none { status-pill(ex.status) } else if ex.at("unassignedReview", default: false) { status-pill(none) }],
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

      #if ex.at("unassignedReview", default: false) and ex.reason == none [
        #v(5pt)
        #text(size: 9pt, fill: muted)[
          Pasos manuscritos cuyo número de inciso requiere confirmación visual junto con el ejercicio correspondiente. Revisa las observaciones señaladas abajo.
        ]
      ]

      #if ex.at("teacherFeedback", default: none) != none [
        #v(6pt)
        #text(size: 9.5pt, weight: "bold")[Comentario del docente]
        #linebreak()
        #text(size: 9.5pt, fill: ink, ex.teacherFeedback)
      ] else if ex.reason != none [
        #v(6pt)
        #text(size: 9.5pt, fill: ink)[#render-prose-content(ex.reason)]
      ]

      #if ex.evidence != none [
        #v(4pt)
        #text(size: 8.2pt, fill: muted)[Resultado localizado en · Página #ex.evidence.pagina, paso #ex.evidence.paso]
      ]

      // Comparison box: automatically stacks full-width when either formula is wide so fractions never squash
      #if ex.readFormula != none or ex.expectedFormula != none [
        #v(7pt)
        #layout(area => {
          let cell-limit = (area.width - 10pt) / 2 - 20pt
          let stack-cards = (
            estimate-datum-width(ex.readFormula) > cell-limit or
            estimate-datum-width(ex.expectedFormula) > cell-limit
          )
          let result-card(title, formula) = block(
            width: 100%,
            fill: white,
            stroke: 0.6pt + m.border,
            radius: 4pt,
            inset: (x: 10pt, y: 7.5pt),
          )[
            #block(sticky: true, below: 5pt, text(size: 7.8pt, weight: "bold", fill: muted)[#title])
            #if formula != none { render-step-content(formula) } else [—]
          ]
          block(
            width: 100%,
            fill: m.bg,
            radius: 5pt,
            inset: (x: 8pt, y: 8pt),
            if stack-cards {
              stack(
                dir: ttb,
                spacing: 7pt,
                result-card("TU RESULTADO", ex.readFormula),
                result-card("RESULTADO ESPERADO", ex.expectedFormula),
              )
            } else {
              grid(
                columns: (1fr, 1fr),
                column-gutter: 10pt,
                result-card("TU RESULTADO", ex.readFormula),
                result-card("RESULTADO ESPERADO", ex.expectedFormula),
              )
            },
          )
        })
      ]

      // Ordered, visually separated error & observation cards
      #if ex.observations.len() > 0 [
        #v(8pt)
        #block(sticky: true, below: 5pt)[
          #text(size: 8.2pt, weight: "bold", fill: burgundy)[
            OBSERVACIONES EN TU DESARROLLO (#ex.observations.len())
          ]
        ]
        #for obs in ex.observations [
          #let cat = categories.at(obs.category, default: (
            label: "Observación",
            ink: muted,
            bg: surface-soft,
            border: border-subtle,
            soft: border-subtle,
          ))
          #block(
            width: 100%,
            fill: cat.bg,
            stroke: (left: 3pt + cat.border, rest: 0.55pt + cat.soft),
            radius: 4pt,
            inset: (x: 10pt, y: 7pt),
            below: 6.5pt,
          )[
            #block(sticky: true, below: 4pt, grid(
              columns: (1fr, auto),
              align: (left + horizon, right + horizon),
              [#text(size: 9pt, weight: "bold", fill: cat.ink)[#cat.label]],
              [#text(size: 8pt, weight: "semibold", fill: muted)[Página #obs.pagina · Paso #obs.paso]],
            ))
            #text(size: 9.2pt, fill: ink)[#render-prose-content(obs.detail)]
          ]
        ]
      ]

      // Transcribed student procedure with spacious display math & highlighted observed steps
      #if ex.procedure.len() > 0 [
        #v(7pt)
        #block(
          width: 100%,
          fill: surface-soft,
          stroke: 0.55pt + border-subtle,
          radius: 4pt,
          inset: (x: 10pt, y: 8pt),
        )[
          #block(sticky: true, below: 7pt, text(size: 8.2pt, weight: "bold", fill: muted)[
            TU PROCEDIMIENTO TRANSCRITO PASO A PASO
          ])
          #for (idx, line) in ex.procedure.enumerate() [
            #let tone = line.at("tone", default: none)
            #let row-bg = if tone == "error" { red-bg } else if tone == "review" { amber-bg } else { white }
            #let row-border = if tone == "error" {
              (left: 2.5pt + red-border, rest: 0.45pt + red-soft)
            } else if tone == "review" {
              (left: 2.5pt + amber-border, rest: 0.45pt + amber-soft)
            } else {
              0.45pt + border-subtle
            }
            #block(
              width: 100%,
              breakable: false,
              fill: row-bg,
              stroke: row-border,
              radius: 3.5pt,
              inset: (x: 8pt, y: 5.5pt),
              below: if idx + 1 == ex.procedure.len() { 0pt } else { 5.5pt },
              above: 0pt,
              grid(
                columns: (80pt, 1fr),
                align: (left + horizon, left + horizon),
                column-gutter: 8pt,
                [
                  #text(
                    size: 8.3pt,
                    weight: if tone != none { "bold" } else { "regular" },
                    fill: if tone == "error" { red-ink } else if tone == "review" { amber-ink } else { muted },
                  )[Página #line.pagina, paso #line.paso]
                ],
                if line.uncertain {
                  text(size: 9pt, fill: amber-ink, style: "italic")[Fragmento con lectura dudosa.]
                } else {
                  render-step-content(line.content)
                },
              ),
            )
          ]
        ]
      ]
    ]
    #v(14pt)
  ]
]
