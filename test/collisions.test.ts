// Collision-gate tests with an injected shell runner + a temp migrations dir.
// No real git or network — the `shell` fake answers `git ls-tree` / `gh` calls.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  checkMigrationCollisions,
  type ShellRunner,
} from '../src/collisions.js';

let root: string;
let migDirRel: string;
let migDirAbs: string;
const origCwd = process.cwd();

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'db-tooling-coll-'));
  migDirRel = 'supabase/migrations';
  migDirAbs = join(root, migDirRel);
  await mkdir(migDirAbs, { recursive: true });
  process.chdir(root); // checkMigrationCollisions resolves migrationsDir vs cwd
});
afterEach(async () => {
  process.chdir(origCwd);
  await rm(root, { recursive: true, force: true });
});

const silent = () => {};

/** Build a shell fake from a map of base-ref files + open-PR file sets. */
function fakeShell(opts: {
  baseFiles?: string[];
  prs?: Array<{ number: number; headRefName: string; files: string[] }>;
  selfHead?: string;
}): ShellRunner {
  return (cmd) => {
    if (cmd.startsWith('git ls-tree')) {
      // Return base files as `<dir>/<file>` lines (basename is taken downstream).
      return (opts.baseFiles ?? [])
        .map((f) => `${migDirRel}/${f}`)
        .join('\n');
    }
    if (cmd.startsWith('git rev-parse')) return opts.selfHead ?? 'feature-branch';
    if (cmd.includes('gh pr list')) {
      return JSON.stringify(
        (opts.prs ?? []).map((p) => ({ number: p.number, headRefName: p.headRefName })),
      );
    }
    if (cmd.includes('gh api') && cmd.includes('/pulls/')) {
      const m = /pulls\/(\d+)\/files/.exec(cmd);
      const num = m ? Number(m[1]) : -1;
      const pr = (opts.prs ?? []).find((p) => p.number === num);
      if (!pr) return '[]';
      return JSON.stringify(
        pr.files.map((f) => ({ filename: `${migDirRel}/${f}`, status: 'added' })),
      );
    }
    return '';
  };
}

describe('checkMigrationCollisions', () => {
  it('empty folder, non-strict → ok (nothing to check)', () => {
    const res = checkMigrationCollisions({
      migrationsDir: migDirRel,
      repo: 'o/r',
      shell: fakeShell({}),
      log: silent,
      errorLog: silent,
    });
    expect(res.ok).toBe(true);
  });

  it('empty folder, strict → FAILS (refuses to no-op)', () => {
    const res = checkMigrationCollisions({
      migrationsDir: migDirRel,
      repo: 'o/r',
      strict: true,
      shell: fakeShell({}),
      log: silent,
      errorLog: silent,
    });
    expect(res.ok).toBe(false);
    expect(res.strictFailure).toMatch(/no migration files/);
  });

  it('a new file with no duplicate prefix → ok', async () => {
    await writeFile(join(migDirAbs, '20260101000000_base.sql'), 'x');
    await writeFile(join(migDirAbs, '20260601000000_new.sql'), 'x');
    const res = checkMigrationCollisions({
      migrationsDir: migDirRel,
      repo: 'o/r',
      selfHeadRef: 'feature-branch',
      shell: fakeShell({ baseFiles: ['20260101000000_base.sql'] }),
      log: silent,
      errorLog: silent,
    });
    expect(res.ok).toBe(true);
    expect(res.newFiles).toEqual(['20260601000000_new.sql']);
    expect(res.collisions).toEqual([]);
  });

  it('detects a prefix collision between this branch and main', async () => {
    // Base has 0076 already; our new file reuses 0076 (the makerspace #29/#31 case).
    await writeFile(join(migDirAbs, '0076_existing.sql'), 'x');
    await writeFile(join(migDirAbs, '0076_mine.sql'), 'x');
    const res = checkMigrationCollisions({
      migrationsDir: migDirRel,
      repo: 'o/r',
      selfHeadRef: 'feature-branch',
      // base ref reports a DIFFERENT filename with the same 0076 prefix
      shell: fakeShell({ baseFiles: ['0076_existing.sql'] }),
      log: silent,
      errorLog: silent,
    });
    expect(res.ok).toBe(false);
    expect(res.collisions).toHaveLength(1);
    expect(res.collisions[0]!.prefix).toBe('0076');
  });

  it('detects a prefix collision across two open PRs', async () => {
    await writeFile(join(migDirAbs, '0080_mine.sql'), 'x');
    const res = checkMigrationCollisions({
      migrationsDir: migDirRel,
      repo: 'o/r',
      selfHeadRef: 'feature-branch',
      shell: fakeShell({
        baseFiles: [],
        prs: [{ number: 42, headRefName: 'other-pr', files: ['0080_theirs.sql'] }],
      }),
      log: silent,
      errorLog: silent,
    });
    expect(res.ok).toBe(false);
    expect(res.collisions[0]!.prefix).toBe('0080');
    // The other PR is named in the collision entries.
    expect(res.collisions[0]!.entries.some((e) => e.source.includes('#42'))).toBe(true);
  });

  it('skips the self head ref when scanning open PRs (no false self-collision)', async () => {
    await writeFile(join(migDirAbs, '0090_mine.sql'), 'x');
    const res = checkMigrationCollisions({
      migrationsDir: migDirRel,
      repo: 'o/r',
      selfHeadRef: 'my-branch',
      shell: fakeShell({
        baseFiles: [],
        // The only "other" PR IS our own head — must be skipped.
        prs: [{ number: 7, headRefName: 'my-branch', files: ['0090_mine.sql'] }],
      }),
      log: silent,
      errorLog: silent,
    });
    expect(res.ok).toBe(true);
  });
});
