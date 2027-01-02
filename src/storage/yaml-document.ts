export interface YamlPageStepRecord {
  readonly ejercicio: string;
  readonly lectura: 'LEGIBLE' | 'DUDOSA';
  readonly latex: string | null;
  readonly marcaCierre?: 'RESPUESTA' | 'INCONCLUSO' | 'LIMITE_VISIBLE' | 'FINAL';
  readonly region?: {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  } | null;
}

export interface YamlPageTranscriptionDocument {
  readonly model: string;
  readonly pageNumber: number;
  readonly steps: readonly YamlPageStepRecord[];
}

export interface YamlRubricCriterionRecord {
  readonly id: string;
  readonly groupCode: string;
  readonly order: number;
  readonly name: string;
  readonly description: string;
  readonly active: boolean;
}

export interface YamlCompetencyElementRecord {
  readonly id: string;
  readonly sectionDesignation: string;
  readonly order: number;
  readonly name: string;
}

export interface YamlSubjectRubricDocument {
  readonly teacherSubjectId: string;
  readonly subjectCode: string;
  readonly subjectName?: string;
  readonly termPeriod?: string;
  readonly confirmedAt: string;
  readonly competencyElements?: readonly YamlCompetencyElementRecord[];
  readonly criteria: readonly YamlRubricCriterionRecord[];
}

function encodeYamlString(value: string): string {
  let out = '"';
  for (const ch of value) {
    switch (ch) {
      case '\\':
        out += '\\\\';
        break;
      case '"':
        out += '\\"';
        break;
      case '\n':
        out += '\\n';
        break;
      case '\r':
        out += '\\r';
        break;
      case '\t':
        out += '\\t';
        break;
      default:
        out += ch;
        break;
    }
  }
  return out + '"';
}

function decodeYamlScalar(raw: string): string | number | boolean | null {
  const trimmed = raw.trim();
  if (trimmed === 'null' || trimmed === '~') {
    return null;
  }
  if (trimmed === 'true') {
    return true;
  }
  if (trimmed === 'false') {
    return false;
  }
  if (/^-?\d+$/u.test(trimmed)) {
    return Number(trimmed);
  }
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    let out = '';
    for (let index = 1; index < trimmed.length - 1; index += 1) {
      const ch = trimmed[index]!;
      if (ch !== '\\') {
        out += ch;
        continue;
      }
      index += 1;
      const esc = trimmed[index];
      switch (esc) {
        case '\\':
          out += '\\';
          break;
        case '"':
          out += '"';
          break;
        case 'n':
          out += '\n';
          break;
        case 'r':
          out += '\r';
          break;
        case 't':
          out += '\t';
          break;
        default:
          throw new Error('Secuencia de escape YAML no reconocida.');
      }
    }
    return out;
  }
  return trimmed;
}

function splitKeyValue(line: string): [string, string] {
  const colonIndex = line.indexOf(':');
  if (colonIndex <= 0) {
    throw new Error('Linea YAML invalida.');
  }
  return [line.slice(0, colonIndex).trim(), line.slice(colonIndex + 1).trim()];
}

export function serializePageTranscriptionYaml(
  doc: YamlPageTranscriptionDocument,
): string {
  const lines: string[] = [
    'format: "magnalia.page-transcription.v1"',
    `model: ${encodeYamlString(doc.model)}`,
    `pageNumber: ${doc.pageNumber}`,
  ];
  if (doc.steps.length === 0) {
    lines.push('steps: []');
    return lines.join('\n') + '\n';
  }
  lines.push('steps:');
  for (const step of doc.steps) {
    lines.push(`  - ejercicio: ${encodeYamlString(step.ejercicio)}`);
    lines.push(`    lectura: ${encodeYamlString(step.lectura)}`);
    lines.push(
      `    latex: ${step.latex === null ? 'null' : encodeYamlString(step.latex)}`,
    );
    lines.push(
      `    marcaCierre: ${step.marcaCierre ? encodeYamlString(step.marcaCierre) : 'null'}`,
    );
    if (step.region) {
      lines.push(`    regionX: ${step.region.x}`);
      lines.push(`    regionY: ${step.region.y}`);
      lines.push(`    regionWidth: ${step.region.width}`);
      lines.push(`    regionHeight: ${step.region.height}`);
    } else {
      lines.push('    regionX: null');
      lines.push('    regionY: null');
      lines.push('    regionWidth: null');
      lines.push('    regionHeight: null');
    }
  }
  return lines.join('\n') + '\n';
}

