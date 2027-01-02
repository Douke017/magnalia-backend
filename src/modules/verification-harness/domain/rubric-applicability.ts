import { exerciseIdentity } from '../../../common/validation/exercise-identity.js';
import type {
  PartitionReferenceEntry,
  RubricRuleDescriptor,
} from './booklet-evaluation.types.js';

export type FamilyRubricCoverageState = 'UNSPECIFIED' | 'COVERED' | 'UNCOVERED';

export interface ResolvedFamilyRubric {
  readonly state: FamilyRubricCoverageState;
  readonly coveredLabels: ReadonlySet<string>;
  readonly rules: readonly RubricRuleDescriptor[];
}

function isGeneralRubricRule(rule: RubricRuleDescriptor): boolean {
  return rule.alcance !== 'SPECIFIC' && rule.ejercicios === undefined;
}

export function resolveApplicableRubricForFamily(
  rubric: readonly RubricRuleDescriptor[] | undefined,
  familyEntries: readonly Pick<
    PartitionReferenceEntry,
    'ejercicio' | 'claveEjercicio'
  >[],
): ResolvedFamilyRubric {
  const coveredLabels = new Set<string>();
  if (rubric === undefined) {
    return { state: 'UNSPECIFIED', coveredLabels, rules: [] };
  }
  if (rubric.length === 0 || familyEntries.length === 0) {
    return { state: 'UNCOVERED', coveredLabels, rules: [] };
  }

  const labelByKey = new Map<string, string>();
  const exactLabels = new Set<string>();
  for (const entry of familyEntries) {
    exactLabels.add(entry.ejercicio);
    labelByKey.set(entry.claveEjercicio, entry.ejercicio);
    labelByKey.set(exerciseIdentity(entry.ejercicio).key, entry.ejercicio);
  }

  const scopedRules: RubricRuleDescriptor[] = [];
  for (const rule of rubric) {
    if (isGeneralRubricRule(rule)) {
      for (const label of exactLabels) coveredLabels.add(label);
      scopedRules.push({
        nombre: rule.nombre,
        descripcion: rule.descripcion,
      });
      continue;
    }

    const targets = rule.ejercicios ?? [];
    if (targets.length === 0) {
      // Specific group with zero linked exercises: never promote to general.
      continue;
    }

    const matchedFamilyLabels: string[] = [];
    const seen = new Set<string>();
    for (const targetLabel of targets) {
      const canonical = exactLabels.has(targetLabel)
        ? targetLabel
        : labelByKey.get(exerciseIdentity(targetLabel).key);
      if (canonical && !seen.has(canonical)) {
        coveredLabels.add(canonical);
        seen.add(canonical);
        matchedFamilyLabels.push(canonical);
      }
    }

    if (matchedFamilyLabels.length > 0) {
      scopedRules.push({
        nombre: rule.nombre,
        descripcion: rule.descripcion,
        alcance: 'SPECIFIC',
        ejercicios: matchedFamilyLabels,
      });
    }
  }

  return {
    coveredLabels,
    state: scopedRules.length > 0 ? 'COVERED' : 'UNCOVERED',
    rules: scopedRules,
  };
}
