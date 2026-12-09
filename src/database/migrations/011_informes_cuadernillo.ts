import type Database from 'better-sqlite3';
import type { Migration } from './001_oferta_academica_y_sesiones.js';

export const migration011InformesCuadernillo: Migration = {
  version: '011',
  name: 'informes_cuadernillo',
  up(db: Database.Database): void {
    db.exec(`
      CREATE TABLE informe_cuadernillo (
        cuadernillo_id TEXT PRIMARY KEY NOT NULL
          REFERENCES cuadernillo(id) ON DELETE RESTRICT,
        objeto_id TEXT NOT NULL UNIQUE
          REFERENCES objeto_privado(id) ON DELETE RESTRICT,
        creado_en TEXT NOT NULL
      );
    `);
  },
};