export function parsePageTranscriptionYaml(
  yamlText: string,
): YamlPageTranscriptionDocument {
  const rawLines = yamlText
    .split(/\r?\n/u)
    .filter((line) => line.trim().length > 0 && !line.trim().startsWith('#'));

  let format = '';
  let model = '';
  let pageNumber = 0;
  const steps: Array<Record<string, string | number | boolean | null>> = [];
  let currentStep: Record<string, string | number | boolean | null> | null =
    null;

  for (const line of rawLines) {
    if (line.startsWith('  - ')) {
      currentStep = {};
      steps.push(currentStep);
      const [k, v] = splitKeyValue(line.slice(4));
      currentStep[k] = decodeYamlScalar(v);
      continue;
    }
    if (line.startsWith('    ') && currentStep) {
      const [k, v] = splitKeyValue(line.slice(4));
      currentStep[k] = decodeYamlScalar(v);
      continue;
    }
    const [k, v] = splitKeyValue(line);
    if (k === 'format') format = String(decodeYamlScalar(v));
    else if (k === 'model') model = String(decodeYamlScalar(v));
    else if (k === 'pageNumber') pageNumber = Number(decodeYamlScalar(v));
    else if (k === 'steps' && v === '[]') {
      currentStep = null;
    }
  }

  if (
    format !== 'magnalia.page-transcription.v1' ||
    !model ||
    !Number.isSafeInteger(pageNumber) ||
    pageNumber < 1
  ) {
    throw new Error('Documento YAML de transcripcion invalido.');
  }

  return {
    model,
    pageNumber,
    steps: steps.map((item) => {
      const ejercicio = item['ejercicio'];
      const lectura = item['lectura'];
      const latex = item['latex'];
      const marcaCierre = item['marcaCierre'];
      const rx = item['regionX'];
      const ry = item['regionY'];
      const rw = item['regionWidth'];
      const rh = item['regionHeight'];
      if (
        typeof ejercicio !== 'string' ||
        (lectura !== 'LEGIBLE' && lectura !== 'DUDOSA') ||
        (latex !== null && typeof latex !== 'string')
      ) {
        throw new Error('Paso YAML de transcripcion invalido.');
      }
      const hasRegion =
        typeof rx === 'number' &&
        typeof ry === 'number' &&
        typeof rw === 'number' &&
        typeof rh === 'number';
      return {
        ejercicio,
        lectura,
        latex,
        ...(marcaCierre === 'RESPUESTA' ||
        marcaCierre === 'INCONCLUSO' ||
        marcaCierre === 'LIMITE_VISIBLE' ||
        marcaCierre === 'FINAL'
          ? { marcaCierre }
          : {}),
        region: hasRegion ? { x: rx, y: ry, width: rw, height: rh } : null,
      };
    }),
  };
}

export function serializeSubjectRubricYaml(
  doc: YamlSubjectRubricDocument,
): string {
  const lines: string[] = [
    'format: "magnalia.subject-context.v2"',
    `teacherSubjectId: ${encodeYamlString(doc.teacherSubjectId)}`,
    `subjectCode: ${encodeYamlString(doc.subjectCode)}`,
  ];
  if (doc.subjectName) {
    lines.push(`subjectName: ${encodeYamlString(doc.subjectName)}`);
  }
  if (doc.termPeriod) {
    lines.push(`termPeriod: ${encodeYamlString(doc.termPeriod)}`);
  }
  lines.push(`confirmedAt: ${encodeYamlString(doc.confirmedAt)}`);

  const elements = doc.competencyElements ?? [];
  if (elements.length === 0) {
    lines.push('competencyElements: []');
  } else {
    lines.push('competencyElements:');
    for (const element of elements) {
      lines.push(`  - id: ${encodeYamlString(element.id)}`);
      lines.push(
        `    sectionDesignation: ${encodeYamlString(element.sectionDesignation)}`,
      );
      lines.push(`    order: ${element.order}`);
      lines.push(`    name: ${encodeYamlString(element.name)}`);
    }
  }

  if (doc.criteria.length === 0) {
    lines.push('criteria: []');
    return lines.join('\n') + '\n';
  }
  lines.push('criteria:');
  for (const criterion of doc.criteria) {
    lines.push(`  - id: ${encodeYamlString(criterion.id)}`);
    lines.push(`    groupCode: ${encodeYamlString(criterion.groupCode)}`);
    lines.push(`    order: ${criterion.order}`);
    lines.push(`    name: ${encodeYamlString(criterion.name)}`);
    lines.push(`    description: ${encodeYamlString(criterion.description)}`);
    lines.push(`    active: ${criterion.active ? 'true' : 'false'}`);
  }
  return lines.join('\n') + '\n';
}

