// The driver-agnostic apply-runner.
//
// A thin orchestrator over four pluggable strategies — discovery, ledger,
// rewriters, errorPolicy — preserving the per-leg recovery state machine that
// is byte-identical across primopicks + makeros today:
//
//   BEGIN → [ledger.beforeApply] → run rewritten SQL → ledger.record → COMMIT
//   on ALREADY_EXISTS error: ROLLBACK, then ledger.record in a SEPARATE
//     BEGIN/COMMIT (the object already exists; schema matches) => "already_existed"
//   any other error: rethrow (hard-fail)
//
// The runner NEVER imports a driver and NEVER reads process.env — the caller
// passes a ready `SqlExecutor` (its own, or one from `./adapters/*`) and
// decides `process.exit`.

import {
  ALREADY_EXISTS_CODES,
  classifyConnectionError,
} from './errors.js';
import { emitParityResult } from './parity-result.js';
import {
  filenameStrategy,
  journalStrategy,
} from './discovery.js';
import { supabaseFileTimestampLedger } from './ledger/supabase-file-timestamp.js';
import { drizzleHashLedger } from './ledger/drizzle-hash.js';
import type {
  DiscoveryStrategy,
  ErrorPolicy,
  InfraReason,
  LedgerStrategy,
  MigrationFile,
  Rewriter,
  SqlExecutor,
} from './types.js';

export interface MigrationRunnerConfig {
  /** App-provided executor (own driver or one of the `./adapters/*`). */
  sql: SqlExecutor;
  discovery: DiscoveryStrategy;
  ledger: LedgerStrategy;
  /** Rewriters applied in order before each migration's DDL. [] = raw apply. */
  rewriters?: Rewriter[];
  errorPolicy?: Partial<ErrorPolicy>;
  /** The `tool` field in the ##PARITY_RESULT## fence. */
  tool: string;
  /** Print pending files, write nothing. */
  dryRun?: boolean;
  /**
   * Reserved for callers that want to thread their --strict flag through to
   * the emitted result. The runner itself never soft-warns on a DDL error
   * (an apply failure is always `ok:false`); --strict only governs the
   * caller's exit decision around a clean dry-run.
   */
  strict?: boolean;
  /** Log sink; default console.log. */
  log?: (line: string) => void;
}

export interface RunResult {
  ok: boolean;
  applied: string[];
  alreadyExisted: string[];
  pending: number;
  dryRun: boolean;
  infraReason?: InfraReason;
  detail?: string;
}

type ApplyOutcome = 'applied' | 'already_existed';

export function createMigrationRunner(cfg: MigrationRunnerConfig): {
  run(): Promise<RunResult>;
} {
  const log = cfg.log ?? console.log;
  const rewriters = cfg.rewriters ?? [];
  const alreadyExists = cfg.errorPolicy?.alreadyExists ?? ALREADY_EXISTS_CODES;
  const classify = cfg.errorPolicy?.classify ?? classifyConnectionError;
  const dryRun = cfg.dryRun ?? false;

  const applyRewrites = (raw: string): string =>
    rewriters.reduce((acc, rw) => rw(acc), raw);

  async function applyOne(m: MigrationFile): Promise<ApplyOutcome> {
    const sql = applyRewrites(m.rawSql);

    await cfg.sql.query('BEGIN');
    try {
      if (cfg.ledger.beforeApply) await cfg.ledger.beforeApply(cfg.sql, m);
      await cfg.sql.query(sql);
      await cfg.ledger.record(cfg.sql, m);
      await cfg.sql.query('COMMIT');
      return 'applied';
    } catch (err) {
      try {
        await cfg.sql.query('ROLLBACK');
      } catch {
        // already rolled back / connection broken
      }
      const code = (err as { code?: string } | null)?.code ?? '';
      if (alreadyExists.has(code)) {
        // Schema already matches — record the ledger row in a fresh txn.
        await cfg.sql.query('BEGIN');
        try {
          await cfg.ledger.record(cfg.sql, m);
          await cfg.sql.query('COMMIT');
        } catch (e2) {
          try {
            await cfg.sql.query('ROLLBACK');
          } catch {
            // already rolled back
          }
          throw e2;
        }
        return 'already_existed';
      }
      throw err;
    }
  }

  async function run(): Promise<RunResult> {
    const applied: string[] = [];
    const alreadyExisted: string[] = [];
    try {
      const all = await cfg.discovery.list();
      log(`${cfg.tool}: read ${all.length} migration file(s).`);

      await cfg.ledger.ensure(cfg.sql);
      const appliedKeys = await cfg.ledger.appliedKeys(cfg.sql);
      log(`${cfg.tool}: ledger has ${appliedKeys.size} key(s).`);

      const pending = all.filter((m) => !appliedKeys.has(cfg.ledger.keyFor(m)));
      log(`${cfg.tool}: ${pending.length} migration(s) pending.`);

      if (dryRun) {
        for (const m of pending) log(`  [dry-run] would apply ${m.id}`);
        const result: RunResult = {
          ok: true,
          applied: [],
          alreadyExisted: [],
          pending: pending.length,
          dryRun: true,
        };
        emitParityResult({ tool: cfg.tool, ...result }, log);
        return result;
      }

      for (const m of pending) {
        log(`${cfg.tool}: applying ${m.id}…`);
        const outcome = await applyOne(m);
        if (outcome === 'already_existed') {
          alreadyExisted.push(m.id);
          log(`${cfg.tool}: ${m.id} objects already existed — ledger row recorded.`);
        } else {
          applied.push(m.id);
        }
      }

      log(
        `${cfg.tool}: OK — applied ${applied.length}, already-existed ${alreadyExisted.length}.`,
      );
      const result: RunResult = {
        ok: true,
        applied,
        alreadyExisted,
        pending: 0,
        dryRun: false,
      };
      emitParityResult({ tool: cfg.tool, ...result }, log);
      return result;
    } catch (err) {
      const infraReason = classify(err) ?? undefined;
      const detail = err instanceof Error ? err.message : String(err);
      const result: RunResult = {
        ok: false,
        applied,
        alreadyExisted,
        pending: 0,
        dryRun: false,
        ...(infraReason ? { infraReason } : {}),
        detail,
      };
      emitParityResult({ tool: cfg.tool, ...result }, log);
      return result;
    } finally {
      await cfg.sql.end().catch(() => {});
    }
  }

  return { run };
}

// ── dialect-default sugar (thin wrappers) ────────────────────────────

export function supabaseDefaults(opts: {
  migrationsDir: string;
  schema: string;
  managed?: boolean;
  searchPath?: string | false;
}): { discovery: DiscoveryStrategy; ledger: LedgerStrategy } {
  return {
    discovery: filenameStrategy({ migrationsDir: opts.migrationsDir }),
    ledger: supabaseFileTimestampLedger({
      schema: opts.schema,
      ...(opts.managed !== undefined ? { managed: opts.managed } : {}),
      ...(opts.searchPath !== undefined ? { searchPath: opts.searchPath } : {}),
    }),
  };
}

export function drizzleDefaults(opts: {
  migrationsDir: string;
  journalPath?: string;
  ledgerSchema?: string;
}): { discovery: DiscoveryStrategy; ledger: LedgerStrategy } {
  return {
    discovery: journalStrategy({
      migrationsDir: opts.migrationsDir,
      ...(opts.journalPath !== undefined ? { journalPath: opts.journalPath } : {}),
    }),
    ledger: drizzleHashLedger(
      opts.ledgerSchema !== undefined ? { schema: opts.ledgerSchema } : {},
    ),
  };
}
