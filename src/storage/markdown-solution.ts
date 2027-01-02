export interface MarkdownSolutionStep {
  readonly numero: number;
  readonly latex: string;
}

export interface MarkdownExerciseSolution {
  readonly exerciseLabel: string;
  readonly exerciseKey: string;
  readonly subjectCode?: string;
  readonly subjectName?: string;
  readonly competencyElement?: string;
  readonly statementLatex?: string;
  readonly steps: readonly MarkdownSolutionStep[];
}

export interface ParsedExerciseSolutionDocument {
  readonly isVersion2Format: boolean;
  readonly hasStatementSection: boolean;
  readonly statementLatex?: string;
  readonly steps: readonly MarkdownSolutionStep[];
}

const SOLUTION_FORMAT_V2 = 'magnalia.exercise-solution.v2';

function selectFence(
  steps: readonly MarkdownSolutionStep[],
  extraBlock?: string,
): string {
  let maxRun = 3;
  const texts = [
    ...(extraBlock ? [extraBlock] : []),
    ...steps.map((step) => step.latex),
  ];
  for (const text of texts) {
    const matches = text.match(/~{3,}/gu);
    if (matches) {
      for (const run of matches) {
        if (run.length >= maxRun) {
          maxRun = run.length + 1;
        }
      }
    }
  }
  return '~'.repeat(maxRun);
}

function cleanSingleLine(value: string): string {
  return value.replaceAll(/[\r\n]+/gu, ' ').trim();
}

export function serializeExerciseSolutionMarkdown(
  solution: MarkdownExerciseSolution,
): string {
  const cleanStatement = solution.statementLatex?.trim() || undefined;
  const fence = selectFence(solution.steps, cleanStatement);
  const lines: string[] = [
    `# Solución de referencia · ${cleanSingleLine(solution.exerciseLabel)}`,
    '',
    `- Formato: \`${SOLUTION_FORMAT_V2}\``,
    `- Clave: \`${solution.exerciseKey.replaceAll(/[`\r\n]+/gu, '').trim()}\``,
  ];
  if (solution.subjectCode && solution.subjectName) {
    lines.push(
      `- Asignatura: ${cleanSingleLine(solution.subjectCode)} · ${cleanSingleLine(solution.subjectName)}`,
    );
  }
  if (solution.competencyElement) {
    lines.push(
      `- Elemento de competencia: ${cleanSingleLine(solution.competencyElement)}`,
    );
  }
  if (cleanStatement) {
    lines.push('');
    lines.push('## Enunciado');
    lines.push('');
    lines.push(`${fence}latex`);
    lines.push(cleanStatement);
    lines.push(fence);
  }
  lines.push('');
  lines.push('## Pasos');

  for (const step of solution.steps) {
    lines.push('');
    lines.push(`### Paso ${step.numero}`);
    lines.push(`${fence}latex`);
    lines.push(step.latex);
    lines.push(fence);
  }

  return lines.join('\n') + '\n';
}

function readFencedLatexBlock(
  lines: readonly string[],
  startIndex: number,
  errorLabel: string,
): { readonly content: string; readonly nextIndex: number } {
  let cursor = startIndex;
  while (cursor < lines.length && lines[cursor]!.trim().length === 0) {
    cursor += 1;
  }
  const fenceMatch = /^(~{3,})latex\s*$/u.exec(lines[cursor] ?? '');
  if (!fenceMatch) {
    throw new Error(`Bloque LaTeX de ${errorLabel} Markdown invalido.`);
  }
  const closingFence = fenceMatch[1]!;
  cursor += 1;
  const blockLines: string[] = [];
  while (cursor < lines.length && lines[cursor] !== closingFence) {
    blockLines.push(lines[cursor]!);
    cursor += 1;
  }
  if (lines[cursor] !== closingFence) {
    throw new Error(`Bloque LaTeX de ${errorLabel} Markdown sin cierre.`);
  }
  return {
    content: blockLines.join('\n'),
    nextIndex: cursor + 1,
  };
}

