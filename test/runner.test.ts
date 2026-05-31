import { describe, expect, it } from 'vitest';

import { createMigrationRunner } from '../src/runner.js';
import type {
  DiscoveryStrategy,
  LedgerStrategy,
  MigrationFile,
  SqlExecutor,
} from '../src/types.js';
import { MockExecutor, pgError, type RecordedQuery } from './helpers/mock-executor.js';

function fileFor(version: string, name: string): MigrationFile {
  return {
    id: version,
    path: `/x/${version}_${name}.sql`,
    rawSql: `create table ${name} (id int);`,
    version,
    name,
  };
}

// A simple in-memory ledger that tracks recorded keys.
function memLedger(initial: string[] = []): LedgerStrategy & { recorded: string[] } {
  const recorded = [...initial];
  return {
    recorded,
    async ensure() {},
    async appliedKeys() {
      return new Set(recorded);
    },
    keyFor(m: MigrationFile) {
      return m.version!;
    },
    async record(_sql, m) {
      if (!recorded.includes(m.version!)) recorded.push(m.version!);
    },
  };
}

function discovery(files: MigrationFile[]): DiscoveryStrategy {
  return { list: async () => files };
}

const silent = () => {};

describe('createMigrationRunner — happy path', () => {
  it('applies pending files in one BEGIN/COMMIT each and records the ledger', async () => {
    const sql = new MockExecutor();
    const ledger = memLedger();
    const files = [fileFor('20260601000001', 'a'), fileFor('20260601000002', 'b')];

    const res = await createMigrationRunner({
      sql,
      discovery: discovery(files),
      ledger,
      tool: 'apply-migrations',
      log: silent,
    }).run();

    expect(res.ok).toBe(true);
    expect(res.applied).toEqual(['20260601000001', '20260601000002']);
    expect(res.alreadyExisted).toEqual([]);
    expect(ledger.recorded).toEqual(['20260601000001', '20260601000002']);
    // Each migration: BEGIN, DDL, COMMIT (record is on the memLedger, no query).
    const beginCount = sql.texts().filter((t) => t === 'BEGIN').length;
    const commitCount = sql.texts().filter((t) => t === 'COMMIT').length;
    expect(beginCount).toBe(2);
    expect(commitCount).toBe(2);
    expect(sql.ended).toBe(true);
  });

  it('skips files already in the ledger (idempotent re-run)', async () => {
    const sql = new MockExecutor();
    const ledger = memLedger(['20260601000001']);
    const files = [fileFor('20260601000001', 'a'), fileFor('20260601000002', 'b')];
    const res = await createMigrationRunner({
      sql,
      discovery: discovery(files),
      ledger,
      tool: 'apply-migrations',
      log: silent,
    }).run();
    expect(res.applied).toEqual(['20260601000002']);
  });

  it('applies rewriters in order before the DDL', async () => {
    const seen: string[] = [];
    const sql = new MockExecutor((q: RecordedQuery) => {
      // The DDL is the only statement that isn't a bare BEGIN/COMMIT/ROLLBACK.
      // (The rewriters uppercase it, so match case-insensitively.)
      if (/create table/i.test(q.text)) seen.push(q.text);
      return [];
    });
    const files = [fileFor('20260601000001', 'a')];
    await createMigrationRunner({
      sql,
      discovery: discovery(files),
      ledger: memLedger(),
      tool: 'apply-migrations',
      rewriters: [
        (s) => s.replace('create table', 'CREATE TABLE'),
        (s) => s + ' -- rewritten',
      ],
      log: silent,
    }).run();
    // Rewriters apply left-to-right before the DDL is issued.
    expect(seen[0]).toBe('CREATE TABLE a (id int); -- rewritten');
  });
});

