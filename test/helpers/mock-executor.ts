import type { SqlExecutor } from '../../src/types.js';

export interface RecordedQuery {
  text: string;
  params?: unknown[];
}

/**
 * A scriptable in-memory SqlExecutor for unit tests. `responder` maps a query
 * to either rows (returned) or an Error (thrown — set `.code` for SQLSTATE).
 * Every call is recorded in `.queries` (BEGIN/COMMIT/ROLLBACK included) so the
 * apply state machine's transaction shape can be asserted.
 */
export class MockExecutor implements SqlExecutor {
  queries: RecordedQuery[] = [];
  ended = false;

  constructor(
    private responder: (q: RecordedQuery) => unknown[] | Error = () => [],
  ) {}

  async query<T = Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ): Promise<T[]> {
    const q: RecordedQuery = params === undefined ? { text } : { text, params };
    this.queries.push(q);
    const res = this.responder(q);
    if (res instanceof Error) throw res;
    return res as T[];
  }

  async end(): Promise<void> {
    this.ended = true;
  }

  /** The query texts, trimmed, in call order — convenient for assertions. */
  texts(): string[] {
    return this.queries.map((q) => q.text.trim());
  }
}

export function pgError(code: string, message = `error ${code}`): Error {
  const e = new Error(message) as Error & { code: string };
  e.code = code;
  return e;
}
