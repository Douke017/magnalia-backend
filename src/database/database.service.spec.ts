import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  openSqliteDatabase,
  runImmediateTransaction,
} from './database.service.js';

describe('database.service (SQLite WAL y transacciones inmediatas)', () => {
  it('habilita foreign_keys y journal_mode WAL en base de archivo', () => {
    const dir = mkdtempSync(join(tmpdir(), 'magnalia-db-pragmas-'));
    const dbPath = join(dir, 'test.sqlite');
    const db = openSqliteDatabase(dbPath);
    try {
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
      expect(
        String(db.pragma('journal_mode', { simple: true })).toLowerCase(),
      ).toBe('wal');
    } finally {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runImmediateTransaction confirma escritura y revierte atomicamente ante error', () => {
    const db = openSqliteDatabase(':memory:');
    try {
      db.exec('CREATE TABLE items (id INTEGER PRIMARY KEY, valor TEXT NOT NULL)');

      const inserted = runImmediateTransaction(db, () => {
        db.prepare('INSERT INTO items (id, valor) VALUES (?, ?)').run(1, 'ok');
        return 1;
      });
      expect(inserted).toBe(1);

      expect(() =>
        runImmediateTransaction(db, () => {
          db.prepare('INSERT INTO items (id, valor) VALUES (?, ?)').run(
            2,
            'temporal',
          );
          throw new Error('fallo_forzado');
        }),
      ).toThrow('fallo_forzado');

      const rows = db.prepare('SELECT id, valor FROM items ORDER BY id').all();
      expect(rows).toEqual([{ id: 1, valor: 'ok' }]);
    } finally {
      db.close();
    }
  });
});
