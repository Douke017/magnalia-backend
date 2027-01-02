import {
  createIsolatedPostgresDatabase,
  TEST_POSTGRES_URL,
} from '../../test/helpers/postgres-test-db.js';
import { migratePostgres } from './postgres-migrator.js';

it.skipIf(!TEST_POSTGRES_URL)(
  'upgrades 009 once and keeps an unknown family nullable',
  async () => {
    const test = await createIsolatedPostgresDatabase();
    try {
      // Recreate exactly the previous schema in the isolated test namespace.
      await test.pool.query(
        'ALTER TABLE paso_desarrollo DROP COLUMN clave_familia_compartida',
      );
      await test.pool.query(
        "DELETE FROM migraciones_aplicadas WHERE version='postgres-010'",
      );
      expect(await migratePostgres(test.pool)).toBe(true);
      expect(await migratePostgres(test.pool)).toBe(false);
      const columns = await test.pool.query(
        "SELECT is_nullable FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='paso_desarrollo' AND column_name='clave_familia_compartida'",
      );
      expect(columns.rows).toEqual([{ is_nullable: 'YES' }]);
    } finally {
      await test.close();
    }
  },
);
