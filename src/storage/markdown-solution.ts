export interface MarkdownSolutionStep {
  readonly numero: number;
  readonly latex: string;
}

export interface MarkdownExerciseSolution {
  readonly exerciseLabel: string;
  readonly exerciseKey: string;
  readonly steps: readonly MarkdownSolutionStep[];
}

function selectFence(steps: readonly MarkdownSolutionStep[]): string {
  let maxRun = 3;
  for (const step of steps) {
    const matches = step.latex.match(/~{3,}/gu);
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

export function serializeExerciseSolutionMarkdown(
  solution: MarkdownExerciseSolution,
): string {
  const fence = selectFence(solution.steps);
  const lines: string[] = [
    `# Solución de referencia · ${solution.exerciseLabel.replaceAll(/[\r\n]+/gu, ' ').trim()}`,
    '',
    `- Clave: \`${solution.exerciseKey.replaceAll(/[`\r\n]+/gu, '').trim()}\``,
    '',
    '## Pasos',
  ];

  for (const step of solution.steps) {
    lines.push('');
    lines.push(`### Paso ${step.numero}`);
    lines.push(`${fence}latex`);
    lines.push(step.latex);
    lines.push(fence);
  }

  return lines.join('\n') + '\n';
}

export function parseExerciseSolutionMarkdown(
  markdownText: string,
): readonly MarkdownSolutionStep[] {
  const lines = markdownText.replace(/\r\n/gu, '\n').split('\n');
  const steps: MarkdownSolutionStep[] = [];
  let index = 0;

  while (index < lines.length) {
    const headerMatch = /^### Paso (\d+)\s*$/u.exec(lines[index]!);
    if (!headerMatch) {
      index += 1;
      continue;
    }
    const stepNumber = Number(headerMatch[1]);
    index += 1;
    const fenceMatch = /^(~{3,})latex\s*$/u.exec(lines[index] ?? '');
    if (!fenceMatch) {
      throw new Error('Bloque LaTeX de solucion Markdown invalido.');
    }
    const closingFence = fenceMatch[1]!;
    index += 1;
    const blockLines: string[] = [];
    while (index < lines.length && lines[index] !== closingFence) {
      blockLines.push(lines[index]!);
      index += 1;
    }
    if (lines[index] !== closingFence) {
      throw new Error('Bloque LaTeX de solucion Markdown sin cierre.');
    }
    steps.push({
      numero: stepNumber,
      latex: blockLines.join('\n'),
    });
    index += 1;
  }

  if (steps.length === 0) {
    throw new Error('El archivo Markdown de solucion no contiene pasos.');
  }
  return steps;
}
