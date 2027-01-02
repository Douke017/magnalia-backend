import { computeCompetencySnapshotHash } from './competency-snapshot.js';
import { createHash, randomUUID } from 'node:crypto';
import { rubricImpactHash } from './rubric-impact.js';
import { Inject, Injectable } from '@nestjs/common';
import { cleanDisplayText } from '../../../common/validation/academic-normalization.js';
import { isValidUuid } from '../../../common/validation/uuid.js';
import {
  ArtifactCache,
  prepareUtf8Artifact,
} from '../../../storage/artifact-cache.js';
import {
  ObjectNotFoundError,
  ObjectStorageUnavailableError,
} from '../../../storage/object-storage.port.js';
import {
  parseSubjectRubricYaml,
  serializeSubjectRubricYaml,
} from '../../../storage/yaml-document.js';
import {
  SUBJECT_RUBRIC_REPOSITORY_PORT,
  type ISubjectRubricRepository,
} from './ports/subject-rubric.port.js';
import {
  AcademicDependencyUnavailableError,
  AcademicResourceNotFoundError,
  InvalidAcademicRequestError,
} from './types/academic-setup.types.js';
import {
  RubricIdempotencyKeyReusedError,
  StaleRubricVersionError,
  StaleRubricImpactError,
  type RubricCriterionView,
  type RubricImpactPreviewView,
  type SavedSubjectRubricResult,
  type SaveRubricCriterionInput,
  type SaveSubjectRubricCommand,
  type SubjectRubricView,
} from './types/subject-rubric.types.js';

const GROUP_CODE_REGEX = /^[A-Z][A-Z0-9_]{1,31}$/u;
const MAX_CRITERIA_PER_SUBJECT = 40;

function normalizeCriteria(
  rawCriteria: readonly SaveRubricCriterionInput[],
): RubricCriterionView[] {
  if (rawCriteria.length < 1 || rawCriteria.length > MAX_CRITERIA_PER_SUBJECT) {
    throw new InvalidAcademicRequestError(
      `La rubrica debe contener entre 1 y ${MAX_CRITERIA_PER_SUBJECT} criterios.`,
    );
  }

  const byGroup = new Map<string, RubricCriterionView[]>();
  const seenIds = new Set<string>();

  for (const item of rawCriteria) {
    const groupCode = item.grupoCodigo.trim().toUpperCase();
    if (!GROUP_CODE_REGEX.test(groupCode)) {
      throw new InvalidAcademicRequestError(
        'Cada grupoCodigo debe iniciar con letra mayuscula y usar solo A-Z, 0-9 o guion bajo (2 a 32 caracteres).',
      );
    }
    const cleanName = cleanDisplayText(item.nombre);
    const cleanDescription = item.descripcion.trim();
    if (cleanName.length < 1 || cleanName.length > 120) {
      throw new InvalidAcademicRequestError(
        'El nombre de cada criterio debe tener entre 1 y 120 caracteres.',
      );
    }
    if (cleanDescription.length < 1 || cleanDescription.length > 1000) {
      throw new InvalidAcademicRequestError(
        'La descripcion de cada criterio debe tener entre 1 y 1000 caracteres.',
      );
    }
    if (!Number.isSafeInteger(item.orden) || item.orden < 1) {
      throw new InvalidAcademicRequestError(
        'El orden del criterio debe ser un entero positivo.',
      );
    }

    const id =
      item.id && isValidUuid(item.id.trim())
        ? item.id.trim().toLowerCase()
        : randomUUID();
    if (seenIds.has(id)) {
      throw new InvalidAcademicRequestError(
        'No se permiten identificadores de criterio duplicados.',
      );
    }
    seenIds.add(id);

    const bucket = byGroup.get(groupCode) ?? [];
    bucket.push({
      id,
      grupoCodigo: groupCode,
      orden: item.orden,
      nombre: cleanName,
      descripcion: cleanDescription,
      activo: Boolean(item.activo),
    });
    byGroup.set(groupCode, bucket);
  }

  const normalized: RubricCriterionView[] = [];
  const sortedGroups = Array.from(byGroup.keys()).sort((a, b) => {
    if (a === 'GENERAL') return -1;
    if (b === 'GENERAL') return 1;
    return a.localeCompare(b);
  });

  for (const groupCode of sortedGroups) {
    const items = byGroup.get(groupCode)!;
    items.sort((a, b) => a.orden - b.orden);
    for (let index = 0; index < items.length; index += 1) {
      const current = items[index]!;
      if (current.orden !== index + 1) {
        throw new InvalidAcademicRequestError(
          `Los criterios del grupo ${groupCode} deben tener orden consecutivo desde 1.`,
        );
      }
      normalized.push(current);
    }
  }

  if (!normalized.some((item) => item.activo)) {
    throw new InvalidAcademicRequestError(
      'La rubrica debe mantener al menos un criterio activo.',
    );
  }

  if (
    !normalized.some(
      (item) => item.activo && item.grupoCodigo === 'GENERAL',
    )
  ) {
    throw new InvalidAcademicRequestError(
      'La rubrica debe mantener al menos un criterio general activo para cubrir los ejercicios de la asignatura.',
    );
  }

  return normalized;
}

