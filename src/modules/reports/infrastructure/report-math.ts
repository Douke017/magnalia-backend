import { stripUnbalancedMathDelimiters } from '../../../common/validation/math-delimiters.js';
import { latexToTypst, type Formula, type RichContent } from './latex-to-typst.js';

export type { RichContent } from './latex-to-typst.js';

const UNRENDERED = '[Fórmula pendiente de representación]';
const LATEX_COMMAND = /\\(?:[A-Za-z]+|[()[\]{}\\])/u;
const INLINE_MATH = /\$\$([\s\S]+?)\$\$|\$([^$\n]+?)\$|\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]/gu;
const GREEK_EQUATION = /(?<![\p{L}\\])\\?(?:delta|epsilon|varepsilon)\s*=\s*\\?(?:delta|epsilon|varepsilon)(?:\s*\/\s*\d+)?\b/gu;
const ARRAY_COMMAND = /\\begin\{array\}\s*\{([lcr|]+)\}|\\end\{array\}|\\(?:hline\b|cline\s*\{\s*(\d+)\s*-\s*(\d+)\s*\})/gu;

interface ArrayLayout {
  columns: string[];
  vertical: number[];
  horizontal: { y: number; start: number; end: number }[];
}

function arrayLayout(spec: string): ArrayLayout {
  const layout: ArrayLayout = { columns: [], vertical: [], horizontal: [] };
  for (const char of spec) {
    if (char === '|') {
      if (!layout.vertical.includes(layout.columns.length)) {
        layout.vertical.push(layout.columns.length);
      }
    } else {
      layout.columns.push(char);
    }
  }
  return layout;
}

function parseMath(source: string): Formula[] | undefined {
  // Feed the existing parser's matrix production, carrying array layout as text
  // tokens that can be removed from the parsed rows without touching the cells.
  const markerPrefix = 'magnaliaArrayMarker';
  if (source.includes(markerPrefix)) return;
  const layouts: ArrayLayout[] = [];
  const rules: { start: number; end: number }[] = [];
  let arrayDepth = 0;
  const encoded = source.replace(
    ARRAY_COMMAND,
    (command: string, specification?: string, start?: string, end?: string) => {
      if (specification !== undefined) {
        arrayDepth++;
        const index = layouts.push(arrayLayout(specification)) - 1;
        return command + '\\text{' + markerPrefix + 'Layout' + index + '}';
      }
      if (command === '\\end{array}') {
        arrayDepth--;
        return command;
      }
      if (arrayDepth <= 0) return command;
      const index = rules.push(start && end ? { start: Number(start) - 1, end: Number(end) } :
        { start: 0, end: Number.MAX_SAFE_INTEGER }) - 1;
      return '\\text{' + markerPrefix + 'Rule' + index + '}';
    },
  );
  const parsed = latexToTypst(encoded
    .replace(/\\(?:middle\s*\||mid\b)/gu, '∣')
    .replace(/\\qquad\b/gu, '\\text{  }')
    .replace(/\\quad\b/gu, '\\text{ }'));
  if (parsed.kind === 'literal' || parsed.items.length === 0) return;

  const markerIndex = (node: Formula | undefined, kind: 'Layout' | 'Rule') => {
    const prefix = markerPrefix + kind;
    if (node?.kind === 'text' && node.value.startsWith(prefix)) {
      return Number(node.value.slice(prefix.length));
    }
  };

  const visit = (items: Formula[]): void => {
    for (const node of items) {
      switch (node.kind) {
        case 'group': case 'delimited': case 'accent':
          visit(node.value);
          break;
        case 'scripts':
          visit([node.base, ...(node.sub ?? []), ...(node.sup ?? [])]);
          break;
        case 'root':
          visit(node.value);
          visit(node.index ?? []);
          break;
        case 'fraction':
          visit(node.numerator);
          visit(node.denominator);
          break;
        case 'matrix':
        case 'cases': {
          const marker = markerIndex(node.rows[0]?.[0]?.[0], 'Layout');
          const layout = marker === undefined ? undefined : layouts[marker];
          if (layout) {
            node.rows[0]![0]!.shift();
            const width = Math.max(layout.columns.length, ...node.rows.map((row) => row.length));
            while (layout.columns.length < width) layout.columns.push('c');
            node.rows = node.rows.filter((row, y) => {
              const first = row[0]!;
              let rule = markerIndex(first[0], 'Rule');
              while (rule !== undefined) {
                const { start, end } = rules[rule]!;
                if (start >= 0 && start < width && end > start) {
                  layout.horizontal.push({ y, start, end: Math.min(end, width) });
                }
                first.shift();
                rule = markerIndex(first[0], 'Rule');
              }
              return y !== node.rows.length - 1 || !row.every((cell) => cell.length === 0)
                || !layout.horizontal.some((rule) => rule.y === y);
            });
            Object.assign(node, { arrayLayout: layout });
          }
          for (const row of node.rows) for (const cell of row) visit(cell);
          break;
        }
        case 'text': {
          const unwrapped = renderInlineSymbolsInProse(
            node.value.replace(/\\text(?:rm|bf|it|normal)?\{([^{}]*)\}/gu, '$1'),
          );
          node.value = LATEX_COMMAND.test(unwrapped) ? UNRENDERED : unwrapped;
          break;
        }
      }
    }
  };
  visit(parsed.items);
  return parsed.items;
}