export function parseExerciseSolutionDocument(
  markdownText: string,
): ParsedExerciseSolutionDocument {
  const lines = markdownText.replace(/\r\n/gu, '\n').split('\n');
  const steps: MarkdownSolutionStep[] = [];
  let isVersion2Format = false;
  let hasStatementSection = false;
  let statementLatex: string | undefined;
  let sawStepsSection = false;
  let activeSection: 'preamble' | 'statement' | 'steps' = 'preamble';
  let index = 0;

  while (index < lines.length) {
    const line = lines[index]!;

    if (activeSection === 'preamble') {
      const formatMatch = /^- Formato:\s*`([^`]+)`\s*$/u.exec(line.trim());
      if (formatMatch?.[1]?.trim() === SOLUTION_FORMAT_V2) {
        isVersion2Format = true;
        index += 1;
        continue;
      }
    }

    if (/^## Enunciado\s*$/u.test(line)) {
      activeSection = 'statement';
      hasStatementSection = true;
      const parsedBlock = readFencedLatexBlock(lines, index + 1, 'enunciado');
      const trimmed = parsedBlock.content.trim();
      if (trimmed.length > 0) {
        statementLatex = trimmed;
      }
      index = parsedBlock.nextIndex;
      continue;
    }

    if (/^## Pasos\s*$/u.test(line)) {
      activeSection = 'steps';
      sawStepsSection = true;
      index += 1;
      continue;
    }

    // Legacy files without `## Pasos` allowed `### Paso N` directly in preamble,
    // but never inside `## Enunciado`.
    if (activeSection === 'steps' || (!sawStepsSection && activeSection === 'preamble')) {
      const stepMatch = /^### Paso (\d+)\s*$/u.exec(line);
      if (stepMatch) {
        const stepNumber = Number(stepMatch[1]);
        const parsedBlock = readFencedLatexBlock(lines, index + 1, 'solucion');
        steps.push({
          numero: stepNumber,
          latex: parsedBlock.content,
        });
        index = parsedBlock.nextIndex;
        continue;
      }
    }

    // Skip any stray fenced block outside recognized headers so inner lines are never misread as headers.
    const strayFence = /^(~{3,})[a-zA-Z0-9_-]*\s*$/u.exec(line);
    if (strayFence) {
      const closing = strayFence[1]!;
      index += 1;
      while (index < lines.length && lines[index] !== closing) {
        index += 1;
      }
      if (index < lines.length) {
        index += 1;
      }
      continue;
    }

    index += 1;
  }

  if (steps.length === 0) {
    throw new Error('Documento Markdown de solucion sin pasos.');
  }

  return {
    isVersion2Format,
    hasStatementSection,
    ...(statementLatex !== undefined ? { statementLatex } : {}),
    steps,
  };
}

export function parseExerciseSolutionMarkdown(
  markdownText: string,
): readonly MarkdownSolutionStep[] {
  return parseExerciseSolutionDocument(markdownText).steps;
}

export function resolveVerifiedExerciseStatement(input: {
  readonly storedStatementLatex: string | null | undefined;
  readonly exerciseLabel: string;
  readonly parsedDocument: ParsedExerciseSolutionDocument | null;
}): string | undefined {
  const { storedStatementLatex, exerciseLabel, parsedDocument } = input;
  if (parsedDocument) {
    if (parsedDocument.hasStatementSection) {
      return parsedDocument.statementLatex;
    }
    if (parsedDocument.isVersion2Format) {
      return undefined;
    }
  }

  const cleanStored = storedStatementLatex?.trim() ?? '';
  if (!cleanStored || cleanStored === exerciseLabel.trim()) {
    return undefined;
  }
  const legacyFirstStep = parsedDocument?.steps[0]?.latex.trim();
  if (legacyFirstStep !== undefined && cleanStored === legacyFirstStep) {
    return undefined;
  }
  return cleanStored;
}
