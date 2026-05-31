// Optional adapter: wrap postgres-js (`postgres`) as an `SqlExecutor`.
//
// `postgres` is an OPTIONAL peerDependency — importing THIS subpath pulls it
// in. postgres-js has a tagged-template API (`sql`...``); for the runner's
// literal/parameterized statements we use `sql.unsafe(text, params)`, which is
// the documented escape hatch for dynamically-built query text. postgres-js
// surfaces the SQLSTATE on `error.code`, matching what the classifier reads.

import postgres from 'postgres';

import type { SqlExecutor } from '../types.js';

export interface PostgresJsExecutorOptions {
  connectionString: string;
}

/**
 * Construct an `SqlExecutor` backed by a postgres-js connection. Parameterized
 * statements go through `sql.unsafe(text, params)`; `end()` closes the pool.
 */
export function postgresJsExecutor(
  opts: PostgresJsExecutorOptions,
): SqlExecutor {
  const sql = postgres(opts.connectionString);

  return {
    async query<T = Record<string, unknown>>(
      text: string,
      params?: unknown[],
    ): Promise<T[]> {
      const rows = await sql.unsafe(text, params as never[] | undefined);
      return rows as unknown as T[];
    },
    async end(): Promise<void> {
      await sql.end();
    },
  };
}