function buildRubricRequestFingerprint(
  baseHash: string | null,
  criteria: readonly RubricCriterionView[],
  impactHash?: string,
): string {
  if (impactHash) {
    // New clients bind a retry to the preview as well as the typed rules.
    // Generated criterion UUIDs vary between two identical HTTP requests.
    const rules = criteria.map((item) => [
      item.grupoCodigo, item.orden, item.nombre, item.descripcion, item.activo,
    ]);
    return createHash('sha256')
      .update(JSON.stringify([baseHash, impactHash, rules]))
      .digest('hex');
  }
  // Preserve the keys of earlier clients for their original retry window.
  const canonical = [
    baseHash ?? 'NULL',
    ...criteria.map(
      (c) =>
        `${c.grupoCodigo}|${c.orden}|${c.nombre}|${c.descripcion}|${c.activo ? '1' : '0'}`,
    ),
  ].join('\n');
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

@Injectable()
export class SubjectRubricService {
  constructor(
    @Inject(SUBJECT_RUBRIC_REPOSITORY_PORT)
    private readonly repository: ISubjectRubricRepository,
    private readonly artifactCache: ArtifactCache,
  ) {}

  async getRubric(
    teacherId: string,
    sectionId: string,
  ): Promise<SubjectRubricView> {
    const context = await this.repository.findContextBySection(
      teacherId,
      sectionId,
    );
    if (!context) {
      throw new AcademicResourceNotFoundError('Paralelo no encontrado.');
    }

    let resolvedCriteria = context.criteria;
    if (
      context.rubricObjectId &&
      context.rubricStorageKey &&
      context.rubricSha256
    ) {
      try {
        const yamlText = await this.artifactCache.getTextBySha256(
          context.rubricStorageKey,
          context.rubricSha256,
        );
        const parsedDocument = parseSubjectRubricYaml(yamlText);
        if (parsedDocument.criteria.length > 0) {
          resolvedCriteria = parsedDocument.criteria.map((criterion) => ({
            id: criterion.id,
            grupoCodigo: criterion.groupCode,
            orden: criterion.order,
            nombre: criterion.name,
            descripcion: criterion.description,
            activo: criterion.active,
          }));
        }
      } catch (error) {
        if (
          error instanceof ObjectStorageUnavailableError ||
          error instanceof ObjectNotFoundError
        ) {
          throw new AcademicDependencyUnavailableError(
            'El documento confirmado de la rubrica no esta disponible temporalmente en almacenamiento privado.',
          );
        }
        throw error;
      }
    }

    return {
      docenteMateriaId: context.teacherSubjectId,
      materia: {
        codigo: context.subjectCode,
        nombre: context.subjectName,
      },
      confirmada:
        context.confirmedAt !== null && context.rubricObjectId !== null,
      confirmadaEn: context.confirmedAt,
      rubricaHash: context.rubricHash,
      criterios: resolvedCriteria,
    };
  }

  async previousVersions(teacherId: string, sectionId: string): Promise<SubjectRubricView[]> {
    const context = await this.repository.findContextBySection(teacherId, sectionId);
    if (!context) throw new AcademicResourceNotFoundError('Paralelo no encontrado.');
    return this.repository.listPreviousVersions(teacherId, sectionId);
  }

  async previewImpact(
    teacherId: string,
    sectionId: string,
  ): Promise<RubricImpactPreviewView> {
    const preview = await this.repository.previewImpactBySection(
      teacherId,
      sectionId,
    );
    if (!preview) {
      throw new AcademicResourceNotFoundError('Paralelo no encontrado.');
    }
    return preview;
  }

  async saveRubric(
    command: SaveSubjectRubricCommand,
  ): Promise<SavedSubjectRubricResult> {
    const idempotencyKey = command.idempotencyKey.trim().toLowerCase();
    if (!isValidUuid(idempotencyKey)) {
      throw new InvalidAcademicRequestError(
        'La cabecera Idempotency-Key es obligatoria y debe ser un UUID valido.',
      );
    }
    if (
      command.baseHash !== null &&
      !/^[a-f0-9]{64}$/iu.test(command.baseHash.trim())
    ) {
      throw new InvalidAcademicRequestError(
        'rubricaHashBase debe ser un hash SHA-256 valido de 64 caracteres hexadecimales o null.',
      );
    }
    const baseHash = command.baseHash
      ? command.baseHash.trim().toLowerCase()
      : null;

    const normalizedCriteria = normalizeCriteria(command.criteria);
    const context = await this.repository.findContextBySection(
      command.teacherId,
      command.sectionId,
    );
    if (!context) {
      throw new AcademicResourceNotFoundError('Paralelo no encontrado.');
    }

    const requestFingerprint = buildRubricRequestFingerprint(
      baseHash,
      normalizedCriteria,
      command.impactHash,
    );

    const existingHit = await this.repository.findIdempotencyHit(
      command.teacherId,
      context.teacherSubjectId,
      idempotencyKey,
    );
    if (existingHit) {
      if (existingHit.fingerprint !== requestFingerprint) {
        throw new RubricIdempotencyKeyReusedError();
      }
      if (existingHit.superseded) {
        throw new StaleRubricVersionError(existingHit.rubric.rubricaHash,
          'Ese guardado ya se realizó y otra versión lo sustituyó. Se conserva la rúbrica vigente.');
      }
      const impact = await this.previewImpact(
        command.teacherId,
        command.sectionId,
      );
      return {
        rubrica: existingHit.rubric,
        impacto: impact,
      };
    }

    if (context.rubricHash !== baseHash) {
      throw new StaleRubricVersionError(context.rubricHash);
    }

    // Avoid uploading a new document for a known conflict. The repository
    // repeats the check under lock in case the scope changes during upload.
    if (command.impactHash) {
      const current = await this.previewImpact(command.teacherId, command.sectionId);
      if (rubricImpactHash(current) !== command.impactHash) {
        throw new StaleRubricImpactError();
      }
    }

    const versionCriteria: RubricCriterionView[] =
      context.confirmedAt !== null
        ? normalizedCriteria.map((item) => ({
            ...item,
            id: randomUUID(),
          }))
        : normalizedCriteria;

    const competencyElements = context.competencyElements ?? [];
    const expectedTermId = context.termId ?? null;
    const expectedCompetencySnapshotHash = computeCompetencySnapshotHash(
      expectedTermId,
      competencyElements,
    );

    const nowIso = new Date().toISOString();
    const objectId = randomUUID();
    const storageKey = `rubricas/${context.teacherSubjectId}/${objectId}.yaml`;
    const yamlText = serializeSubjectRubricYaml({
      teacherSubjectId: context.teacherSubjectId,
      subjectCode: context.subjectCode,
      subjectName: context.subjectName,
      ...(context.termPeriod ? { termPeriod: context.termPeriod } : {}),
      confirmedAt: nowIso,
      competencyElements,
      criteria: versionCriteria.map((item) => ({
        id: item.id,
        groupCode: item.grupoCodigo,
        order: item.orden,
        name: item.nombre,
        description: item.descripcion,
        active: item.activo,
      })),
    });
    const prepared = prepareUtf8Artifact(yamlText);

    await this.repository.registerPendingRubricObject({
      id: objectId,
      storageKey,
      sizeBytes: prepared.sizeBytes,
      sha256: prepared.sha256,
      nowIso,
    });

    try {
      await this.artifactCache.putTextArtifact({
        key: storageKey,
        contentType: 'application/yaml',
        text: yamlText,
      });
    } catch (error) {
      await this.repository
        .scheduleUnconfirmedRubricObjectCleanup(objectId, new Date().toISOString())
        .catch(() => undefined);
      if (error instanceof ObjectStorageUnavailableError) {
        throw new AcademicDependencyUnavailableError(
          'No fue posible almacenar el documento YAML de la rubrica en este momento.',
        );
      }
      throw error;
    }

    let outcome: Awaited<
      ReturnType<ISubjectRubricRepository['commitSubjectRubric']>
    >;
    try {
      outcome = await this.repository.commitSubjectRubric({
        teacherId: command.teacherId,
        teacherSubjectId: context.teacherSubjectId,
        idempotencyKey,
        requestFingerprint,
        sectionId: command.sectionId,
        expectedTermId,
        expectedCompetencySnapshotHash,
        expectedImpactHash: command.impactHash,
        expectedBaseHash: baseHash,
        objectId,
        rubricHash: prepared.sha256,
        criteria: versionCriteria,
        nowIso: new Date().toISOString(),
      });
    } catch (error) {
      await this.repository
        .scheduleUnconfirmedRubricObjectCleanup(objectId, new Date().toISOString())
        .catch(() => undefined);
      throw error;
    }

    if (outcome.kind === 'replay') {
      await this.repository.scheduleUnconfirmedRubricObjectCleanup(objectId, new Date().toISOString());
    }
    if (outcome.kind === 'saved' || outcome.kind === 'replay') {
      const impact = await this.previewImpact(
        command.teacherId,
        command.sectionId,
      );
      return {
        rubrica: outcome.rubric,
        impacto: impact,
      };
    }

    await this.repository
      .scheduleUnconfirmedRubricObjectCleanup(objectId, new Date().toISOString())
      .catch(() => undefined);

    if (outcome.kind === 'key_reused') {
      throw new RubricIdempotencyKeyReusedError();
    }
    if (outcome.kind === 'impact_changed') throw new StaleRubricImpactError();
    if (outcome.kind === 'stale') {
      throw new StaleRubricVersionError(outcome.currentHash);
    }
    throw new AcademicResourceNotFoundError('Paralelo no encontrado.');
  }
}
