import { describe, expect, it } from 'vitest';

import { supabaseFileTimestampLedger } from '../src/ledger/supabase-file-timestamp.js';
import type { MigrationFile } from '../src/types.js';
import { MockExecutor } from './helpers/mock-executor.js';

const mig: MigrationFile = {
  id: '20260513053654',
  path: '/x/20260513053654_leagues.sql',
  rawSql: 'select 1;',
  version: '20260513053654',
  name: 'leagues',
};

describe('supabaseFileTimestampLedger', () => {
  it('ensure() CREATEs schema+table when not managed', async () => {
    const sql = new MockExecutor();
    await supabaseFileTimestampLedger({ schema: 'pp' }).ensure(sql);
    const text = sql.texts().join('\n');
    expect(text).toContain('create schema if not exists pp');
    expect(text).toContain('create table if not exists pp.schema_migrations');
    expect(text).toContain('version text primary key');
  });

  it('ensure() is a NO-OP when managed=true (PROD supabase_migrations)', async () => {
    const sql = new MockExecutor();
    await supabaseFileTimestampLedger({
      schema: 'supabase_migrations',
      managed: true,
    }).ensure(sql);
    expect(sql.queries).toHaveLength(0); // never CREATEs the platform-managed ledger
  });

  it('record() inserts the FILE version+name with ON CONFLICT DO NOTHING', async () => {
    const sql = new MockExecutor();
    await supabaseFileTimestampLedger({ schema: 'pp' }).record(sql, mig);
    const q = sql.queries[0]!;
    expect(q.text).toContain('insert into pp.schema_migrations (version, name)');
    expect(q.text).toContain('on conflict (version) do nothing');
    expect(q.params).toEqual(['20260513053654', 'leagues']);
  });

  it('keyFor() returns the 14-digit version', () => {
    expect(supabaseFileTimestampLedger({ schema: 'pp' }).keyFor(mig)).toBe(
      '20260513053654',
    );
  });

  it('appliedKeys() reads version column into a Set', async () => {
    const sql = new MockExecutor(() => [{ version: 'a' }, { version: 'b' }]);
    const keys = await supabaseFileTimestampLedger({ schema: 'pp' }).appliedKeys(sql);
    expect([...keys].sort()).toEqual(['a', 'b']);
  });

  it('beforeApply() sets a per-app search_path by default (non-supabase_migrations schema)', async () => {
    const sql = new MockExecutor();
    const ledger = supabaseFileTimestampLedger({ schema: 'pp' });
    await ledger.beforeApply!(sql, mig);
    expect(sql.texts()[0]).toBe(
      'SET LOCAL search_path TO pp, public, extensions, auth, vault, pg_temp',
    );
  });

  it('beforeApply() is a NO-OP for the supabase_migrations schema (PROD)', async () => {
    const sql = new MockExecutor();
    const ledger = supabaseFileTimestampLedger({ schema: 'supabase_migrations' });
    await ledger.beforeApply!(sql, mig);
    expect(sql.queries).toHaveLength(0);
  });

  it('beforeApply() honors an explicit searchPath:false', async () => {
    const sql = new MockExecutor();
    const ledger = supabaseFileTimestampLedger({ schema: 'pp', searchPath: false });
    await ledger.beforeApply!(sql, mig);
    expect(sql.queries).toHaveLength(0);
  });
});
