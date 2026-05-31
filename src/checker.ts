// The driver-agnostic check-applied complement to createMigrationRunner.
//
// Asserts every committed migration has a corresponding ledger row on the
// target. Reports the gaps; the CALLER decides process.exit (the sibling
// scripts exit 1 on a gap under --strict, 2 on a connection error). Like the
// runner, this never imports a driver and never reads process.env.
//
// CRITICAL (safety-scripts-strict-mode doctrine): a check that no-ops when its
// input is missing is gate theater. This package takes a ready SqlExecutor, so
// "missing connection env" is resolved (and hard-failed) by the caller BEFORE
// it ever constructs the executor — there is no silent-skip path here.

import { classifyConnectionError } from './errors.js';
import type {
  DiscoveryStrategy,
  ErrorPolicy,
  InfraReason,
  LedgerStrategy,
  SqlExecutor,
} from './types.js';

export interface MigrationCheckerConfig {
  sql: SqlExecutor;
  discovery: DiscoveryStrategy;
  ledger: LedgerStrategy;
  errorPolicy?: Partial<ErrorPolicy>;
  /** Caller's --strict flag; surfaced on the result for the exit decision. */
  strict: boolean;
  tool: string;
  log?: (line: string) => void;
}

export interface CheckResult {
  ok: boolean;
  /** `MigrationFile.id`s present in the repo but absent from the ledger. */
  missing: string[];
  ledgerCount: number;
  strict: boolean;
  infraReason?: InfraReason;
  detail?: string;
}

export function createMigrationChecker(cfg: MigrationCheckerConfig): {
  check(): Promise<CheckResult>;
} {
  const log = cfg.log ?? console.log;
  const classify = cfg.errorPolicy?.classify ?? classifyConnectionError;

  async function check(): Promise<CheckResult> {
    try {
      const all = await cfg.discovery.list();
      log(`${cfg.tool}: ${all.length} committed migration(s).`);

      const appliedKeys = await cfg.ledger.appliedKeys(cfg.sql);
      log(`${cfg.tool}: ledger has ${appliedKeys.size} row(s).`);

      const missing = all
        .filter((m) => !appliedKeys.has(cfg.ledger.keyFor(m)))
        .map((m) => m.id)
        .sort();

      if (missing.length === 0) {
        log(`${cfg.tool}: OK — every committed migration has a ledger row.`);
      } else {
        log(`${cfg.tool}: ${missing.length} committed migration(s) have NO ledger row:`);
        for (const id of missing) log(`  - ${id}`);
      }

      return {
        ok: missing.length === 0,
        missing,
        ledgerCount: appliedKeys.size,
        strict: cfg.strict,
      };
    } catch (err) {
      const infraReason = classify(err) ?? undefined;
      const detail = err instanceof Error ? err.message : String(err);
      log(`${cfg.tool}: connection/query error — ${detail}`);
      return {
        ok: false,
        missing: [],
        ledgerCount: 0,
        strict: cfg.strict,
        ...(infraReason ? { infraReason } : {}),
        detail,
      };
    } finally {
      await cfg.sql.end().catch(() => {});
    }
  }

  return { check };
}