describe('createMigrationRunner — ALREADY_EXISTS recovery', () => {
  it('on a duplicate-object error: ROLLBACK, then record in a SEPARATE BEGIN/COMMIT', async () => {
    // First DDL throws 42P07 (duplicate_table). The recovery path must roll
    // back, then record the ledger row in a fresh txn and report already_existed.
    const recordCalls: MigrationFile[] = [];
    const ledger: LedgerStrategy = {
      async ensure() {},
      async appliedKeys() {
        return new Set();
      },
      keyFor: (m) => m.version!,
      async record(_sql, m) {
        recordCalls.push(m);
      },
    };
    const sql = new MockExecutor((q: RecordedQuery) => {
      if (q.text.startsWith('create table')) return pgError('42P07', 'duplicate_table');
      return [];
    });
    const res = await createMigrationRunner({
      sql,
      discovery: discovery([fileFor('20260601000001', 'a')]),
      ledger,
      tool: 'apply-migrations',
      log: silent,
    }).run();

    expect(res.ok).toBe(true);
    expect(res.alreadyExisted).toEqual(['20260601000001']);
    expect(res.applied).toEqual([]);
    // Transaction shape: BEGIN, DDL(throws), ROLLBACK, BEGIN, COMMIT.
    expect(sql.texts()).toEqual(['BEGIN', 'create table a (id int);', 'ROLLBACK', 'BEGIN', 'COMMIT']);
    // The ledger row is still recorded (once, in the recovery leg).
    expect(recordCalls).toHaveLength(1);
  });

  it('rethrows (hard-fails) on a non-ALREADY_EXISTS DDL error', async () => {
    const sql = new MockExecutor((q: RecordedQuery) => {
      if (q.text.startsWith('create table')) return pgError('42601', 'syntax error');
      return [];
    });
    const res = await createMigrationRunner({
      sql,
      discovery: discovery([fileFor('20260601000001', 'a')]),
      ledger: memLedger(),
      tool: 'apply-migrations',
      log: silent,
    }).run();
    expect(res.ok).toBe(false);
    expect(res.infraReason).toBeUndefined(); // a real DDL error, not infra
    expect(res.detail).toContain('syntax error');
    // It rolled back and did NOT enter a recovery commit.
    expect(sql.texts()).toEqual(['BEGIN', 'create table a (id int);', 'ROLLBACK']);
  });
});

describe('createMigrationRunner — infra + dry-run', () => {
  it('classifies a 28P01 connection error as auth_failure and reports ok:false', async () => {
    // ensure() throws auth_failure before any apply.
    const ledger: LedgerStrategy = {
      async ensure() {
        throw pgError('28P01', 'password authentication failed');
      },
      async appliedKeys() {
        return new Set();
      },
      keyFor: (m) => m.version!,
      async record() {},
    };
    const res = await createMigrationRunner({
      sql: new MockExecutor(),
      discovery: discovery([fileFor('20260601000001', 'a')]),
      ledger,
      tool: 'apply-migrations',
      log: silent,
    }).run();
    expect(res.ok).toBe(false);
    expect(res.infraReason).toBe('auth_failure');
  });

  it('dry-run writes nothing and reports the pending count', async () => {
    const sql = new MockExecutor();
    const files = [fileFor('20260601000001', 'a'), fileFor('20260601000002', 'b')];
    const res = await createMigrationRunner({
      sql,
      discovery: discovery(files),
      ledger: memLedger(),
      tool: 'apply-migrations',
      dryRun: true,
      log: silent,
    }).run();
    expect(res.ok).toBe(true);
    expect(res.dryRun).toBe(true);
    expect(res.pending).toBe(2);
    expect(res.applied).toEqual([]);
    // No BEGIN/COMMIT issued in dry-run.
    expect(sql.texts().filter((t) => t === 'BEGIN')).toHaveLength(0);
  });

  it('invokes ledger.beforeApply before the DDL when present', async () => {
    const order: string[] = [];
    const sql = new MockExecutor((q: RecordedQuery) => {
      order.push(q.text.startsWith('create table') ? 'ddl' : q.text.trim());
      return [];
    });
    const ledger: LedgerStrategy = {
      async ensure() {},
      async appliedKeys() {
        return new Set();
      },
      keyFor: (m) => m.version!,
      async record() {},
      async beforeApply(s: SqlExecutor) {
        await s.query('SET LOCAL search_path TO pp, public');
      },
    };
    await createMigrationRunner({
      sql,
      discovery: discovery([fileFor('20260601000001', 'a')]),
      ledger,
      tool: 'apply-migrations',
      log: silent,
    }).run();
    // BEGIN, then beforeApply's SET LOCAL, then the DDL.
    expect(order.slice(0, 3)).toEqual([
      'BEGIN',
      'SET LOCAL search_path TO pp, public',
      'ddl',
    ]);
  });
});
