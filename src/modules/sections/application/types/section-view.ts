export interface SubjectView {
  readonly codigo: string;
  readonly nombre: string;
}

export interface TermView {
  readonly periodo: string;
}

export interface SectionView {
  readonly id: string;
  readonly designacion: string;
  readonly materia: SubjectView;
  readonly semestre: TermView;
}
