import type Database from 'better-sqlite3';

export interface Migration {
  readonly version: string;
  readonly name: string;
  readonly requiresForeignKeysOff?: boolean;
  up(db: Database.Database): void;
}

export const migration001OfertaAcademicaYSesiones: Migration = {
  version: '001',
  name: 'oferta_academica_y_sesiones',
  up(db: Database.Database): void {
    db.exec(`
      CREATE TABLE IF NOT EXISTS persona (
        id TEXT PRIMARY KEY,
        correo_universitario TEXT NOT NULL UNIQUE COLLATE NOCASE,
        nombre_completo TEXT NOT NULL,
        ci TEXT NULL,
        perfil_acceso TEXT NOT NULL CHECK (perfil_acceso IN ('DOCENTE', 'ESTUDIANTE', 'SIN_ACCESO')),
        google_sub TEXT NULL UNIQUE,
        creado_en TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS materia (
        id TEXT PRIMARY KEY,
        codigo TEXT NOT NULL UNIQUE,
        nombre TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS semestre (
        id TEXT PRIMARY KEY,
        periodo TEXT NOT NULL UNIQUE
      );

      CREATE TABLE IF NOT EXISTS paralelo (
        id TEXT PRIMARY KEY,
        materia_id TEXT NOT NULL,
        semestre_id TEXT NOT NULL,
        docente_id TEXT NOT NULL,
        designacion TEXT NOT NULL,
        FOREIGN KEY (materia_id) REFERENCES materia(id) ON DELETE RESTRICT,
        FOREIGN KEY (semestre_id) REFERENCES semestre(id) ON DELETE RESTRICT,
        FOREIGN KEY (docente_id) REFERENCES persona(id) ON DELETE RESTRICT,
        UNIQUE (materia_id, semestre_id, designacion)
      );

      CREATE TABLE IF NOT EXISTS sesion (
        id TEXT PRIMARY KEY,
        token_hash TEXT NOT NULL UNIQUE,
        docente_id TEXT NOT NULL,
        creada_en TEXT NOT NULL,
        expira_en TEXT NOT NULL,
        revocada_en TEXT NULL,
        FOREIGN KEY (docente_id) REFERENCES persona(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS oauth_estado (
        estado TEXT PRIMARY KEY,
        nonce TEXT NOT NULL,
        creado_en TEXT NOT NULL,
        expira_en TEXT NOT NULL,
        consumido_en TEXT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_paralelo_docente_id ON paralelo(docente_id);
      CREATE INDEX IF NOT EXISTS idx_paralelo_materia_semestre ON paralelo(materia_id, semestre_id);
      CREATE INDEX IF NOT EXISTS idx_sesion_docente_id ON sesion(docente_id);
      CREATE INDEX IF NOT EXISTS idx_sesion_expira_en ON sesion(expira_en);
    `);
  },
};