export function parseSubjectRubricYaml(
  yamlText: string,
): YamlSubjectRubricDocument {
  const rawLines = yamlText
    .split(/\r?\n/u)
    .filter((line) => line.trim().length > 0 && !line.trim().startsWith('#'));

  let format = '';
  let teacherSubjectId = '';
  let subjectCode = '';
  let subjectName: string | undefined;
  let termPeriod: string | undefined;
  let confirmedAt = '';
  let activeSection: 'competencyElements' | 'criteria' | null = null;
  const competencyElements: Array<
    Record<string, string | number | boolean | null>
  > = [];
  const criteria: Array<Record<string, string | number | boolean | null>> = [];
  let current: Record<string, string | number | boolean | null> | null = null;

  for (const line of rawLines) {
    if (line.startsWith('  - ')) {
      current = {};
      if (activeSection === 'competencyElements') {
        competencyElements.push(current);
      } else {
        criteria.push(current);
      }
      const [k, v] = splitKeyValue(line.slice(4));
      current[k] = decodeYamlScalar(v);
      continue;
    }
    if (line.startsWith('    ') && current) {
      const [k, v] = splitKeyValue(line.slice(4));
      current[k] = decodeYamlScalar(v);
      continue;
    }
    const [k, v] = splitKeyValue(line);
    current = null;
    if (k === 'format') format = String(decodeYamlScalar(v));
    else if (k === 'teacherSubjectId')
      teacherSubjectId = String(decodeYamlScalar(v));
    else if (k === 'subjectCode') subjectCode = String(decodeYamlScalar(v));
    else if (k === 'subjectName') {
      const parsedName = decodeYamlScalar(v);
      if (typeof parsedName === 'string' && parsedName.length > 0) {
        subjectName = parsedName;
      }
    } else if (k === 'termPeriod') {
      const parsedTerm = decodeYamlScalar(v);
      if (typeof parsedTerm === 'string' && parsedTerm.length > 0) {
        termPeriod = parsedTerm;
      }
    } else if (k === 'confirmedAt') confirmedAt = String(decodeYamlScalar(v));
    else if (k === 'competencyElements') {
      activeSection = v === '[]' ? null : 'competencyElements';
    } else if (k === 'criteria') {
      activeSection = v === '[]' ? null : 'criteria';
    }
  }

  if (
    (format !== 'magnalia.subject-context.v2' &&
      format !== 'magnalia.subject-rubric.v1') ||
    !teacherSubjectId ||
    !subjectCode ||
    !confirmedAt
  ) {
    throw new Error('Documento YAML de rubrica invalido.');
  }

  return {
    teacherSubjectId,
    subjectCode,
    ...(subjectName ? { subjectName } : {}),
    ...(termPeriod ? { termPeriod } : {}),
    confirmedAt,
    competencyElements: competencyElements.map((item) => {
      if (
        typeof item['id'] !== 'string' ||
        typeof item['sectionDesignation'] !== 'string' ||
        typeof item['order'] !== 'number' ||
        typeof item['name'] !== 'string'
      ) {
        throw new Error('Elemento de competencia YAML invalido.');
      }
      return {
        id: item['id'],
        sectionDesignation: item['sectionDesignation'],
        order: item['order'],
        name: item['name'],
      };
    }),
    criteria: criteria.map((item) => {
      if (
        typeof item['id'] !== 'string' ||
        typeof item['groupCode'] !== 'string' ||
        typeof item['order'] !== 'number' ||
        typeof item['name'] !== 'string' ||
        typeof item['description'] !== 'string' ||
        typeof item['active'] !== 'boolean'
      ) {
        throw new Error('Criterio YAML de rubrica invalido.');
      }
      return {
        id: item['id'],
        groupCode: item['groupCode'],
        order: item['order'],
        name: item['name'],
        description: item['description'],
        active: item['active'],
      };
    }),
  };
}
