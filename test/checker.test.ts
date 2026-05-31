import { describe, expect, it } from 'vitest';

import { createMigrationChecker } from '../src/checker.js';
import type { DiscoveryStrategy, LedgerStrategy, MigrationFile } from '../src/types.js';
import { MockExecutor, pgError } from './helpers/mock-executor.js';

function fileFor(version: string): MigrationFile {
  return { id: version, path: `/x/${version}.sql`, rawSql: '', version };
}
function discovery(files: MigrationFile[]): DiscoveryStrategy {
  return { list: async () => files };
}
function ledgerWith(keys: string[]): LedgerStrategy {
  return {
    async ensure() {},
    async appliedKeys() {
      return new Set(keys);
    },
    keyFor: (m) => m.version!,
    async record() {},
  };
}
const silent = () => {};

describe('createMigrationChecker', () => {
  it('reports ok:true when every committed migration has a ledger row', async () => {
    const res = await createMigrationChecker({
      sql: new MockExecutor(),
      discovery: discovery([fileFor('1'), fileFor('2')]),
      ledger: ledgerWith(['1', '2']),
      strict: true,
      tool: 'check-applied',
      log: silent,
    }).check();
    expect(res.ok).toBe(true);
    expect(res.missing).toEqual([]);
    expect(res.ledgerCount).toBe(2);
  });

  it('reports the sorted missing ids when there are gaps', async () => {
    const res = await createMigrationChecker({
      sql: new MockExecutor(),
      discovery: discovery([fileFor('3'), fileFor('1'), fileFor('2')]),
      ledger: ledgerWith(['1']),
      strict: true,
      tool: 'check-applied',
      log: silent,
    }).check();
    expect(res.ok).toBe(false);
    expect(res.missing).toEqual(['2', '3']);
    expect(res.strict).toBe(true); // surfaced so the caller decides exit 1
  });

  it('surfaces an infra reason on a connection error (caller exits 2)', async () => {
    const ledger: LedgerStrategy = {
      async ensure() {},
      async appliedKeys() {
        throw pgError('28P01', 'password authentication failed');
      },
      keyFor: (m) => m.version!,
      async record() {},
    };
    const res = await createMigrationChecker({
      sql: new MockExecutor(),
      discovery: discovery([fileFor('1')]),
      ledger,
      strict: true,
      tool: 'check-applied',
      log: silent,
    }).check();
    expect(res.ok).toBe(false);
    expect(res.infraReason).toBe('auth_failure');
  });
});
