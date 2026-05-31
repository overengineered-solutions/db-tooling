// Optional adapter: wrap node-postgres (`pg`) as an `SqlExecutor`.
//
// `pg` is an OPTIONAL peerDependency — importing THIS subpath is what pulls it
// in. The core package (`createMigrationRunner` etc.) never imports a driver;
// an app on `pg` opts in here, an app on postgres-js uses `./postgres-js`, and
// an app with a bespoke client passes its own `SqlExecutor`.
//
// This is the executor both primopicks and makeros use today (their runners
// construct a `new Client()` and issue literal BEGIN/COMMIT/ROLLBACK via
// `client.query`).

import { Client } from 'pg';

import type { SqlExecutor } from '../types.js';

export interface PgExecutorOptions {
  connectionString: string;
}

/**
 * Construct an `SqlExecutor` backed by a single node-postgres `Client`. The
 * client connects lazily on the first `query()` call. `pg` surfaces the
 * SQLSTATE on `error.code`, which is what `classifyConnectionError` and the
 * ALREADY_EXISTS recovery path read.
 */
export function pgExecutor(opts: PgExecutorOptions): SqlExecutor {
  const client = new Client({ connectionString: opts.connectionString });
  let connected = false;

  return {
    async query<T = Record<string, unknown>>(
      text: string,
      params?: unknown[],
    ): Promise<T[]> {
      if (!connected) {
        await client.connect();
        connected = true;
      }
      const res = await client.query(text, params as unknown[] | undefined);
      return res.rows as T[];
    },
    async end(): Promise<void> {
      if (connected) await client.end();
    },
  };
}
