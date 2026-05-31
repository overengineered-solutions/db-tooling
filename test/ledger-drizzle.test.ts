import { describe, expect, it } from 'vitest';

import { drizzleHashLedger } from '../src/ledger/drizzle-hash.js';
import type { MigrationFile } from '../src/types.js';
import { MockExecutor } from './helpers/mock-executor.js';

const mig: MigrationFile = {
  id: '0000_init',
  path: '/x/0000_init.sql',
  rawSql: 'create table a (id int);',
  tag: '0000_init',
  idx: 0,
  when: 1717000000000,
  version: 'deadbeefhash', // journalDiscovery puts sha256 here
  name: '0000_init',
};

describe('drizzleHashLedger', () => {
  it('ensure() CREATEs drizzle.__drizzle_migrations with the PROD shape', async () => {
    const sql = new MockExecutor();
    await drizzleHashLedger().ensure(sql);
    const text = sql.texts().join('\n');
    expect(text).toContain('create schema if not exists drizzle');
    expect(text).toContain('create table if not exists drizzle.__drizzle_migrations');
    expect(text).toContain('id serial primary key');
    expect(text).toContain('hash text');
    expect(text).toContain('created_at bigint');
  });

  it('record() inserts hash + created_at=when with WHERE NOT EXISTS (never now())', async () => {
    const sql = new MockExecutor();
    await drizzleHashLedger().record(sql, mig);
    const q = sql.queries[0]!;
    expect(q.text).toContain('insert into drizzle.__drizzle_migrations (hash, created_at)');
    expect(q.text).toContain('where not exists');
    expect(q.params).toEqual(['deadbeefhash', 1717000000000]);
    // created_at is the journal `when`, NOT a wall-clock timestamp.
    expect(q.params![1]).toBe(1717000000000);
  });

  it('keyFor() returns the sha256 hash carried on version', () => {
    expect(drizzleHashLedger().keyFor(mig)).toBe('deadbeefhash');
  });

  it('appliedKeys() reads hash column into a Set', async () => {
    const sql = new MockExecutor(() => [{ hash: 'h1' }, { hash: 'h2' }]);
    const keys = await drizzleHashLedger().appliedKeys(sql);
    expect([...keys].sort()).toEqual(['h1', 'h2']);
  });

  it('honors a custom schema', async () => {
    const sql = new MockExecutor();
    await drizzleHashLedger({ schema: 'mydrizzle' }).ensure(sql);
    expect(sql.texts().join('\n')).toContain('create schema if not exists mydrizzle');
  });
});
