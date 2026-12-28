import { Inject, Injectable } from '@nestjs/common';
import { isEmail, maxLength, minLength } from 'class-validator';
import {
  canonicalizeSectionDesignation,
  cleanDisplayText,
  isValidSubjectCode,
  isValidSubjectName,
  normalizeComparisonKey,
  normalizeEmail,
  normalizeSubjectCode,
} from '../../../common/validation/academic-normalization.js';
import {
  ACADEMIC_SETUP_REPOSITORY_PORT,
  ROSTER_PARSER_PORT,
  type IAcademicSetupRepository,
  type IRosterFileParser,
} from './ports/academic-setup.port.js';
import {
  RosterFileTooLargeError,
  InvalidRosterError,
  AcademicResourceNotFoundError,
  InvalidAcademicRequestError,
  type CreateSectionCommand,
  type RosterFileInput,
  type CompetencyItemView,
  type RosterRowError,
  type ValidatedRosterRow,
  type EnrollmentView,
  type RosterImportOutcome,
  type CatalogTerm,
} from './types/academic-setup.types.js';
import type { SectionView } from './types/section-view.js';

export const MAX_USABLE_ROSTER_ROWS = 1000;
export const ROSTER_MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_ITEMS_PER_SECTION = 4;
const MAX_NAME_LENGTH = 180;
const MAX_EMAIL_LENGTH = 254;

@Injectable()
export class AcademicSetupService {
  constructor(
    @Inject(ACADEMIC_SETUP_REPOSITORY_PORT)
    private readonly repository: IAcademicSetupRepository,
    @Inject(ROSTER_PARSER_PORT)
    private readonly rosterParser: IRosterFileParser,
  ) {}

  async listTerms(): Promise<CatalogTerm[]> {
    return await this.repository.listTerms();
  }

  async getOrCreateSection(command: CreateSectionCommand): Promise<SectionView> {
    const subjectCodeNorm = normalizeSubjectCode(command.subjectCode);
    const cleanSubjectName = cleanDisplayText(command.subjectName);
    const cleanDesignation = canonicalizeSectionDesignation(
      command.designation,
    );

    if (!isValidSubjectCode(subjectCodeNorm)) {
      throw new InvalidAcademicRequestError(
        'El codigo de materia debe tener el formato SIGLA-NNN (3 letras en mayuscula, guion y 3 digitos, ej. MAT-101).',
      );
    }

    if (
      !minLength(cleanSubjectName, 1) ||
      !maxLength(cleanSubjectName, 200) ||
      !isValidSubjectName(cleanSubjectName)
    ) {
      throw new InvalidAcademicRequestError(
        'El nombre oficial de la materia solo admite letras, espacios y nivel romano opcional I-V (sin digitos arabigos).',
      );
    }

    if (!cleanDesignation) {
      throw new InvalidAcademicRequestError(
        'La designacion del paralelo debe estar en el rango "Paralelo 1" a "Paralelo 7".',
      );
    }

    return await this.repository.getOrCreateSection({
      teacherId: command.teacherId,
      termId: command.termId,
      subjectCodeNorm,
      cleanSubjectName,
      subjectNameNorm: normalizeComparisonKey(cleanSubjectName),
      cleanDesignation,
      designationNorm: normalizeComparisonKey(cleanDesignation),
    });
  }

  async listItems(teacherId: string, sectionId: string): Promise<CompetencyItemView[]> {
    return await this.repository.listItems(teacherId, sectionId);
  }

  async getOrCreateCompetencyItem(
    teacherId: string,
    sectionId: string,
    name: string,
  ): Promise<CompetencyItemView> {
    const cleanName = cleanDisplayText(name);
    if (!minLength(cleanName, 1) || !maxLength(cleanName, 160)) {
      throw new InvalidAcademicRequestError(
        'El nombre del elemento debe contener entre 1 y 160 caracteres.',
      );
    }

    return await this.repository.getOrCreateCompetencyItem(
      teacherId,
      sectionId,
      cleanName,
      normalizeComparisonKey(cleanName),
      MAX_ITEMS_PER_SECTION,
    );
  }

  async deleteItem(
    teacherId: string,
    sectionId: string,
    itemId: string,
  ): Promise<void> {
    await this.repository.deleteItem(teacherId, sectionId, itemId);
  }

  removeEnrollment(teacherId: string, sectionId: string, enrollmentId: string): Promise<void> {
    return this.repository.removeEnrollment(teacherId, sectionId, enrollmentId);
  }

  async listRoster(teacherId: string, sectionId: string): Promise<EnrollmentView[]> {
    return await this.repository.listRoster(teacherId, sectionId);
  }

  async importRoster(
    teacherId: string,
    sectionId: string,
    file: RosterFileInput,
  ): Promise<RosterImportOutcome> {
    if (!(await this.repository.verifySectionOwnership(teacherId, sectionId))) {
      throw new AcademicResourceNotFoundError('Paralelo no encontrado.');
    }

    const rawRows = await this.rosterParser.parse(file);
    if (rawRows.length > MAX_USABLE_ROSTER_ROWS) {
      throw new RosterFileTooLargeError(
        'El archivo de nomina supera el limite maximo de 1.000 filas utiles.',
      );
    }

    if (rawRows.length === 0) {
      throw new InvalidRosterError(
        [{ fila: 1, codigo: 'NOMINA_VACIA' }],
        'La nomina no contiene filas de estudiantes para importar.',
      );
    }

    const errors: RosterRowError[] = [];
    const validRowsByEmail = new Map<string, ValidatedRosterRow>();

    for (const rawRow of rawRows) {
      const cleanName = cleanDisplayText(rawRow.name);
      const emailNorm = normalizeEmail(rawRow.email);

      let rowHasError = false;
      if (
        !minLength(cleanName, 1) ||
        !maxLength(cleanName, MAX_NAME_LENGTH)
      ) {
        errors.push({ fila: rawRow.rowNumber, codigo: 'NOMBRE_REQUERIDO' });
        rowHasError = true;
      }

      if (
        !minLength(emailNorm, 1) ||
        !maxLength(emailNorm, MAX_EMAIL_LENGTH) ||
        !isEmail(emailNorm)
      ) {
        errors.push({ fila: rawRow.rowNumber, codigo: 'CORREO_INVALIDO' });
        rowHasError = true;
      }

      if (rowHasError) {
        continue;
      }

      const nameNorm = normalizeComparisonKey(cleanName);
      const existingInBatch = validRowsByEmail.get(emailNorm);
      if (existingInBatch) {
        if (existingInBatch.nameNorm !== nameNorm) {
          errors.push({
            fila: rawRow.rowNumber,
            codigo: 'IDENTIDAD_EN_CONFLICTO',
          });
        }
        continue;
      }

      validRowsByEmail.set(emailNorm, {
        rowNumber: rawRow.rowNumber,
        cleanName,
        nameNorm,
        emailNorm,
      });
    }

    return await this.repository.applyImportRoster(
      teacherId,
      sectionId,
      Array.from(validRowsByEmail.values()),
      errors,
    );
  }
}
