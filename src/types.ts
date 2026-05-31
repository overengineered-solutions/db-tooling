// Shared types for the driver-agnostic migration runner/checker.
//
// The package never imports a database driver. Consumers wire their own
// connection by implementing `SqlExecutor` (or by using one of the optional
// `./adapters/*` subpaths, which DO import a driver as a peer dependency).

// ── error classification ─────────────────────────────────────────────
export type InfraReason = 'auth_failure' | 'connection_refused' | 'unknown';

// ── driver-agnostic SQL executor (the lowest common denominator) ──────
//
// The apply state machine issues literal `"BEGIN"` / `"COMMIT"` /
// `"ROLLBACK"` through `query()` — exactly what the primopicks and makeros
// runners do today against node-postgres — so `SqlExecutor` needs NO
// `begin()` combinator. That keeps it trivially implementable on top of
// `pg`, `postgres`, or anything else.
export interface SqlExecutor {
  /**
   * Run a parameterized statement, returning the result rows. Errors MUST
   * surface the Postgres SQLSTATE on `.code` so `classifyConnectionError`
   * and the ALREADY_EXISTS recovery path can read it (node-postgres and
   * postgres-js both do this).
   */
  query<T = Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ): Promise<T[]>;
  /** Release the connection / pool. */
  end(): Promise<void>;
}

// ── migration discovery ──────────────────────────────────────────────
export interface MigrationFile {
  /** filename-version (supabase) OR journal tag (drizzle) — the human id. */
  id: string;
  path: string;
  /** committed bytes (drizzle hashes THESE; never the rewritten SQL). */
  rawSql: string;
  /** 14-digit timestamp, supabase only. */
  version?: string;
  /** slug, supabase only. */
  name?: string;
  /** drizzle journal tag. */
  tag?: string;
  /** drizzle journal idx (apply order). */
  idx?: number;
  /** drizzle journal `when` — the ledger created_at; NEVER Date.now(). */
  when?: number;
}

export interface DiscoveryStrategy {
  list(): Promise<MigrationFile[]>;
}

// ── ledger ────────────────────────────────────────────────────────────
export interface LedgerStrategy {
  /** CREATE schema+table if absent. No-op when the table is platform-managed. */
  ensure(sql: SqlExecutor): Promise<void>;
  /** Keys already recorded (versions for supabase, hashes for drizzle). */
  appliedKeys(sql: SqlExecutor): Promise<Set<string>>;
  /** Stable key for THIS migration (version | sha256). */
  keyFor(m: MigrationFile): string;
  /** Idempotent insert (ON CONFLICT DO NOTHING / WHERE NOT EXISTS). */
  record(sql: SqlExecutor, m: MigrationFile): Promise<void>;
  /**
   * Run before applying a file's DDL (the supabase ledger sets a per-schema
   * `SET LOCAL search_path`; the drizzle ledger is a no-op).
   */
  beforeApply?(sql: SqlExecutor, m: MigrationFile): Promise<void>;
}

// ── rewriters ─────────────────────────────────────────────────────────
export type Rewriter = (sql: string) => string;

// ── error policy ──────────────────────────────────────────────────────
export interface ErrorPolicy {
  /** SQLSTATEs treated as "object already exists; schema matches". */
  alreadyExists: ReadonlySet<string>;
  /** Connection/auth classifier; returns null for a real DDL error. */
  classify: (e: unknown) => InfraReason | null;
}

export type Dialect = 'supabase' | 'drizzle';

// ── ##PARITY_RESULT## fence payload (stdout contract) ─────────────────
//
// Exported so a later parity-engine collapse (Track D.2) can build on the
// same fenced JSON line the OES audit-automation already greps for.
export interface ParityResultPayload {
  tool: string;
  [key: string]: unknown;
}
