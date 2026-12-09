import { openSqliteDatabase } from './database.service.js';
import { runMigrations } from './migrator.js';
import {
  SemestreNoEncontradoCliError,
  setSemestreVigente,
} from './semestre-vigente.js';

describe('setSemestreVigente (correccion explicita de semestre vigente)', () => {
  it('permite desactivar un semestre futuro marcado por una 006 previa y designar explicitamente el periodo en curso', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db);

      // Simular estado dejado por una 006 anterior donde 1-2027 quedo vigente
      db.prepare(
        'INSERT INTO semestre (id, periodo, vigente) VALUES (?, ?, 0)',
      ).run('66666666-6666-4666-8666-666666666601', '1-2026');
      db.prepare(
        'INSERT INTO semestre (id, periodo, vigente) VALUES (?, ?, 1)',
      ).run('66666666-6666-4666-8666-666666666602', '1-2027');

      // 1. Desactivar vigencia (--ninguno)
      const cleared = setSemestreVigente(db, null);
      expect(cleared.vigente).toBeNull();
      const afterClear = db
        .prepare('SELECT periodo, vigente FROM semestre ORDER BY periodo')
        .all();
      expect(afterClear).toEqual([
        { periodo: '1-2026', vigente: 0 },
        { periodo: '1-2027', vigente: 0 },
      ]);

      // 2. Designar explicitamente 1-2026 (--periodo 1-2026)
      const selected = setSemestreVigente(db, '1-2026');
      expect(selected.vigente).toEqual({
        id: '66666666-6666-4666-8666-666666666601',
        periodo: '1-2026',
      });
      const afterSelect = db
        .prepare('SELECT periodo, vigente FROM semestre ORDER BY periodo')
        .all();
      expect(afterSelect).toEqual([
        { periodo: '1-2026', vigente: 1 },
        { periodo: '1-2027', vigente: 0 },
      ]);

      // 3. Periodo inexistente falla sin alterar el vigente actual
      expect(() => setSemestreVigente(db, '2-2099')).toThrow(
        SemestreNoEncontradoCliError,
      );
      const untouched = db
        .prepare('SELECT periodo, vigente FROM semestre ORDER BY periodo')
        .all();
      expect(untouched).toEqual([
        { periodo: '1-2026', vigente: 1 },
        { periodo: '1-2027', vigente: 0 },
      ]);
    } finally {
      db.close();
    }
  });
});
