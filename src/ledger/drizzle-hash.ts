// Drizzle ledger strategy — `drizzle.__drizzle_migrations` keyed by the
// SHA256 of the RAW committed file bytes. Ported from makeros's ephemeral
// apply-runner.
//
//   • key = SHA256(raw file) hex (carried on `MigrationFile.version` by
//     journalDiscovery; this is the SAME hash drizzle-kit records).
//   • created_at = the journal entry's `when` value. NEVER Date.now().
//   • insert = `INSERT (hash, created_at) SELECT $1,$2 WHERE NOT EXISTS(...)`
//   • always created on a throwaway DB (a bare image ships no drizzle schema).

import type { LedgerStrategy, MigrationFile, SqlExecutor } from '../types.js';

export interface DrizzleHashLedgerOptions {
  /** Ledger schema; default 'drizzle'. */
  schema?: string;
  /** Ledger table; default '__drizzle_migrations'. */
  table?: string;
}

export function drizzleHashLedger(
  opts: DrizzleHashLedgerOptions = {},
): LedgerStrategy {
  const schema = opts.schema ?? 'drizzle';
  const table = opts.table ?? '__drizzle_migrations';
  const qualified = `${schema}.${table}`;

  return {
    async ensure(sql: SqlExecutor): Promise<void> {
      // Create the Drizzle ledger if absent. Exact shape PROD uses:
      // id serial pk, hash text, created_at bigint.
      await sql.query(
        `create schema if not exists ${schema};
         create table if not exists ${qualified} (
           id serial primary key,
           hash text,
           created_at bigint
         );`,
      );
    },

    async appliedKeys(sql: SqlExecutor): Promise<Set<string>> {
      const rows = await sql.query<{ hash: string }>(
        `select hash from ${qualified}`,
      );
      return new Set(rows.map((r) => r.hash));
    },

    keyFor(m: MigrationFile): string {
      // journalDiscovery puts the sha256 on `version`.
      if (m.version === undefined) {
        throw new Error(
          `drizzleHashLedger: migration '${m.id}' has no hash (use journalStrategy/journalDiscovery, which sets it).`,
        );
      }
      return m.version;
    },

    async record(sql: SqlExecutor, m: MigrationFile): Promise<void> {
      // hash = SHA256(raw file), created_at = journal `when` (NEVER Date.now()).
      // Idempotent via WHERE NOT EXISTS so the already-exists recovery path
      // can't double-insert.
      await sql.query(
        `insert into ${qualified} (hash, created_at)
           select $1, $2
           where not exists (
             select 1 from ${qualified} where hash = $1
           )`,
        [m.version, m.when ?? null],
      );
    },
  };
}
