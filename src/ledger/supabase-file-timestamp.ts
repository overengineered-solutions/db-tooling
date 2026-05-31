// Supabase ledger strategy — `<schema>.schema_migrations` keyed by the
// 14-digit filename version. Ported from primopicks/oesolutions apply-runners.
//
//   • key = `MigrationFile.version` (the 14-digit filename timestamp)
//   • insert = `INSERT (version, name) ... ON CONFLICT (version) DO NOTHING`
//   • PROD's `supabase_migrations.schema_migrations` is platform-managed —
//     `managed: true` => never CREATE it.
//   • `searchPath` => `SET LOCAL search_path` on beforeApply (per-app schema
//     needs unqualified refs to resolve there first). `false` disables it; the
//     default mirrors primopicks (skip when schema === 'supabase_migrations').

import type { LedgerStrategy, MigrationFile, SqlExecutor } from '../types.js';

export interface SupabaseFileTimestampLedgerOptions {
  /** Ledger schema, e.g. 'supabase_migrations' | 'pp' | 'primopicks'. */
  schema: string;
  /** Ledger table; default 'schema_migrations'. */
  table?: string;
  /** PROD supabase_migrations is platform-managed => true (never CREATE). */
  managed?: boolean;
  /**
   * `SET LOCAL search_path` to run before each migration's DDL. `false`
   * disables it. When omitted, defaults to a per-app path
   * (`<schema>, public, extensions, auth, vault, pg_temp`) EXCEPT when the
   * schema is 'supabase_migrations' (PROD), where it is skipped — matching
   * primopicks's apply-runner exactly.
   */
  searchPath?: string | false;
}

export function supabaseFileTimestampLedger(
  opts: SupabaseFileTimestampLedgerOptions,
): LedgerStrategy {
  const schema = opts.schema;
  const table = opts.table ?? 'schema_migrations';
  const qualified = `${schema}.${table}`;
  const managed = opts.managed ?? false;

  // Resolve the effective search_path. `undefined` => primopicks default
  // (skip for supabase_migrations, else the per-app path). `false` => off.
  const searchPath: string | false =
    opts.searchPath === undefined
      ? schema === 'supabase_migrations'
        ? false
        : `${schema}, public, extensions, auth, vault, pg_temp`
      : opts.searchPath;

  return {
    async ensure(sql: SqlExecutor): Promise<void> {
      // PROD's supabase_migrations.schema_migrations is platform-managed and
      // always present — never CREATE it. For a per-app schema or a bare
      // ephemeral image, create the ledger (same shape PROD uses).
      if (managed) return;
      await sql.query(
        `create schema if not exists ${schema};
         create table if not exists ${qualified} (
           version text primary key,
           name text,
           statements text[]
         );`,
      );
    },

    async appliedKeys(sql: SqlExecutor): Promise<Set<string>> {
      const rows = await sql.query<{ version: string }>(
        `select version from ${qualified}`,
      );
      return new Set(rows.map((r) => r.version));
    },

    keyFor(m: MigrationFile): string {
      if (m.version === undefined) {
        throw new Error(
          `supabaseFileTimestampLedger: migration '${m.id}' has no version (expected a 14-digit filename prefix).`,
        );
      }
      return m.version;
    },

    async record(sql: SqlExecutor, m: MigrationFile): Promise<void> {
      // Insert the ledger row using the FILE timestamp + name. NEVER now().
      // ON CONFLICT DO NOTHING so a re-run (or the already-exists recovery
      // path) is idempotent.
      await sql.query(
        `insert into ${qualified} (version, name)
           values ($1, $2)
           on conflict (version) do nothing`,
        [m.version, m.name ?? null],
      );
    },

    async beforeApply(sql: SqlExecutor): Promise<void> {
      if (searchPath === false) return;
      await sql.query(`SET LOCAL search_path TO ${searchPath}`);
    },
  };
}