const PROSE_SYMBOLS: Record<string, string> = {
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  epsilon: 'ε',
  varepsilon: 'ϵ',
  theta: 'θ',
  lambda: 'λ',
  mu: 'μ',
  pi: 'π',
  sigma: 'σ',
  omega: 'ω',
  infty: '∞',
  to: '→',
  rightarrow: '→',
  Rightarrow: '⇒',
  implies: '⇒',
  Leftrightarrow: '⇔',
  iff: '⇔',
  le: '≤',
  leq: '≤',
  ge: '≥',
  geq: '≥',
  ne: '≠',
  neq: '≠',
  approx: '≈',
  forall: '∀',
  exists: '∃',
  in: '∈',
  notin: '∉',
  setminus: '∖',
  cdot: '⋅',
  times: '×',
  pm: '±',
  mp: '∓',
  lq: '‘',
  rq: '’',
  textquotedblleft: '“',
  textquotedblright: '”',
  quad: ' ',
  qquad: '  ',
};

function renderInlineSymbolsInProse(value: string): string {
  return value
    .replace(/\\text(?:rm|bf|it|normal)?\{([^{}]*)\}/gu, '$1')
    .replace(/\\([A-Za-z]+)\b/gu, (match, name: string) =>
      Object.prototype.hasOwnProperty.call(PROSE_SYMBOLS, name) ? PROSE_SYMBOLS[name]! : match,
    );
}

// Decode only printable Spanish characters. Never turn an escape into TeX syntax.
function displaySpanishText(source: string): string {
  return source.replace(/\\\\|\\textquestiondown\b\s?|\\u(00[\da-fA-F]{2})/gu,
    (raw: string, code?: string) => {
      if (!code) return raw.startsWith('\\textquestiondown') ? '¿' : raw;
      const char = String.fromCharCode(parseInt(code, 16));
      return /^[áéíóúüñ¿¡]$/iu.test(char) ? char : raw;
    });
}

// Interpret display escapes without rewriting the stored source or editor offsets.
// Consume row breaks as a pair. In Spanish \" can also delimit quoted text.
function displayEscapes(source: string): string {
  const withSmartQuotes = displaySpanishText(source).replace(/``([^`'\n]{1,120})''/gu, '“$1”');
  return withSmartQuotes.replace(
    /\\\\|(?<=\p{L}{2})\\"([aeoAEO])(?=\p{L})|(?<!\p{L})\\"([^"\\{}]*)\\"|\\textcircled\s*\{\s*(0|[1-9]|1\d|20)\s*\}|\\(['"~^`])(?:\{([aeiouAEIOUnN]|\\i)\}|([aeiouAEIOUnN]|\\i\b))|\\"/gu,
    (
      original,
      misplacedAcute?: string,
      quote?: string,
      number?: string,
      accent?: string,
      grouped?: string,
      single?: string,
    ) => {
      if (misplacedAcute !== undefined) {
        return (misplacedAcute + '\u0301').normalize('NFC');
      }
      if (quote !== undefined) return '"' + quote + '"';
      if (number !== undefined)
        return number === '0' ? '⓪' : String.fromCodePoint(0x245f + Number(number));
      const letter = grouped ?? single;
      if (!letter) return original === '\\"' ? '"' : original;
      if (accent === '"' && !/[uUiI]/u.test(letter)) return '"' + original.slice(2);
      const base = letter === '\\i' ? 'i' : letter;
      const mark =
        accent === "'"
          ? '\u0301'
          : accent === '~'
            ? '\u0303'
            : accent === '^'
              ? '\u0302'
              : accent === '`'
                ? '\u0300'
                : '\u0308';
      return (base + mark).normalize('NFC');
    },
  );
}

export function latexToReportContent(source: string, mode: 'math' | 'prose' = 'math'): RichContent {
  const clean = displayEscapes(stripUnbalancedMathDelimiters(source));
  if (!clean) return { kind: 'literal', value: '' };
  const textOnly = /^\\text(?:rm|normal)?\{([^{}\\]+)\}$/u.exec(clean)?.[1];
  if (textOnly !== undefined) return latexToReportContent(textOnly, 'prose');

  const segments: Extract<RichContent, { kind: 'rich' }>['segments'] = [];
  const addMath = (value: string) => {
    const items = parseMath(value);
    if (items) segments.push({ kind: 'math', items });
    else segments.push({ kind: 'prose', value: UNRENDERED });
  };
  const addProse = (value: string) => {
    if (!value) return;
    const normalized = renderInlineSymbolsInProse(value);
    segments.push({ kind: 'prose', value: LATEX_COMMAND.test(normalized) ? UNRENDERED : normalized });
  };
  const addMixedProse = (value: string) => {
    let cursor = 0;
    for (const match of value.matchAll(GREEK_EQUATION)) {
      addProse(value.slice(cursor, match.index));
      addMath(match[0].replace(/\\?([a-z]+)/gu, '\\$1'));
      cursor = match.index + match[0].length;
    }
    addProse(value.slice(cursor));
  };

  const matches = [...clean.matchAll(INLINE_MATH)];
  if (matches.length > 0) {
    let cursor = 0;
    for (const match of matches) {
      addMixedProse(clean.slice(cursor, match.index));
      addMath(match[1] ?? match[2] ?? match[3] ?? match[4]!);
      cursor = match.index + match[0].length;
    }
    addMixedProse(clean.slice(cursor));
  } else if (mode === 'math' && LATEX_COMMAND.test(clean)) {
    const items = parseMath(clean);
    if (items) return { kind: 'math', items };
    addMixedProse(clean);
  } else if (
    mode === 'prose' || clean.search(GREEK_EQUATION) !== -1 ||
    /(?:^|\s)\p{L}{3,}\s+\p{L}{3,}(?=[\s.,;:]|$)/u.test(clean)
  ) {
    addMixedProse(clean);
  } else {
    const items = parseMath(clean);
    if (items) return { kind: 'math', items };
    addProse(clean);
  }
  if (segments.length === 1) {
    const segment = segments[0]!;
    return segment.kind === 'math' ? segment : { kind: 'literal', value: segment.value };
  }
  return { kind: 'rich', segments };
}
