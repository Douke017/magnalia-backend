import { openSqliteDatabase } from './database.service.js';
import { runMigrations } from './migrator.js';
import {
  TermNotFoundCliError,
  setCurrentTerm,
} from './current-term.js';

describe('Explicit current term selection', () => {
  it('clears a future term marked current by an earlier 006 and explicitly selects the term in progress', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      runMigrations(db);

      // Simulate an earlier 006 database that marked 1-2027 as current.
      db.prepare(
        'INSERT INTO semestre (id, periodo, vigente) VALUES (?, ?, 0)',
      ).run('66666666-6666-4666-8666-666666666601', '1-2026');
      db.prepare(
        'INSERT INTO semestre (id, periodo, vigente) VALUES (?, ?, 1)',
      ).run('66666666-6666-4666-8666-666666666602', '1-2027');

      // 1. Clear the current term (--ninguno).
      const cleared = setCurrentTerm(db, null);
      expect(cleared.vigente).toBeNull();
      const afterClear = db
        .prepare('SELECT periodo, vigente FROM semestre ORDER BY periodo')
        .all();
      expect(afterClear).toEqual([
        { periodo: '1-2026', vigente: 0 },
        { periodo: '1-2027', vigente: 0 },
      ]);

      // 2. Select 1-2026 explicitly (--periodo 1-2026).
      const selected = setCurrentTerm(db, '1-2026');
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

      // 3. An unknown period leaves the current term selected.
      expect(() => setCurrentTerm(db, '2-2099')).toThrow(
        TermNotFoundCliError,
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
