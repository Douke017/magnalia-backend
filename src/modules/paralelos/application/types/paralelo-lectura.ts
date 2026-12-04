export interface MateriaLectura {
  readonly codigo: string;
  readonly nombre: string;
}

export interface SemestreLectura {
  readonly periodo: string;
}

export interface ParaleloLectura {
  readonly id: string;
  readonly designacion: string;
  readonly materia: MateriaLectura;
  readonly semestre: SemestreLectura;
}
