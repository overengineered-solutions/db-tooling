import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

import {
  parseMigrationName,
  filenameDiscovery,
  journalDiscovery,
  sha256Raw,
} from '../src/discovery.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'db-tooling-disc-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('parseMigrationName', () => {
  it('parses <14-digit>_<name>.sql', () => {
    expect(parseMigrationName('20260513053654_leagues_foundation.sql')).toEqual({
      version: '20260513053654',
      name: 'leagues_foundation',
    });
  });
  it('throws on a non-matching filename', () => {
    expect(() => parseMigrationName('not_a_migration.sql')).toThrow(/does not match/);
    expect(() => parseMigrationName('123_too_short.sql')).toThrow(/does not match/);
  });
});

describe('filenameDiscovery (supabase)', () => {
  it('reads *.sql, parses version+name, sorts by version lexically', async () => {
    // Write out of order; expect lexical-version order on the way out.
    await writeFile(join(dir, '20260601000002_second.sql'), 'select 2;');
    await writeFile(join(dir, '20260601000001_first.sql'), 'select 1;');
    await writeFile(join(dir, 'README.md'), 'ignored'); // non-sql ignored
    const out = await filenameDiscovery(dir);
    expect(out.map((m) => m.version)).toEqual([
      '20260601000001',
      '20260601000002',
    ]);
    expect(out[0]!.name).toBe('first');
    expect(out[0]!.id).toBe('20260601000001');
    expect(out[0]!.rawSql).toBe('select 1;');
  });
});

describe('journalDiscovery (drizzle)', () => {
  it('reads journal in idx order and keys by SHA256 of RAW bytes', async () => {
    const drizzleDir = join(dir, 'drizzle');
    await mkdir(join(drizzleDir, 'meta'), { recursive: true });
    const sqlA = 'create table a (id int);';
    const sqlB = 'create table b (id int);';
    await writeFile(join(drizzleDir, '0000_a.sql'), sqlA);
    await writeFile(join(drizzleDir, '0001_b.sql'), sqlB);
    const journal = {
      version: '7',
      dialect: 'postgresql',
      entries: [
        // out of order on disk; sorted by idx in the result
        { idx: 1, version: '7', when: 1717000001000, tag: '0001_b', breakpoints: true },
        { idx: 0, version: '7', when: 1717000000000, tag: '0000_a', breakpoints: true },
      ],
    };
    await writeFile(join(drizzleDir, 'meta', '_journal.json'), JSON.stringify(journal));

    const out = await journalDiscovery(drizzleDir, join(drizzleDir, 'meta', '_journal.json'));
    expect(out.map((m) => m.tag)).toEqual(['0000_a', '0001_b']);
    expect(out.map((m) => m.idx)).toEqual([0, 1]);
    expect(out[0]!.when).toBe(1717000000000);
    // version carries the sha256 of the RAW committed bytes.
    expect(out[0]!.version).toBe(createHash('sha256').update(sqlA).digest('hex'));
    expect(sha256Raw(out[1]!)).toBe(createHash('sha256').update(sqlB).digest('hex'));
  });
});
